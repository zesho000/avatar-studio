'use strict';
// ============================================================
//  AVATAR CLIPS (uses HeyGen credits, only after the user's yes)
//
//    estimate(jobDir)                              → { paid, credits, seconds, amount, note }
//    makeAvatarClips(jobDir, { allowPaid, log, signal, onProgress })
//      → { ok: true, credits?, clips } | { ok: false, reason, message, estimate? }
//
//  How (one HeyGen video per job, in the user's own logged-in account, headless):
//    1. the avatar parts of plan/timeline.json are cut out of voice/voiceover.mp3 and joined into one audio
//       (avatar/heygen_in.mp3, offsets in avatar/heygen_map.json)
//    2. app.heygen.com → Apps → Single scene (avatar-shots, presenter): pick the avatar (input.avatar.name) and its
//       first look, the mode (input.avatar.mode: pro | turbo | lipsync = HeyGen's Pro / Turbo / Lip sync),
//       upload the audio, Landscape or Portrait from input.avatar.resolution, 1080p, Generate
//    3. wait until HeyGen has made it, download it (avatar/heygen_out.mp4), cut it back into avatar/avatar_<i>.mp4
//  The real credits used are read from HeyGen's own balance before and after.
//  Never generates twice for the same audio: avatar/heygen_state.json remembers a sent job, and a re-run only
//  waits for that one and downloads it.
// ============================================================
const fs = require('fs');
const path = require('path');
const { spawn, execFile, execFileSync } = require('child_process');
const chrome = require('../chrome.js');
const { Connection, Page, sleep } = require('../images/cdp.js');

const APP = 'https://app.heygen.com/apps/avatar-shots?mode=presenter';
const API = 'https://api2.heygen.com';
const MODES = { pro: 'Pro', turbo: 'Turbo', lipsync: 'Lip sync' };
// shortcut: HeyGen shows no price before Generate; this is the screen's "about 1 credit per 10 s", kept on the safe
// (higher) side. The owner's real runs (29 Nov 2026) used 5 credits for 75.7 s, about 1 per 15 s; the note says so.
const CREDITS_PER_10S = { pro: 1, turbo: 1, lipsync: 1 };

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const writeJson = (f, d) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(d, null, 2) + '\n'); };
const slotsOf = dir => (readJson(path.join(dir, 'plan', 'timeline.json')) || readJson(path.join(dir, 'timeline.json')) || []).filter(s => s.kind === 'avatar');
const clipFile = (dir, i) => path.join(dir, 'avatar', `avatar_${i}.mp4`);
const fail = (reason, message, extra) => ({ ok: false, reason, message, ...extra });
// A clip counts as made only when it plays: a video stream and its slot's length (within 0.2 s). A file alone is not enough.
function clipOk(dir, s) {
  const f = clipFile(dir, s.i);
  if (!fs.existsSync(f)) return false;
  try {
    const j = JSON.parse(execFileSync(process.env.FFPROBE || 'ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', f], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] }));
    return (j.streams || []).some(x => x.codec_type === 'video') && Math.abs(Number(j.format && j.format.duration) - Number(s.dur)) <= 0.2;
  } catch { return false; }
}

function settings(dir) {
  const input = readJson(path.join(dir, 'input.json')) || {};
  const a = input.avatar || {};
  const mode = MODES[a.mode] ? a.mode : 'lipsync';
  const [w, h] = String(a.resolution || '1920x1080').split('x').map(Number);
  let account = a.account;
  if (!account) { try { account = JSON.parse(fs.readFileSync(path.join(chrome.dataDir(), 'heygen-active.json'), 'utf8')).account; } catch {} }
  return { name: String(a.name || '').trim(), mode, portrait: h > w, account: account || 'default' };
}

function estimate(dir) {
  const hasPlan = fs.existsSync(path.join(dir, 'plan', 'timeline.json')) || fs.existsSync(path.join(dir, 'timeline.json'));
  if (!hasPlan) return { ok: false, note: 'counted after the plan' };
  const slots = slotsOf(dir).filter(s => !clipOk(dir, s));
  const seconds = Math.round(slots.reduce((t, s) => t + Number(s.dur || 0), 0) * 10) / 10;
  if (!seconds) return { paid: false, credits: 0, seconds: 0, amount: 'free', note: 'no avatar parts left to make' };
  const { mode } = settings(dir);
  const credits = Math.max(1, Math.ceil((seconds / 10) * CREDITS_PER_10S[mode]));
  const amount = `about ${credits} HeyGen credit${credits === 1 ? '' : 's'}`;
  return { paid: true, credits, seconds, amount, note: `${seconds} s of avatar in HeyGen ${MODES[mode]} mode: ${amount} from your own plan (counted on the safe side; real runs used about 1 credit per 15 s)` };
}

