// ============================================================
//  GEMINI: drives the "Bulk Image Generator" Gemini Canvas app in the
//  account's own Chrome. The app makes one image per prompt line with the
//  signed-in user's Gemini (free, daily limits apply). Per chunk:
//    set aspect ratio → put prompts in #prompts → click #generate-btn →
//    wait → read each card (image or error) → copy each image out at full
//    size as PNG (the app's "download all" zip is not used: it crashes Chrome).
//
//  The tool never stays on a Google sign-in page: if Gemini sends the tab
//  there, the tool lets go of the tab at once and reports "signin".
// ============================================================
'use strict';

const browser = require('./browser.js');
const { Connection, Page, sleep } = require('./cdp.js');

// The owner's shared copies of the app. Anyone signed in to Gemini can use them.
// DEFAULT (since 15 Nov 2026): newer copy, model gemini-3.1-flash-image-preview, plus a TTS tab.
// OLD: the first copy (same page layout), kept as a fallback setting.
// Another copy can be used with GEMINI_IMAGE_TOOL_URL or the toolUrl option.
const DEFAULT_TOOL_URL = 'https://gemini.google.com/share/5d7cb64e5809';
const OLD_TOOL_URL = 'https://gemini.google.com/share/26b1c2d69587';
const toolUrlOf = opts => (opts && opts.toolUrl) || process.env.GEMINI_IMAGE_TOOL_URL || DEFAULT_TOOL_URL;

const isGoogleSignIn = u => /^https:\/\/accounts\.google\.com\//.test(u || '');
const isGemini = u => /^https:\/\/gemini\.google\.com\//.test(u || '') && !/\/signin/.test(u || '');

class ToolError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// What an error card from the app means.
//   limit     → this account hit Gemini's limit (try another account)
//   signin    → this account is not signed in to Gemini
//   blocked   → Gemini refused this prompt (safety filter); change the prompt
//   region    → Gemini image making is not available for this account/country
//   temporary → network or server hiccup; try again
function classify(message) {
  const m = String(message || '');
  if (/stopped by user/i.test(m)) return 'stopped';
  if (/location is not supported|not available in your (?:country|region)|unsupported (?:country|region)/i.test(m)) return 'region';
  if (/quota|exhaust|rate.?limit|too many requests|\b429\b|limit (?:reached|exceeded)/i.test(m)) return 'limit';
  if (/permission denied|does not have permission|unauthenticated|unregistered callers|established identity|PERMISSION_DENIED|\b401\b|\b403\b|\bsign ?in\b|\blog ?in required/i.test(m)) return 'signin';
  if (/safety|blocked|polic|prohibit|no image data|invalid prompt|recitation|IMAGE_OTHER|IMAGE_SAFETY/i.test(m)) return 'blocked';
  if (/failed to fetch|network|timeout|timed out|deadline|\b5\d\d\b|internal|unavailable|overloaded|try again/i.test(m)) return 'temporary';
  return 'other';
}

