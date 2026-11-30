'use strict';
// The Envato accounts: one Chrome profile each (data/profiles/envato-<name>) plus a small state file in it
// (stock-envato.json: added, disabled, logged-in check, downloads per day, last download, last error).
// One download at a time per account (a lock file), a daily cap, and a pause between downloads.
const fs = require('fs');
const path = require('path');
const chrome = require('../../chrome.js');
const { profileDir } = require('./browser.js');

const META = 'stock-envato.json';
const LOCK = 'stock-envato.lock';
const today = () => new Date().toISOString().slice(0, 10);
// The tool's own cap per account per day (owner, 29 Nov 2026: Envato's own limit is 500 a day). It was 25 from
// 15 Nov 2026: a cautious start the stock part chose itself, never Envato's number.
const DAILY_CAP = 500;

function checkName(name) {
  if (!/^[\w-]{1,30}$/.test(String(name || ''))) throw new Error('account name: letters, numbers, - and _ only (max 30)');
  return String(name);
}

function readMeta(name) {
  try { return JSON.parse(fs.readFileSync(path.join(profileDir(name), META), 'utf8')); } catch { return { name }; }
}
function writeMeta(name, meta) {
  const dir = profileDir(name);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `${META}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2));
  fs.renameSync(tmp, path.join(dir, META));
}
const update = (name, fn) => { const m = readMeta(name); fn(m); writeMeta(name, m); return m; };

// Every account that has a profile folder (envato-<name>), with its state.
function list() {
  let ents = [];
  try { ents = fs.readdirSync(path.join(chrome.dataDir(), 'profiles'), { withFileTypes: true }); } catch { return []; }
  return ents.filter(e => e.isDirectory() && /^envato-[\w-]{1,30}$/.test(e.name))
    .map(e => e.name.slice('envato-'.length))
    .map(name => ({ name, ...readMeta(name), name }));
}

const usedToday = m => (m.days && m.days[today()]) || 0;

function recordDownload(name) {
  return update(name, m => {
    m.days = m.days || {};
    const d = today();
    for (const k of Object.keys(m.days)) if (k < d.slice(0, 8) + '01' && k !== d) delete m.days[k];   // keep this month
    m.days[d] = (m.days[d] || 0) + 1;
    m.lastDownloadAt = Date.now();
  });
}

const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// One download at a time per account, also across processes. → true when this process holds the lock.
function lock(name) {
  const f = path.join(profileDir(name), LOCK);
  try {
    const pid = Number(fs.readFileSync(f, 'utf8'));
    if (pid && pid !== process.pid && pidAlive(pid)) return false;
  } catch { /* no lock */ }
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, String(process.pid));
  return true;
}
function unlock(name) {
  const f = path.join(profileDir(name), LOCK);
  try { if (Number(fs.readFileSync(f, 'utf8')) === process.pid) fs.rmSync(f, { force: true }); } catch { /* gone */ }
}

// Envato said "download limit" today: the account rests until tomorrow.
const limitedToday = m => m.limitDay === today();

// The account to use now: enabled, logged in at the last check, under the daily cap and Envato's limit, not skipped.
// Every account works at once (owner, 29 Nov 2026): the one with the least work running here first (busy(name)), then
// one whose pause after its last download is over, then the least used today, then the one that waited longest.
// → { account, all, ok }   (ok: every usable account, best first)
function pick(names, cap, { busy = () => 0, gapMs = 0, skip = null } = {}) {
  const all = list().filter(a => !names || !names.length || names.includes(a.name));
  const ok = all.filter(a => !a.disabled && a.loggedIn !== false && usedToday(a) < cap && !limitedToday(a) && !(skip && skip.has(a.name)));
  const waits = a => (a.lastDownloadAt || 0) + gapMs > Date.now() ? 1 : 0;
  ok.sort((a, b) => busy(a.name) - busy(b.name) || waits(a) - waits(b) || usedToday(a) - usedToday(b) ||
    (a.lastDownloadAt || 0) - (b.lastDownloadAt || 0));
  return { account: ok[0] || null, all, ok };
}

module.exports = { DAILY_CAP, LOCK, checkName, readMeta, writeMeta, update, list, usedToday, limitedToday, recordDownload, lock, unlock, pick, today };