// ---------- ffmpeg ----------
function ff(args, signal) {
  return new Promise((resolve, reject) => {
    const p = execFile(process.env.FFMPEG || 'ffmpeg', ['-y', '-loglevel', 'error', ...args], { maxBuffer: 1 << 24 }, (e, _o, err) => (e ? reject(new Error(String(err || e.message).slice(-400))) : resolve()));
    if (signal) signal.addEventListener('abort', () => p.kill('SIGTERM'), { once: true });
  });
}

// The avatar parts of the voiceover, joined: → [{ i, from, dur }] (from = where the part starts in heygen_in.mp3)
async function joinAudio(dir, slots, signal) {
  const voice = path.join(dir, 'voice', 'voiceover.mp3');
  if (!fs.existsSync(voice)) throw new Error('voice/voiceover.mp3 is missing: make the voice first');
  const map = []; let at = 0;
  const parts = slots.map((s, k) => { map.push({ i: s.i, from: Math.round(at * 1000) / 1000, dur: s.dur }); at += Number(s.dur); return `[0:a]atrim=${s.start}:${s.end},asetpts=PTS-STARTPTS[a${k}]`; });
  const out = path.join(dir, 'avatar', 'heygen_in.mp3');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await ff(['-i', voice, '-filter_complex', `${parts.join(';')};${slots.map((_, k) => `[a${k}]`).join('')}concat=n=${slots.length}:v=0:a=1[o]`, '-map', '[o]', '-c:a', 'libmp3lame', '-b:a', '160k', out], signal);
  return { file: out, map };
}

// HeyGen puts a portrait look into a landscape frame with plain side bars (white or black): find them, so they are cut off.
function barsCrop(src) {
  const probe = vf => new Promise(res => execFile(process.env.FFMPEG || 'ffmpeg', ['-hide_banner', '-i', src, '-t', '3', '-vf', vf, '-f', 'null', '-'],
    { maxBuffer: 1 << 24 }, (_e, _o, err) => { const m = String(err).match(/crop=(\d+):(\d+):(\d+):(\d+)/g); res(m ? m.pop().slice(5).split(':').map(Number) : null); }));
  return Promise.all([probe('negate,cropdetect=24:2:0'), probe('cropdetect=24:2:0')]).then(cs => {
    const best = cs.filter(Boolean).sort((a, b) => a[0] * a[1] - b[0] * b[1])[0];
    return best ? `crop=${best.join(':')}` : null;
  });
}

