// ============================================================
//  CHROME — opens the user's own Google Chrome with a saved profile
//  (one folder per HeyGen account) so the tool can work inside it.
//
//  Two kinds of window, never both at once on one profile:
//   - LOGIN window  (openPlain): a completely normal Chrome, no debugging port,
//     nothing attached. Google refuses "Continue with Google" in a browser that
//     looks automated ("This browser or app may not be secure"), so the user
//     always logs in here.
//   - WORK window   (start): the same profile with --remote-debugging-port=0, so
//     the tool can drive HeyGen. The login is already saved in the profile.
//  The port is picked by Chrome itself and written to <profile>/DevToolsActivePort,
//  so two accounts never fight over a port.
// ============================================================
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Where profiles live. The main tool can move this with HG_DATA_DIR.
const dataDir = () => path.resolve(process.env.HG_DATA_DIR || path.join(ROOT, 'data'));

function profileDir(account = 'default') {
  if (!/^[\w-]{1,40}$/.test(account)) throw new Error('account name: letters, numbers, - and _ only (max 40)');
  return path.join(dataDir(), 'profiles', account);
}

// Finds Google Chrome on Mac / Windows / Linux (or HG_CHROME if set).
function findChrome() {
  if (process.env.HG_CHROME) return process.env.HG_CHROME;
  const list = process.platform === 'darwin'
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
       path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')]
    : process.platform === 'win32'
      ? [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
          .filter(Boolean).map(d => path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'))
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  const hit = list.find(f => fs.existsSync(f));
  if (!hit) throw new Error('Google Chrome not found. Install Chrome, or set HG_CHROME to the full path of chrome.');
  return hit;
}

// Port of a Chrome that is already running on this profile, else null.
async function runningPort(dir) {
  const f = path.join(dir, 'DevToolsActivePort');
  if (!fs.existsSync(f)) return null;
  const port = Number(fs.readFileSync(f, 'utf8').split('\n')[0]);
  if (!port) return null;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
    return r.ok ? port : null;
  } catch { return null; }
}

// Process ids of the Chrome (main process) that uses this profile, with or without a port.
function profilePids(dir) {
  const needle = `--user-data-dir=${dir}`;
  let lines = [];
  try {
    if (process.platform === 'win32') {
      const ps = "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | ForEach-Object { [string]$_.ProcessId + ' ' + $_.CommandLine }";
      lines = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 15000, windowsHide: true }).split(/\r?\n/);
    } else {
      lines = execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', timeout: 5000 }).split('\n');
    }
  } catch { return []; }
  const pids = [];
  for (const raw of lines) {
    const m = raw.trim().match(/^(\d+)\s+(.*)$/);
    if (!m) continue;
    const cmd = m[2].replace(/"/g, '');
    const at = cmd.indexOf(needle);
    if (at < 0 || / --type=/.test(cmd)) continue;                 // skip helper processes
    const next = cmd.charAt(at + needle.length);
    if (next && !/\s/.test(next)) continue;                       // ".../default2" is another profile
    pids.push(Number(m[1]));
  }
  return pids;
}

function terminate(pid) {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid)], { stdio: 'ignore', windowsHide: true });
    else process.kill(pid, 'SIGTERM');                            // Chrome saves its cookies and quits
  } catch {}
}

// Closes whatever Chrome uses this profile (work or login window). → true if something was open.
async function closeDir(dir) {
  let any = false;
  const port = await runningPort(dir);
  if (port) { any = true; await cdp(port, 'Browser.close').catch(() => {}); }
  for (let i = 0; i < 48; i++) {                                  // up to 12 s
    const pids = profilePids(dir);
    if (!pids.length) return any;
    any = true;
    if ((i === 0 && !port) || i === 12) pids.forEach(terminate);  // a login window has no port: ask it to quit
    await sleep(250);
  }
  return any;
}
const closeProfile = (account = 'default') => closeDir(profileDir(account));

// LOGIN window: a plain Chrome on this profile (no port, nothing attached).
function openPlain(account = 'default', url = 'https://app.heygen.com/home') {
  const dir = profileDir(account);
  fs.mkdirSync(dir, { recursive: true });
  const args = [`--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--window-size=1200,860', url];
  spawn(findChrome(), args, { detached: true, stdio: 'ignore' }).unref();
}

// WORK window: starts Chrome with the debugging port (or re-uses the open one).  → { port, dir, fresh }
async function start(account = 'default', url = 'https://app.heygen.com/home') {
  const dir = profileDir(account);
  fs.mkdirSync(dir, { recursive: true });
  let port = await runningPort(dir);
  if (port) return { port, dir, fresh: false };
  if (profilePids(dir).length) await closeDir(dir);              // a login window is still open: close it first

  fs.rmSync(path.join(dir, 'DevToolsActivePort'), { force: true });
  const args = [`--user-data-dir=${dir}`, '--remote-debugging-port=0',
                '--no-first-run', '--no-default-browser-check', '--window-size=1400,900', url];
  spawn(findChrome(), args, { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 60 && !port; i++) { await sleep(500); port = await runningPort(dir); }
  if (!port) throw new Error('Chrome did not start. Is this profile already open in another Chrome window?');
  return { port, dir, fresh: true };
}

// Open tabs (address + title) — read WITHOUT touching the pages.  null = Chrome is closed.
async function tabs(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) });
    return (await r.json()).filter(t => t.type === 'page').map(t => ({ url: t.url, title: t.title }));
  } catch { return null; }
}

// Opens a new tab at url (used when the window was already open).
async function newTab(port, url) {
  await fetch(`http://127.0.0.1:${port}/json/new?${encodeURI(url)}`, { method: 'PUT', signal: AbortSignal.timeout(3000) }).catch(() => {});
}

// One browser-level DevTools command (no page is attached or changed).
async function cdp(port, method, params = {}) {
  const v = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) })).json();
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(v.webSocketDebuggerUrl);
    const t = setTimeout(() => { try { ws.close(); } catch {} reject(new Error(`${method}: no answer`)); }, 8000);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }));
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id !== 1) return;
      clearTimeout(t); try { ws.close(); } catch {}
      m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result);
    };
    ws.onerror = () => { clearTimeout(t); reject(new Error(`${method}: connection failed`)); };
  });
}

// Cookies of a site from the RUNNING Chrome (kept in memory, never printed).
async function liveCookies(port, site) {
  const { cookies } = await cdp(port, 'Storage.getCookies');
  return cookies.filter(c => c.domain.replace(/^\./, '').endsWith(site));
}

// Closes this account's Chrome properly (cookies are saved first). Kept for older callers.
const quit = closeProfile;

module.exports = { dataDir, profileDir, findChrome, runningPort, profilePids, openPlain, closeProfile, start, tabs, newTab, cdp, liveCookies, quit };
