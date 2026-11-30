'use strict';
// ============================================================
//  The FREE look step: the user's own logged-in Gemini web app (gemini.google.com) looks at the tool's own frames
//  of the video (uploaded), or watches 1-3 YouTube videos, and describes their style as JSON. No key, no paid call: it uses a little of that Google
//  account's normal daily Gemini use.
//
//  Uses the accounts of src/images (data/profiles/gemini-<name>/, read only: that part is not changed):
//    - picks a ready account: logged in at its last check, not busy (its images lock is free), not at its
//      daily limit, and no Chrome open on it (a login window, an images run)
//    - holds that account's lock while it works, so an images run never drives it at the same time
//    - Chrome runs headless (--headless=new): nothing shows on the screen
//  One new chat, ONE prompt with the links, wait until the answer is finished, read it, close Chrome.
//  Errors carry a code: not_logged_in, no_account, gemini_refused, timeout, ui_changed, stopped.
// ============================================================
const ACCOUNTS = require('../images/accounts.js');
const BROWSER = require('../images/browser.js');
const { Connection, Page, sleep } = require('../images/cdp.js');
const { parseJson } = require('./look.js');

const APP = 'https://gemini.google.com/app';
const isSignIn = u => /^https:\/\/accounts\.google\.com\//.test(u || '');
const isGemini = u => /^https:\/\/gemini\.google\.com\//.test(u || '') && !/\/signin/.test(u || '');

class GeminiWebError extends Error {
  constructor(code, message) { super(message); this.code = code; if (code === 'stopped') this.stopped = true; }
}
const fail = (code, message) => new GeminiWebError(code, message);

// ---------- the prompt ----------
function promptFor(urls) {
  return [
    `Watch ${urls.length > 1 ? 'these YouTube videos (all from the same channel)' : 'this YouTube video'}:`,
    ...urls,
    '',
    'Study the visual style so a video tool can copy it with AI pictures, stock clips and an AI presenter.',
    'Answer with ONLY one JSON object (no other text, no channel or brand names in look, pictureStyle or stockStyle):',
    '{"watched": true if you could watch the video(s) yourself, else false,',
    ' "look": "one line on the visual style, e.g. cinematic photo-real, warm golden light, slow drone shots",',
    ' "pictureStyle": "style words for AI picture prompts (medium, lighting, colour, lens, mood)",',
    ' "stockStyle": ["3 to 6 short words for stock clip searches, e.g. drone, close up, warm light"],',
    ' "captions": {"on": true or false (burned-in captions shown?), "position": "top" | "middle" | "bottom", "style": "word" (1-3 words at a time) | "line" (whole sentences), "uppercase": true or false},',
    ' "presenter": true or false (a talking host visible on screen?),',
    ' "layout": "full" (host fills the frame, or no host) | "corner" (host in a small corner box) | "side" (host on one half) | "circle" (host in a round bubble),',
    ' "mix": {"avatar": % of screen time with the host, "images": % with still pictures or illustrations, "stock": % with filmed footage} (whole numbers adding up to 100),',
    ' "shotSeconds": average seconds between cuts as a number, or null if you cannot tell}',
  ].join('\n');
}

