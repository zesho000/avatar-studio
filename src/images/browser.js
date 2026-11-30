// ============================================================
//  BROWSER: starts the user's own Google Chrome for one Gemini account.
//
//  Two kinds of window:
//    launch()     for checks and image runs: like ../chrome.js (which this file
//                 uses and does not change): real Chrome, one profile folder per
//                 account, --remote-debugging-port=0. hidden → minimized, so it
//                 does not cover the screen; flags keep it at full speed.
//    openPlain()  for logging in: a completely normal Chrome window with no
//                 debugging port and nothing automated. Google may refuse a
//                 sign-in in a browser that looks automated, so the login page
//                 never runs in a tool-controlled window. Whether the login worked
//                 is read from the profile's cookie file (cookie NAMES and times
//                 only, never values).
// ============================================================
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const chrome = require('../chrome.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Google's "unusual traffic" page (google.com/sorry/...): it blocks this NETWORK, not one account. Never try to get past it.
const isBlockedUrl = u => /google\.[a-z.]+\/sorry\//i.test(u || '');
const BLOCKED_MSG = 'Google shows its "unusual traffic" page on this network, so Gemini is paused for every account here. Try again in an hour or more (another account does not help).';

// Keep timers and rendering at full speed while the window is minimized or covered.
// (Chrome reads only the last --disable-features flag, so all features go in one.)
const KEEP_AWAKE = [
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling',
];

// Minimizes every window of this Chrome (used for hidden runs, so nothing covers the screen).
async function minimize(port) {
  const { Connection } = require('./cdp.js');
  let conn;
  try {
    conn = await Connection.connect(port);
    const { targetInfos } = await conn.send('Target.getTargets');
    const done = new Set();
    for (const t of targetInfos.filter(x => x.type === 'page')) {
      const w = await conn.send('Browser.getWindowForTarget', { targetId: t.targetId }).catch(() => null);
      if (!w || done.has(w.windowId)) continue;
      done.add(w.windowId);
      await conn.send('Browser.setWindowBounds', { windowId: w.windowId, bounds: { windowState: 'minimized' } }).catch(() => {});
    }
  } catch {} finally { if (conn) conn.close(); }
}

// A Chrome that crashed can leave a "profile in use" lock behind (Mac/Linux: a symlink
// named SingletonLock that points to "host-pid"). Remove it only if that pid is gone.
function clearStaleLock(dir) {
  const lock = path.join(dir, 'SingletonLock');
  let target;
  try { target = fs.readlinkSync(lock); } catch { return false; }
  const pid = Number(String(target).split('-').pop());
  if (!pid) return false;
  try { process.kill(pid, 0); return false; } catch (e) { if (e.code === 'EPERM') return false; }
  for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) fs.rmSync(path.join(dir, f), { force: true });
  return true;
}

