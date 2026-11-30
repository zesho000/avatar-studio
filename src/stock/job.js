'use strict';
// Job folder helpers for the stock part: read input.json / plan files, write log.txt,
// keep the manifest (stock/stock.json) and the credits list (stock/CREDITS.txt).
const fs = require('fs');
const path = require('path');
const { textQuery } = require('./queries.js');

const DEFAULT_CANVAS = { width: 1920, height: 1080, fps: 30 };

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

const num = v => (typeof v === 'number' ? v : parseFloat(v));
const even = n => Math.max(2, 2 * Math.round(n / 2));        // libx264 / yuv420p need even sizes

function readCanvas(input) {
  const c = (input && input.canvas) || {};
  const w = num(c.width), h = num(c.height), fps = num(c.fps);
  return {
    width: even(w > 0 ? w : DEFAULT_CANVAS.width),
    height: even(h > 0 ? h : DEFAULT_CANVAS.height),
    fps: fps > 0 && fps <= 120 ? fps : DEFAULT_CANVAS.fps,
  };
}

// First file that exists: plan/<name> (contract), else <name> in the job root (older heygen-studio jobs).
function planFile(jobDir, name) {
  for (const f of [path.join(jobDir, 'plan', name), path.join(jobDir, name)]) if (fs.existsSync(f)) return f;
  return null;
}

// → { input, canvas, slots: [{ i, dur, start, text, query, alt }], warnings: [] }
function loadJob(jobDir) {
  const warnings = [];
  const input = readJson(path.join(jobDir, 'input.json'), null);
  if (!input) warnings.push('input.json not found, using the default canvas 1920x1080 at 30 fps');
  const canvas = readCanvas(input || {});

  const tlFile = planFile(jobDir, 'timeline.json');
  const timeline = tlFile ? readJson(tlFile, null) : null;
  if (!Array.isArray(timeline)) throw new Error(`plan/timeline.json is missing or is not a list (job: ${jobDir})`);
  if (tlFile !== path.join(jobDir, 'plan', 'timeline.json')) warnings.push('using timeline.json from the job root (old layout)');

  const kwFile = planFile(jobDir, 'keywords.json');
  const kwList = kwFile ? readJson(kwFile, null) : null;
  if (!Array.isArray(kwList)) warnings.push('plan/keywords.json not found, queries are made from the slot text');
  const kwByI = new Map();
  for (const k of Array.isArray(kwList) ? kwList : []) {
    if (!k || k.i === undefined || k.i === null) continue;
    const altRaw = Array.isArray(k.alt) ? k.alt : Array.isArray(k.alts) ? k.alts : [];
    kwByI.set(Number(k.i), {
      query: String(k.query || k.q || '').trim(),
      alt: altRaw.map(a => String(a || '').trim()).filter(Boolean),
      parts: Array.isArray(k.parts) ? k.parts : [],
    });
  }

  // the voice's word times (voice/words.json [{ w, start, end }]): a sentence part's own spoken words for the AI check
  const spoken = readJson(path.join(jobDir, 'voice', 'words.json'), null);
  const wordsIn = (a, b) => !Array.isArray(spoken) ? '' : spoken
    .filter(x => x && typeof x.w === 'string' && (num(x.start) + num(x.end)) / 2 >= a && (num(x.start) + num(x.end)) / 2 < b)
    .map(x => x.w).join(' ').trim();

  const slots = [];
  timeline.forEach((s, idx) => {
    if (!s || s.kind !== 'stock') return;
    const i = Number.isFinite(Number(s.i)) && s.i !== null && s.i !== '' ? Number(s.i) : idx;
    let dur = num(s.dur);
    if (!(dur > 0)) dur = num(s.end) - num(s.start);
    if (!(dur > 0)) { warnings.push(`slot ${i}: no usable "dur", skipped`); return; }
    const kw = kwByI.get(i) || { query: '', alt: [] };
    let query = kw.query;
    if (!query) {
      query = textQuery(s.text);
      warnings.push(`slot ${i}: no keyword in plan/keywords.json, using "${query}" from the slot text`);
    }
    // Frames the same way the plan and render parts count them: round(end * fps) - round(start * fps)
    // (the plan puts every cut on a frame boundary), else round(dur * fps).
    const st = num(s.start), en = num(s.end);
    let frames = Number.isFinite(st) && Number.isFinite(en) && en > st ? Math.round(en * canvas.fps) - Math.round(st * canvas.fps) : 0;
    if (!(frames > 0)) frames = Math.max(1, Math.round(dur * canvas.fps));
    const slot = { i, dur: Math.round(dur * 1000) / 1000, frames, start: num(s.start) || 0, text: String(s.text || ''), query, alt: kw.alt };
    // The plan's sentence parts (keywords.json "parts", 29 Nov 2026): one clip per part, each change on a sentence end.
    // Used only when there are 2+ parts that tile the slot frame-exactly; otherwise one clip for the whole slot.
    if (kw.parts && kw.parts.length > 1) {
      const fr = t => Math.round(num(t) * canvas.fps);
      const parts = kw.parts.map((p, n) => ({
        sub: p && p.sub !== undefined ? p.sub : n, frames: fr(p && p.end) - fr(p && p.start),
        query: String((p && p.query) || '').trim() || query,
        alt: (Array.isArray(p && p.alt) ? p.alt : []).map(a => String(a || '').trim()).filter(Boolean),
        text: p ? wordsIn(num(p.start), num(p.end)) : '',
      }));
      const tiles = parts.every(p => p.frames > 0) && fr(kw.parts[0].start) === fr(st) &&
        fr(kw.parts[kw.parts.length - 1].end) === fr(en) && parts.reduce((a, p) => a + p.frames, 0) === frames;
      if (tiles) slot.parts = parts.map(p => ({ ...p, dur: Math.round(p.frames / canvas.fps * 1000) / 1000 }));
      else warnings.push(`slot ${i}: its parts do not cover the slot exactly, one clip for the whole slot`);
    }
    slots.push(slot);
  });
  // the story's topic and setting (plan/style.json), for the strict Gemini check of every clip
  const styleFile = planFile(jobDir, 'style.json');
  const st = (styleFile && readJson(styleFile, null)) || {};
  const story = { topic: String(st.topic || ''), setting: String(st.setting || '') };
  return { input: input || {}, canvas, slots, warnings, story };
}

