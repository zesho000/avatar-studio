// ============================================================
//  IMAGES: plan/prompts.json  →  images/img_<i>.png   (or img_<i>_<sub>.png)
//
//  Makes the images with Gemini in the browser, using the user's own Google
//  accounts (free, with a daily limit per account). It:
//    - skips images that already exist (so a crashed run simply continues)
//    - rotates over the logged-in accounts (a turn of N images each)
//    - moves to the next account when one reaches Gemini's daily limit, and
//      says clearly when every account is used up
//    - makes wide 16:9 images by default (or what input.json canvas asks for)
//    - saves every image at the full size Gemini returns, as PNG
//
//  Main function:  generateImages(jobDir, options) → summary (see README.md)
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const J = require('./job.js');
const accounts = require('./accounts.js');
const { GeminiSession, DEFAULT_TOOL_URL } = require('./gemini.js');
const { FakeSession, fakeStore } = require('./fake.js');

const DEFAULTS = {
  engine: 'gemini',     // 'fake' = coloured test images, no browser (for tests only)
  accounts: null,       // names to use; default: every account that is set up
  chunk: 5,             // prompts per Generate click
  turn: 0,              // 0 = an account works until its daily limit, then the next waiting account takes over;
                        // N = move to the next waiting account after N images (spreads the use)
  parallel: 'auto',     // owner's hard rule (29 Nov 2026): ALL ready accounts make pictures at the same time, each in its
                        // own headless browser. Only a weak or busy computer holds some back (about 0.4 GB free memory
                        // and half a CPU core per browser); those wait and take over as soon as one stops. A number is for tests only.
  staggerSec: 1.5,      // start the browsers this many seconds apart (so they do not all start in the same second)
  spare: 0,             // keep N ready accounts free for other work (e.g. Gemini-web clip checks during stock); at least 1 still works
  busyWaitSec: 120,     // no free account, but some are only busy with other work of this tool (plan/stock Gemini-web): wait this long for one (0 = don't wait)
  maxTries: 3,          // tries per image before giving up for this run
  blockedTries: 2,      // tries for a prompt that Gemini refuses (safety filter)
  cooldownSec: 60,      // wait after Gemini says "too many requests", before deciding it is the daily limit
  pauseSec: [4, 8],     // small random pause between Generate clicks
  reloadEvery: 8,       // reload the tool page every N chunks (keeps Chrome's memory low)
  headless: true,       // no Chrome window at all (falls back to a minimized window if Gemini does not work headless)
  hidden: true,         // when a window is used: minimized; show: true to watch it (also turns headless off)
  dailyCap: null,       // tool's own cap per account per day (default 1000, owner 15 Nov 2026; HG_IMAGES_DAILY_CAP; 0 = none)
  addStyle: true,       // add input.json images.style to prompts that do not mention it
  redo: [],             // image keys to make again (old file kept in images/old/)
  retryFailed: false,   // also retry prompts that Gemini refused in earlier runs
  ignoreLimits: false,  // also try accounts marked "limit reached today"
  toolUrl: null,        // other copy of the Gemini app (default: GEMINI_IMAGE_TOOL_URL or the owner's share link)
  signal: null,         // AbortSignal: stop after the current Generate click
  log: null,            // fn(line) for progress lines (they also go to the job's log.txt)
  onProgress: null,     // fn({ done, total, key, file, account, width, height })
};

const int = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

const MAX_BROWSERS = 100;        // the Accounts page allows 1 to 100 accounts
const GB_PER_BROWSER = 0.4;      // measured 29 Nov 2026: one headless picture browser = ~0.21 GB footprint; 0.4 leaves room for images in flight

// Memory the computer can give right now, in bytes. On a Mac, os.freemem() leaves out memory macOS frees
// at once when asked (inactive, purgeable), so it is counted from vm_stat there.
function availableMemory() {
  const os = require('os');
  let free = os.freemem();
  if (process.platform === 'darwin') {
    try {
      const out = require('child_process').execFileSync('vm_stat', { encoding: 'utf8', timeout: 3000 });
      const page = Number((out.match(/page size of (\d+) bytes/) || [])[1]) || 16384;
      const get = k => Number(((out.match(new RegExp(`Pages ${k}:\\s+(\\d+)`)) || [])[1]) || 0);
      free = Math.max(free, (get('free') + get('inactive') + get('speculative') + get('purgeable')) * page);
    } catch {}
  }
  return free;
}

