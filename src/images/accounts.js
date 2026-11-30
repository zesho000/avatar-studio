// ============================================================
//  ACCOUNTS: the user's own Google accounts for Gemini images.
//
//  Each account = one Chrome profile folder: data/profiles/gemini-<name>/
//  Next to Chrome's files the tool keeps heygen-account.json (email, last
//  check, images made today, daily limit reached). No password, cookie or
//  token is ever read out, printed or saved by the tool.
//
//    addAccount(name)    opens a Chrome window; the user logs in by themself
//    checkAccount(name)  live check: is the Google login really still alive?
//    listAccounts()      every account with its state (live check by default)
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const chrome = require('../chrome.js');
const browser = require('./browser.js');
const { Connection, Page, sleep } = require('./cdp.js');

const PREFIX = 'gemini-';
const NAME_RE = /^[A-Za-z0-9_-]{1,33}$/;
const META = 'heygen-account.json';
const LOCK = 'heygen-images.lock';

const GEMINI_APP = 'https://gemini.google.com/app';
const LOGIN_URL = `https://accounts.google.com/ServiceLogin?continue=${encodeURIComponent(GEMINI_APP)}`;
const CHECK_URL = 'https://myaccount.google.com/';

const isGoogleSignIn = u => /^https:\/\/accounts\.google\.com\//.test(u || '');

function checkName(name) {
  if (!NAME_RE.test(String(name || ''))) throw new Error('Account name: 1 to 33 letters, numbers, - or _ (example: main, acc2).');
  return String(name);
}
const profileName = name => PREFIX + checkName(name);
const accountDir = name => chrome.profileDir(profileName(name));
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// ---------- the small state file next to the profile ----------
function readMeta(name) {
  let m = {};
  try { m = JSON.parse(fs.readFileSync(path.join(accountDir(name), META), 'utf8')) || {}; } catch {}
  return { name, email: null, addedAt: null, check: null, usage: null, lastError: null, ...m };
}
function writeMeta(name, meta) {
  const f = path.join(accountDir(name), META);
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2) + '\n');
  fs.renameSync(tmp, f);
}
function updateMeta(name, fn) { const m = readMeta(name); fn(m); writeMeta(name, m); return m; }

function usageToday(meta) {
  const u = meta.usage;
  return u && u.day === today() ? u : { day: today(), images: 0, limitAt: null, imagesAtLimit: null };
}

function recordImages(name, n) {
  return updateMeta(name, m => {
    const u = usageToday(m); u.images += n; u.lastOkAt = new Date().toISOString(); m.usage = u;
    m.check = { ...(m.check || {}), loggedIn: true, at: (m.check && m.check.at) || new Date().toISOString() };
    // Most images made in one day WITHOUT Gemini stopping the account: its limit is at least this.
    if (!u.limitAt && (!m.best || u.images > m.best.images)) m.best = { day: u.day, images: u.images };
  });
}
function recordLimit(name, note) {
  return updateMeta(name, m => {
    const u = usageToday(m);
    u.limitAt = new Date().toISOString(); u.imagesAtLimit = u.images; u.note = note || null; m.usage = u;
    // remember how many images the account made on the days it hit its limit (learned daily limit)
    const hist = (Array.isArray(m.limits) ? m.limits : []).filter(h => h.day !== u.day);
    m.limits = [...hist, { day: u.day, images: u.images }].slice(-10);
  });
}

// Google's own published Gemini app image limits per day (support.google.com/gemini/answer/16275805):
//   archived 1 Oct 2025: no plan "Up to 100 images / day"; Google AI Pro and Ultra "Up to 1,000 images / day".
//   15 Nov 2026 the page gives no numbers any more, only: no plan = standard, AI Plus 2x, AI Pro 4x, AI Ultra 5x-20x of Pro.
//   Plus was not in the 2025 table, so its estimate is 2 x 100. Used only until an account's own limit is learned.
const GOOGLE_DAILY_IMAGES = { free: 100, plus: 200, pro: 1000, ultra: 1000 };