function stamp(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// log(msg): one plain line appended to <job>/log.txt (newest last), also printed and sent to onLog.
function makeLogger(jobDir, { quiet = false, onLog } = {}) {
  const file = path.join(jobDir, 'log.txt');
  return function log(msg) {
    const line = `${stamp()} [stock] ${msg}`;
    try { fs.appendFileSync(file, `${line}\n`); } catch { /* the log must never stop the work */ }
    if (!quiet) console.log(line);
    if (typeof onLog === 'function') { try { onLog(line); } catch { /* ignore */ } }
  };
}

// For the CLI and tests: read KEY=value lines from a .env file into `target` without overwriting.
// Returns the names that were loaded (never the values).
function loadDotEnv(file, target = process.env) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const names = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    if (!v || target[m[1]]) continue;
    target[m[1]] = v;
    names.push(m[1]);
  }
  return names;
}

const fmtTime = s => {
  const t = Math.max(0, Math.round(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

function writeCredits(stockDir, entries, licenses) {
  const list = Object.values(entries).filter(e => e && e.file).sort((a, b) => a.i - b.i)
    .flatMap(e => (Array.isArray(e.parts) && e.parts.length ? e.parts.map(p => ({ ...p, file: e.file, i: `${e.i}.${p.sub}` })) : [e]));
  const lines = [
    'Stock clips used in this video',
    '==============================',
    '',
  ];
  const used = [...new Set(list.map(e => e.source))];
  for (const s of used) lines.push(`${licenses[s] ? licenses[s].label : s}: ${licenses[s] ? licenses[s].license : ''}`);
  if (used.includes('youtube')) {
    lines.push('', 'WARNING: clips from YouTube are not free to reuse unless the video says so.',
      'Check each YouTube video below (license, description) or ask the owner before you publish.');
  }
  lines.push('');
  for (const e of list) {
    const at = e.source === 'youtube' ? `, used ${fmtTime(e.sourceFrom)}-${fmtTime(e.sourceFrom + e.sourceLen)}` : '';
    lines.push(`${path.basename(e.file)}  (slot ${e.i}, ${e.dur}s)  ${e.sourceLabel || e.source} ${e.id}: "${e.title || ''}"${e.author ? ` by ${e.author}` : ''}${at}`);
    lines.push(`    ${e.url}${e.authorUrl ? `   (author: ${e.authorUrl})` : ''}`);
  }
  fs.writeFileSync(path.join(stockDir, 'CREDITS.txt'), `${lines.join('\n')}\n`);
}

module.exports = { DEFAULT_CANVAS, readJson, writeJson, readCanvas, loadJob, makeLogger, loadDotEnv, writeCredits, stamp };
