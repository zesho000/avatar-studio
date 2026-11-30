'use strict';
// Envato Elements accounts for the stock part (the user's own subscription).
//
// RISK (the owner chose it on 15 Nov 2026): Envato's User Terms forbid scripts, bots and automated downloads; Envato can
// suspend the account and its licenses. Limits used here: each account is one person's own, one download at a time,
// a pause between downloads, a daily cap, the license registered for a project on every download, and a human check
// (Cloudflare/captcha) stops the work instead of being bypassed.
//
//   addAccount(name)       → opens a plain Chrome window on the Envato sign-in page; the user logs in and closes it
//   waitForLogin(name)     → resolves when that window is closed, then checks the login (headless)
//   status(name)           → { name, loggedIn, usedToday, disabled } (a headless check, nothing on screen)
//   listAccounts({ cap })  → every account with its state and dailyCap (cap: the job's envatoDailyCap; no network)
//   setDisabled(name, on)  → stop / start using an account (its profile and login are kept)
//   removeAccount(name)    → leaves the list: closes its Chrome and MOVES its profile (the login) to
//                            data/profiles/_removed/ (never deleted, hard rule 3; refused while it downloads)
//   withAccount(name, fn, { shared }) → fn(conn, page) in a tab of this account's headless Chrome; downloads one at a
//                            time per account, a search (shared) beside them in its own tab
//   closeSessions()        → quits the account Chromes this program started (the end of a job)
const browser = require('./browser.js');
const accounts = require('./accounts.js');
const site = require('./site.js');
const { Connection } = require('./cdp.js');
const fs = require('fs');
const path = require('path');

const baseOf = env => (env && env.ENVATO_BASE_URL) || process.env.ENVATO_BASE_URL || site.BASE;
const chains = new Map();          // name → promise: one download (or check) at a time per account inside this process

// One headless Chrome per account while this program uses it (owner, 29 Nov 2026: speed; each search used to start
// and quit its own Chrome, 4-9 s, one after another). Every call gets its own tab; the Chrome closes LINGER_MS after the
// last call (the next search reuses it) or at closeSessions(). The account's lock is held while it runs.
const LINGER_MS = 20000;
const sessions = new Map();        // name → { ready: Promise<{ port, fresh }>, users, timer }
const closing = new Map();         // name → the quit of its last Chrome (a new one waits for it)

async function openSession(name, waitMs) {
  let s = sessions.get(name);
  if (!s && closing.has(name)) { await closing.get(name); s = sessions.get(name); }
  if (!s) {
    s = { users: 0, timer: null };
    s.ready = (async () => {
      const t0 = Date.now();
      while (!accounts.lock(name)) {                                // another program uses this account
        if (Date.now() - t0 > waitMs) throw Object.assign(new Error(`the Envato account "${name}" is busy in another program`), { sourceOff: true, busyElsewhere: true });
        await browser.sleep(2000);
      }
      try { return await browser.launch(name, { headless: true }); }
      catch (e) { accounts.unlock(name); throw e; }
    })();
    sessions.set(name, s);
  }
  clearTimeout(s.timer);
  s.users++;
  try { return await s.ready; }
  catch (e) {
    s.users--;
    if (sessions.get(name) === s) sessions.delete(name);
    throw e;
  }
}

function endSession(name, s) {
  if (sessions.get(name) === s) sessions.delete(name);
  clearTimeout(s.timer);
  const p = (async () => {
    const started = await s.ready.catch(() => null);
    if (started && started.fresh) await browser.close(name).catch(() => {});
    if (started) accounts.unlock(name);
  })().finally(() => { if (closing.get(name) === p) closing.delete(name); });
  closing.set(name, p);
  return p;
}

function leaveSession(name) {
  const s = sessions.get(name);
  if (!s || --s.users > 0) return;
  s.timer = setTimeout(() => { if (s.users === 0) endSession(name, s); }, LINGER_MS);
}

// force (Stop, 30 Nov 2026): also the Chromes still in use, so no Chrome is left running
const closeSessions = ({ force = false } = {}) =>
  Promise.all([...sessions].filter(([, s]) => force || s.users === 0).map(([n, s]) => endSession(n, s)));

async function withAccount(name, fn, { env, waitMs = 10 * 60000, shared = false, signal } = {}) {
  const { current, whenStopped } = require('../stop.js');
  signal = signal || current();                                     // the job's Stop: leave the line at once
  if (signal && signal.aborted) throw require('../stop.js').stopErr();
  let release = () => {};
  if (!shared) {                                                    // downloads and checks: one at a time per account
    const prev = chains.get(name) || Promise.resolve();
    let done;
    const mine = new Promise(r => { done = r; });
    const tail = prev.then(() => mine);
    chains.set(name, tail);
    release = () => { done(); if (chains.get(name) === tail) chains.delete(name); };
    try { await (signal ? Promise.race([prev, whenStopped(signal)]) : prev); } catch (e) { release(); throw e; }
  }
  try {
    const started = await openSession(name, waitMs);
    let conn, page;
    try {
      conn = await Connection.connect(started.port);
      page = await site.openPage(conn);
      return await fn(conn, page, baseOf(env));
    } finally {
      if (page) await page.close().catch(() => {});
      if (conn) conn.close();
      leaveSession(name);
    }
  } finally {
    release();
  }
}