// The tool's own cap: at most this many pictures per account per calendar day, counted across every job
// (owner, 15 Nov 2026: "1000 images limit set krdo" — a safe margin below the ~1,020 where Gemini began to
// refuse a Pro account). 0 = no cap. Override: the dailyCap option, or the HG_IMAGES_DAILY_CAP environment variable.
const DAILY_CAP_DEFAULT = 1000;
function resolveCap(v) {
  const pick = x => (x === '' || x == null || !Number.isFinite(Number(x)) || Number(x) < 0) ? null : Math.floor(Number(x));
  const fromOption = pick(v);
  if (fromOption != null) return fromOption;
  const fromEnv = pick(process.env.HG_IMAGES_DAILY_CAP);
  return fromEnv != null ? fromEnv : DAILY_CAP_DEFAULT;
}
const fmt = n => Number(n).toLocaleString('en-US');

// The tier label Gemini shows on the account button ("Pro", "Ultra", "Plus"); no label = no plan (free).
function planFromLabel(label) {
  const t = String(label || '').trim();
  if (!t) return 'free';
  if (/ultra/i.test(t)) return 'ultra';
  if (/plus/i.test(t)) return 'plus';
  if (/pro/i.test(t)) return 'pro';
  return 'free';
}

function recordPlan(name, label) {
  return updateMeta(name, m => { m.plan = { name: planFromLabel(label), label: label || null, at: new Date().toISOString() }; });
}

// Daily limit learned so far: the middle value of the last 5 days on which the limit was hit.
function learnedLimit(meta) {
  const v = (Array.isArray(meta.limits) ? meta.limits : []).slice(-5).map(h => h.images).filter(n => n > 0).sort((a, b) => a - b);
  return v.length ? v[Math.floor((v.length - 1) / 2)] : null;
}
function recordLoggedOut(name, why) {
  return updateMeta(name, m => { m.check = { at: new Date().toISOString(), loggedIn: false, why: why || null }; });
}
function recordError(name, msg) { return updateMeta(name, m => { m.lastError = { at: new Date().toISOString(), message: String(msg).slice(0, 300) }; }); }

// ---------- "in use" lock, so two runs never drive the same account ----------
function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

function lockOwner(name) {
  try { const l = JSON.parse(fs.readFileSync(path.join(accountDir(name), LOCK), 'utf8')); return l && pidAlive(l.pid) ? l.pid : null; } catch { return null; }
}
// Accounts held by THIS process. The lock file only tells processes apart, but the server runs pictures and the
// Gemini-web questions (plan, stock) in one process: they must not drive the same account's browser at once.
const heldHere = new Set();
const isBusy = name => { if (heldHere.has(name)) return true; const p = lockOwner(name); return !!p && p !== process.pid; };

function lockAccount(name) {
  if (heldHere.has(name)) return false;
  const f = path.join(accountDir(name), LOCK);
  for (let i = 0; i < 2; i++) {
    try { fs.writeFileSync(f, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: 'wx' }); heldHere.add(name); return true; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const owner = lockOwner(name);
      if (owner && owner !== process.pid) return false;
      if (owner === process.pid) { heldHere.add(name); return true; }   // left by this process without an unlock: take it back
      fs.rmSync(f, { force: true });          // stale lock from a crashed run
    }
  }
  return false;
}
function unlockAccount(name) {
  heldHere.delete(name);
  const f = path.join(accountDir(name), LOCK);
  try { const l = JSON.parse(fs.readFileSync(f, 'utf8')); if (l.pid === process.pid) fs.rmSync(f, { force: true }); } catch {}
}

