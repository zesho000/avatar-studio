'use strict';
// Small shared helpers for the voice module.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

class VoiceError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'VoiceError';
    this.code = code;
    Object.assign(this, extra);
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const r3 = x => Math.round(Number(x) * 1000) / 1000;
const sha1 = s => crypto.createHash('sha1').update(String(s)).digest('hex');

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// Write to a temp name first, then rename, so a crash never leaves half a file.
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

const writeJson = (file, obj) => writeAtomic(file, JSON.stringify(obj, null, 2) + '\n');

function stamp(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// A logger that appends plain lines to <jobDir>/log.txt (newest last) and also calls onLog(msg).
function makeLog(jobDir, onLog) {
  const file = jobDir ? path.join(jobDir, 'log.txt') : null;
  return msg => {
    const t = new Date().toTimeString().slice(0, 8);
    if (file) { try { fs.appendFileSync(file, `${t} voice: ${msg}\n`); } catch {} }
    if (onLog) { try { onLog(msg); } catch {} }
  };
}

// Never delete old versions: move files that are about to be replaced into <dir>/_old/<time>/.
function backup(dir, names, log) {
  const present = names.filter(n => fs.existsSync(path.join(dir, n)));
  if (!present.length) return null;
  const base = path.join(dir, '_old', stamp());
  let dest = base;
  for (let k = 2; fs.existsSync(dest); k++) dest = `${base}-${k}`;
  fs.mkdirSync(dest, { recursive: true });
  for (const n of present) fs.renameSync(path.join(dir, n), path.join(dest, n));
  if (log) log(`kept the old ${present.join(', ')} in ${path.relative(dir, dest)}`);
  return dest;
}

// Size + modified time: enough to notice that a file was replaced.
function fileSig(file) {
  try { const s = fs.statSync(file); return `${s.size}:${Math.round(s.mtimeMs)}`; } catch { return 'missing'; }
}

const fmtSec = s => `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, '0')}s`;

// Runs fn(item) with at most `limit` at once, in order. After the first error no new item is started (no more paid
// work); the running ones finish and save their state, then that error is thrown.
async function eachLimit(items, limit, fn) {
  let next = 0, err = null;
  const lane = async () => {
    while (!err && next < items.length) {
      const item = items[next++];
      try { await fn(item); } catch (e) { err = err || e; }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane));
  if (err) throw err;
}

module.exports = { eachLimit, VoiceError, sleep, r3, sha1, readJson, writeAtomic, writeJson, stamp, makeLog, backup, fileSig, fmtSec };