// The frames prompt: the tool's own frames of the video (taken evenly over the whole video) are uploaded with it,
// and the measured numbers are given, so Gemini describes what it really sees instead of guessing.
function promptForFrames(n, free = {}) {
  const b = free.breakdown || {};
  const facts = [
    free.shotSeconds ? `about ${free.shotSeconds} s per shot` : '',
    Number.isFinite(b.presenter_full_pct) ? `a presenter on screen ${Math.round((b.presenter_full_pct || 0) + (b.presenter_side_pct || 0))}% of the time` : '',
    Number.isFinite(b.broll_pct) ? `still pictures ${b.stills_pct_of_broll}% and moving footage ${b.moving_pct_of_broll}% of the B-roll` : '',
    free.wordsPerMinute ? `${free.wordsPerMinute} spoken words per minute` : '',
  ].filter(Boolean).join(', ');
  return [
    `The ${n} attached pictures are frames taken evenly across a YouTube video, in order.`,
    facts ? `Measured from the video already: ${facts}.` : '',
    'Look closely at every frame: the kind of pictures (photo, illustration, 3D, footage), the colours, the light, any',
    'burned-in captions (where, how many words at a time, capital letters, colours), any presenter and where they sit.',
    'Study the visual style so a video tool can copy it with AI pictures, stock clips and an AI presenter.',
    'Answer with ONLY one JSON object (no other text, no channel or brand names in look, pictureStyle or stockStyle):',
    '{"look": "one line on the visual style, e.g. cinematic photo-real, warm golden light, slow drone shots",',
    ' "pictureStyle": "style words for AI picture prompts (medium, lighting, colour, lens, mood)",',
    ' "stockStyle": ["3 to 6 short words for stock clip searches, e.g. drone, close up, warm light"],',
    ' "captions": {"on": true or false (burned-in captions shown?), "position": "top" | "middle" | "bottom", "style": "word" (1-3 words at a time) | "line" (whole sentences), "uppercase": true or false},',
    ' "presenter": true or false (a talking host visible on screen?),',
    ' "layout": "full" (host fills the frame, or no host) | "corner" (host in a small corner box) | "side" (host on one half) | "circle" (host in a round bubble),',
    ' "mix": {"avatar": % of screen time with the host, "images": % with still pictures or illustrations, "stock": % with filmed footage} (whole numbers adding up to 100)}',
  ].filter(Boolean).join('\n');
}

// ---------- the account ----------
const RANK = { ready: 0, unknown: 1 };

// Accounts that may be used now, best first (ready before never-checked; fewest images made today first).
// → { list: [names], why: 'acc1: limit_today, acc3: logged_out' }
function candidates(want, { accounts = ACCOUNTS, browser = BROWSER } = {}) {
  const names = accounts.accountNames();
  if (want && !names.includes(want)) throw fail('no_account', `there is no Gemini account "${want}" (data/profiles/gemini-${want})`);
  const why = [], ok = [];
  for (const n of want ? [want] : names) {
    const s = accounts.summary(n, accounts.readMeta(n), { busy: accounts.isBusy(n) });
    const open = !!browser.profileChromePid(accounts.profileName(n));
    let status = s.status;
    if (status === 'ready' && open) status = 'chrome_open';
    if (status in RANK) ok.push({ n, rank: RANK[status], used: s.imagesToday || 0 });
    else why.push(`${n}: ${status}`);
  }
  ok.sort((a, b) => a.rank - b.rank || a.used - b.used);
  return { list: ok.map(x => x.n), why: why.join(', ') };
}

