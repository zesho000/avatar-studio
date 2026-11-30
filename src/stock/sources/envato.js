'use strict';
// Envato Elements as a stock source: search and download in the background (headless Chrome, nothing on screen),
// with the user's own logged-in Envato accounts (see ../envato/index.js for the accounts and the RISK note).
// Off by default (option envato: true). Same match ranking and talking/text filter as every source.
// Every usable account works at the same time (owner, 29 Nov 2026), each on its own clip: a search or download takes
// the account with the least work right now, and an account that is signed out, refused or at a limit hands over to the
// next one at once. Limits per account: envatoDailyCap downloads a day (500), a pause of envatoGapSec (15 s, plus up to
// half again at random) between its downloads, one download at a time; files above envatoMaxMB (20 MB) skipped, the
// 1080p file when there is a choice (../envato/site.js chooseQuality), and the license registered for envatoProject.
// A human check (captcha) still stops Envato for the run: it is never got around, not even by another account.
const envato = require('../envato/index.js');
const accounts = require('../envato/accounts.js');
const site = require('../envato/site.js');
const { fitInfo, probe } = require('../media.js');
const fs = require('fs');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const err = (message, extra) => Object.assign(new Error(message), extra);

const ratioOf = s => { const m = String(s || '').match(/^\s*(\d+(?:\.\d+)?)\s*[:x/]\s*(\d+(?:\.\d+)?)\s*$/); return m ? m[1] / m[2] : 0; };

// The lightest 1080p Envato files measured were about 0.3 MB per second and the usual ones 1-1.5 (15 Nov 2026: 11.3 MB
// for 10 s, 18.8 MB for 13 s). A clip whose length times 0.7 MB/s is already above the limit is skipped BEFORE the click,
// because the new app licenses an item on the first click, before its size is shown.
const MB_PER_SEC = 0.7;

// Checks on what the card shows, before any click. Throws the reason, or returns nothing.
function precheck(c, cfg, canvas, dur) {
  const want = ratioOf(cfg.envatoAspect);
  if (want && c.ar && Math.abs(c.ar - want) > 0.03) throw err(`not ${cfg.envatoAspect} (${c.ar.toFixed(2)}:1)`, { scope: 'clip' });
  if (c.ar && fitInfo(c.ar * 1000, 1000, canvas).visible < cfg.minVisible) throw err('wrong shape for the canvas', { scope: 'clip' });
  if (c.duration && c.duration * cfg.maxStretch < (dur || 0)) throw err(`too short (${c.duration} s)`, { scope: 'slot' });
  if (cfg.envatoMaxMB && c.duration && c.duration * MB_PER_SEC > cfg.envatoMaxMB) {
    throw err(`probably above ${cfg.envatoMaxMB} MB (a ${c.duration} s clip)`, { scope: 'clip' });
  }
}

// After the download: never above the height limit, and the right shape (for items without a size menu).
async function postcheck(file, cfg) {
  const p = await probe(file).catch(() => null);
  if (!p) return;
  const want = ratioOf(cfg.envatoAspect);
  const bad = (cfg.envatoMaxHeight && Math.min(p.width, p.height) > cfg.envatoMaxHeight) ? `above ${cfg.envatoMaxHeight}p (${p.width}x${p.height})`
    : want && Math.abs(p.width / p.height - want) > 0.03 ? `not ${cfg.envatoAspect} (${p.width}x${p.height})` : '';
  if (bad) { fs.rmSync(file, { force: true }); throw err(bad, { scope: 'clip' }); }
}

const busy = new Map();            // account → its searches/downloads running or waiting in this program
// account → its downloads running or waiting: a download goes to the account with the fewest downloads and whose pause
// is over (30 Nov 2026: searches counted too, so a download could wait 15 s behind one account's pause while a second
// account was free; each account's own pause is unchanged)
const downloads = new Map();
const add = (m, n, d) => { const v = (m.get(n) || 0) + d; if (v > 0) m.set(n, v); else m.delete(n); };

