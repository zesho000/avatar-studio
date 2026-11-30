// ============================================================
//  JOB: reads plan/prompts.json + input.json of one job folder, works out
//  which images are still missing, and keeps the small bookkeeping files:
//    images/img_<i>.png  (or img_<i>_<sub>.png)   the images themselves
//    images/state.json   which account made what, which prompts failed and why
//    images/.lock        one run per job at a time
//    log.txt             plain progress lines, newest last (shared by all parts)
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };

function writeJsonAtomic(file, obj) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

const hashOf = text => crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);

// Reads the job. Never crashes on a missing input.json field; bad prompt rows are skipped with a warning.
function loadJob(jobDir, { addStyle = true } = {}) {
  const dir = path.resolve(String(jobDir || ''));
  if (!jobDir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`Job folder not found: ${dir}`);
  const input = readJson(path.join(dir, 'input.json'), {}) || {};

  const pf = path.join(dir, 'plan', 'prompts.json');
  if (!fs.existsSync(pf)) throw new Error('plan/prompts.json is missing in this job (the plan step makes it).');
  let raw;
  try { raw = JSON.parse(fs.readFileSync(pf, 'utf8')); } catch (e) { throw new Error(`plan/prompts.json is not valid JSON: ${e.message}`); }
  const rows = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.prompts) ? raw.prompts : null);
  if (!rows) throw new Error('plan/prompts.json must be a list like [{ "i": 1, "prompt": "..." }].');

  const style = input.images && typeof input.images.style === 'string' ? input.images.style.trim() : '';
  const items = [], warnings = [], seen = new Set();
  rows.forEach((row, n) => {
    const i = Number(row && row.i);
    if (!row || !Number.isInteger(i) || i < 0) { warnings.push(`row ${n + 1}: "i" is missing or not a whole number, skipped`); return; }
    const hasSub = row.sub !== undefined && row.sub !== null && row.sub !== '';
    const sub = hasSub ? Number(row.sub) : null;
    if (hasSub && (!Number.isInteger(sub) || sub < 0)) { warnings.push(`row ${n + 1}: "sub" is not a whole number, skipped`); return; }
    const key = hasSub ? `${i}_${sub}` : `${i}`;
    if (seen.has(key)) { warnings.push(`row ${n + 1}: image ${key} is listed twice, the second one is skipped`); return; }
    // The tool reads one prompt per line, so a prompt must be a single line.
    let prompt = String(row.prompt == null ? '' : row.prompt).replace(/\s+/g, ' ').trim();
    if (!prompt) { warnings.push(`row ${n + 1}: image ${key} has no prompt, skipped`); return; }
    if (addStyle && style && !prompt.toLowerCase().includes(style.toLowerCase())) prompt = `${prompt}. Style: ${style}`;
    seen.add(key);
    items.push({ key, i, sub, prompt, file: `img_${key}.png`, hash: hashOf(prompt) });
  });

  const c = input.canvas || {};
  const canvas = { width: Number(c.width) > 0 ? Number(c.width) : 1920, height: Number(c.height) > 0 ? Number(c.height) : 1080 };
  const character = characterPhoto(dir, input.images && input.images.character);
  return { dir, input, items, canvas, style, warnings, character, imagesDir: path.join(dir, 'images') };
}

// Optional character photo: the same person in every picture. input.json images.character = a JPG, PNG or
// WebP file, relative to the job folder or absolute. null = none. A named photo that is not there stops the run
// (better than a whole set of pictures without the person).
function characterPhoto(dir, value) {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v) return null;
  const file = path.resolve(dir, v);
  const mime = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }[path.extname(file).toLowerCase()];
  if (!mime) throw new Error(`Character photo "${v}" is not a JPG, PNG or WebP picture.`);
  if (!fs.existsSync(file)) throw new Error(`Character photo "${v}" was not found.`);
  const mb = fs.statSync(file).size / 1048576;
  if (mb > 20) throw new Error(`Character photo "${v}" is too big (${mb.toFixed(0)} MB); use one under 20 MB.`);
  return { file, mime };
}

// An image counts as made when its PNG exists and is not empty.
function hasImage(job, item) {
  try { return fs.statSync(path.join(job.imagesDir, item.file)).size > 0; } catch { return false; }
}

// Saves PNG bytes safely: write to .part first, then rename (a crash never leaves half a file).
function savePng(job, item, buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 64 || buf.readUInt32BE(0) !== 0x89504E47) throw new Error('the image is not a PNG');
  fs.mkdirSync(job.imagesDir, { recursive: true });
  const file = path.join(job.imagesDir, item.file);
  const part = `${file}.part`;
  fs.writeFileSync(part, buf);
  fs.renameSync(part, file);
  return { file, width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length };
}

// "Make this image again": the old file is kept as images/old/img_<key>.<time>.png (never deleted).
function setAside(job, item) {
  const file = path.join(job.imagesDir, item.file);
  if (!fs.existsSync(file)) return null;
  const old = path.join(job.imagesDir, 'old');
  fs.mkdirSync(old, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
  const dest = path.join(old, `img_${item.key}.${stamp}.png`);
  fs.renameSync(file, dest);
  return dest;
}

// ---------- state.json ----------
function loadState(job) {
  const s = readJson(path.join(job.imagesDir, 'state.json'), null) || {};
  return { version: 1, updated: null, done: {}, failed: {}, ...s, done: s.done || {}, failed: s.failed || {} };
}
function saveState(job, state) {
  fs.mkdirSync(job.imagesDir, { recursive: true });
  state.updated = new Date().toISOString();
  writeJsonAtomic(path.join(job.imagesDir, 'state.json'), state);
}

// ---------- one run per job ----------
function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

function lockJob(job) {
  fs.mkdirSync(job.imagesDir, { recursive: true });
  const f = path.join(job.imagesDir, '.lock');
  for (let i = 0; i < 2; i++) {
    try { fs.writeFileSync(f, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: 'wx' }); return () => { try { if (readJson(f, {}).pid === process.pid) fs.rmSync(f, { force: true }); } catch {} }; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const l = readJson(f, {});
      if (l && l.pid && pidAlive(l.pid) && l.pid !== process.pid) throw Object.assign(new Error('Images for this job are already being made by another run.'), { code: 'BUSY' });
      fs.rmSync(f, { force: true });   // left behind by a run that crashed
    }
  }
  throw new Error('Could not lock the job folder.');
}

// ---------- log.txt ----------
function logLine(job, line) {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  try { fs.appendFileSync(path.join(job.dir, 'log.txt'), `${stamp} [images] ${line}\n`); } catch {}
}

module.exports = { loadJob, characterPhoto, hasImage, savePng, setAside, loadState, saveState, lockJob, logLine, hashOf, readJson, writeJsonAtomic };
