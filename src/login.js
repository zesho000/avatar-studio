// ============================================================
//  STEP 1a — LOGIN
//  The user logs into THEIR OWN HeyGen account in a Chrome window.
//  The tool never sees or types a password, and the login window is a
//  completely normal Chrome (no debugging port, nothing attached), because
//  Google blocks "Continue with Google" in browsers that look automated.
//  The tool only watches the profile's cookie file (names only) until the
//  HeyGen login shows up there, then closes the window. The login stays in
//  the profile, and the work window (chrome.start) uses it later.
//
//    status(account) → quick check (no window opens)
//    login(account)  → opens the login window and waits until the user is logged in
//    close windows   → chrome.closeProfile(account)
// ============================================================
const fs = require('fs');
const path = require('path');
const chrome = require('./chrome.js');
const { heygenSaved } = require('./cookies.js');

const HOME_URL = 'https://app.heygen.com/home';
const LOGIN_PATH = /\/(login|signin|sign-in|signup|sign-up|register|auth|oauth|sso)(\/|$)/i;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// A HeyGen app page that is not a login/sign-up page.
function inApp(u) {
  try { const x = new URL(u); return x.hostname === 'app.heygen.com' && !LOGIN_PATH.test(x.pathname); }
  catch { return false; }
}

// Logged in = HeyGen's own flag "heygen_is_login=true" (logins since Nov 2026 set this plus
// heygen_session; older logins also had heygen_token). Tokens are never read or printed.
async function liveLoggedIn(port) {
  const c = await chrome.liveCookies(port, 'heygen.com').catch(() => []);
  const flag = c.find(x => x.name === 'heygen_is_login');
  if (flag) return flag.value === 'true';
  return c.some(x => x.name === 'heygen_token');
}
// Offline (window closed): cookie values on disk are encrypted, so judge by names only.
// ajs_user_id is HeyGen's analytics id, set only for a signed-in user.
const savedLoggedIn = names => names.includes('heygen_token') || (names.includes('heygen_is_login') && names.includes('heygen_session') && names.includes('ajs_user_id'));

async function status(account = 'default') {
  const dir = chrome.profileDir(account);
  const out = { account, profile: dir, setUp: fs.existsSync(dir), loggedIn: false, windowOpen: false };
  if (!out.setUp) return out;
  const port = await chrome.runningPort(dir);
  const pids = chrome.profilePids(dir);
  out.windowOpen = !!port || pids.length > 0;
  out.loginWindowOpen = !port && pids.length > 0;
  if (port) out.loggedIn = await liveLoggedIn(port);                 // work window open → ask Chrome directly
  else {
    const s = heygenSaved(dir);
    out.loggedIn = savedLoggedIn(s.names) && s.isLoginFlag !== 'false';
  }
  return out;
}

// Opens the login window and waits (default 10 min) for the user to finish.
//   keepOpen: leave the login window open afterwards (default: close it).
async function login(account = 'default', { timeoutMin = 10, keepOpen = false, log = () => {} } = {}) {
  const dir = chrome.profileDir(account);
  const before = await status(account);
  if (before.loggedIn) { log('Already logged in to HeyGen.'); return { ok: true, account, profile: dir, already: true, message: 'Already logged in.' }; }

  if (await chrome.runningPort(dir)) { log('Closing the work window first…'); await chrome.closeProfile(account); }
  const wasOpen = chrome.profilePids(dir).length > 0;
  chrome.openPlain(account, HOME_URL);                                // an open login window just gets the page again
  log(wasOpen ? 'The login window was already open. Opened HeyGen in it again.' : 'Login window opened (a normal Chrome window).');
  log('Log into your HeyGen account in that window (Google, email or Apple, your choice).');
  log('Waiting for you to log in… (it shows up here up to half a minute after you are in)');

  const until = Date.now() + timeoutMin * 60000;
  let found = false;
  await sleep(4000);
  while (Date.now() < until) {
    if (!chrome.profilePids(dir).length) return { ok: false, account, reason: 'window_closed', message: 'Chrome was closed before the login finished.' };
    const s = heygenSaved(dir);                                       // Chrome writes cookies to disk every few seconds
    if (savedLoggedIn(s.names) && s.isLoginFlag !== 'false') { found = true; break; }
    await sleep(3000);
  }
  if (!found) return { ok: false, account, reason: 'timeout', message: `No login after ${timeoutMin} minutes.` };

  log('Logged in to HeyGen.');
  if (!keepOpen) { await sleep(2000); await chrome.closeProfile(account); log('Login saved. Window closed.'); }
  return { ok: true, account, profile: dir, message: 'Logged in. The login is saved for next time.' };
}

// Signs out: closes this account's Chrome and moves its profile (which holds the login) to data/profiles/_signed-out/,
// so the login is gone but nothing is deleted. Afterwards "Add account" logs in fresh (the same or another HeyGen account).
async function logout(account = 'default') {
  const dir = chrome.profileDir(account);
  if (!fs.existsSync(dir)) return { ok: true, account, already: true, message: 'Already signed out.' };
  await chrome.closeProfile(account);
  if (chrome.profilePids(dir).length) return { ok: false, account, reason: 'busy', message: 'HeyGen is still open in Chrome. Close that window, then try again.' };
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const to = path.join(path.dirname(dir), '_signed-out', `${account}-${stamp}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try { fs.renameSync(dir, to); }
  catch (e) { return { ok: false, account, reason: 'busy', message: 'The tool is using the HeyGen login right now. Try again in a minute.' }; }
  return { ok: true, account, message: 'Signed out of HeyGen on this computer.' };
}

module.exports = { status, login, logout, inApp };
