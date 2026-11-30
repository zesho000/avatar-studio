// ============================================================
//  Read a job folder (docs/CONTRACT.md): input.json with defaults, the timeline, the word
//  times and the asset files. Missing fields fall back to defaults; nothing here throws for
//  a missing optional file.
// ============================================================
const fs = require('fs');
const path = require('path');

const LAYOUTS = ['full', 'corner', 'side', 'circle', 'mixed', 'mix'];
const CORNERS = ['bottom-right', 'bottom-left', 'top-right', 'top-left'];

const DEFAULTS = {
  images: { mode: 'single' },
  layout: {
    avatar: 'full',          // full | corner | side | circle | mixed (full and side in turn) | mix (full, corner, side, circle in turn)
    corner: 'bottom-right',  // corner and circle: bottom-right | bottom-left | top-right | top-left
    background: 'auto',      // auto (find a plain/green background) | green | none (never key) | "#RRGGBB"
    size: null,              // corner/circle size in % of canvas height (default depends on the layout)
    side: 'right',           // side layout: right | left (portrait canvas: bottom | top)
    sideWidth: 40,           // side layout: avatar panel width in %
    fill: '#F4F1EA',         // circle with removed background: colour inside the bubble
    border: '#FFFFFF',       // frame / ring colour ("" = no frame)
    fade: 0.25,              // seconds: corner/circle avatar fades in and out
  },
  captions: {
    on: true,
    font: 'Anton',           // a name from fonts/fonts.json or a path to a .ttf/.otf
    size: 64,                // pixels on a 1080p canvas (scales with the canvas)
    color: '#FFFFFF',
    highlight: '#F7A600',    // the word being spoken
    position: 'bottom',      // top | middle | bottom | a number = % from the top
    style: 'word',           // word (a few words, each pops in as spoken) | line (a whole phrase at once)
    uppercase: false,
    outline: 'thin',         // none | thin | medium (dark edge for reading on bright pictures)
    shadow: true,
  },
  canvas: { width: 1920, height: 1080, fps: 30 },
  render: {
    crf: 20,                 // final quality (lower = better, bigger)
    preset: 'veryfast',      // x264 speed preset of the final encode
    // clips made at the same time: at the final render nothing else runs, so every logical core (up to 12);
    // render.maxParallel (or concurrency) sets it by hand
    concurrency: Math.min(12, require('os').availableParallelism()),
    motion: 1,               // image zoom/pan strength (0 = still images, 1 = normal, 2 = stronger)
    direct: true,            // whole video: clips at final quality with captions on, joined without re-encoding
  },
};

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function merge(base, over) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    if (v === undefined || v === null) continue;
    out[k] = isObj(v) && isObj(base?.[k]) ? merge(base[k], v) : v;
  }
  return out;
}

// "layout.avatar=corner" style overrides (from the CLI or the main tool)
function applySets(obj, sets) {
  const out = JSON.parse(JSON.stringify(obj || {}));
  for (const [key, raw] of Object.entries(sets || {})) {
    let v = raw;
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch {} }
    const parts = key.split('.');
    let o = out;
    for (const p of parts.slice(0, -1)) { if (!isObj(o[p])) o[p] = {}; o = o[p]; }
    o[parts[parts.length - 1]] = v;
  }
  return out;
}

const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } };
const num = (v, d) => (Number.isFinite(+v) ? +v : d);
const even = (v) => Math.max(2, Math.round(v / 2) * 2);

function settings(input) {
  const s = merge(DEFAULTS, input);
  s.canvas.width = even(num(s.canvas.width, 1920));
  s.canvas.height = even(num(s.canvas.height, 1080));
  s.canvas.fps = Math.min(120, Math.max(1, num(s.canvas.fps, 30)));
  const L = s.layout;
  L.avatar = LAYOUTS.includes(String(L.avatar).toLowerCase()) ? String(L.avatar).toLowerCase() : 'full';
  L.corner = CORNERS.includes(String(L.corner).toLowerCase()) ? String(L.corner).toLowerCase() : 'bottom-right';
  // mixed copies @EliasYoderAmish: side slots put the presenter on the left half unless set otherwise
  if (L.avatar === 'mixed') {
    if (input?.layout?.side === undefined) L.side = 'left';
    if (input?.layout?.sideWidth === undefined) L.sideWidth = 50;
  }
  L.sideWidth = Math.min(60, Math.max(25, num(L.sideWidth, 40)));
  L.fade = Math.min(1, Math.max(0, num(L.fade, 0.25)));
  const C = s.captions;
  C.on = C.on !== false && C.on !== 'false';
  C.style = String(C.style).toLowerCase() === 'line' ? 'line' : 'word';
  C.size = Math.min(200, Math.max(16, num(C.size, 64)));
  const R = s.render;
  R.crf = Math.min(35, Math.max(10, num(R.crf, 20)));
  R.concurrency = Math.min(12, Math.max(1, Math.round(num(R.maxParallel ?? R.concurrency, DEFAULTS.render.concurrency))));
  R.motion = Math.min(3, Math.max(0, num(R.motion, 1)));
  return s;
}