// Each clip is cut to a .part file and renamed only when ffmpeg has finished, then checked; a bad one is cut once more.
async function cutClips(dir, src, map, signal) {
  const crop = await barsCrop(src);
  const cut = async m => {
    const f = clipFile(dir, m.i);
    fs.rmSync(f, { force: true });
    await ff(['-ss', String(m.from), '-i', src, '-t', String(m.dur), ...(crop ? ['-vf', crop] : []), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-f', 'mp4', f + '.part'], signal);
    fs.renameSync(f + '.part', f);
  };
  for (const m of map) {
    await cut(m);
    if (!clipOk(dir, m)) await cut(m);
    if (!clipOk(dir, m)) {
      fs.rmSync(clipFile(dir, m.i), { force: true });
      throw Object.assign(new Error(`avatar clip ${m.i} (${m.dur} s from ${m.from} s of HeyGen's video) is broken or too short after two cuts`), { reason: 'heygen_failed' });
    }
  }
}

// HeyGen never started the video sent for this job: forget it and ask for a new yes, but only when the credits show
// nothing was paid (credits now >= before). Otherwise the same audio could be paid twice.
function notStarted(state, creditsNow, est) {
  if (Number.isFinite(state.creditsBefore) && Number.isFinite(creditsNow) && creditsNow >= state.creditsBefore)
    return { clear: true, result: fail('needs_ok', est.note, { estimate: { ...est, note: `HeyGen never started the avatar video sent at ${new Date(state.sentAt).toLocaleTimeString()} and your credits did not go down, so nothing was paid. Send it again: ${est.note}` } }) };
  return { clear: false, result: fail('heygen_failed', `HeyGen shows no avatar video for this job (sent at ${new Date(state.sentAt).toLocaleString()}), but the credits could not be checked or went down (${state.creditsBefore} before, ${creditsNow} now). Look at HeyGen's Projects page before sending it again; the tool will not send it a second time by itself.`) };
}

// ---------- the headless HeyGen page ----------
async function openPage(account) {
  const dir = chrome.profileDir(account);
  if (!fs.existsSync(dir)) throw Object.assign(new Error(`no saved HeyGen login for "${account}"`), { reason: 'needs_login' });
  let port = await chrome.runningPort(dir), fresh = false;
  if (!port) {
    if (chrome.profilePids(dir).length) throw Object.assign(new Error('the HeyGen login window is open: close it first'), { reason: 'needs_login' });
    fs.rmSync(path.join(dir, 'DevToolsActivePort'), { force: true });
    spawn(chrome.findChrome(), [`--user-data-dir=${dir}`, '--remote-debugging-port=0', '--headless=new', '--no-first-run',
      '--no-default-browser-check', '--window-size=1440,900', 'about:blank'], { detached: true, stdio: 'ignore' }).unref();
    for (let i = 0; i < 60 && !port; i++) { await sleep(500); port = await chrome.runningPort(dir); }
    if (!port) throw Object.assign(new Error('Chrome did not start for HeyGen'), { reason: 'chrome_failed' });
    fresh = true;
  }
  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const conn = await Connection.connect(port);
  const page = await Page.attach(conn, t.id);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }).catch(() => {});
  await page.send('Page.navigate', { url: 'https://app.heygen.com/home' }); await sleep(6000);   // API reads need a heygen.com page
  const close = async () => {
    try { conn.close(); } catch {}
    if (fresh) await chrome.closeProfile(account).catch(() => {});
    else await fetch(`http://127.0.0.1:${port}/json/close/${t.id}`).catch(() => {});
  };
  return { page, close };
}

// GET a HeyGen API from inside the page (the browser adds the login cookies; the tool never reads them).
const apiGet = (page, p) => page.evaluate(async u => { const r = await fetch(u, { credentials: 'include' }); return r.json(); }, API + p);

async function creditsLeft(page) {
  const j = await apiGet(page, '/v1/payment/subscription').catch(() => null);
  const c = j && j.data && j.data.subscription && j.data.subscription.cycle_credits;
  return c && Number.isFinite(c.remain) ? c.remain : null;
}

// Clicks the visible element whose text (or aria-label) is exactly `text` (else starts with it), with a real mouse click.
async function click(page, text, { within = null, last = false } = {}) {
  const box = await page.evaluate(([txt, sel, useLast]) => {
    const vis = e => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < innerHeight && getComputedStyle(e).visibility !== 'hidden'; };
    const scope = sel ? document.querySelector(sel) || document : document;
    const els = [...scope.querySelectorAll('button,a,[role=button],[role=menuitem],[role=option],div,span,p,li')].filter(vis);
    const own = e => (e.getAttribute('aria-label') || '').trim() === txt || (e.innerText || '').trim() === txt;
    let hits = els.filter(own);
    if (!hits.length) hits = els.filter(e => (e.innerText || '').trim().startsWith(txt) && (e.innerText || '').length < txt.length + 60);
    const act = hits.filter(e => e.matches('button,a,[role=button],[role=menuitem],[role=option]'));
    if (act.length) hits = act;                     // the clickable element itself, not a text span inside it
    const hit = useLast ? hits[hits.length - 1] : hits[0];
    if (!hit) return null;
    hit.scrollIntoView({ block: 'nearest' });       // a card lower in a scrolling list (e.g. the avatar picker) is clipped, so a click there would miss
    const r = hit.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, [text, within, last]);
  if (!box) return false;
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
  return true;
}
const bodyText = page => page.evaluate(() => document.body.innerText);
async function waitText(page, rx, ms, signal) {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (signal && signal.aborted) return false; if (rx.test(await bodyText(page).catch(() => ''))) return true; await sleep(700); }
  return false;
}
const changed = what => Object.assign(new Error(`HeyGen's page has changed (${what})`), { reason: 'heygen_changed' });

