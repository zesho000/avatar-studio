// ============================================================
//  FAKE engine: plain colour PNGs, no browser, no account, no internet.
//  Only for testing the job flow (naming, skip, resume, rotation, limits)
//  on any computer. Never used unless engine: 'fake' is asked for.
//
//  In a prompt, "[fail:blocked]" (or limit / temporary / signin) makes that
//  image fail on purpose. Fake accounts can have a daily limit: { a: { limit: 3 } }.
// ============================================================
'use strict';

const zlib = require('zlib');

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(buf) { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ -1) >>> 0; }

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

// A small RGB gradient PNG; seed changes the colours.
function makePng(width, height, seed = 0) {
  const row = width * 3 + 1;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    raw[y * row] = 0;
    for (let x = 0; x < width; x++) {
      const o = y * row + 1 + x * 3;
      raw[o] = (Math.floor((x / width) * 200) + seed * 37) & 255;
      raw[o + 1] = (Math.floor((y / height) * 200) + seed * 59) & 255;
      raw[o + 2] = (120 + seed * 83) & 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const seedOf = text => { let h = 0; for (const ch of String(text)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % 97; };

// Account store for fake runs (kept in memory, nothing written to the profiles folder).
function fakeStore(spec = { fake: {} }) {
  const acc = {};
  // signinAfter/signinTimes: after that many images, the next N chunks answer "Permission denied" (Gemini hiccup);
  // goneAfterSignin: the Google login is really gone then (the live check says logged out).
  for (const [name, s] of Object.entries(spec)) acc[name] = { limit: s && s.limit > 0 ? s.limit : Infinity, made: 0, limitAt: null, loggedOut: !!(s && s.loggedOut),
    signinAfter: s && s.signinAfter != null ? s.signinAfter : null, signinTimes: (s && s.signinTimes) || 0, goneAfterSignin: !!(s && s.goneAfterSignin), signinSeen: 0,
    signinAlternate: !!(s && s.signinAlternate), flip: false,   // signinAlternate: after signinAfter, every other chunk is refused
    blocked: !!(s && s.blocked),                                // blocked: Google's "unusual traffic" page for this account's browser
    busyUntil: s && s.busyFor > 0 ? Date.now() + s.busyFor : 0 };   // busyFor: ms the account is held by other work (like the plan part)
  const busy = name => Date.now() < acc[name].busyUntil;
  return {
    kind: 'fake',
    names: () => Object.keys(acc),
    exists: name => name in acc,
    lock: name => !busy(name), unlock: () => {}, isBusy: busy,
    imagesToday: name => acc[name].made,
    limitToday: name => !!acc[name].limitAt,
    loggedOut: name => acc[name].loggedOut,
    recordImages: (name, n) => { acc[name].made += n; },
    recordLimit: name => { acc[name].limitAt = new Date().toISOString(); },
    recordLoggedOut: name => { acc[name].loggedOut = true; },
    recordError: () => {},
    liveLoggedIn: async name => !acc[name].loggedOut && !(acc[name].goneAfterSignin && acc[name].signinSeen > 0),
    _acc: acc,
    stats: { active: 0, maxActive: 0 },   // how many accounts were making images at the same moment (for tests)
  };
}

class FakeSession {
  constructor(name, store, { delayMs = 0 } = {}) { this.name = name; this.store = store; this.delayMs = delayMs; this.chunksSinceReload = 0; this.last = []; }

  async open(canvas) {
    if (this.store._acc[this.name].blocked) { const e = new Error(require('./browser.js').BLOCKED_MSG); e.code = 'blocked'; throw e; }
    if (this.store._acc[this.name].loggedOut) { const e = new Error('Gemini asks this account to sign in.'); e.code = 'signin'; throw e; }
    const r = canvas && canvas.width > 0 && canvas.height > 0 ? canvas.width / canvas.height : 16 / 9;
    this.aspect = { value: r > 1.2 ? 'landscape' : r < 0.83 ? 'portrait' : 'square', text: 'fake', ratio: r };
    this.size = { w: 320, h: Math.max(1, Math.round(320 / r)) };
    return { aspect: this.aspect, signedIn: 'in' };
  }

  async runChunk(prompts) {
    const st = this.store.stats;
    st.active++; st.maxActive = Math.max(st.maxActive, st.active);
    try { if (this.delayMs) await new Promise(r => setTimeout(r, this.delayMs)); } finally { st.active--; }
    const a = this.store._acc[this.name];
    let used = a.made;
    this.last = prompts;
    this.chunksSinceReload++;
    const refuse = a.signinAfter != null && a.made >= a.signinAfter && a.signinSeen < a.signinTimes && (!a.signinAlternate || (a.flip = !a.flip));
    if (refuse) {
      a.signinSeen++;
      return { results: prompts.map(() => ({ ok: false, error: 'API call failed after all retries. Permission denied on the service.', kind: 'signin' })), timedOut: false, stopped: false };
    }
    const results = prompts.map(p => {
      const m = /\[fail:(\w+)\]/.exec(p);
      if (m) return { ok: false, error: `fake ${m[1]} error`, kind: m[1] };
      if (used >= a.limit) return { ok: false, error: 'Resource has been exhausted (e.g. check quota).', kind: 'limit' };
      used++;
      return { ok: true };
    });
    return { results, timedOut: false, stopped: false };
  }

  async image(idx) {
    const buf = makePng(this.size.w, this.size.h, seedOf(this.last[idx]));
    return { buf, width: this.size.w, height: this.size.h, converted: false };
  }

  async release() {}
  async refresh() { this.chunksSinceReload = 0; }
  async trySilentSignIn() { return false; }
  async screenshot() { return null; }
  async close() {}
}

module.exports = { FakeSession, fakeStore, makePng, crc32 };