// Picks the app's aspect option closest to the canvas (the option text says e.g. "Landscape (16:9)").
function chooseAspect(options, canvas) {
  const want = Math.log((canvas && canvas.width > 0 && canvas.height > 0) ? canvas.width / canvas.height : 16 / 9);
  const known = { landscape: 16 / 9, portrait: 9 / 16, square: 1 };
  let best = null;
  for (const o of options || []) {
    const m = /(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/.exec(o.text || '');
    const r = m ? Number(m[1]) / Number(m[2]) : known[o.value];
    if (!r) continue;
    // on a tie (4:3 sits exactly between 1:1 and 16:9) the same orientation wins
    const d = Math.abs(Math.log(r) - want) + (Math.sign(Math.log(r)) !== Math.sign(want) ? 1e-4 : 0);
    if (!best || d < best.d) best = { value: o.value, text: o.text, ratio: r, d };
  }
  return best;
}

// ---------- code that runs inside the app (sent as text) ----------
const IN_APP = {
  hasApp: () => !!(document.querySelector('#prompts') && document.querySelector('#generate-btn') && document.querySelector('#image-grid')),

  options: () => [...document.querySelectorAll('#aspectRatio option')].map(o => ({ value: o.value, text: (o.textContent || '').trim() })),

  idle: () => { const b = document.querySelector('#generate-btn'); return !!b && !b.disabled; },

  start: args => {
    const ta = document.querySelector('#prompts'), btn = document.querySelector('#generate-btn'), sel = document.querySelector('#aspectRatio');
    if (!ta || !btn) return { ok: false, why: 'the tool is not on the page' };
    if (btn.disabled) return { ok: false, why: 'the tool is still busy' };
    if (typeof window.switchTab === 'function') { try { window.switchTab('image'); } catch {} }   // newer copy: Image / Text-to-Speech tabs
    const sc = document.getElementById('scToggle');      // style reference: not used
    if (sc && sc.checked) { sc.checked = false; sc.dispatchEvent(new Event('change', { bubbles: true })); }
    const cc = document.getElementById('ccToggle');      // character reference: on only when this run has a character photo
    if (cc && cc.checked !== !!args.character) { cc.checked = !!args.character; cc.dispatchEvent(new Event('change', { bubbles: true })); }
    if (args.character) { const pv = document.getElementById('ccImagePreview'); if (!pv || !String(pv.src).startsWith('data:')) return { ok: false, why: 'character_missing' }; }
    if (sel && args.aspect && sel.value !== args.aspect) { sel.value = args.aspect; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    if (sel && args.aspect && sel.value !== args.aspect) return { ok: false, why: `aspect option "${args.aspect}" not found` };
    ta.value = args.prompts.join('\n');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    const n = ta.value.split('\n').map(s => s.trim()).filter(Boolean).length;
    if (n !== args.prompts.length) return { ok: false, why: `the tool sees ${n} prompts instead of ${args.prompts.length}` };
    btn.click();
    return { ok: true, aspect: sel ? sel.value : null, busy: btn.disabled };
  },

  status: () => {
    const btn = document.querySelector('#generate-btn');
    const cards = [...document.querySelectorAll('#image-grid .image-card-group')].map(c => {
      const img = c.querySelector('img');
      const failed = !img || [...c.classList].some(k => /^border-red-/.test(k));
      // The error is the last red line on a failed card (both copies of the app; the first red line is the "Failed" title).
      const red = [...c.querySelectorAll('p')].filter(p => /text-red-/.test(p.className)).map(p => p.textContent.trim()).filter(Boolean);
      const error = red.length ? red[red.length - 1] : 'Failed';
      return { i: Number(c.dataset.globalIndex), prompt: c.dataset.originalPrompt || '', ok: !failed, error: failed ? error : '' };
    });
    return { busy: !!btn && btn.disabled, cards, label: btn ? btn.innerText.trim().slice(0, 60) : '' };
  },

  // Puts the character photo into the app's own "Character Consistency" option (as if picked with its file button).
  // The photo is first made a 1024 px JPEG: the app sends it with every picture request.
  setCharacter: async args => {
    const cc = document.getElementById('ccToggle'), input = document.getElementById('ccImage');
    if (!cc || !input) return { ok: false, why: 'this tool has no character option' };
    if (!cc.checked) { cc.checked = true; cc.dispatchEvent(new Event('change', { bubbles: true })); }
    const raw = new Blob([Uint8Array.from(atob(args.b64), ch => ch.charCodeAt(0))], { type: args.mime });
    const bmp = await createImageBitmap(raw);
    const k = Math.min(1, 1024 / Math.max(bmp.width, bmp.height));
    const c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    const jpg = await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
    const dt = new DataTransfer();
    dt.items.add(new File([jpg], 'character.jpg', { type: 'image/jpeg' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    for (let i = 0; i < 50; i++) {             // the app reads the file with a FileReader, then shows the preview
      const pv = document.getElementById('ccImagePreview');
      if (pv && String(pv.src).startsWith('data:')) return { ok: true, width: c.width, height: c.height };
      await new Promise(r => setTimeout(r, 100));
    }
    return { ok: false, why: 'the character photo did not load in the tool' };
  },

  stop: () => { const s = document.querySelector('#stop-btn'); if (s && !s.classList.contains('hidden')) { s.click(); return true; } return false; },

  // Full-size image of card idx as PNG (converted in the page when the app holds a JPEG).
  image: async idx => {
    const card = document.querySelector(`#image-grid .image-card-group[data-global-index="${idx}"]`);
    const img = card && card.querySelector('img');
    if (!img) return { ok: false, why: 'no image on this card' };
    const blob = await (await fetch(img.src)).blob();
    const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
    const isPng = head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4E && head[3] === 0x47;
    const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const w = bmp.width, h = bmp.height;
    let out = blob;
    if (!isPng) {
      const c = new OffscreenCanvas(w, h);
      c.getContext('2d').drawImage(bmp, 0, 0);
      out = await c.convertToBlob({ type: 'image/png' });
    }
    bmp.close();
    const bytes = new Uint8Array(await out.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return { ok: true, w, h, converted: !isPng, b64: btoa(s) };
  },

  // Frees the memory of the images already copied out.
  release: () => {
    let n = 0;
    for (const img of document.querySelectorAll('#image-grid .image-card-group img')) {
      if (img.src.startsWith('blob:')) { URL.revokeObjectURL(img.src); n++; }
    }
    return n;
  },
};

// On the Gemini page itself: signed in, signed out, or cannot tell.
// Judged by Google's own links (language does not matter): the account menu
// points to SignOutOptions, the sign-in button to ServiceLogin / signin.
const IN_PAGE = {
  // Plan label on the account button ("Pro", "Ultra", "Plus"); '' = no label; null = no account button here.
  planLabel: () => {
    if (!document.querySelector('a[href*="SignOutOptions"], [aria-label^="Google Account"]')) return null;
    const t = document.querySelector('.mavatar-tier-label');
    return t ? t.textContent.trim() : '';
  },
  signInState: () => {
    const vis = e => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
    const links = [...document.querySelectorAll('a[href]')];
    if (links.some(a => /accounts\.google\.com\/SignOutOptions/i.test(a.href))) return { state: 'in' };
    const signIn = links.find(a => vis(a) && /accounts\.google\.com\/(ServiceLogin|v3\/signin|signin|AccountChooser)|gemini\.google\.com\/signin/i.test(a.href));
    if (signIn) return { state: 'out', href: signIn.href };
    const btn = [...document.querySelectorAll('button,a')].find(e => vis(e) && /^\s*sign in\s*$/i.test(e.textContent || ''));
    if (btn) return { state: 'out', href: btn.href || null };
    return { state: 'unknown' };
  },
  // A shared Canvas app opens behind Gemini's notice "This app was created by another person…
  // only continue with apps you trust" [Try Gemini] [Continue]. The app loads only after Continue.
  // Only this one notice is answered (its own confirm button); nothing else on the page is clicked.
  acceptShareNotice: () => {
    const dlg = document.querySelector('immersive-share-disclaimer-dialog');
    if (!dlg) return null;
    const b = dlg.querySelector('button.confirm-button') || [...dlg.querySelectorAll('button')].find(x => /^\s*continue\s*$/i.test(x.textContent || ''));
    if (!b) return null;
    b.click();
    return (b.textContent || '').trim() || 'Continue';
  },
};

// One account's Chrome with the app open, ready for chunks.
class GeminiSession {
  constructor(profile, opts = {}) {
    this.profile = profile;
    this.toolUrl = toolUrlOf(opts);
    this.hidden = opts.hidden !== false;
    this.headless = !!opts.headless;
    this.character = opts.character || null;     // { b64, mime } of the character photo, or null
    this.log = opts.log || (() => {});
    this.port = null; this.fresh = false; this.conn = null; this.page = null; this.app = null;
    this.aspect = null; this.signinSeen = false; this.chunksSinceReload = 0;
  }

  // Opens Chrome + the app.  Throws ToolError('signin' | 'tool_missing' | 'chrome', ...).
  async open(canvas) {
    if (!this.port) {
      // First open: a browser of this profile may still be closing (another part just used the account; seen
      // 29 Nov 2026: "The Chrome tab was closed.") or be left from a crashed run. Wait up to 10 s for it to go,
      // then close it ourselves: the caller holds the account's lock, so nobody else is using it.
      const dir = require('../chrome.js').profileDir(this.profile);
      for (let i = 0; i < 20 && await require('../chrome.js').runningPort(dir); i++) await sleep(500);
      if (await require('../chrome.js').runningPort(dir)) { this.log(`Closing a browser of ${this.profile} that was left open.`); await browser.quit(this.profile); }
    }
    const { port, fresh } = await browser.launch(this.profile, this.toolUrl, { hidden: this.hidden, headless: this.headless })
      .catch(e => { throw new ToolError('chrome', e.message); });
    this.port = port;
    this.fresh = this.fresh || fresh;     // stays true once this session started Chrome itself
    this.signinSeen = false;
    let id;
    if (fresh) {
      for (let i = 0; i < 20 && !id; i++) {
        const t = (await browser.pages(port) || []).find(p => /gemini\.google\.com|accounts\.google\.com/.test(p.url));
        if (t) id = t.id; else await sleep(500);
      }
    }
    if (!id) id = await browser.newPage(port, this.toolUrl);
    this.tabId = id;
    if (!this.fresh) {
      // A headless or hidden (minimized / off-screen) Chrome left by an earlier run that stopped half-way is ours to close at the end.
      try {
        const c = await Connection.connect(port);
        try {
          const v = await c.send('Browser.getVersion');
          const w = await c.send('Browser.getWindowForTarget', { targetId: id }).catch(() => null);
          if (/HeadlessChrome/.test(v.userAgent || '') || (w && w.bounds && (w.bounds.windowState === 'minimized' || w.bounds.left <= -2000))) this.fresh = true;
        } finally { c.close(); }
      } catch {}
    }

    // Before attaching: if Google sends the tab to sign-in, stop here (do not stay on that page).
    const u = await browser.waitForUrl(port, id, x => isGemini(x) || isGoogleSignIn(x) || browser.isBlockedUrl(x), 30000);
    if (!u) throw new ToolError('tool_missing', 'The Gemini page did not open.');
    if (browser.isBlockedUrl(u)) { await browser.closePage(port, id); this.tabId = null; throw new ToolError('blocked', browser.BLOCKED_MSG); }
    if (isGoogleSignIn(u)) { await browser.closePage(port, id); this.tabId = null; throw new ToolError('signin', 'Gemini asks this account to sign in.'); }

    this.conn = await Connection.connect(port);
    this.page = await Page.attach(this.conn, id);
    this.page.onUrl(url => {
      if (browser.isBlockedUrl(url)) { this.blockedSeen = true; this.page.detach().catch(() => {}); return; }
      if (isGoogleSignIn(url)) {          // let go of the tab at once
        this.signinSeen = true;
        this.page.detach().catch(() => {});
      }
    });
    await this._waitForApp();
    const opts = await this._inApp(IN_APP.options);
    this.aspect = chooseAspect(opts, canvas);
    if (!this.aspect) throw new ToolError('tool_missing', 'The tool has no aspect ratio choice that fits.');
    const s = await this.signInState();
    if (s.state === 'out') throw new ToolError('signin', 'Gemini shows "Sign in" for this account.');
    this.planLabel = await this.page.evaluate(IN_PAGE.planLabel).catch(() => null);
    if (this.character) await this.applyCharacter();
    return { aspect: this.aspect, signedIn: s.state, planLabel: this.planLabel };
  }

  async signInState() {
    try { return await this.page.evaluate(IN_PAGE.signInState); } catch { return { state: 'unknown' }; }
  }

  async _waitForApp(timeoutMs = 90000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (this.blockedSeen) throw new ToolError('blocked', browser.BLOCKED_MSG);
      if (this.signinSeen) throw new ToolError('signin', 'Gemini sent this account to the Google sign-in page.');
      if (this.page.closed) throw new ToolError('chrome', 'The Chrome tab was closed.');
      const id = await this.page.findFrame(IN_APP.hasApp);
      if (id) { this.app = id; return id; }
      const clicked = await this.page.evaluate(IN_PAGE.acceptShareNotice).catch(() => null);
      if (clicked && !this.noticeSeen) { this.noticeSeen = true; this.log('Gemini notice "This app was created by another person": answered Continue (this is the image tool).'); }
      await sleep(1500);
    }
    throw new ToolError('tool_missing', 'The image tool did not load on the Gemini page.');
  }

  // Runs fn inside the app; finds the app again if its frame was replaced.
  async _inApp(fn, arg, timeoutMs = 60000) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (this.blockedSeen) throw new ToolError('blocked', browser.BLOCKED_MSG);
      if (this.signinSeen) throw new ToolError('signin', 'Gemini sent this account to the Google sign-in page.');
      if (this.app && this.page.frames.has(this.app)) {
        try { return await this.page.evaluate(fn, arg, this.app, timeoutMs); }
        catch (e) { if (!/session|target|context|closed|detached/i.test(e.message)) throw e; }
      }
      this.app = null;
      await this._waitForApp(20000);
    }
    throw new ToolError('tool_missing', 'Lost the image tool on the page.');
  }

  // One Generate click for a few prompts.  → { results: [{ ok, error, kind }], timedOut, stopped }
  async runChunk(prompts, { timeoutMs, signal } = {}) {
    const limitMs = timeoutMs || (90000 + 30000 * prompts.length);
    // the tool must be idle before a new click
    for (let i = 0; i < 30 && !(await this._inApp(IN_APP.idle)); i++) {
      if (i === 0) await this._inApp(IN_APP.stop).catch(() => {});
      await sleep(1000);
    }
    const args = { prompts, aspect: this.aspect.value, character: !!this.character };
    let st = await this._inApp(IN_APP.start, args);
    if (!st.ok && st.why === 'character_missing') { await this.applyCharacter(); st = await this._inApp(IN_APP.start, args); }
    if (!st.ok) throw new ToolError('tool_missing', `Could not start the tool: ${st.why}`);

    const t0 = Date.now();
    let last = null, timedOut = false, stopped = false;
    while (true) {
      await sleep(2000);
      if (signal && signal.aborted && !stopped) { stopped = true; await this._inApp(IN_APP.stop).catch(() => {}); }
      last = await this._inApp(IN_APP.status);
      if (!last.busy && (last.cards.length >= prompts.length || Date.now() - t0 > 10000)) break;
      if (Date.now() - t0 > limitMs) {
        timedOut = true;
        await this._inApp(IN_APP.stop).catch(() => {});
        for (let i = 0; i < 30; i++) { await sleep(1000); last = await this._inApp(IN_APP.status); if (!last.busy) break; }
        break;
      }
    }
    const results = prompts.map((p, idx) => {
      const c = last.cards.find(x => x.i === idx);
      if (!c) return { ok: false, error: timedOut ? 'No result in time' : 'No result', kind: timedOut ? 'temporary' : 'other' };
      if (c.prompt && c.prompt.trim() !== p.trim()) return { ok: false, error: 'Card does not match the prompt', kind: 'other' };
      if (c.ok) return { ok: true };
      const kind = classify(c.error);
      return { ok: false, error: c.error, kind };
    });
    this.chunksSinceReload++;
    return { results, timedOut, stopped };
  }

  // PNG bytes of result idx of the last chunk.
  async image(idx) {
    const r = await this._inApp(IN_APP.image, idx, 120000);
    if (!r || !r.ok) throw new Error((r && r.why) || 'could not read the image');
    return { buf: Buffer.from(r.b64, 'base64'), width: r.w, height: r.h, converted: r.converted };
  }

  async release() { await this._inApp(IN_APP.release).catch(() => {}); }

  // A fresh page now and then keeps Chrome's memory low on long runs.
  async refresh() {
    this.chunksSinceReload = 0;
    await this.page.reload();
    this.app = null;
    await sleep(2000);
    await this._waitForApp();
    if (this.character) await this.applyCharacter();   // a reload empties the app's character option
  }

  async applyCharacter() {
    const r = await this._inApp(IN_APP.setCharacter, this.character, 30000);
    if (!r || !r.ok) throw new ToolError('tool_missing', `Character photo: ${(r && r.why) || 'could not be set'}`);
  }

  // Tries Google's own silent sign-in for Gemini in a separate tab the tool does not touch.
  // true = Gemini is signed in now.
  async trySilentSignIn() {
    let href = null;
    if (this.page && !this.page.closed) {
      const s = await this.signInState();
      href = s.href || null;
      await this.page.detach();
    }
    if (this.tabId) { await browser.closePage(this.port, this.tabId); this.tabId = null; }
    const url = href || `https://accounts.google.com/ServiceLogin?passive=1209600&continue=${encodeURIComponent(this.toolUrl)}`;
    const id = await browser.newPage(this.port, url);
    const back = await browser.waitForUrl(this.port, id, isGemini, 25000);
    await browser.closePage(this.port, id);
    this.signinSeen = false;
    if (this.conn) { this.conn.close(); this.conn = null; }
    this.page = null; this.app = null;
    return !!back;
  }

  async screenshot(file) { try { if (this.page && !this.page.closed) return await this.page.screenshot(file); } catch {} return null; }

  // Closes what this session opened: the whole Chrome if it started it, else only its tab.
  async close() {
    try { if (this.page) await this.page.detach(); } catch {}
    try { if (this.conn) this.conn.close(); } catch {}
    if (this.fresh) await browser.quit(this.profile).catch(() => {});
    else if (this.port && this.tabId) await browser.closePage(this.port, this.tabId);
    this.page = null; this.conn = null; this.tabId = null;
  }
}

module.exports = { GeminiSession, ToolError, classify, chooseAspect, DEFAULT_TOOL_URL, OLD_TOOL_URL, toolUrlOf };