async function setUp(page, s, audio, log, signal) {
  await page.send('Page.navigate', { url: APP });
  if (!(await waitText(page, /What should your avatar say/i, 45000, signal))) {
    const u = await page.evaluate(() => location.href).catch(() => '');
    if (/login|signin|sign-in|auth/i.test(u)) throw Object.assign(new Error('HeyGen is not logged in'), { reason: 'needs_login' });
    throw changed('the Single scene page did not open');
  }
  await sleep(2500);
  // 1. the avatar: Switch look → My Avatars → the avatar → its first look
  if (!(await click(page, 'Switch look'))) throw changed('"Switch look" not found');
  await waitText(page, /Choose look|My Avatars/i, 15000, signal);
  await click(page, 'My Avatars', { within: '[role=dialog]' }); await sleep(2500);
  // inside the picker only: the voice button outside it can carry the same name
  const looks = await page.evaluate(n => { const b = [...(document.querySelector('[role=dialog]') || document).querySelectorAll('button')].find(x => (x.innerText || '').trim().split('\n')[0].trim() === n);
    const m = b && /(\d+)\s*looks?/i.exec(b.innerText); return m ? +m[1] : null; }, s.name);
  if (!(await click(page, s.name, { within: '[role=dialog]' }))) throw Object.assign(new Error(`the avatar "${s.name}" is not in this HeyGen account`), { reason: 'heygen_changed' });
  await sleep(3000);
  const who = `avatar "${s.name}"${looks ? `, ${looks} look${looks === 1 ? '' : 's'}` : ''}`;
  // the first look card after "Create new look": hover it, then its "Choose look" button
  const look = await page.evaluate(() => {
    const btn = [...(document.querySelector('[role=dialog]') || document).querySelectorAll('button')].find(b => (b.innerText || '').trim() === 'Choose look');
    if (!btn) return null; const r = (btn.closest('div') || btn).getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  if (!look) throw changed(`no look to choose for ${who}`);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: look.x, y: look.y }); await sleep(600);
  if (!(await click(page, 'Choose look', { within: '[role=dialog]' }))) throw changed(`"Choose look" not found for ${who}`);
  await sleep(3000);
  if (await page.evaluate(() => !!document.querySelector('[role=dialog]'))) throw changed(`the avatar picker did not close after "Choose look" for ${who}`);
  log(`HeyGen: avatar "${s.name}" chosen`);
  // 2. the mode (HeyGen's model menu): the button shows the current one
  const current = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].map(x => (x.innerText || '').trim()); return b.find(t => ['Pro', 'Turbo', 'Lip sync'].includes(t)) || null; });
  if (!current) throw changed('the Pro / Turbo / Lip sync menu was not found');
  if (current !== MODES[s.mode]) {
    await click(page, current); await sleep(1500);
    if (!(await click(page, MODES[s.mode], { last: true }))) throw changed(`"${MODES[s.mode]}" not in the menu`);
    await sleep(1500);
  }
  log(`HeyGen: mode ${MODES[s.mode]}`);
  // 3. the audio (HeyGen's upload sometimes stalls: one more try)
  let attached = false;
  for (let k = 0; k < 2 && !attached; k++) {
    if (k) { log('HeyGen: audio upload stalled, trying again'); await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape' }); await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape' }); await sleep(2000); }
    if (!(await click(page, 'upload/record'))) throw changed('"upload/record" not found');
    await sleep(2500);
    await click(page, 'Upload Audio'); await sleep(1500);
    const ev = await page.send('Runtime.evaluate', { expression: "[...document.querySelectorAll('input[type=file]')].filter(i => /audio/.test(i.accept || '')).pop()" });
    if (!ev || !ev.result || !ev.result.objectId) continue;
    await page.send('DOM.setFileInputFiles', { files: [audio], objectId: ev.result.objectId });
    if (!(await waitText(page, /Add audio/, 90000, signal))) continue;
    await sleep(1000);
    await click(page, 'Add audio', { last: true });
    attached = await waitText(page, new RegExp(path.basename(audio).replace(/\W/g, '.')), 20000, signal);
  }
  if (!attached) throw changed('the uploaded audio was not confirmed');
  log('HeyGen: audio attached');
  // 4. shape and size
  const want = s.portrait ? 'Portrait' : 'Landscape';
  const ori = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /^Orientation:/.test(x.getAttribute('aria-label') || '')); return b ? b.getAttribute('aria-label') : null; });
  const oriNow = () => page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /^Orientation:/.test(x.getAttribute('aria-label') || '')); return b ? b.getAttribute('aria-label') : null; });
  for (let k = 0; k < 2 && ori && !(await oriNow()).endsWith(want); k++) { await click(page, await oriNow()); await sleep(1500); await click(page, want, { last: true }); await sleep(1500); }
  if (ori && !(await oriNow()).endsWith(want)) throw changed(`could not choose ${want}`);
  const res = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /^Resolution/.test(x.getAttribute('aria-label') || '')); return b ? b.getAttribute('aria-label') : null; });
  if (res && !/1080p/.test(res)) { await click(page, res); await sleep(1500); await click(page, '1080p', { last: true }); await sleep(1500); }
  log(`HeyGen: ${want}, 1080p`);
}