// ---------- code that runs inside the Gemini page (sent as text) ----------
const IN_PAGE = {
  state: () => {
    const vis = e => !!(e && (e.offsetWidth || e.offsetHeight || e.getClientRects().length));
    const editor = document.querySelector('rich-textarea .ql-editor[contenteditable="true"], .ql-editor[contenteditable="true"]');
    const links = [...document.querySelectorAll('a[href]')];
    const signedIn = links.some(a => /accounts\.google\.com\/SignOutOptions/i.test(a.href));
    const signInLink = links.some(a => vis(a) && /accounts\.google\.com\/(ServiceLogin|v3\/signin|signin)|gemini\.google\.com\/signin/i.test(a.href));
    const answers = document.querySelectorAll('model-response');
    const last = answers.length ? answers[answers.length - 1] : null;
    const body = last && (last.querySelector('message-content') || last);
    const busy = [...document.querySelectorAll('button')].some(b => vis(b) && /^stop/i.test(b.getAttribute('aria-label') || ''));
    // Gemini sometimes shows two answers side by side ("Choice A" / "Choice B"): read Choice A
    const ca = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.textContent.trim() === 'Choice A' && vis(e));
    let alt = '';
    for (let p = ca && ca.parentElement, i = 0; p && i < 8; p = p.parentElement, i++) {
      const t = p.innerText || '';
      if (t.includes('{') && t.includes('}')) { alt = t.replace(/^\s*Choice A\s*/, '').trim(); break; }
    }
    return {
      choice: !!ca, alt,
      editor: !!editor, editorText: editor ? editor.innerText : '', signedIn, signedOut: !signedIn && signInLink, blocked: /google\.[a-z.]+\/sorry\//.test(location.href),
      answers: answers.length, last: body ? body.innerText.trim() : '', busy,
    };
  },
  focus: () => {
    const e = document.querySelector('rich-textarea .ql-editor[contenteditable="true"], .ql-editor[contenteditable="true"]');
    if (!e) return false;
    e.focus();
    return true;
  },
  send: () => {
    const btns = [...document.querySelectorAll('button')];
    const b = btns.find(x => /^send/i.test(x.getAttribute('aria-label') || '')) || document.querySelector('button.send-button');
    if (!b || b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
    b.click();
    return true;
  },
};