// timeline: plan/timeline.json (the contract) or timeline.json at the job root (old jobs)
function loadTimeline(dir) {
  const raw = readJson(path.join(dir, 'plan', 'timeline.json'), null) || readJson(path.join(dir, 'timeline.json'), []);
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.slots) ? raw.slots : [];
  const slots = [];
  list.forEach((s, idx) => {
    if (!s || typeof s !== 'object') return;
    const start = num(s.start, NaN);
    let end = num(s.end, NaN);
    if (!Number.isFinite(end) && Number.isFinite(start)) end = start + num(s.dur, 0);
    if (!Number.isFinite(start) || !(end > start)) return;
    const kind = ['avatar', 'image', 'stock'].includes(String(s.kind).toLowerCase()) ? String(s.kind).toLowerCase() : 'image';
    slots.push({ i: Number.isInteger(+s.i) ? +s.i : idx, kind, start, end, dur: end - start, text: s.text || '' });
  });
  return slots.sort((a, b) => a.start - b.start);
}

// words: voice/words.json; if missing, spread the SRT cues' words over each cue
function loadWords(dir) {
  const raw = readJson(path.join(dir, 'voice', 'words.json'), null);
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.words) ? raw.words : null;
  if (list) {
    return { source: 'words.json', words: list.map((w) => ({ w: String(w.w ?? w.word ?? w.text ?? '').trim(), start: num(w.start, NaN), end: num(w.end, NaN) }))
      .filter((w) => w.w && Number.isFinite(w.start)) };
  }
  const srtFile = path.join(dir, 'voice', 'voiceover.srt');
  if (!fs.existsSync(srtFile)) return { source: 'none', words: [] };
  const toSec = (t) => { const m = t.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 10 ** m[4].length : NaN; };
  const words = [];
  for (const block of fs.readFileSync(srtFile, 'utf8').split(/\r?\n\s*\r?\n/)) {
    const lines = block.trim().split(/\r?\n/);
    const tl = lines.findIndex((l) => l.includes('-->'));
    if (tl < 0) continue;
    const [a, b] = lines[tl].split('-->').map(toSec);
    const ws = lines.slice(tl + 1).join(' ').replace(/<[^>]+>/g, '').split(/\s+/).filter(Boolean);
    if (!ws.length || !(b > a)) continue;
    const total = ws.reduce((n, w) => n + w.length + 1, 0);
    let t = a;
    for (const w of ws) { const d = ((b - a) * (w.length + 1)) / total; words.push({ w, start: t, end: t + d }); t += d; }
  }
  return { source: 'voiceover.srt', words };
}

const IMG_EXT = ['png', 'jpg', 'jpeg', 'webp'];
const VID_EXT = ['mp4', 'mov', 'm4v', 'webm', 'mkv'];
function findFile(folder, base, exts) {
  for (const e of exts) {
    for (const name of [`${base}.${e}`, `${base}.${e.toUpperCase()}`]) {
      const f = path.join(folder, name);
      if (fs.existsSync(f) && fs.statSync(f).size > 0) return f;
    }
  }
  return null;
}

function loadJob(jobDir, sets = {}) {
  const dir = path.resolve(jobDir);
  if (!fs.existsSync(dir)) throw new Error(`Job folder not found: ${dir}`);
  const input = applySets(readJson(path.join(dir, 'input.json'), {}), sets);
  const s = settings(input);
  const voice = findFile(path.join(dir, 'voice'), 'voiceover', ['mp3', 'wav', 'm4a', 'aac']);
  const subImages = (i) => {
    const folder = path.join(dir, 'images');
    if (!fs.existsSync(folder)) return [];
    const re = new RegExp(`^img_${i}_(\\d+)\\.(${IMG_EXT.join('|')})$`, 'i');
    return fs.readdirSync(folder).map((f) => { const m = f.match(re); return m ? { sub: +m[1], file: path.join(folder, f) } : null; })
      .filter(Boolean).sort((a, b) => a.sub - b.sub).map((x) => x.file);
  };
  return {
    dir,
    input,
    s,
    voice,
    timeline: loadTimeline(dir),
    words: loadWords(dir),
    assets: {
      image: (i) => findFile(path.join(dir, 'images'), `img_${i}`, IMG_EXT),
      subImages,
      stock: (i) => findFile(path.join(dir, 'stock'), `stk_${i}`, VID_EXT),
      avatar: (i) => findFile(path.join(dir, 'avatar'), `avatar_${i}`, VID_EXT),
    },
  };
}

module.exports = { loadJob, DEFAULTS, LAYOUTS };