// How many picture browsers this computer can run at once (safety for a weak or busy computer only):
// about 0.4 GB free memory and half a CPU core per headless Chrome, at least 1.
// The owner's Mac (12 cores, 24 GB, 5-8 GB free) comes out at 12 or more, so 10 accounts really run as 10.
function browserSlots() {
  const os = require('os');
  const GB = 1024 ** 3;
  const mem = availableMemory();
  const cores = (os.cpus() || []).length || 2;
  return { n: Math.max(1, Math.min(MAX_BROWSERS, Math.floor(mem / GB / GB_PER_BROWSER), cores * 2)), memGB: mem / GB, cores };
}

function wait(ms, signal) {
  return new Promise(resolve => {
    if (signal && signal.aborted) return resolve();
    const done = () => { clearTimeout(t); if (signal) signal.removeEventListener('abort', done); resolve(); };
    const t = setTimeout(done, ms);
    if (signal) signal.addEventListener('abort', done, { once: true });
  });
}

// The real accounts (data/profiles/gemini-<name>/), seen through one small interface.
function realStore() {
  const meta = name => accounts.readMeta(name);
  return {
    kind: 'gemini',
    names: () => accounts.accountNames(),
    exists: name => accounts.accountNames().includes(name),
    lock: name => accounts.lockAccount(name),
    unlock: name => accounts.unlockAccount(name),
    isBusy: name => accounts.isBusy(name),
    imagesToday: name => accounts.usageToday(meta(name)).images,
    limitToday: name => !!accounts.usageToday(meta(name)).limitAt,
    loggedOut: name => { const m = meta(name); return !!(m.check && m.check.loggedIn === false); },
    recordImages: (name, n) => accounts.recordImages(name, n),
    recordLimit: (name, note) => accounts.recordLimit(name, note),
    recordLoggedOut: (name, why) => accounts.recordLoggedOut(name, why),
    recordError: (name, msg) => accounts.recordError(name, msg),
    recordPlan: (name, label) => accounts.recordPlan(name, label),
    // Live Google check while the account's own (headless) Chrome is running: a new tab in that same browser.
    liveLoggedIn: async name => (await accounts.checkAccount(name, { headless: true, owned: true })).loggedIn,
  };
}