// Kept copies of removed accounts with this name, newest first (data/profiles/_removed/envato-<name>-<time>).
function keptCopies(name) {
  const dir = path.join(path.dirname(browser.profileDir(name)), '_removed');
  const prefix = `${path.basename(browser.profileDir(name))}-`;
  try { return fs.readdirSync(dir).filter(f => f.startsWith(prefix)).sort().reverse().map(f => path.join(dir, f)); }
  catch { return []; }
}

// → { name, window: 'open', kept: [paths], note }. A kept copy of a removed account with the same name stays where it is.
function addAccount(name, { env } = {}) {
  accounts.checkName(name);
  const s = sessions.get(name);
  if (s && s.users === 0) endSession(name, s);                      // a resting work Chrome on this profile: quit it first
  accounts.update(name, m => { m.name = name; m.addedAt = m.addedAt || new Date().toISOString(); m.disabled = false; });
  browser.openLogin(name, `${baseOf(env)}/sign-in`);
  const kept = keptCopies(name);
  const note = kept.length ? `An earlier "${name}" login was removed and is kept (not used) at ${kept[0]}` : '';
  return { name, window: 'open', kept, note };
}

// "I have logged in": quit the login Chrome properly (on a Mac, closing the window leaves Chrome running, so the
// screen's button or the CLI's Enter calls this), then check the login. → { loggedIn, ... }
async function finishLogin(name, { env } = {}) {
  await browser.close(name).catch(() => {});
  return status(name, { env });
}

async function waitForLogin(name, { env, timeoutMs = 20 * 60000 } = {}) {
  const t0 = Date.now();
  await browser.sleep(3000);
  while (browser.windowOpen(name) && Date.now() - t0 < timeoutMs) await browser.sleep(1500);
  return status(name, { env });
}

async function status(name, { env } = {}) {
  accounts.checkName(name);
  let loggedIn = false, note = '';
  try {
    loggedIn = await withAccount(name, (conn, page, base) => site.signedIn(page, base), { env, waitMs: 60000 });
  } catch (e) { note = e.message; }
  // a check that failed (no internet, busy profile, human check) keeps the last known state: it is not a logout
  const m = accounts.update(name, x => { if (!note) x.loggedIn = loggedIn; x.checkedAt = new Date().toISOString(); if (note) x.lastError = note; });
  return { name, loggedIn: note ? m.loggedIn === true : loggedIn, usedToday: accounts.usedToday(m), disabled: !!m.disabled, note };
}

const listAccounts = ({ cap } = {}) => accounts.list().map(a => ({
  name: a.name, loggedIn: a.loggedIn, checkedAt: a.checkedAt || null, usedToday: accounts.usedToday(a),
  dailyCap: Number(cap) > 0 ? Math.round(Number(cap)) : accounts.DAILY_CAP,
  limitedToday: accounts.limitedToday(a), disabled: !!a.disabled, lastDownloadAt: a.lastDownloadAt || null, lastError: a.lastError || null,
}));

const setDisabled = (name, on = true) => accounts.update(accounts.checkName(name), m => { m.disabled = !!on; });

// Remove = leave the list, never delete the login (hard rule 3, docs/CONTRACT.md): the profile folder moves to
// data/profiles/_removed/envato-<name>-<time>/, the way HeyGen's sign-out moves a profile to _signed-out/.
async function removeAccount(name) {
  accounts.checkName(name);
  // busy here (a job of this program) or in another program: the lock alone lets this same process in
  const s = sessions.get(name);
  if (chains.has(name) || (s && s.users > 0) || !accounts.lock(name)) throw new Error(`"${name}" is downloading a clip right now; try again in a minute`);
  if (s) await endSession(name, s);                                 // its resting work Chrome
  accounts.lock(name);
  const dir = browser.profileDir(name);
  const to = path.join(path.dirname(dir), '_removed', `${path.basename(dir)}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  try {
    await browser.close(name).catch(() => {});
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(dir, to);
  } catch (e) {
    accounts.unlock(name);
    throw new Error(`"${name}" could not be removed right now (${e.code || e.message}); try again in a minute`);
  }
  fs.rmSync(path.join(to, accounts.LOCK), { force: true });       // the lock moved with the folder
  return { name, removed: true, keptAt: to };
}

module.exports = { addAccount, keptCopies, finishLogin, waitForLogin, status, listAccounts, setDisabled, removeAccount, withAccount,
  closeSessions, baseOf };