// How long to wait for HeyGen: 20 s per second of avatar footage, at least 60 min, at most 6 h (60 min when the
// footage is not known). HeyGen says about 10 min per 1 min of video; the owner's runs took 3 to 25 times the footage.
const waitLimitMs = footage => (footage > 0 ? Math.min(6 * 3600000, Math.max(60 * 60000, footage * 20000)) : 60 * 60000);
const mmss = sec => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
const span = ms => (ms >= 3600000 ? `${Math.floor(ms / 3600000)} h${ms % 3600000 ? ` ${Math.round((ms % 3600000) / 60000)} min` : ''}` : `${Math.round(ms / 60000)} min`);
const aliveNote = (ms, footage) => `HeyGen has been making it for ${span(ms)}${footage > 0 ? ` (${mmss(footage)} of avatar footage; HeyGen usually needs 3 to 10 times that)` : ''}`;

// After Generate: the newest project item made after `since`, until it has a video link. While waiting, onNote gets a
// "still working" line about every minute (for the screen) and log gets it every 5 minutes.
async function waitForVideo(page, since, log, signal, { footage = 0, onNote = () => {}, timeoutMs = waitLimitMs(footage), pollMs = 15000 } = {}) {
  const until = Date.now() + timeoutMs;
  let lastNote = '', noted = 0, logged = Date.now();
  while (Date.now() < until) {
    if (signal && signal.aborted) throw Object.assign(new Error('stopped'), { reason: 'stopped' });
    const j = await apiGet(page, '/v2/project/items?limit=30').catch(() => null);
    const items = (j && j.data && j.data.items) || [];
    // the newest video (not an uploaded audio) made after Generate was pressed
    const item = items.find(x => x.item_type !== 'audio' && x.file_type !== 'audio' && Number(x.created_ts) * 1000 >= since - 120000);
    if (item) {
      const status = String(item.status || '');
      if (status !== lastNote) { log(`HeyGen: video ${status || 'in progress'}`); lastNote = status; }
      if (/fail|error/i.test(status) || item.error_message) throw Object.assign(new Error(`HeyGen could not make the video (${item.error_message || status})`), { reason: 'heygen_failed' });
      const url = item.video_url || item.video_download_url;
      if (status === 'completed' && url) return { url, id: item.item_id || item.video_id };
      if (Date.now() - noted >= 60000) {
        const note = aliveNote(Date.now() - since, footage);
        noted = Date.now(); onNote(note);
        if (Date.now() - logged >= 5 * 60000) { logged = Date.now(); log(note); }
      }
    } else if (j && Date.now() - since > 10 * 60000) {
      // HeyGen lists a video the moment Generate is accepted, so none after 10 minutes means it never started
      throw Object.assign(new Error('HeyGen never started the avatar video'), { reason: 'not_started' });
    }
    await sleep(pollMs);
  }
  throw Object.assign(new Error(`HeyGen did not finish the video in ${span(timeoutMs)} (the wait for ${footage > 0 ? `${mmss(footage)} of avatar footage` : 'this video'})`), { reason: 'timeout' });
}

// HeyGen's own "Download → 1080p" (free): the video_url of the list is a 720p copy. → url or null
async function hdUrl(page, videoId, log, signal) {
  const until = Date.now() + 10 * 60000;
  while (Date.now() < until && !(signal && signal.aborted)) {
    const j = await page.evaluate(async b => (await fetch('https://api2.heygen.com/v1/pacific/collaboration/video.download',
      { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })).json(),
    { video_id: videoId, resolution: '1080p', with_captions: false }).catch(() => null);
    const d = j && j.data;
    if (d && d.download_url) return d.download_url;
    if (!d || /fail|error/i.test(String(d.status))) { log(`HeyGen: no 1080p copy (${(d && d.status) || (j && (j.msg || j.message)) || 'no answer'}), using 720p`); return null; }
    await sleep(5000);
  }
  return null;
}