const REFUSAL = /can(?:no|')t (?:watch|access|view|open|play)|unable to (?:watch|access|view)|don'?t have (?:access|the ability)|not able to (?:watch|access)|I can only/i;

// Sends ONE prompt on an open Gemini page and returns { answer, raw }.
// page = { evaluate(fn, arg), send(method, params) } (a cdp Page, or a fake in the tests).
async function askOnPage(page, prompt, { timeoutMs = 300000, readyMs = 45000, pollMs = 1500, signal, log = () => {}, video = true, files = null } = {}) {
  const stopCheck = () => { if (signal && signal.aborted) throw fail('stopped', 'stopped'); };
  const state = () => page.evaluate(IN_PAGE.state);

  let s;
  const readyBy = Date.now() + readyMs;
  for (;;) {
    stopCheck();
    s = await state();
    if (s.blocked) throw fail('blocked', 'Google shows "unusual traffic" for this network; Gemini web is paused, try again in an hour or more');
    if (s.signedOut) throw fail('not_logged_in', 'Gemini shows "Sign in" for this account');
    if (s.editor) break;
    if (Date.now() > readyBy) throw fail(s.signedIn ? 'ui_changed' : 'timeout', s.signedIn
      ? 'the Gemini prompt box was not found (did the Gemini page change?)' : 'the Gemini page did not load');
    await sleep(pollMs);
  }
  const before = s.answers;
  if (files && files.length) await uploadFiles(page, files, log);

  if (!(await page.evaluate(IN_PAGE.focus))) throw fail('ui_changed', 'could not focus the Gemini prompt box');
  await page.send('Input.insertText', { text: prompt });
  const typed = await state();
  const lastLine = prompt.trim().split('\n').pop().slice(-20);
  if (!String(typed.editorText || '').includes(lastLine)) throw fail('ui_changed', 'the prompt did not land in the Gemini prompt box');
  if (!(await page.evaluate(IN_PAGE.send))) throw fail('ui_changed', 'the Gemini send button was not found');
  log('Gemini web: prompt sent, waiting for the answer');

  const until = Date.now() + timeoutMs;
  let prev = null, same = 0, raw = '';
  for (;;) {
    await sleep(pollMs);
    stopCheck();
    s = await state();
    if (s.blocked) throw fail('blocked', 'Google shows "unusual traffic" for this network; Gemini web is paused, try again in an hour or more');
    if (s.signedOut) throw fail('not_logged_in', 'Gemini asked this account to sign in');
    raw = s.choice && s.alt ? s.alt : s.last;
    if ((s.answers > before || s.choice) && raw && !s.busy) {
      same = raw === prev ? same + 1 : 0;
      if (same >= 2) break;                    // stop button gone and the text unchanged over 3 reads
    } else same = 0;
    prev = raw;
    if (Date.now() > until) throw fail('timeout', `Gemini did not finish its answer in ${Math.round(timeoutMs / 1000)} s`);
  }

  if (raw.indexOf('{') < 0) throw fail('gemini_refused', `Gemini gave no JSON: "${raw.replace(/\s+/g, ' ').slice(0, 200)}"`);
  let answer;
  try { answer = parseJson(raw); } catch { throw fail('gemini_refused', `Gemini's answer was not valid JSON: "${raw.replace(/\s+/g, ' ').slice(0, 200)}"`); }
  if (!answer || typeof answer !== 'object') throw fail('gemini_refused', 'Gemini gave an empty answer');
  if (video && (answer.watched === false || REFUSAL.test(raw.slice(0, raw.indexOf('{'))) && !answer.look)) {
    throw fail('gemini_refused', 'Gemini says it could not watch the video(s)');
  }
  return { answer, raw };
}

// Attach local pictures to the prompt: "Upload & tools" → "Upload files" (a real mouse click, a script click opens
// nothing), then the files go straight into Gemini's picture file input. Nothing is accepted on the user's behalf.
async function uploadFiles(page, files, log = () => {}) {
  const opened = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find(x => /^upload/i.test(x.getAttribute('aria-label') || ''));
    if (b) b.click();
    return !!b;
  });
  if (!opened) throw fail('ui_changed', 'the Gemini "Upload & tools" button was not found');
  await sleep(1200);
  const box = await page.evaluate(() => {
    const b = [...document.querySelectorAll('[role=menuitem], button, .mat-mdc-menu-item')]
      .find(x => /^upload files/i.test((x.getAttribute('aria-label') || x.innerText || '').trim()));
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  if (!box) throw fail('ui_changed', 'the Gemini "Upload files" menu item was not found');
  for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(800);
  const ev = await page.send('Runtime.evaluate', { expression: "[...document.querySelectorAll('input[type=file]')].find(i => /image/.test(i.accept || ''))" });
  if (!ev || !ev.result || !ev.result.objectId) throw fail('ui_changed', 'the Gemini picture upload box was not found');
  await page.send('DOM.setFileInputFiles', { files, objectId: ev.result.objectId });
  log(`Gemini web: ${files.length} frame(s) uploaded`);
  // shortcut: a fixed wait for the uploads to finish; watch the previews if Gemini starts sending before they land
  await sleep(3000 + 1000 * files.length);
}

// One account: headless Chrome, a new chat, the prompt, the answer. Chrome is closed after.
async function runOn(name, prompt, o, { accounts, browser }) {
  if (!accounts.lockAccount(name)) throw fail('no_account', `account ${name} is busy`);
  const profile = accounts.profileName(name);
  let l = null, id = null, conn = null;
  try {
    l = await browser.launch(profile, 'about:blank', { headless: true })
      .catch(async e => {
        // only accounts with no Chrome open are picked, so a Chrome left on this profile now is the one just started
        await browser.quit(profile).catch(() => {});
        throw fail('no_account', `Chrome did not start for ${name}: ${e.message}`);
      });
    id = await browser.newPage(l.port, APP);
    const u = await browser.waitForUrl(l.port, id, x => isGemini(x) || isSignIn(x), 30000);
    if (!u) throw fail('timeout', 'the Gemini page did not open');
    if (isSignIn(u)) throw fail('not_logged_in', `Gemini asks ${name} to sign in`);
    conn = await Connection.connect(l.port);
    const page = await Page.attach(conn, id);
    return await askOnPage(page, prompt, o);
  } finally {
    try { if (conn) conn.close(); } catch { /* closed */ }
    if (l && l.fresh) await browser.quit(profile).catch(() => {});
    else if (l && id) await browser.closePage(l.port, id);
    accounts.unlockAccount(name);
  }
}

// analyzeWithGemini(videoUrls, { log, signal, account, timeoutMs }) →
//   { answer, raw, account, seconds }   answer = the JSON object Gemini gave (clean it with look.normalize)
// Throws GeminiWebError with .code: no_account | not_logged_in | gemini_refused | timeout | ui_changed | stopped.
// An account that turns out to be logged out is skipped and the next ready one is tried.
async function analyzeWithGemini(videoUrls, { log, signal, account, timeoutMs, deps = {} } = {}) {
  const say = typeof log === 'function' ? log : () => {};
  const urls = [...new Set((Array.isArray(videoUrls) ? videoUrls : [videoUrls]).map(x => String(x || '').trim()).filter(Boolean))];
  if (!urls.length || urls.length > 3) throw fail('gemini_refused', 'give 1 to 3 YouTube video links');
  for (const u of urls) if (!/^https:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(u)) throw fail('gemini_refused', `not a YouTube link: ${u}`);
  const d = { accounts: deps.accounts || ACCOUNTS, browser: deps.browser || BROWSER };
  const { list, why } = candidates(account, d);
  if (!list.length) throw fail('no_account', `no ready Gemini account${why ? ` (${why})` : ''}; log one in on the images screen`);

  const prompt = promptFor(urls);
  let last;
  for (const name of list) {
    if (signal && signal.aborted) throw fail('stopped', 'stopped');
    const t0 = Date.now();
    say(`Gemini web: account ${name} watches ${urls.length} video(s) (headless, free)`);
    try {
      const r = await runOn(name, prompt, { timeoutMs, signal, log: say }, d);
      return { ...r, account: name, seconds: Math.round((Date.now() - t0) / 100) / 10 };
    } catch (e) {
      if (signal && signal.aborted) throw fail('stopped', 'stopped');
      last = e instanceof GeminiWebError ? e : fail('timeout', e.message);
      if (last.code !== 'not_logged_in' && last.code !== 'no_account') throw last;
      say(`Gemini web: ${name} skipped (${last.message})`);
    }
  }
  throw last;
}

// askJsonWithGemini(prompt, { log, signal, account, timeoutMs }) → { answer, raw, account, seconds }
// Any JSON task (picture prompts, stock keywords) on the first ready account, headless, free.
// shortcut: one Chrome start per call (~20-40 s each), fine for the few batched calls of a plan; keep one page open if it gets slow.
async function askJsonWithGemini(prompt, { log, signal, account, timeoutMs, files, deps = {} } = {}) {
  const say = typeof log === 'function' ? log : () => {};
  const d = { accounts: deps.accounts || ACCOUNTS, browser: deps.browser || BROWSER };
  const { list, why } = candidates(account, d);
  if (!list.length) throw fail('no_account', `no ready Gemini account${why ? ` (${why})` : ''}; log one in on the Accounts page`);
  let last;
  for (const name of list) {
    if (signal && signal.aborted) throw fail('stopped', 'stopped');
    const t0 = Date.now();
    say(`Gemini web: account ${name} ${files && files.length ? `looks at ${files.length} frames` : 'writes'} (headless, free)`);
    try {
      const r = await runOn(name, prompt, { timeoutMs, signal, log: say, video: false, files }, d);
      return { ...r, account: name, seconds: Math.round((Date.now() - t0) / 100) / 10 };
    } catch (e) {
      if (signal && signal.aborted) throw fail('stopped', 'stopped');
      last = e instanceof GeminiWebError ? e : fail('timeout', e.message);
      if (last.code !== 'not_logged_in' && last.code !== 'no_account') throw last;
      say(`Gemini web: ${name} skipped (${last.message})`);
    }
  }
  throw last;
}

module.exports = { analyzeWithGemini, askJsonWithGemini, askOnPage, candidates, promptFor, promptForFrames, GeminiWebError, IN_PAGE, APP };
