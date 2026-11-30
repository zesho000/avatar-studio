'use strict';
// Chrome for the Envato accounts (one profile per account: data/profiles/envato-<name>), like the images part:
//   LOGIN window: a plain Chrome (no debugging port, nothing attached); the user logs in by hand, then closes it.
//   WORK  window: the same profile in Chrome's own headless mode (no window at all), driven over DevTools.
// Launch logic adapted from src/images/browser.js (kept here so the stock part does not depend on another folder).
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const chrome = require('../../chrome.js');                 // shared: profile folders, finding Chrome, the port file

const sleep = ms => new Promise(r => setTimeout(r, ms));
const KEEP_AWAKE = [
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling',
];

const profileName = name => `envato-${name}`;
const profileDir = name => chrome.profileDir(profileName(name));

// A crashed Chrome can leave a "profile in use" lock; remove it only when its process is gone.
function clearStaleLock(dir) {
  let target;
  try { target = fs.readlinkSync(path.join(dir, 'SingletonLock')); } catch { return false; }
  const pid = Number(String(target).split('-').pop());
  if (!pid) return false;
  try { process.kill(pid, 0); return false; } catch (e) { if (e.code === 'EPERM') return false; }
  for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) fs.rmSync(path.join(dir, f), { force: true });
  return true;
}

// Headless Chrome on this account's profile (or the one already running). → { port, fresh }
async function launch(name, { headless = true } = {}) {
  const dir = profileDir(name);
  fs.mkdirSync(dir, { recursive: true });
  let port = await chrome.runningPort(dir);
  if (port) return { port, fresh: false };
  if (chrome.profilePids(dir).length) {
    throw Object.assign(new Error(`the Envato login window of "${name}" is still open: close it first`), { sourceOff: true, accountOff: 'its login window is open' });
  }
  for (let attempt = 0; attempt < 2 && !port; attempt++) {
    fs.rmSync(path.join(dir, 'DevToolsActivePort'), { force: true });
    const args = [`--user-data-dir=${dir}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
      '--window-size=1400,900', ...(headless ? ['--headless=new'] : []), ...KEEP_AWAKE, 'about:blank'];
    const child = spawn(chrome.findChrome(), args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    for (let i = 0; i < 60 && !port; i++) { await sleep(500); port = await chrome.runningPort(dir); }
    if (!port && attempt === 0 && !clearStaleLock(dir)) break;
  }
  if (!port) throw Object.assign(new Error(`Chrome did not start for the Envato account "${name}"`), { sourceOff: true, accountOff: 'Chrome did not start' });
  return { port, fresh: true };
}

// The plain login window (the user types their Envato e-mail and password there, not the tool).
function openLogin(name, url) {
  const dir = profileDir(name);
  fs.mkdirSync(dir, { recursive: true });
  const child = spawn(chrome.findChrome(), [`--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check',
    '--window-size=1150,860', url], { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}

const windowOpen = name => chrome.profilePids(profileDir(name)).length > 0;
const close = name => chrome.closeProfile(profileName(name));

module.exports = { launch, openLogin, windowOpen, close, profileDir, profileName, sleep };