async function generateImages(jobDir, options = {}) {
  const o = { ...DEFAULTS, ...options };
  o.chunk = int(o.chunk, 1, 10, 5);
  o.turn = int(o.turn, 0, 100000, 20);
  o.parallel = o.parallel == null || o.parallel === 'auto' || o.parallel === 'all' || Number(o.parallel) === 0 ? 0 : int(o.parallel, 1, MAX_BROWSERS, 0);   // 0 = all ready accounts (as many as this computer can run)
  o.staggerSec = Math.max(0, Number(o.staggerSec != null ? o.staggerSec : 1.5) || 0);
  o.dailyCap = accounts.resolveCap(o.dailyCap);
  o.spare = int(o.spare, 0, MAX_BROWSERS, 0);
  o.busyWaitSec = int(o.busyWaitSec, 0, 3600, 120);
  o.maxTries = int(o.maxTries, 1, 10, 3);
  o.blockedTries = int(o.blockedTries, 1, 10, 2);
  o.cooldownSec = int(o.cooldownSec, 0, 600, 60);
  o.reloadEvery = int(o.reloadEvery, 1, 1000, 8);
  o.hidden = o.show ? false : o.hidden !== false;
  o.headless = o.show ? false : o.headless !== false;
  const pause = Array.isArray(o.pauseSec) ? o.pauseSec : [Number(o.pauseSec) || 0, Number(o.pauseSec) || 0];
  const signal = o.signal || null;
  const aborted = () => !!(signal && signal.aborted);
  const log = typeof o.log === 'function' ? o.log : () => {};

  const job = J.loadJob(jobDir, { addStyle: o.addStyle });
  if (o.character) job.character = J.characterPhoto(process.cwd(), o.character);   // CLI --character / option overrides input.json
  // Read once; every account's browser puts it into the app's character option.
  const character = job.character ? { b64: fs.readFileSync(job.character.file).toString('base64'), mime: job.character.mime } : null;
  const say = line => { log(line); J.logLine(job, line); };
  const total = job.items.length;

  let unlockJob;
  try { unlockJob = J.lockJob(job); }
  catch (e) {
    if (e.code === 'BUSY') return { ok: false, reason: 'busy', jobDir: job.dir, total, done: null, message: e.message };
    throw e;
  }

  const store = o.engine === 'fake' ? fakeStore(o.fakeAccounts || { fake: {} }) : realStore();
  const state = J.loadState(job);
  const perAccount = {};       // name → { made, status, note }
  const dropped = {};          // name → { why, message }   (not used again in this run)
  const inUse = new Set();
  const lastUsed = {};
  const tries = {};            // key → tries in this run
  let made = 0, toolMissing = 0, lastToolError = '', fatal = null, busyWaiting = 0, busyTimeout = false;

  try {
    for (const w of job.warnings) say(`Note: ${w}`);

    // "make again": keep the old file in images/old/, forget its record
    for (const key of [].concat(o.redo || []).map(String).filter(Boolean)) {
      const it = job.items.find(x => x.key === key);
      if (!it) { say(`Note: redo ${key}: there is no image ${key} in plan/prompts.json`); continue; }
      const moved = J.setAside(job, it);
      if (moved) say(`img_${key}.png moved to images/old/ and will be made again.`);
      delete state.done[key]; delete state.failed[key];
    }

    const existing = job.items.filter(it => J.hasImage(job, it));
    let pending = job.items.filter(it => !J.hasImage(job, it));
    const gaveUp = [];
    if (!o.retryFailed) {
      pending = pending.filter(it => {
        const f = state.failed[it.key];
        if (f && f.final && f.hash === it.hash) { gaveUp.push(it); return false; }
        return true;
      });
    }
    if (existing.length) say(`${existing.length} of ${total} images already exist (kept, not made again).`);
    if (gaveUp.length) say(`Skipped ${gaveUp.length} prompt(s) Gemini refused before (${gaveUp.map(x => x.file).join(', ')}). Change those prompts, or use retryFailed.`);
    if (!pending.length) return finish();

    // which accounts
    let names = o.accounts ? [].concat(o.accounts).flatMap(s => String(s).split(',')).map(s => s.trim()).filter(Boolean) : store.names();
    const unknown = names.filter(n => !store.exists(n));
    if (unknown.length) { fatal = { reason: 'no_accounts', message: `No such Gemini account: ${unknown.join(', ')}. Add it first: node src/images/cli.js add ${unknown[0]}` }; return finish(); }
    if (!names.length) { fatal = { reason: 'no_accounts', message: 'No Gemini account is set up yet. Add one first: node src/images/cli.js add <name>' }; return finish(); }
    for (const n of names) perAccount[n] = { made: 0, status: 'not used', note: null };

    const canvasText = `${job.canvas.width}x${job.canvas.height}`;
    say(`Making ${pending.length} image(s) for a ${canvasText} video with ${o.engine === 'fake' ? 'the FAKE test engine' : 'Gemini'} (accounts: ${names.join(', ')}).`);
    if (job.character) say(`Character photo: ${path.basename(job.character.file)} (the same person in every picture).`);
    if (o.engine !== 'fake') {
      const cap = accounts.capacity((await accounts.listAccounts({ live: false, cap: o.dailyCap })).filter(a => names.includes(a.name)));
      if (cap.readyAccounts) say(`Room today: ${cap.text}`);
    }

    // ---------- the shared queue ----------
    const queue = pending.slice();
    const take = n => queue.splice(0, n);
    let inFlight = 0;   // prompts other accounts are working on right now (they come back to the queue if that account stops)
    const putBack = (items, where) => { if (where === 'front') queue.unshift(...items); else queue.push(...items); };
    // Pictures an account may still make today under the tool's daily cap (Infinity = no cap).
    const room = name => o.dailyCap > 0 ? o.dailyCap - store.imagesToday(name) : Infinity;

    const available = name => {
      if (dropped[name] || inUse.has(name)) return false;
      if (store.isBusy(name)) return false;
      if (!o.ignoreLimits && store.limitToday(name)) return false;
      if (room(name) <= 0) return false;
      if (store.loggedOut(name)) return false;
      return true;
    };
    // Held by other work right now (e.g. the plan part's Gemini-web question), but otherwise fine: it frees up soon.
    // Logged out / limit / cap accounts are not waited for.
    const onlyBusy = name => !dropped[name] && !inUse.has(name) && store.isBusy(name)
      && !(!o.ignoreLimits && store.limitToday(name)) && room(name) > 0 && !store.loggedOut(name);
    const why = name => dropped[name] ? dropped[name].why
      : store.isBusy(name) ? 'busy' : (!o.ignoreLimits && store.limitToday(name)) ? 'limit' : room(name) <= 0 ? 'cap' : store.loggedOut(name) ? 'logged_out' : null;
    const pick = current => {
      const c = names.filter(n => n !== current && available(n));
      c.sort((a, b) => (store.imagesToday(a) - store.imagesToday(b)) || ((lastUsed[a] || 0) - (lastUsed[b] || 0)));
      if (c.length) return c[0];
      return current && !dropped[current] ? current : null;
    };
    const drop = (name, reason, message) => {
      dropped[name] = { why: reason, message: message || null };
      perAccount[name].status = reason; perAccount[name].note = message || null;
    };

    const debugShot = async (sess, name) => {
      if (o.engine === 'fake') return;
      const dir = path.join(job.imagesDir, '_debug');
      try { fs.mkdirSync(dir, { recursive: true }); const f = await sess.screenshot(path.join(dir, `${Date.now()}-${name}.png`)); if (f) say(`Screenshot of the problem: ${path.relative(job.dir, f)}`); } catch {}
    };

    const newSession = (name, headless) => o.engine === 'fake'
      ? new FakeSession(name, store, { delayMs: o.fakeDelayMs || 0 })
      : new GeminiSession(accounts.profileName(name), { hidden: o.hidden, headless, toolUrl: o.toolUrl, character, log: say });

    // Opens the tool for one account. null = this account cannot be used now.
    // Google's "unusual traffic" page blocks the whole network: every account stops, none is tried next.
    const stopAll = msg => { if (!fatal) { fatal = { reason: 'blocked', message: msg }; say(msg); } };

    // First without any window (headless); if Gemini does not work that way, in a minimized window.
    const open = async name => {
      // No window, twice (a first failure is often another part's browser still closing); a minimized window is the last resort.
      for (let attempt = 1; o.engine !== 'fake' && o.headless && attempt <= 2; attempt++) {
        const hs = newSession(name, true);
        try {
          const r = await hs.open(job.canvas);
          say(`Account "${name}": image tool ready, no window (${r.aspect.text || r.aspect.value}).`);
          if (r.planLabel && store.recordPlan) store.recordPlan(name, r.planLabel);
          toolMissing = 0;
          return hs;
        } catch (e) {
          await hs.close();
          if (e.code === 'blocked') { stopAll(e.message); return null; }
          if (attempt === 1 && e.code !== 'signin') { say(`Account "${name}": no-window mode did not work (${e.message}). Trying no-window again...`); await wait(3000, signal); continue; }
          say(`Account "${name}": no-window mode did not work (${e.message}). LAST RESORT: trying a minimized window.`);
          break;
        }
      }
      const sess = newSession(name, false);
      try {
        const r = await sess.open(job.canvas);
        say(`Account "${name}": image tool ready (${r.aspect.text || r.aspect.value}).`);
        if (r.planLabel && store.recordPlan) store.recordPlan(name, r.planLabel);
        toolMissing = 0;
        return sess;
      } catch (e) {
        if (e.code === 'blocked') { await sess.close(); stopAll(e.message); return null; }
        if (e.code === 'signin') {
          say(`Account "${name}": Gemini asks to sign in. Trying Google's quiet sign-in...`);
          let ok = false;
          try { ok = await sess.trySilentSignIn(); } catch {}
          if (ok) {
            try { const r = await sess.open(job.canvas); say(`Account "${name}": signed in again, tool ready (${r.aspect.text || r.aspect.value}).`); return sess; }
            catch (e2) { e = e2; }
          }
          if (e.code === 'signin') {
            store.recordLoggedOut(name, e.message);
            drop(name, 'logged_out', `Log in again: node src/images/cli.js add ${name}`);
            say(`Account "${name}" is logged out of Google. Log in again with: node src/images/cli.js add ${name}`);
            await sess.close();
            return null;
          }
        }
        if (e.code === 'tool_missing') { toolMissing++; lastToolError = e.message; }
        await debugShot(sess, name);
        store.recordError(name, e.message);
        drop(name, e.code || 'error', e.message);
        say(`Account "${name}": ${e.message}`);
        await sess.close();
        return null;
      }
    };

    // Saves one result, or decides what to do with a failed one.
    const onResult = async (name, sess, it, idx, r, buckets) => {
      if (r.ok) {
        try {
          const img = await sess.image(idx);
          const saved = J.savePng(job, it, img.buf);
          made++; perAccount[name].made++;
          state.done[it.key] = { file: it.file, account: name, at: new Date().toISOString(), width: saved.width, height: saved.height, hash: it.hash };
          delete state.failed[it.key];
          const done = existing.length + made;
          say(`Made ${it.file} (${saved.width}x${saved.height}) with account "${name}"  [${done}/${total}]`);
          if (typeof o.onProgress === 'function') { try { o.onProgress({ done, total, key: it.key, file: it.file, account: name, width: saved.width, height: saved.height }); } catch {} }
          return true;
        } catch (e) { r = { ok: false, error: `Could not copy the image out: ${e.message}`, kind: 'temporary' }; }
      }
      if (r.kind === 'limit' || r.kind === 'signin' || r.kind === 'region' || r.kind === 'stopped') { buckets[r.kind].push(it); return false; }
      tries[it.key] = (tries[it.key] || 0) + 1;
      const max = r.kind === 'blocked' ? o.blockedTries : o.maxTries;
      if (tries[it.key] >= max) {
        state.failed[it.key] = { file: it.file, reason: r.kind, error: String(r.error || '').slice(0, 300), tries: tries[it.key], final: r.kind === 'blocked', hash: it.hash, account: name, at: new Date().toISOString() };
        say(`Gave up on ${it.file} for now: ${r.error}${r.kind === 'blocked' ? ' (Gemini refused this prompt: change it and run again)' : ''}`);
      } else {
        putBack([it], 'back');
        say(`${it.file}: ${r.error} (will try again)`);
      }
      return false;
    };

    // One account works through the queue.  → true when this account is finished for this run.
    const runTurn = async (name, sess) => {
      lastUsed[name] = Date.now();
      perAccount[name].status = 'used';
      let turnMade = 0, okThisTurn = 0, cooldowns = 0, badChunks = 0, signinStrikes = 0, hiccups = [], size = o.chunk;
      while (!aborted()) {
        if (fatal) return true;                                                                            // network blocked: everyone stops
        if (o.turn > 0 && turnMade >= o.turn && names.some(n => n !== name && available(n))) return false;   // rotate
        // Never pass the daily cap: the last batch is trimmed to what is left (only this worker uses this account).
        const roomLeft = room(name);
        if (roomLeft <= 0) {
          drop(name, 'cap', `Reached the tool's daily cap of ${o.dailyCap} pictures for today.`);
          say(`Account "${name}" reached the tool's daily cap (${store.imagesToday(name)} of ${o.dailyCap} pictures today). The next waiting account takes over.`);
          return true;
        }
        const items = take(Math.min(size, roomLeft));
        if (!items.length) {
          // Queue empty, but another account may still hand its prompts back (limit, error): wait for that.
          if (inFlight > 0 && !aborted()) { await wait(1500, signal); continue; }
          return true;
        }
        inFlight += items.length;
        try {
        let res;
        try { res = await sess.runChunk(items.map(x => x.prompt), { signal }); }
        catch (e) {
          putBack(items, 'front');
          if (e.code === 'blocked') { stopAll(e.message); return true; }
          if (e.code === 'signin') {
            store.recordLoggedOut(name, e.message);
            drop(name, 'logged_out', `Log in again: node src/images/cli.js add ${name}`);
            say(`Account "${name}" was signed out while working. Log in again with: node src/images/cli.js add ${name}`);
            return true;
          }
          badChunks++;
          await debugShot(sess, name);
          say(`Account "${name}": ${e.message}`);
          if (badChunks >= 2) { store.recordError(name, e.message); drop(name, 'error', e.message); return true; }
          try { await sess.refresh(); } catch (e2) { store.recordError(name, e2.message); drop(name, 'error', e2.message); return true; }
          continue;
        }
        const buckets = { limit: [], signin: [], region: [], stopped: [] };
        let okN = 0;
        for (let k = 0; k < items.length; k++) if (await onResult(name, sess, items[k], k, res.results[k], buckets)) okN++;
        await sess.release();
        J.saveState(job, state);
        if (okN) { store.recordImages(name, okN); turnMade += okN; okThisTurn += okN; badChunks = 0; cooldowns = 0; signinStrikes = 0; }   // a short hiccup passed
        putBack([...buckets.limit, ...buckets.signin, ...buckets.region, ...buckets.stopped], 'front');
        if (buckets.stopped.length || res.stopped) return true;

        if (buckets.signin.length) {
          // Measured 15 Nov 2026: after ~1,020 images in a day a working account got "Permission denied" for one chunk,
          // and a minute later it made images again. So first reload and retry; only then ask Google whether the login
          // is really gone. Logged in → a block for today (counted like the daily limit); logged out → log in again.
          const msg = String((res.results.find(r => r && !r.ok && r.kind === 'signin') || {}).error || 'Permission denied').slice(0, 300);
          // Measured 15 Nov 2026 on a Pro account: after ~1,070 images Gemini answers 401 every few images (a reload helps
          // for a moment only). 3 such answers within 10 minutes = it is throttling the account for today.
          const now = Date.now();
          hiccups = hiccups.filter(t => now - t < 10 * 60000).concat(now);
          if (hiccups.length >= 3) signinStrikes = 2;
          if (signinStrikes < 2 && !aborted()) {
            signinStrikes++;
            const pauseSec = signinStrikes === 1 ? Math.min(5, o.cooldownSec) : o.cooldownSec;
            say(`Account "${name}": Gemini said: "${msg}" (${store.imagesToday(name)} images today). Reloading the tool and trying again in ${pauseSec}s (${signinStrikes}/2)...`);
            await wait(pauseSec * 1000, signal);
            try { await sess.refresh(); } catch (e) { store.recordError(name, e.message); drop(name, 'error', e.message); return true; }
            continue;
          }
          const stillIn = await store.liveLoggedIn(name).catch(() => null);
          if (stillIn) {
            store.recordLimit(name, msg);
            drop(name, 'limit', `Gemini stopped this account for today with "${msg}" (${store.imagesToday(name)} made today); its Google login is fine.`);
            say(`Account "${name}": still logged in to Google, but Gemini keeps saying "${msg}". Counted as its limit for today (${store.imagesToday(name)} images today). Moving on.`);
            return true;
          }
          store.recordLoggedOut(name, `Gemini: ${msg}`);
          drop(name, 'logged_out', `Log in again: node src/images/cli.js add ${name}`);
          say(`Account "${name}" is logged out of Google (Gemini said: "${msg}"). Log in again with: node src/images/cli.js add ${name}`);
          return true;
        }
        if (buckets.region.length) {
          drop(name, 'region', 'Gemini image making is not available for this account or country.');
          say(`Account "${name}": Gemini image making is not available for this account or country.`);
          return true;
        }
        if (buckets.limit.length) {
          const limitMsg = String((res.results.find(r => r && !r.ok && r.kind === 'limit') || {}).error || 'quota message').slice(0, 300);
          // A message that names a day (per day / daily / today) is the daily limit: no waiting and re-trying.
          // Any other "too many requests" is first treated as a short rate limit: wait, try 1 image, continue if it works.
          const saysDaily = /per.?day|daily|today|PerDay/i.test(limitMsg);
          const maxCooldowns = saysDaily ? 0 : okThisTurn > 0 ? 2 : 1;
          if (cooldowns < maxCooldowns && !aborted()) {
            cooldowns++; size = 1;
            say(`Account "${name}": Gemini said: "${limitMsg}" (${store.imagesToday(name)} images today). Waiting ${o.cooldownSec}s, then trying 1 image to see if it is the daily limit...`);
            await wait(o.cooldownSec * 1000, signal);
            continue;
          }
          store.recordLimit(name, limitMsg);
          drop(name, 'limit', `Reached Gemini's image limit for today (${store.imagesToday(name)} made today).`);
          say(`Account "${name}" reached its Gemini image limit for today (${store.imagesToday(name)} images made today). Moving on.`);
          return true;
        }
        const onlyRefused = res.results.every(r => !r.ok && r.kind === 'blocked');   // bad prompts, not a bad account
        if (okN) { if (size < o.chunk) size = Math.min(o.chunk, size * 2); }
        else if (!onlyRefused && ++badChunks >= 3) { drop(name, 'error', 'No image came out in 3 tries in a row.'); say(`Account "${name}": no image came out in 3 tries in a row. Moving on.`); return true; }
        if (sess.chunksSinceReload >= o.reloadEvery) { try { await sess.refresh(); } catch (e) { drop(name, 'error', e.message); return true; } }
        } finally { inFlight -= items.length; }
        if (queue.length && !aborted()) await wait(1000 * (pause[0] + Math.random() * Math.max(0, pause[1] - pause[0])), signal);
      }
      return true;
    };

    const worker = async () => {
      let name = null, sess = null, waitedSince = 0;
      const letGo = async () => {
        if (sess) { try { await sess.close(); } catch {} sess = null; }
        if (name) { store.unlock(name); inUse.delete(name); name = null; }
      };
      const doneWaiting = () => { if (waitedSince) { waitedSince = 0; busyWaiting--; } };
      try {
        while (queue.length && !aborted() && toolMissing < 2 && !fatal) {
          const next = pick(name);
          if (!next) {
            // Accounts only BUSY with other work of this tool (plan/stock Gemini-web questions) free up soon: wait for one.
            if (!o.busyWaitSec || !names.some(onlyBusy)) break;
            await letGo();
            if (!waitedSince) {
              waitedSince = Date.now();
              // one line per waiting spell, not one per waiting worker
              if (!busyWaiting++) say(`Every free Gmail account is busy with other work of this tool right now (${names.filter(onlyBusy).join(', ')}); waiting for one (up to ${o.busyWaitSec} s)...`);
            }
            if (Date.now() - waitedSince > o.busyWaitSec * 1000) { busyTimeout = true; break; }
            await wait(Math.min(3000, o.busyWaitSec * 250), signal);
            continue;
          }
          doneWaiting();
          if (next !== name) {
            inUse.add(next);              // claim it right away (before any await), so no other worker picks the same account
            await letGo();
            if (!store.lock(next)) { inUse.delete(next); continue; }   // taken in the same moment by other work: wait for it like above
            name = next;
            sess = await open(name);
            if (!sess) { await letGo(); continue; }
          }
          const finished = await runTurn(name, sess);
          if (finished) await letGo();
        }
      } finally { doneWaiting(); await letGo(); }
    };

    // Owner's rule (29 Nov 2026): every ready account makes pictures at the same time, each in its own background
    // browser, started a moment apart. Only a weak or busy computer holds some back; they take over as soon as one stops.
    const c = o.engine === 'fake' ? { n: o.fakeSlots || MAX_BROWSERS } : browserSlots();
    const ready = names.filter(n => available(n) || onlyBusy(n)).length || 1;   // busy ones join as soon as they are free
    // spare: each worker holds one account at a time, so fewer workers keep that many ready accounts free at every moment.
    const workers = Math.max(1, Math.min(o.parallel || c.n, names.length, ready - o.spare));
    if (o.spare) say(`Keeping ${Math.min(o.spare, ready - workers)} ready account(s) free for other work (spare ${o.spare}).`);
    if (workers < ready) say(o.parallel
      ? `${workers} of ${ready} ready accounts work at the same time (test setting); the others take over as soon as one stops.`
      : `This computer can run ${c.n} picture browsers at once${c.memGB != null ? ` (${c.memGB.toFixed(1)} GB memory free, ${c.cores} CPU cores)` : ''}, so ${ready - workers} of the ${ready} ready accounts wait and take over as soon as one stops.`);
    else if (ready > 1) say(`All ${ready} ready accounts make pictures at the same time, each in its own browser in the background.`);
    const stagger = o.engine === 'fake' ? 0 : o.staggerSec * 1000;
    await Promise.all(Array.from({ length: workers }, async (_, k) => { if (k && stagger) await wait(k * stagger, signal); return worker(); }));
    if (toolMissing >= 2) fatal = { reason: 'tool_missing', message: `The Gemini image tool did not work for two accounts in a row (${lastToolError}). Check the internet connection, or whether the tool link still works.` };
    return finish();
  } finally {
    try { J.saveState(job, state); } catch {}
    unlockJob();
  }

  // ---------- the summary ----------
  function finish() {
    const missing = job.items.filter(it => !J.hasImage(job, it));
    const failed = missing.filter(it => state.failed[it.key]).map(it => ({ key: it.key, file: it.file, reason: state.failed[it.key].reason, error: state.failed[it.key].error }));
    const done = total - missing.length;
    const names = Object.keys(perAccount);
    const statusOf = n => {
      if (dropped[n]) return { status: dropped[n].why, note: dropped[n].message };
      if (perAccount[n].status !== 'not used') return { status: perAccount[n].status, note: perAccount[n].note };
      if (store.loggedOut(n)) return { status: 'logged_out', note: `Log in again: node src/images/cli.js add ${n}` };
      if (!o.ignoreLimits && store.limitToday(n)) return { status: 'limit', note: 'Reached the limit earlier today.' };
      if (o.dailyCap > 0 && store.imagesToday(n) >= o.dailyCap) return { status: 'cap', note: `Reached the tool's daily cap of ${o.dailyCap} earlier today.` };
      if (store.isBusy(n)) return { status: 'busy', note: 'Used by another run.' };
      return { status: 'not used', note: null };
    };
    const acc = names.map(n => ({ name: n, made: perAccount[n].made, ...statusOf(n) }));
    const capped = n => o.dailyCap > 0 && store.imagesToday(n) >= o.dailyCap;
    const limited = names.filter(n => (dropped[n] && (dropped[n].why === 'limit' || dropped[n].why === 'cap')) || store.limitToday(n) || capped(n));
    const loggedOut = names.filter(n => (dropped[n] && dropped[n].why === 'logged_out') || store.loggedOut(n));
    const usable = names.filter(n => !dropped[n] && !store.limitToday(n) && !store.loggedOut(n) && !capped(n));
    let reason, message;
    const head = `${done} of ${total} images are ready${made ? ` (${made} made now)` : ''}.`;
    const failText = failed.length ? ` Gemini could not make ${failed.length} (${failed.map(f => f.file).join(', ')}): ${failed.some(f => f.reason === 'blocked') ? 'change those prompts and ' : ''}run again.` : '';
    if (!missing.length) { reason = 'complete'; message = `All ${total} images are ready${made ? ` (${made} made now)` : ''}.`; }
    else if (fatal) { reason = fatal.reason; message = `${head} ${fatal.message}`; }
    else if (aborted()) { reason = 'stopped'; message = `${head} Stopped. Run again to make the rest.`; }
    else if (failed.length === missing.length) { reason = 'prompts_failed'; message = head + failText; }
    else if (!usable.length && limited.length) {
      reason = 'all_accounts_limited';
      message = `${head} All Gemini accounts reached today's image limit (${limited.join(', ')}${limited.some(capped) && o.dailyCap > 0 ? `; tool limit ${o.dailyCap.toLocaleString('en-US')} pictures per account a day` : ''})${loggedOut.length ? `; logged out: ${loggedOut.join(', ')}` : ''}. Add another Google account (node src/images/cli.js add <name>) or run again tomorrow: finished images are kept and only the missing ${missing.length} will be made.${failText}`;
    } else if (!usable.length && loggedOut.length) {
      reason = 'needs_login';
      message = `${head} These accounts must log in again: ${loggedOut.join(', ')} (node src/images/cli.js add ${loggedOut[0]}).${failText}`;
    } else {
      reason = 'incomplete';
      message = `${head} ${busyTimeout ? `The free Gmail accounts stayed busy with other work of this tool for ${o.busyWaitSec} s. Run again in a minute to continue.` : 'Some images are still missing. Run again to continue.'}${failText}`;
    }
    if (reason !== 'complete' || made) say(message);
    return {
      ok: !missing.length, reason, message, jobDir: job.dir, imagesDir: job.imagesDir,
      total, done, made, skipped: total - missing.length - made,
      missing: missing.map(it => it.file), failed, accounts: acc,
      canvas: job.canvas, engine: o.engine,
      ...(store.stats ? { maxAccountsAtOnce: store.stats.maxActive } : {}),
    };
  }
}

module.exports = {
  generateImages,
  browserSlots,          // → { n, memGB, cores }: how many picture browsers this computer runs at once (max 5)
  addAccount: accounts.addAccount,
  addAccounts: accounts.addAccounts,
  listAccounts: accounts.listAccounts,
  capacity: accounts.capacity,
  checkAccount: accounts.checkAccount,
  closeAccount: accounts.closeAccount,
  removeAccount: accounts.removeAccount,  // (name) → { ok, account, movedTo?, reason?, message }; folder moved to profiles/_removed/, never deleted
  loadJob: J.loadJob,
  DEFAULTS, DEFAULT_TOOL_URL,
};
