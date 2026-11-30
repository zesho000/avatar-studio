'use strict';
// One-time AI index of a "My clips" folder (owner, 29 Nov 2026): file names like IMG_4821.mp4 say nothing, so an AI
// looks at each clip ONCE (3 frames side by side, 8 clips per call, the same free-first chain as the clip check:
// Gemini API key → Gemini web accounts → OpenLux → OpenRouter, the paid two only with verifyPaid) and writes a few
// search words ("ambulance, night, city street, flashing lights"). The words are saved in the folder itself
// (.heygen-clips-index.json, so the index travels with the folder), or in the tool's data folder when the folder is
// read-only. New or changed clips (other size or date) are indexed on the next run; the clips are never touched.
//   await indexFolder(dir, { env, log, verifyPaid, max, judge, onProgress, signal })
//     → { total, indexed, newNow, left, file, unavailable?, stopped? }   (signal: an AbortSignal; Stop acts before the next call)
//   loadIndex(dir) → { [relative path]: 'words' }
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const media = require('./media.js');
const { listFiles } = require('./sources/library.js');
const { makeJudge } = require('./verify-batch.js');

const NAME = '.heygen-clips-index.json';
const one = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

function fallbackFile(dir) {
  let data;
  try { data = require('../chrome.js').dataDir(); } catch { data = path.resolve(__dirname, '..', '..', 'data'); }
  return path.join(data, 'clip-index', `${crypto.createHash('sha1').update(path.resolve(dir)).digest('hex').slice(0, 16)}.json`);
}
const fileFor = dir => {
  const inFolder = path.join(dir, NAME);
  return fs.existsSync(inFolder) || !fs.existsSync(fallbackFile(dir)) ? inFolder : fallbackFile(dir);
};
function readIndex(dir) {
  for (const f of [path.join(dir, NAME), fallbackFile(dir)]) {
    try { const d = JSON.parse(fs.readFileSync(f, 'utf8')); if (d && d.clips) return d; } catch { /* none yet */ }
  }
  return { version: 1, clips: {} };
}
function writeIndex(dir, data) {
  for (const f of [fileFor(dir), fallbackFile(dir)]) {
    try {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(`${f}.tmp`, JSON.stringify(data, null, 1));
      fs.renameSync(`${f}.tmp`, f);
      return f;
    } catch { /* read-only folder: the tool's data folder next */ }
  }
  return '';
}

const stamp = st => `${st.size}:${Math.round(st.mtimeMs)}`;

function loadIndex(dir) {
  const d = readIndex(dir);
  return Object.fromEntries(Object.entries(d.clips).map(([rel, v]) => [rel, v.words || '']));
}

function describePrompt(items) {
  return [
    'Each image shows 3 frames of one stock video clip side by side. For each clip, write 6 to 12 short search words for',
    'what it shows: the main subject and objects, the action, the place, the time of day and weather, and the era or',
    'style (for example: "ambulance, night, city street, flashing lights, emergency, modern"). Only what is visible.',
    'Add "text" if there are burned-in words or captions, "talking" if a person talks to the camera, "cartoon" if it is',
    'animation or a 3D render.',
    '',
    ...items.map((it, k) => `Image ${k + 1}`),
    '',
    'Answer with ONLY this JSON, one entry per image, in order:',
    '{"results":[{"n":1,"words":"word, word, word"}]}',
  ].join('\n');
}

function readWords(answer, items) {
  const list = answer && Array.isArray(answer.results) ? answer.results : null;
  if (!list) throw Object.assign(new Error('the answer has no "results" list'), { retry: true });
  const byN = new Map(list.filter(r => r && typeof r === 'object').map(r => [Number(r.n), r]));
  const out = {};
  items.forEach((it, k) => {
    const w = one(byN.get(k + 1) && byN.get(k + 1).words, 300);
    if (w) out[it.id] = { ok: true, words: w };                     // no words: not indexed, tried again next time
  });
  return out;
}

async function indexFolder(dir, { env = process.env, log = () => {}, verifyPaid = false, max = Infinity, judge, deps,
  onProgress = () => {}, tmpDir, signal } = {}) {
  dir = path.resolve(String(dir || ''));
  if (!fs.existsSync(dir)) throw new Error(`the clip folder does not exist: ${dir}`);
  const files = listFiles(dir);
  const data = readIndex(dir);
  const todo = [];
  for (const abs of files) {
    const rel = path.relative(dir, abs);
    let st;
    try { st = fs.statSync(abs); } catch { continue; }
    const e = data.clips[rel];
    if (!e || e.stamp !== stamp(st)) todo.push({ abs, rel, stamp: stamp(st) });
  }
  const result = { total: files.length, indexed: files.length - todo.length, newNow: 0, left: todo.length, file: '' };
  if (!todo.length) { result.file = fileFor(dir); return result; }
  const now = todo.slice(0, Number.isFinite(max) && max > 0 ? max : todo.length);
  log(`my clips: ${todo.length} clip(s) not indexed yet in ${dir}; an AI looks at ${now.length} now (once per clip)`);
  const ai = judge || makeJudge({ env, verifyPaid, log, deps, prompt: describePrompt, read: readWords, label: 'clip index' });
  const work = tmpDir || fs.mkdtempSync(path.join(require('os').tmpdir(), 'clip-index-'));
  fs.mkdirSync(work, { recursive: true });
  try {
    for (let k = 0; k < now.length; k += 8) {
      // Stop: before the next call (the one running finishes, at most one AI call, and is saved)
      if (signal && signal.aborted) { result.stopped = true; log('my clips: index stopped (Stop pressed)'); break; }
      const batch = [];
      for (const t of now.slice(k, k + 8)) {
        const image = path.join(work, `${k + batch.length}.jpg`);
        try { await media.makeSheet(t.abs, image); batch.push({ ...t, id: t.rel, image, query: '', text: '' }); }
        catch (e) { log(`my clips: ${t.rel} could not be read (${one(e.message, 80)}), skipped`); }
      }
      if (!batch.length) continue;
      const r = await ai.check(batch.map(({ id, image, query, text }) => ({ id, image, query, text })));
      for (const b of batch) fs.rmSync(b.image, { force: true });
      if (r.unavailable) { result.unavailable = r.unavailable; log(`my clips: index stopped (${r.unavailable})`); break; }
      for (const b of batch) {
        const v = r.results && r.results[b.id];
        if (!v || !v.words) continue;
        data.clips[b.rel] = { stamp: b.stamp, words: v.words, by: r.provider, at: new Date().toISOString() };
        result.newNow++;
      }
      result.file = writeIndex(dir, data);                       // saved after every call: a stopped run loses nothing
      onProgress({ done: Math.min(k + 8, now.length), of: now.length });
    }
  } finally {
    try { fs.rmdirSync(work); } catch { /* not empty, or gone */ }
  }
  result.indexed += result.newNow;
  result.left = result.total - result.indexed;
  log(`my clips: ${result.newNow} clip(s) indexed now, ${result.indexed} of ${result.total} in all` +
    `${result.left ? `, ${result.left} left for the next run` : ''}`);
  return result;
}

module.exports = { indexFolder, loadIndex, describePrompt, readWords, NAME };
