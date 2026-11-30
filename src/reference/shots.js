'use strict';
// Shot types, free and local (ffmpeg + plain JS): how much of a video shows the presenter full screen, the presenter
// on one half (split screen), a still picture, or moving footage.
//
// One ffmpeg pass gives the scene cuts (shot length) and 2 frames a second as tiny grey pictures (64x36).
//   1. presenter template = the most repeated near-identical frame (the host's talking shot comes back again and again)
//   2. split template = the most repeated LEFT half (and the most repeated RIGHT half) among the other frames
//   3. the rest: still picture when the frame hardly changes, else moving footage
// A template only counts when it comes back in at least 2 separate visits, covers 2% of the frames and is tight, sharp
// and alive (see bestCluster), so a channel without a presenter gets 0 (not a random repeated b-roll shot).
// shortcut: the split test is left / right halves only; a 9:16 top / bottom split is not seen (add row halves if needed).
const M = require('./media.js');

const W = 64, H = 36, FPS = 2;
const DEFAULTS = {
  match: 24,      // mean abs grey difference (0-255) to a template that still counts as the same shot (tuned on 4 real videos)
  cut: 30,        // a bigger change between two frames (0.5 s apart) is a cut, not motion
  still: 2.5,     // median motion below this = a still picture (photo, slow zoom)
  minShare: 0.02, // a template must cover this share of the frames ...
  minVisits: 2,   // ... in this many separate visits
  flat: 8,        // frames with less contrast than this (black, fades, plain colour) never become a template
  alive: 1.5,     // a template whose matches hardly differ (spread below this) is a re-used still picture, not a person talking
  candidates: 400,
};

// mean abs difference of two frames over columns [x0, x1); gives up (returns Infinity) once it is surely over `limit`
function diff(a, ao, b, bo, x0, x1, limit = Infinity) {
  const n = (x1 - x0) * H;
  const stop = limit * n;
  let s = 0;
  for (let y = 0; y < H; y++) {
    const r = y * W;
    for (let x = x0; x < x1; x++) s += Math.abs(a[ao + r + x] - b[bo + r + x]);
    if (s > stop) return Infinity;
  }
  return s / n;
}

// grey spread (standard deviation) of a frame over columns [x0, x1)
function contrast(f, o, x0, x1) {
  let s = 0, s2 = 0;
  for (let y = 0; y < H; y++) for (let x = x0; x < x1; x++) { const v = f[o + y * W + x]; s += v; s2 += v * v; }
  const n = (x1 - x0) * H, m = s / n;
  return Math.sqrt(Math.max(0, s2 / n - m * m));
}

const visitsOf = (hit, gap = 1) => {
  // runs of hits; a gap of `gap` frames (0.5 s) inside a run is bridged
  const runs = [];
  let start = -1, last = -1;
  for (let i = 0; i < hit.length; i++) {
    if (!hit[i]) continue;
    if (start >= 0 && i - last <= gap + 1) { last = i; continue; }
    if (start >= 0) runs.push([start, last]);
    start = last = i;
  }
  if (start >= 0) runs.push([start, last]);
  return runs;
};

