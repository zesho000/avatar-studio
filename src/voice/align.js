'use strict';
// Put the script's exact words onto the times we heard (Whisper, or ai33's transcript), so the captions show the
// script's spelling, names and punctuation ("sixteen", not "16"; "Lapp", not "lap").
const { tokenizeScript, norm } = require('./text.js');
const { fixTimes } = require('./words.js');

const NEAR = 1, SUB = 2, GAP = 2, INF = 0x3fffffff;

function lev(a, b) {
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

// "16" ~ "sixteen", "lap" ~ "lapp", "maam" ~ "mam"
function near(a, b) {
  if (!a || !b) return false;
  if (/\d/.test(a) || /\d/.test(b)) return true;
  if (Math.min(a.length, b.length) < 2) return false;
  return lev(a, b) <= Math.max(1, Math.floor(Math.max(a.length, b.length) / 3));
}

// script: the text that was spoken. heard: [{ w, start, end }].
// Returns { words, ratio } (ratio = share of script words that were clearly heard), or null when the audio does not
// follow the script (ratio below minRatio).
function alignToScript(script, heard, { minRatio = 0.6 } = {}) {
  const ref = tokenizeScript(script);
  const n = ref.length, m = (heard || []).length;
  if (!n || !m) return null;
  const rn = ref.map(norm), hn = heard.map(w => norm(w.w));
  const cache = new Map();
  const cost = (i, j) => {
    const a = rn[i], b = hn[j];
    if (a === b) return 0;
    const key = `${a}\u0000${b}`;
    let c = cache.get(key);
    if (c === undefined) { c = near(a, b) ? NEAR : SUB; cache.set(key, c); }
    return c;
  };

  // Edit-distance alignment inside a band around the diagonal (fast for long scripts).
  const W = Math.max(80, Math.abs(n - m) + 80);
  const lo = new Int32Array(n + 1), hi = new Int32Array(n + 1), off = new Int32Array(n + 1);
  let cells = 0;
  for (let i = 0; i <= n; i++) {
    const c = Math.round(i * m / n);
    lo[i] = Math.max(0, c - W); hi[i] = Math.min(m, c + W);
    off[i] = cells; cells += hi[i] - lo[i] + 1;
  }
  const dir = new Uint8Array(cells);                // 0 = pair, 1 = script word not heard, 2 = extra heard word
  let prev = new Int32Array(m + 1).fill(INF), cur = new Int32Array(m + 1).fill(INF);
  for (let j = lo[0]; j <= hi[0]; j++) { prev[j] = j * GAP; dir[off[0] + j - lo[0]] = 2; }
  for (let i = 1; i <= n; i++) {
    for (let j = lo[i]; j <= hi[i]; j++) {
      let best = INF, d = 1;
      if (prev[j] < INF) { best = prev[j] + GAP; d = 1; }
      if (j > 0 && prev[j - 1] < INF) { const v = prev[j - 1] + cost(i - 1, j - 1); if (v <= best) { best = v; d = 0; } }
      if (j > lo[i] && cur[j - 1] < INF) { const v = cur[j - 1] + GAP; if (v < best) { best = v; d = 2; } }
      cur[j] = best;
      dir[off[i] + j - lo[i]] = d;
    }
    for (let j = lo[i - 1]; j <= hi[i - 1]; j++) prev[j] = INF;
    [prev, cur] = [cur, prev];
  }

  const out = ref.map(w => ({ w, start: NaN, end: NaN }));
  let good = 0;
  for (let i = n, j = m; i > 0 || j > 0;) {
    const d = i === 0 ? 2 : dir[off[i] + j - lo[i]];
    if (d === 0) {
      out[i - 1].start = heard[j - 1].start; out[i - 1].end = heard[j - 1].end;
      if (cost(i - 1, j - 1) <= NEAR) good++;
      i--; j--;
    } else if (d === 1) i--;
    else j--;
  }
  const ratio = good / n;
  if (ratio < minRatio) return { words: null, ratio };

  // Script words that were not heard get a share of the time around them (by length).
  for (let i = 0; i < n;) {
    if (!isNaN(out[i].start)) { i++; continue; }
    let k = i;
    while (k < n && isNaN(out[k].start)) k++;
    const before = i > 0 ? out[i - 1] : null, after = k < n ? out[k] : null;
    const count = k - i, need = 0.08 * count;
    let a = before ? before.end : Math.max(0, (after ? after.start : 0) - 0.3 * count);
    let b = after ? after.start : a + 0.3 * count;
    if (b - a < need && before) { a = Math.min(a, (before.start + before.end) / 2); before.end = a; }
    if (b - a < need && after) { b = Math.max(b, (after.start + after.end) / 2); after.start = b; }
    const lens = []; for (let t = i; t < k; t++) lens.push(Math.max(1, rn[t].length));
    const sum = lens.reduce((x, y) => x + y, 0);
    let t0 = a;
    for (let t = i; t < k; t++) {
      const d = (b - a) * lens[t - i] / sum;
      out[t].start = t0; out[t].end = t0 + d; t0 += d;
    }
    i = k;
  }
  return { words: fixTimes(out), ratio };
}

module.exports = { alignToScript };