// ---------- list ----------
function accountNames() {
  const root = path.join(chrome.dataDir(), 'profiles');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter(d => d.isDirectory() && d.name.startsWith(PREFIX))
    .map(d => d.name.slice(PREFIX.length))
    .filter(n => NAME_RE.test(n))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

function summary(name, meta, extra = {}) {
  const cap = resolveCap(extra.cap);
  const u = usageToday(meta);
  const loggedIn = meta.check ? meta.check.loggedIn : null;
  const limitToday = !!u.limitAt;                                  // Gemini stopped it today
  const capReached = cap > 0 && u.images >= cap;                   // the tool's own cap reached today
  const status = extra.busy ? 'busy' : loggedIn === false ? 'logged_out' : (limitToday || capReached) ? 'limit_today' : loggedIn ? 'ready' : 'unknown';
  const dailyLimit = learnedLimit(meta);
  const plan = meta.plan && meta.plan.name ? meta.plan.name : null;            // null = not read yet (estimate as free)
  const best = Math.max((meta.best && meta.best.images) || 0, limitToday ? 0 : u.images) || null;   // most made in a day without being stopped
  const google = GOOGLE_DAILY_IMAGES[plan || 'free'];
  // learned limit > "at least" (made that many without a stop) > Google's published number for the plan
  let dailyLimitEstimate, limitSource;
  if (dailyLimit != null && (best == null || best <= dailyLimit)) { dailyLimitEstimate = dailyLimit; limitSource = 'learned'; }
  else if (best != null && best >= Math.min(google, dailyLimit != null ? dailyLimit : google)) { dailyLimitEstimate = best; limitSource = 'at_least'; }
  else { dailyLimitEstimate = google; limitSource = 'google'; }
  // The effective daily limit is the lowest of: the tool's cap, the learned limit, the other estimates.
  if (cap > 0 && cap <= dailyLimitEstimate) { dailyLimitEstimate = cap; limitSource = 'cap'; }
  // null = it already made more than any known number today and Gemini has not stopped it: left is unknown (keep going)
  let leftTodayEstimate = (limitToday || capReached) ? 0 : Math.max(0, dailyLimitEstimate - u.images);
  if (!limitToday && !capReached && limitSource === 'at_least' && leftTodayEstimate === 0) leftTodayEstimate = null;
  const planName = plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : 'free';
  const limitNote = limitSource === 'cap' ? `${fmt(cap)} a day (tool limit)`
    : limitSource === 'learned' ? `${fmt(dailyLimitEstimate)} a day (learned: Gemini stopped it there)`
    : limitSource === 'at_least' ? `at least ${fmt(dailyLimitEstimate)} a day (made that many without a stop)`
    : `about ${fmt(dailyLimitEstimate)} a day (Google's published number for ${planName} accounts)`;
  return {
    name, profile: accountDir(name), email: meta.email || null,
    status, loggedIn, checkedAt: meta.check ? meta.check.at : null,
    imagesToday: u.images, limitReachedToday: limitToday || capReached, limitAt: u.limitAt || null,
    geminiStoppedToday: limitToday, capReachedToday: capReached, dailyCap: cap,
    dailyLimit, leftToday: limitToday ? 0 : dailyLimit != null ? Math.max(0, dailyLimit - u.images) : null,
    plan, planLabel: meta.plan ? meta.plan.label : null,
    dailyLimitEstimate, leftTodayEstimate, limitSource, limitNote, limitAtLeast: best,
    lastOkAt: u.lastOkAt || (meta.usage && meta.usage.lastOkAt) || null,
    busy: !!extra.busy, lastError: meta.lastError || null,
  };
}

// ---------- live check ----------
// Opens https://myaccount.google.com in the account's Chrome. Logged in = it stays there.
// Logged out = Google sends the tab elsewhere (its sign-in page, or the "About Google
// Account" page when there is no login at all); the tab is closed at once.
async function liveCheck(port) {
  const id = await browser.newPage(port, CHECK_URL);
  let result = { loggedIn: false, email: null, why: 'no answer from Google' };
  try {
    let stableIn = 0, stableOut = 0;
    const until = Date.now() + 30000;
    while (Date.now() < until) {
      const list = await browser.pages(port);
      if (!list) { result.why = 'window closed'; break; }
      const t = list.find(x => x.id === id);
      if (!t) { result.why = 'tab closed'; break; }
      if (browser.isBlockedUrl(t.url)) { result = { loggedIn: false, blocked: true, email: null, why: 'Google "unusual traffic" page on this network' }; break; }
      if (isGoogleSignIn(t.url)) { result = { loggedIn: false, email: null, why: 'Google asks to sign in' }; break; }
      const onMyAccount = /^https:\/\/myaccount\.google\.com\//.test(t.url);
      const loaded = !!t.title && !/myaccount\.google\.com/i.test(t.title);   // while loading, Chrome shows the address as the title
      if (onMyAccount && loaded) { stableOut = 0; if (++stableIn >= 3) { result = { loggedIn: true, email: null, why: null }; break; } }
      else if (!onMyAccount && /^https?:\/\//.test(t.url)) { stableIn = 0; if (++stableOut >= 2) { result = { loggedIn: false, email: null, why: 'not logged in to Google' }; break; } }
      await sleep(700);
    }
    if (result.loggedIn) result.email = await readEmail(port, id).catch(() => null);
  } finally { await browser.closePage(port, id); }
  return result;
}

// The plan label Gemini shows on the account button: "Pro", "Ultra", "Plus", or '' (no label = no plan).
// null = could not tell (page did not show the account button). Read-only: nothing is clicked or typed.
async function readPlanLabel(port) {
  const id = await browser.newPage(port, GEMINI_APP);
  try {
    const u = await browser.waitForUrl(port, id, x => /^https:\/\/(gemini|accounts)\.google\.com\//.test(x || ''), 20000);
    if (!u || isGoogleSignIn(u)) return null;
    const conn = await Connection.connect(port);
    try {
      const page = await Page.attach(conn, id);
      const read = () => page.evaluate(() => {
        if (!document.querySelector('a[href*="SignOutOptions"], [aria-label^="Google Account"]')) return null;
        const tier = document.querySelector('.mavatar-tier-label');
        return tier ? tier.textContent.trim() : '';
      }).catch(() => null);
      for (let i = 0; i < 20; i++) {
        const label = await read();
        if (label) return label;
        if (label === '') {                       // account button is there; give the label a moment to appear
          for (let k = 0; k < 4; k++) { await sleep(750); const again = await read(); if (again) return again; }
          return '';
        }
        await sleep(750);
      }
      return null;
    } finally { conn.close(); }
  } finally { await browser.closePage(port, id); }
}

async function readEmail(port, id) {
  const conn = await Connection.connect(port);
  try {
    const page = await Page.attach(conn, id);
    return await page.evaluate(() => {
      const found = (document.body ? document.body.innerText : '').match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/);
      return found ? found[0] : null;
    });
  } finally { conn.close(); }
}

// headless: the check runs with no window; an account that looks logged out is checked once more
// in a minimized window before it is called logged out.
// owned: the caller already holds this account's lock (a picture run checking its own account).
async function checkAccount(name, { hidden = true, headless = true, owned = false } = {}) {
  const profile = profileName(name);
  if (!fs.existsSync(accountDir(name))) return { ...summary(name, readMeta(name)), setUp: false };
  if (!owned && isBusy(name)) return summary(name, readMeta(name), { busy: true });
  if (!(await chrome.runningPort(accountDir(name))) && browser.profileChromePid(profile)) {
    return { ...summary(name, readMeta(name)), windowOpen: true, note: 'Its Chrome window is open (login window?). Close it to check.' };
  }
  // The plan (free / Pro / Ultra / Plus) is read from Gemini when it is not known or older than 3 days.
  const old = readMeta(name).plan;
  const wantPlan = !old || !old.at || Date.now() - Date.parse(old.at) > 3 * 86400000;
  const once = async noWindow => {
    const { port, fresh } = await browser.launch(profile, 'about:blank', { hidden, headless: noWindow });
    try {
      const r = await liveCheck(port);
      if (r.loggedIn && wantPlan) r.planLabel = await readPlanLabel(port).catch(() => null);
      return r;
    } finally { if (fresh) await browser.quit(profile); }
  };
  let r = await once(headless);
  if (headless && !r.loggedIn && !r.blocked) r = await once(false);
  if (r.blocked) return { ...summary(name, readMeta(name)), blocked: true, note: browser.BLOCKED_MSG };   // says nothing about the login: keep the old check
  const meta = updateMeta(name, m => {
    m.check = { at: new Date().toISOString(), loggedIn: r.loggedIn, why: r.why || null };
    if (r.email) m.email = r.email;
    if (r.planLabel != null) m.plan = { name: planFromLabel(r.planLabel), label: r.planLabel || null, at: new Date().toISOString() };
  });
  return summary(name, meta);
}

async function listAccounts({ live = true, hidden = true, headless = true, cap, log = () => {} } = {}) {
  const out = [];
  for (const name of accountNames()) {
    const busy = isBusy(name);
    if (live && !busy) {
      log(`Checking account "${name}"...`);
      try { await checkAccount(name, { hidden, headless }); } catch (e) { recordError(name, e.message); }
    }
    out.push(summary(name, readMeta(name), { busy, cap }));
  }
  return out;
}

// ---------- add an account (the user logs in by themself) ----------
// 1. Already logged in? A quick check in a minimized window; then nothing else is needed.
// 2. Otherwise a completely normal Chrome window opens (no debugging port, nothing
//    automated, the page is never touched). The user logs in there.
// 3. The tool watches the profile's cookie file (names and times only) until a new
//    Google sign-in cookie is written (Chrome saves cookies about every 30 seconds),
//    then closes that window politely, as if the user quit Chrome.
// 4. A final live check confirms that Google accepts the login, and reads the email.
async function addAccount(name, { timeoutMin = 10, keepOpen = false, log = () => {}, intro = true, loginUrl = LOGIN_URL, shouldSkip = () => false } = {}) {
  const profile = profileName(name);
  const dir = accountDir(name);
  if (isBusy(name)) return { ok: false, account: name, reason: 'busy', message: `Account "${name}" is being used by an image run right now. Try again when it finishes.` };
  const isNew = !fs.existsSync(dir);
  fs.mkdirSync(dir, { recursive: true });
  if (isNew) updateMeta(name, m => { m.addedAt = new Date().toISOString(); });
  const notFinished = why => { updateMeta(name, m => { if (!(m.check && m.check.loggedIn)) m.check = { at: new Date().toISOString(), loggedIn: false, why }; }); };

  if (!isNew && !browser.profileChromePid(profile)) {
    log('Checking whether this account is already logged in...');
    const s = await checkAccount(name).catch(() => null);
    if (s && s.loggedIn) return { ok: true, account: name, email: s.email, already: true, message: `Account "${name}" is already logged in${s.email ? ` (${s.email})` : ''}. Nothing to do.` };
  }
  if (await chrome.runningPort(dir)) await browser.quit(profile);     // a tool window of this account must close first

  const since = Date.now() - 5000;
  const child = browser.openPlain(profile, loginUrl);
  let exited = false;
  child.on('exit', () => { exited = true; });
  let pid = child.pid;
  if (intro) {
    log('A normal Chrome window opened at the Google sign-in page.');
    log('Log into your Google account there. The tool does not control that window or read the page.');
    log('When the login is done, wait a few seconds: the window closes by itself (Chrome saves the login about every 30 seconds).');
  } else log('Login window open.');

  const until = Date.now() + timeoutMin * 60000;
  let found = false, joined = false;
  while (Date.now() < until) {
    for (let t = 0; t < 6 && !shouldSkip(); t++) await sleep(500);
    if (browser.googleLoginWrittenAt(profile) >= since) { found = true; break; }
    if (shouldSkip()) {
      await browser.stopPlain(pid);
      notFinished('skipped');
      return { ok: false, account: name, reason: 'skipped', message: 'Skipped (no login).' };
    }
    if (exited) {
      // The window was closed, or Chrome handed it to a window of this account that was already open.
      const other = browser.profileChromePid(profile);
      if (other && !joined) { joined = true; pid = other; log('This account already had a Chrome window open: log in there.'); continue; }
      if (!other) { found = browser.googleLoginWrittenAt(profile) >= since; break; }
    }
  }
  const stillOpen = () => !!(pid && browser.profileChromePid(profile));

  if (!found) {
    if (stillOpen() && Date.now() >= until) await browser.stopPlain(pid);
    // The user may have closed the window before Chrome saved the cookie: the live check decides.
    if (!stillOpen()) {
      const s = await checkAccount(name).catch(() => null);
      if (s && s.loggedIn) return { ok: true, account: name, email: s.email, message: `Account "${name}" is ready${s.email ? ` (${s.email})` : ''}. The login is saved for next time.` };
    }
    const timedOut = Date.now() >= until;
    notFinished(timedOut ? 'login not finished in time' : 'login window closed');
    return timedOut
      ? { ok: false, account: name, reason: 'timeout', message: `No login after ${timeoutMin} minutes. Run add again when you are ready.` }
      : { ok: false, account: name, reason: 'window_closed', message: 'The Chrome window was closed before the login finished. Run add again.' };
  }

  log('Google login found.');
  if (keepOpen) {
    updateMeta(name, m => { m.check = { at: new Date().toISOString(), loggedIn: true, why: 'login cookie saved' }; });
    return { ok: true, account: name, email: null, profile: dir, message: `Account "${name}" is logged in. The window was left open; close it before making images.` };
  }
  await sleep(4000);
  const closed = await browser.stopPlain(pid);
  if (!closed) {
    updateMeta(name, m => { m.check = { at: new Date().toISOString(), loggedIn: true, why: 'login cookie saved' }; });
    return { ok: true, account: name, email: null, profile: dir, message: `Account "${name}" is logged in. Please close its Chrome window (Cmd+Q / Alt+F4) before making images.` };
  }
  log('Window closed. Checking that Google really accepts this login...');
  const s = await checkAccount(name);
  if (!s.loggedIn) return { ok: false, account: name, reason: 'not_logged_in', message: 'Google did not accept the login (it asks to sign in again). Run add again and finish the login.' };
  return { ok: true, account: name, email: s.email, profile: dir, message: `Account "${name}" is ready${s.email ? ` (${s.email})` : ''}. The login is saved for next time.` };
}

// Names for new accounts: first the accounts whose login was never finished (so no empty
// folders pile up), then new ones acc1, acc2, ...
function nextNames(count) {
  const out = [];
  for (const n of accountNames()) {
    const m = readMeta(n);
    if (out.length < count && m.check && m.check.loggedIn === false && !m.email && !(m.usage && m.usage.lastOkAt) && !isBusy(n)) out.push(n);
  }
  const taken = new Set(accountNames());
  for (let k = 1; out.length < count && k < 10000; k++) if (!taken.has(`acc${k}`)) out.push(`acc${k}`);
  return out;
}

// "How many accounts?": N login windows, ONE AFTER ANOTHER. Window 1 opens; when its login
// is done (or it is skipped) it closes and window 2 opens, and so on. The user logs into a
// different Google account in each.
//   count     how many accounts (1 to 100)          names    optional own names instead of acc1, acc2...
//   onStatus  fn([{ name, state, email, note }]) after every change;
//             state: queued | waiting | logged_in | skipped | not_logged_in | not_opened
//   control   pass {}; the tool adds control.skip() (skip the open window) and control.stop() (stop all)
// Skipping: control.skip(), or quit that Chrome (Cmd+Q on Mac; closing the window is enough on Windows).
// Two windows in a row without a login for timeoutMin minutes each → the tool stops by itself.
async function addAccounts(count, { names, timeoutMin = 10, log = () => {}, onStatus, control, loginUrl } = {}) {
  const list = names && names.length ? [...new Set(names.map(checkName))] : nextNames(Math.max(1, Math.min(100, Math.round(Number(count) || 1))));
  const run = { skip: false, stop: false };
  if (control && typeof control === 'object') {
    control.skip = () => { run.skip = true; };
    control.stop = () => { run.stop = true; run.skip = true; };
  }
  const status = list.map(name => ({ name, state: 'queued', email: null, note: null }));
  const emit = () => { if (typeof onStatus === 'function') { try { onStatus(status.map(s => ({ ...s }))); } catch {} } };
  emit();
  log(`${list.length} login window(s), one after another: ${list.join(', ')}.`);
  log('Log into a DIFFERENT Google account in each. The tool does not control those windows or read the pages.');

  const results = [];
  let idle = 0;
  for (let k = 0; k < list.length && !run.stop; k++) {
    const name = list[k];
    run.skip = false;
    status[k].state = 'waiting'; emit();
    log(`Window ${k + 1} of ${list.length} ("${name}") is open: log in there.`);
    const r = await addAccount(name, { timeoutMin, intro: false, loginUrl, shouldSkip: () => run.skip, log: line => log(`[${name}] ${line}`) })
      .catch(e => ({ ok: false, account: name, reason: 'error', message: e.message }));
    results.push(r);
    status[k].state = r.ok ? 'logged_in' : r.reason === 'skipped' ? 'skipped' : 'not_logged_in';
    status[k].email = r.email || null;
    status[k].note = r.ok ? null : r.message;
    emit();
    log(r.ok ? `"${name}": logged in${r.email ? ` (${r.email})` : ''}.` : `"${name}": ${r.message}`);
    idle = r.reason === 'timeout' ? idle + 1 : 0;
    if (idle >= 2 && k < list.length - 1) { log('No login in two windows in a row: stopping here.'); break; }
  }
  for (const s of status) if (s.state === 'queued') s.state = 'not_opened';
  emit();

  // The same Gmail in two windows shares one daily limit: point it out.
  const byEmail = {};
  for (const r of results) if (r.ok && r.email) (byEmail[r.email.toLowerCase()] = byEmail[r.email.toLowerCase()] || []).push(r.account);
  const duplicates = Object.entries(byEmail).filter(([, a]) => a.length > 1).map(([email, accounts]) => ({ email, accounts }));
  const ready = status.filter(s => s.state === 'logged_in').map(s => s.name);
  const notDone = status.filter(s => s.state !== 'logged_in').map(s => s.name);
  const tried = status.filter(s => s.state === 'skipped' || s.state === 'not_logged_in').map(s => s.name);
  const notOpened = status.filter(s => s.state === 'not_opened').map(s => s.name);
  let message = `${ready.length} of ${list.length} account(s) logged in${ready.length ? `: ${ready.join(', ')}` : ''}.`;
  if (tried.length) message += ` Not logged in: ${tried.join(', ')} (the next "add --count" uses these names first).`;
  if (notOpened.length) message += ` Not opened: ${notOpened.length} window(s).`;
  for (const d of duplicates) message += ` ${d.accounts.join(' and ')} are the same Google account, so they share one daily limit.`;
  return { ok: ready.length > 0, ready, notDone, status, duplicates, results, message };
}

// How many more images today, as far as the tool knows. Google does not publish or show an
// account's daily image limit, so the tool learns it: the number made on a day the account hit
// its limit. Until an account has hit its limit once, its limit is unknown (null).
function capacity(list) {
  const ready = list.filter(a => a.status === 'ready' || a.status === 'unknown');
  const known = ready.filter(a => a.leftToday != null);
  const left = known.reduce((s, a) => s + a.leftToday, 0);
  const unknown = ready.length - known.length;
  // Every ready account counted: its learned limit, else "at least" what it already made, else Google's number for its plan.
  const estimate = ready.reduce((s, a) => s + (a.leftTodayEstimate || 0), 0);
  const going = ready.filter(a => a.leftTodayEstimate == null).length;   // past every known number today, still going
  const fromGoogle = ready.some(a => a.limitSource === 'google');
  const parts = [];
  if (!going || estimate > 0) parts.push(`About ${estimate} images left today on ${ready.length - going} account(s)`);
  if (going) parts.push(`${going} account(s) already made more today than any limit seen so far and can keep going`);
  const text = !ready.length ? 'No account can make images right now.'
    : parts.join('; ') + (fromGoogle ? ' (Google\'s published daily limits until each account\'s own limit is learned)' : '') + '.';
  return { readyAccounts: ready.length, leftTodayEstimate: estimate, accountsStillGoing: going, knownLeftToday: left, accountsWithKnownLimit: known.length, accountsWithUnknownLimit: unknown, text };
}

async function closeAccount(name) { return browser.quit(profileName(name)); }

// Takes one account off the list. Its profile folder is MOVED to data/profiles/_removed/ (never deleted:
// owner's rule), so it can be put back by moving it again. Refused while the account makes pictures
// (any run, this process included) or while its login window is open.
//   → { ok: true, account, movedTo, message } | { ok: false, account, reason: 'not_found' | 'busy' | 'window_open', message }
async function removeAccount(name) {
  checkName(name);
  const profile = profileName(name);
  const dir = accountDir(name);
  if (!fs.existsSync(dir)) return { ok: false, account: name, reason: 'not_found', message: `There is no Gemini account "${name}".` };
  if (lockOwner(name)) return { ok: false, account: name, reason: 'busy', message: `Account "${name}" is making pictures right now. Remove it when that run is over.` };
  if (await chrome.runningPort(dir)) await browser.quit(profile);           // a tool browser left open (e.g. a check): close it
  if (browser.profileChromePid(profile)) return { ok: false, account: name, reason: 'window_open', message: `Account "${name}" has a Chrome window open (the login window?). Close it, then remove the account.` };
  const root = path.join(chrome.dataDir(), 'profiles', '_removed');
  fs.mkdirSync(root, { recursive: true });
  const movedTo = path.join(root, `${PREFIX}${name}.${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '')}`);
  fs.renameSync(dir, movedTo);
  return { ok: true, account: name, movedTo, message: `Account "${name}" removed. Its folder was moved to profiles/_removed/ (not deleted).` };
}

module.exports = {
  PREFIX, NAME_RE, checkName, profileName, accountDir, today,
  readMeta, updateMeta, usageToday, recordImages, recordLimit, recordLoggedOut, recordError,
  isBusy, lockAccount, unlockAccount, accountNames, summary,
  checkAccount, listAccounts, addAccount, addAccounts, nextNames, closeAccount, removeAccount, capacity, learnedLimit,
  GOOGLE_DAILY_IMAGES, planFromLabel, recordPlan, DAILY_CAP_DEFAULT, resolveCap,
};