// fn(name, conn, page, base) on the best account now; an account-level failure (signed out, no subscription, Envato's
// download limit, busy in another program) moves the call to the next account. ctx.envatoOff: accounts out for the run.
async function onSomeAccount(ctx, fn, kind = 'fetch') {   // kind 'search': its own tab, beside the downloads
  const cfg = ctx.cfg, log = ctx.log || (() => {});
  const off = ctx.envatoOff || (ctx.envatoOff = new Map());
  const tried = new Set();
  for (;;) {
    const load = kind === 'fetch' ? downloads : busy;
    const { account } = accounts.pick(cfg.envatoAccounts, cfg.envatoDailyCap,
      { busy: n => load.get(n) || 0, gapMs: cfg.envatoGapSec * 1000, skip: new Set([...off.keys(), ...tried]) });
    if (!account) {
      const why = [...off].map(([n, w]) => `${n}: ${w}`).join('; ');
      throw err(`no usable Envato account left${why ? ` (${why})` : ''}: the others are disabled, logged out or at their daily cap`, { sourceOff: true });
    }
    const name = account.name;
    add(busy, name, 1);
    if (kind === 'fetch') add(downloads, name, 1);
    try {
      return await envato.withAccount(name, (conn, page, base) => fn(name, conn, page, base), { env: ctx.env, shared: kind === 'search', signal: ctx.signal });
    } catch (e) {
      if (e.busyElsewhere) { tried.add(name); continue; }
      if (!e.loggedOut && !e.accountOff) throw e;
      let why = e.accountOff;
      if (e.loggedOut) {     // hard rule 3 (docs/CONTRACT.md): say so and offer the login again, keep the saved profile
        accounts.update(name, m => { m.loggedIn = false; m.checkedAt = new Date().toISOString(); m.lastError = 'signed out by Envato'; });
        why = 'signed out by Envato';
        log(`Envato signed out the account "${name}". Log in again (Accounts page → Envato → Log in again, ` +
          `or: node src/stock/envato/cli.js add ${name}); its saved profile is kept`);
      } else {
        accounts.update(name, m => { m.lastError = e.message; if (e.limit) m.limitDay = accounts.today(); });
      }
      off.set(name, why);
      log(`Envato (${name}): ${why}; the next account takes over`);
    } finally {
      add(busy, name, -1);
      if (kind === 'fetch') add(downloads, name, -1);
    }
  }
}

// How many accounts can work at once now (index.js runs that many slots at the same time).
const lanes = cfg => accounts.pick(cfg.envatoAccounts, cfg.envatoDailyCap).ok.length;

// About how long a download asked now would stand in line, in ms: the downloads asked before it, shared over the usable
// accounts, each about one pause plus ~8 s of download, and the shortest pause still running.
let pending = 0;                       // downloads asked for and not finished (from their first moment)
function waitAhead(cfg) {
  const { ok } = accounts.pick(cfg.envatoAccounts, cfg.envatoDailyCap);
  if (!ok.length) return 0;
  const gap = cfg.envatoGapSec * 1000;
  const ahead = Math.ceil((pending + 1) / ok.length) - 1;
  return ahead * (gap * 1.25 + 8000) + Math.min(...ok.map(a => Math.max(0, (a.lastDownloadAt || 0) + gap - Date.now())));
}

module.exports = {
  name: 'envato',
  label: 'Envato Elements',
  version: 2,              // 2: the new app's cards (cached results of version 1 are not reused)
  precheck, ratioOf, lanes, waitAhead,
  tier: 1,                 // match rule of a stock site (rich tags); search order: ORDER in ../index.js (Envato first)
  license: 'Envato Elements License: licensed to the downloading account for one project (registered at download)',
  licenseUrl: 'https://elements.envato.com/license-terms',

  async check(env, cfg) {
    const { account, all } = accounts.pick(cfg && cfg.envatoAccounts, (cfg && cfg.envatoDailyCap) || 25);
    if (!all.length) return 'no Envato account added (node src/stock/envato/cli.js add <name>)';
    if (!account) return 'every Envato account is disabled, logged out or at its daily limit (a logged-out account: Log in again on the Accounts page)';
    return null;
  },

  // The search page of one account (searching does not count against the daily cap).
  async search(q, ctx) {
    const items = await onSomeAccount(ctx, async (name, conn, page, base) => {
      const found = await site.search(page, q, base);
      if (found.notice === 'payment' && !ctx.envatoPaymentNoted) {
        ctx.envatoPaymentNoted = true;
        (ctx.log || (() => {}))(`Envato (${name}): the site says the subscription payment failed; downloads may stop until it is fixed`);
      }
      return found;
    }, 'search');
    return items.map((it, rank) => ({
      source: 'envato', id: it.id, uid: `envato:${it.id}`, title: it.title, tags: '',
      duration: it.length ? site.toSec(it.length) : 0,              // the new app shows it on the card
      ar: it.ar || 0, app: !!it.app, searchUrl: it.searchUrl || '',
      pageUrl: it.url, author: it.author, authorUrl: '', rank, count: items.length, files: null,
    }));
  },

  // ctx.signal: abort before the click (another source was quicker); ctx.onWait(ms): the time this download stood in
  // the account's line and its pause (index.js does not count it against the slot's time, 30 Nov 2026)
  async fetch(c, base, ctx) {
    pending++;                         // counted from the first moment, so waitAhead sees the line at once
    try { return await fetchNow(c, base, ctx); } finally { pending--; }
  },
};