// The most repeated near-identical picture over columns [x0, x1) among the frames with ok[i]:
// → { hit: Uint8Array, count, visits } (count 0 when nothing qualifies)
function bestCluster(buf, n, ok, x0, x1, o) {
  const pool = [];
  for (let i = 0; i < n; i++) if (ok[i] && contrast(buf, i * W * H, x0, x1) >= o.flat) pool.push(i);
  const none = { hit: new Uint8Array(n), count: 0, visits: 0 };
  if (!pool.length) return none;
  const step = Math.max(1, Math.floor(pool.length / o.candidates));
  const fs = W * H;
  let best = -1, bestCount = 0;
  for (let k = 0; k < pool.length; k += step) {
    const c = pool[k];
    let count = 0;
    for (let i = 0; i < n; i++) if (ok[i] && diff(buf, i * fs, buf, c * fs, x0, x1, o.match) < o.match) count++;
    if (count > bestCount) { bestCount = count; best = c; }
  }
  // refine: the template becomes the average of its matches (the presenter moves a little while talking)
  const tpl = new Float64Array(fs);
  let m = 0;
  for (let i = 0; i < n; i++) {
    if (!ok[i] || diff(buf, i * fs, buf, best * fs, x0, x1, o.match) >= o.match) continue;
    for (let p = 0; p < fs; p++) tpl[p] += buf[i * fs + p];
    m++;
  }
  for (let p = 0; p < fs; p++) tpl[p] /= m;
  const hit = new Uint8Array(n);
  let count = 0;
  const ds = [];
  for (let i = 0; i < n; i++) {
    if (!ok[i]) continue;
    const d = diff(buf, i * fs, tpl, 0, x0, x1, o.match);
    if (d < o.match) { hit[i] = 1; count++; ds.push(d); }
  }
  const visits = visitsOf(hit).length;
  ds.sort((a, b) => a - b);
  const info = { count, visits, spread: M.round2(ds[ds.length >> 1] || 0), contrast: M.round2(contrast(tpl, 0, x0, x1)) };
  // a real template is tight (its matches sit close to it) and sharp; a loose blur of many dark or plain shots is not;
  // and it is alive (the presenter talks and moves a little)
  if (count < Math.max(2, o.minShare * n) || visits < o.minVisits || info.spread > o.match / 2 || info.spread < o.alive || info.contrast < 2 * o.flat) return { ...none, info };
  return { hit, ...info };
}

// Pure: classify n grey frames (W x H, FPS a second) in `buf`. Tested offline.
function classify(buf, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const fs = W * H;
  const n = Math.floor(buf.length / fs);
  if (!n) return null;
  const all = new Uint8Array(n).fill(1);

  const full = bestCluster(buf, n, all, 0, W, o);
  const rest = all.map((_, i) => (full.hit[i] ? 0 : 1));
  const left = bestCluster(buf, n, rest, 0, W / 2, o);
  const right = bestCluster(buf, n, rest, W / 2, W, o);
  // a half-template whose other half ALSO repeats is a whole repeated shot, not a split screen
  const side = new Uint8Array(n);
  for (const [h, ox0, ox1] of [[left, W / 2, W], [right, 0, W / 2]]) {
    if (!h.count || otherHalfRepeats(buf, h.hit, ox0, ox1, o)) continue;
    for (let i = 0; i < n; i++) if (h.hit[i]) side[i] = 1;
  }

  // motion between frames 0.5 s apart; cuts are left out
  const mot = new Float64Array(n);
  for (let i = 0; i < n - 1; i++) mot[i] = diff(buf, i * fs, buf, (i + 1) * fs, 0, W);
  mot[n - 1] = n > 1 ? mot[n - 2] : 0;
  const kind = new Array(n);
  let still = 0, moving = 0;
  for (let i = 0; i < n; i++) {
    if (full.hit[i]) { kind[i] = 'full'; continue; }
    if (side[i]) { kind[i] = 'side'; continue; }
    const win = [];
    for (let j = Math.max(0, i - 2); j <= Math.min(n - 1, i + 2); j++) if (mot[j] <= o.cut) win.push(mot[j]);
    win.sort((a, b) => a - b);
    const med = win.length ? win[win.length >> 1] : Infinity;   // only cuts around it: a fast montage, moving
    if (med < o.still) { kind[i] = 'still'; still++; } else { kind[i] = 'moving'; moving++; }
  }
  const pres = kind.map(k => (k === 'full' || k === 'side' ? 1 : 0));
  const runs = visitsOf(pres);
  const sideCount = side.reduce((a, b) => a + b, 0);
  const pct = c => Math.round((1000 * c) / n) / 10;
  return {
    frames: n,
    seconds: n / FPS,
    presenterFullPct: pct(full.count),
    presenterSidePct: pct(sideCount),
    stillPct: pct(still),
    movingPct: pct(moving),
    presenterVisits: runs.length,
    presenterSecondsEach: runs.length ? M.round2(runs.reduce((s, [a, b]) => s + (b - a + 1), 0) / runs.length / FPS) : 0,
    kind,
  };
}