async function makeAvatarClips(dir, { allowPaid = false, log = () => {}, signal, onProgress = () => {} } = {}) {
  dir = path.resolve(dir);                          // Chrome's file upload needs a full path
  const slots = slotsOf(dir);
  const todo = slots.filter(s => !clipOk(dir, s));
  if (!todo.length) return { ok: true, clips: slots.length, credits: 0 };
  const s = settings(dir);
  if (!s.name) return fail('heygen_changed', 'No avatar is chosen (input.json avatar.name).');
  const stateFile = path.join(dir, 'avatar', 'heygen_state.json');
  const out = path.join(dir, 'avatar', 'heygen_out.mp4');
  let state = readJson(stateFile);
  const est = estimate(dir);
  if (!state && !allowPaid) return fail('needs_ok', est.note, { estimate: est });
  fs.mkdirSync(path.join(dir, 'avatar'), { recursive: true });

  let hg = null;
  try {
    if (!state) {
      const { file, map } = await joinAudio(dir, todo, signal);
      hg = await openPage(s.account);
      const before = await creditsLeft(hg.page);
      await setUp(hg.page, s, file, log, signal);
      if (signal && signal.aborted) return fail('stopped', 'stopped');
      // remember BEFORE pressing Generate, so a crash after it never sends a second paid job
      state = { sentAt: Date.now(), map, mode: s.mode, avatar: s.name, creditsBefore: before };
      writeJson(stateFile, state);
      if (!(await click(hg.page, 'Generate', { last: true }))) { fs.rmSync(stateFile, { force: true }); throw changed('"Generate" not found'); }
      log(`HeyGen: Generate pressed (${est.note})`);
      onProgress({ done: 0, total: todo.length });
    }
    if (!fs.existsSync(out)) {
      if (!hg) hg = await openPage(s.account);
      if (!state.url) {
        const footage = (state.map || []).reduce((t, m) => t + Number(m.dur || 0), 0);
        const v = await waitForVideo(hg.page, state.sentAt, log, signal, { footage, onNote: message => onProgress({ done: 0, total: todo.length, message }) });
        state.url = v.url; state.videoId = v.id; writeJson(stateFile, state);
        const hd = v.id ? await hdUrl(hg.page, v.id, log, signal) : null;
        if (hd) { state.url = hd; state.hd = true; writeJson(stateFile, state); }
      }
      const r = await fetch(state.url);
      if (!r.ok) throw Object.assign(new Error(`download failed (${r.status})`), { reason: 'heygen_failed' });
      fs.writeFileSync(out + '.part', Buffer.from(await r.arrayBuffer()));
      fs.renameSync(out + '.part', out);
      const after = await creditsLeft(hg.page);
      if (Number.isFinite(state.creditsBefore) && Number.isFinite(after)) { state.credits = Math.round((state.creditsBefore - after) * 100) / 100; state.creditsAfter = after; writeJson(stateFile, state); }
      log(`HeyGen: video downloaded${Number.isFinite(state.credits) ? `, ${state.credits} credits used (${state.creditsAfter} left)` : ''}`);
    }
    await cutClips(dir, out, state.map, signal);
    const bad = slots.filter(x => !clipOk(dir, x)).map(x => x.i);
    if (bad.length) throw Object.assign(new Error(`avatar clip${bad.length === 1 ? '' : 's'} ${bad.join(', ')} not made: HeyGen's video for this job does not cover ${bad.length === 1 ? 'it' : 'them'}`), { reason: 'heygen_failed' });
    onProgress({ done: todo.length, total: todo.length });
    return { ok: true, clips: slots.length, credits: state.credits };
  } catch (e) {
    if (signal && signal.aborted) return fail('stopped', 'stopped');
    if (e.reason === 'not_started' && state) {
      const n = notStarted(state, hg ? await creditsLeft(hg.page).catch(() => null) : null, estimate(dir));
      if (n.clear) fs.rmSync(stateFile, { force: true });
      log(`HeyGen: ${n.result.reason === 'needs_ok' ? n.result.estimate.note : n.result.message}`);
      return n.result;
    }
    log(`HeyGen: ${e.message}`);
    return fail(e.reason || 'heygen_failed', e.message);
  } finally {
    if (hg) await hg.close();
  }
}

module.exports = { estimate, makeAvatarClips, settings, MODES, _joinAudio: joinAudio, _openPage: openPage, _setUp: setUp, _creditsLeft: creditsLeft, _cutClips: cutClips, _clipOk: clipOk, _notStarted: notStarted, _waitForVideo: waitForVideo, _waitLimitMs: waitLimitMs, _aliveNote: aliveNote, _apiGet: apiGet, _click: click, _waitText: waitText };