async function fetchNow(c, base, ctx) {
    const cfg = ctx.cfg, log = ctx.log || (() => {});
    const stop = () => { if (ctx.signal && ctx.signal.aborted) throw err('not needed any more: another source was quicker', { scope: 'run' }); };
    if (c.app) precheck(c, cfg, ctx.canvas, ctx.dur);                  // again here, for callers outside index.js
    // an item with one file shows its size before any click: a too big one is left out without a licence (29 Nov
    // 2026: 211, 101, 72 and 43 MB items were licensed and then dropped). Read in a tab beside the downloads, before
    // the line (30 Nov 2026: a slot waited ~60 s in line only to learn its item was 141 MB).
    if (c.app && c.pageUrl && cfg.envatoMaxMB) {
      const s = await onSomeAccount(ctx, (name, conn, page) => site.itemSize(page, c.pageUrl), 'search')
        .catch(e => { if (e.sourceOff || e.loggedOut || e.accountOff) throw e; return null; });
      if (s && s.mb > cfg.envatoMaxMB) {
        throw err(`${s.mb} MB (${s.w}x${s.h}, one file, no smaller size), left out before any click`, { scope: 'clip' });
      }
    }
    stop();
    const t0 = Date.now();
    return onSomeAccount(ctx, async (name, conn, page) => {
      // a pause between two downloads of the same account (a person does not download every few seconds)
      const meta = accounts.readMeta(name);
      const gap = cfg.envatoGapSec * 1000 * (1 + Math.random() * 0.5);
      const wait = (meta.lastDownloadAt || 0) + gap - Date.now();
      if (wait > 0) {
        log(`Envato (${name}): waiting ${Math.round(wait / 1000)} s before the next download`);
        for (const end = Date.now() + wait; Date.now() < end && !(ctx.signal && ctx.signal.aborted);) await sleep(Math.min(250, end - Date.now()));
      }
      if (ctx.onWait) ctx.onWait(Date.now() - t0);
      stop();                                                       // the last moment without a licence

      if (c.app) {
        // the new app: length and shape from the card; size checked when the download starts (too big → cancelled)
        log(`Envato (${name}): downloading ${c.id} "${c.title}" (${c.duration || '?'} s)`);
        const file = await site.downloadFromCard(conn, page, { searchUrl: c.searchUrl, id: c.id, dir: require('path').dirname(base),
          maxMB: cfg.envatoMaxMB, maxH: cfg.envatoMaxHeight, aspect: ratioOf(cfg.envatoAspect), log });
        accounts.recordDownload(name);
        await postcheck(file, cfg);
        return { file, sectionStart: 0 };
      }
      const d = await site.details(page, c.pageUrl);
      if (d.subscribeOnly) throw err(`the Envato account "${name}" has no active subscription`, { accountOff: 'no active subscription' });
      if (d.sizeMB && d.sizeMB > cfg.envatoMaxMB) throw err(`file too big (${d.size}, limit ${cfg.envatoMaxMB} MB)`, { scope: 'clip' });
      if (d.height && cfg.envatoMaxHeight && Math.min(d.width, d.height) > cfg.envatoMaxHeight) {
        throw err(`above ${cfg.envatoMaxHeight}p (${d.resolution})`, { scope: 'clip' });
      }
      if (d.width && d.height && ratioOf(cfg.envatoAspect) && Math.abs(d.width / d.height - ratioOf(cfg.envatoAspect)) > 0.03) {
        throw err(`not ${cfg.envatoAspect} (${d.resolution})`, { scope: 'clip' });
      }
      if (d.width && d.height && fitInfo(d.width, d.height, ctx.canvas).visible < cfg.minVisible) {
        throw err(`wrong shape for the canvas (${d.width}x${d.height})`, { scope: 'clip' });
      }
      if (d.seconds && d.seconds * cfg.maxStretch < (ctx.dur || 0)) throw err(`too short (${d.length})`, { scope: 'slot' });
      log(`Envato (${name}): downloading ${c.id} (${d.resolution || '?'}, ${d.size || '?'}, ${d.encoding || '?'}, ${d.length || '?'})`);
      const file = await site.download(conn, page, { dir: require('path').dirname(base), project: cfg.envatoProject, log });
      accounts.recordDownload(name);
      await postcheck(file, cfg);
      return { file, sectionStart: 0 };
    });
}