function otherHalfRepeats(buf, hit, x0, x1, o) {
  const fs = W * H;
  const idx = [];
  for (let i = 0; i < hit.length; i++) if (hit[i]) idx.push(i);
  if (idx.length < 2) return false;
  // how often a hit's other half matches the other half of a hit in a DIFFERENT visit (a split's other half changes)
  let same = 0, tried = 0;
  const step = Math.max(1, Math.floor(idx.length / 60));
  for (let a = 0; a < idx.length; a += step) {
    for (let b = a + step; b < idx.length; b += step) {
      if (idx[b] - idx[a] < 20) continue;
      tried++;
      if (diff(buf, idx[a] * fs, buf, idx[b] * fs, x0, x1, o.match) < o.match) same++;
    }
  }
  return tried > 0 && same / tried > 0.5;
}

// One ffmpeg pass over a video: the scene cuts (as sceneCuts in media.js) and FPS tiny grey frames.
// → { buf, cuts, seconds }
async function framesOf(videoPath, opts = {}) {
  const { ffmpeg = 'ffmpeg', signal, timeoutMs = 1800000, threshold = 0.3, minGap = 0.4 } = opts;
  const times = [];
  const { stdout } = await M.run(ffmpeg, ['-hide_banner', '-nostats', '-i', videoPath, '-an', '-sn', '-filter_complex',
    `[0:v]split=2[a][b];[a]select='gt(scene,${threshold})',showinfo[c];[b]fps=${FPS},scale=${W}:${H}:flags=area,format=gray[d]`,
    '-map', '[c]', '-f', 'null', '-', '-map', '[d]', '-f', 'rawvideo', 'pipe:1'], {
    binary: true, signal, timeoutMs,
    onErr: line => {
      if (!/Parsed_showinfo/.test(line)) return;
      const m = line.match(/pts_time:\s*([\d.]+)/);
      if (m) times.push(Number(m[1]));
    },
  });
  const n = Math.floor(stdout.length / (W * H));
  if (!n) throw new Error('ffmpeg gave no frames');
  return { buf: stdout.subarray(0, n * W * H), cuts: M.cutsOf(times, minGap), seconds: n / FPS };
}

// Presenter visits inside each part of a pooled classification (parts = frame counts in order).
function visitsPerPart(kind, parts) {
  const out = [];
  let at = 0;
  for (const len of parts) {
    out.push(visitsOf(kind.slice(at, at + len).map(k => (k === 'full' || k === 'side' ? 1 : 0))).length);
    at += len;
  }
  return out;
}

// shotTypes(videoPath, opts) → { presenterFullPct, presenterSidePct, stillPct, movingPct, presenterVisits,
//   presenterSecondsEach, shotSeconds, seconds, parts: [{ seconds, cuts, visits }] }
// videoPath may be an array: the videos' frames are pooled, so ONE presenter template is found over all of them
// (a 75 s sample alone often shows the presenter only once; 3 samples of one channel together show it 5-10 times).
// opts: ffmpeg ('ffmpeg' or [node, script]), signal, timeoutMs, threshold (scene cut, 0.3), minGap (0.4), and any of DEFAULTS.
async function shotTypes(videoPath, opts = {}) {
  const paths = Array.isArray(videoPath) ? videoPath : [videoPath];
  const parts = await Promise.all(paths.map(p => framesOf(p, opts)));
  const r = classify(Buffer.concat(parts.map(p => p.buf)), opts);
  const visits = visitsPerPart(r.kind, parts.map(p => p.buf.length / (W * H)));
  const shots = parts.reduce((s, p) => s + p.cuts.length + 1, 0);
  const { kind, frames, ...out } = r;
  return {
    ...out,
    shotSeconds: M.round2(r.seconds / shots),
    parts: parts.map((p, k) => ({ seconds: p.seconds, cuts: p.cuts, visits: visits[k] })),
  };
}

module.exports = { shotTypes, framesOf, classify, visitsPerPart, W, H, FPS, DEFAULTS };