// Starts Chrome for this profile (or re-uses the one that is already open).
//   headless → no window at all (Chrome's own --headless=new mode; the same profile and login)
//   hidden   → a normal window, minimized right away
//   → { port, dir, fresh, headless }   fresh = we started it (so we also close it)
async function launch(profile, url, { hidden = true, headless = false } = {}) {
  const dir = chrome.profileDir(profile);
  fs.mkdirSync(dir, { recursive: true });
  let port = await chrome.runningPort(dir);
  if (port) return { port, dir, fresh: false };
  if (profileChromePid(profile)) throw new Error('This account\'s Chrome window is open (the login window?). Close it (Cmd+Q / Alt+F4) and try again.');

  for (let attempt = 0; attempt < 2 && !port; attempt++) {
    fs.rmSync(path.join(dir, 'DevToolsActivePort'), { force: true });
    const args = [`--user-data-dir=${dir}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
      '--window-size=1400,900', ...(headless ? ['--headless=new'] : hidden ? ['--window-position=-2600,0'] : []), ...KEEP_AWAKE, url];
    spawn(chrome.findChrome(), args, { detached: true, stdio: 'ignore' }).unref();
    for (let i = 0; i < 60 && !port; i++) { await sleep(500); port = await chrome.runningPort(dir); }
    if (!port && attempt === 0 && !clearStaleLock(dir)) break;
  }
  if (!port) throw new Error('Chrome did not start for this account. Is the same account already open in another Chrome window? Close it and try again.');
  if (hidden && !headless) await minimize(port);
  return { port, dir, fresh: true, headless: !!headless };
}

// ---------- the plain login window ----------

// A normal Chrome window for this profile: no debugging port, no automation flags.
function openPlain(profile, url) {
  const dir = chrome.profileDir(profile);
  fs.mkdirSync(dir, { recursive: true });
  const child = spawn(chrome.findChrome(), [`--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--window-size=1150,860', url],
    { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
  return child;
}

const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// Pid of the Chrome that has this profile open (Mac/Linux: from its SingletonLock), else null.
function profileChromePid(profile) {
  try {
    const pid = Number(String(fs.readlinkSync(path.join(chrome.profileDir(profile), 'SingletonLock'))).split('-').pop());
    return pid && pidAlive(pid) ? pid : null;
  } catch { return null; }
}

// Closes a plain Chrome politely (it saves its cookies first), like quitting it by hand.
async function stopPlain(pid) {
  if (!pid || !pidAlive(pid)) return true;
  if (process.platform === 'win32') spawn('taskkill', ['/PID', String(pid), '/T'], { stdio: 'ignore' }).on('error', () => {});
  else { try { process.kill(pid, 'SIGTERM'); } catch {} }
  for (let i = 0; i < 30; i++) { await sleep(500); if (!pidAlive(pid)) return true; }
  return false;
}

// Newest time (ms) a Google sign-in cookie was written to this profile's cookie file, or 0.
// Reads a copy of the file (Chrome keeps the real one locked): cookie names and times only.
function googleLoginWrittenAt(profile) {
  const dir = chrome.profileDir(profile);
  const db = ['Default/Network/Cookies', 'Default/Cookies'].map(f => path.join(dir, f)).filter(f => fs.existsSync(f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  if (!db) return 0;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-login-'));
  try {
    for (const sfx of ['', '-wal', '-journal']) if (fs.existsSync(db + sfx)) fs.copyFileSync(db + sfx, path.join(tmp, 'Cookies' + sfx));
    const { DatabaseSync } = require('node:sqlite');
    const d = new DatabaseSync(path.join(tmp, 'Cookies'), { readOnly: true });
    // Chrome time = microseconds since 1601-01-01 (too big for a JS number, so divide in SQL first)
    const where = "from cookies where host_key = '.google.com' and name in ('SID','__Secure-1PSID','__Secure-3PSID')";
    let rows;
    try { rows = d.prepare(`select creation_utc / 1000 as c, last_update_utc / 1000 as u ${where}`).all(); }
    catch { rows = d.prepare(`select creation_utc / 1000 as c, 0 as u ${where}`).all(); }
    d.close();
    const ms = t => (Number(t) > 0 ? Number(t) - 11644473600000 : 0);
    return rows.reduce((best, r) => Math.max(best, ms(r.c), ms(r.u)), 0);
  } catch { return 0; }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// Open tabs with their ids, read WITHOUT touching the pages.  null = Chrome is closed.
async function pages(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) });
    return (await r.json()).filter(t => t.type === 'page').map(t => ({ id: t.id, url: t.url, title: t.title }));
  } catch { return null; }
}

// Opens a new tab and returns its id (no page is attached).
async function newPage(port, url) {
  const r = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURI(url)}`, { method: 'PUT', signal: AbortSignal.timeout(5000) });
  const t = await r.json();
  return t.id;
}

async function closePage(port, id) {
  await fetch(`http://127.0.0.1:${port}/json/close/${id}`, { signal: AbortSignal.timeout(3000) }).catch(() => {});
}

// Waits until the tab's address passes test(url); returns the url, or null on timeout / closed tab.
async function waitForUrl(port, id, test, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const list = await pages(port);
    if (!list) return null;
    const t = list.find(x => x.id === id);
    if (!t) return null;
    if (test(t.url)) return t.url;
    await sleep(700);
  }
  return null;
}

async function quit(profile) { return chrome.quit(profile); }

module.exports = {
  launch, minimize, pages, newPage, closePage, waitForUrl, quit, clearStaleLock,
  openPlain, profileChromePid, stopPlain, googleLoginWrittenAt, sleep, isBlockedUrl, BLOCKED_MSG,
};
