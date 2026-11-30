'use strict';
// SRT read/write, and the splitter that turns word times into short caption lines:
// about 5 to 12 words each, ending at natural pauses (sentence ends, commas, breaths).

const pad = (n, w = 2) => String(n).padStart(w, '0');

function toTs(sec) {
  let ms = Math.max(0, Math.round(Number(sec) * 1000));
  const h = Math.floor(ms / 3600000); ms %= 3600000;
  const m = Math.floor(ms / 60000); ms %= 60000;
  const s = Math.floor(ms / 1000); ms %= 1000;
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

function fromTs(ts) {
  const m = String(ts).trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[,.](\d{1,3}))?$/);
  if (!m) return NaN;
  return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (m[4] ? +m[4].padEnd(3, '0') / 1000 : 0);
}

function parseSrt(text) {
  const cues = [];
  for (const block of String(text).replace(/^﻿/, '').replace(/\r/g, '').split(/\n\s*\n/)) {
    const lines = block.split('\n').filter(l => l.trim());
    const ti = lines.findIndex(l => l.includes('-->'));
    if (ti < 0) continue;
    const [a, b] = lines[ti].split('-->').map(s => s.trim().split(/\s+/)[0]);
    const start = fromTs(a), end = fromTs(b);
    const txt = lines.slice(ti + 1).join(' ').replace(/\s+/g, ' ').trim();
    if (isFinite(start) && isFinite(end) && txt) cues.push({ start, end, text: txt });
  }
  return cues;
}

const buildSrt = cues => cues.map((c, i) => `${i + 1}\n${toTs(c.start)} --> ${toTs(c.end)}\n${c.text}\n`).join('\n');

// ---------- words -> caption lines ----------
const STRONG = /[.!?…。！？]["'”’»)\]]*$/;                 // sentence end
const MEDIUM = /[,;:—–،؛、，；：]["'”’»)\]]*$/;              // clause end
const ABBREV = /^(mr|mrs|ms|dr|st|jr|sr|vs|etc|mt|no|[a-z])\.$/i;
const CONJ = new Set(['and', 'but', 'or', 'so', 'because', 'which', 'who', 'whom', 'whose', 'that', 'when', 'while',
  'where', 'whereas', 'if', 'though', 'although', 'unless', 'until', 'since', 'as', 'then', 'yet', 'nor', 'before',
  'after', 'once']);
const PREP = new Set(['in', 'on', 'at', 'into', 'onto', 'from', 'with', 'without', 'for', 'about', 'through', 'over',
  'under', 'between', 'against', 'during', 'toward', 'towards', 'behind', 'beyond', 'across', 'around', 'like', 'near',
  'inside', 'outside', 'upon']);
const NO_END = new Set(['a', 'an', 'the', 'my', 'your', 'his', 'her', 'its', 'our', 'their', 'this', 'these', 'those',
  'to', 'of', 'and', 'but', 'or', 'nor', 'in', 'on', 'at', 'for', 'with', 'from', 'by', 'as', 'i', 'is', 'was', 'were',
  'are', 'am', 'be', 'been', 'not', 'very', 'than', 'into', 'onto', 'upon', 'which', 'who', 'whose', 'if', 'when',
  'while', 'because', 'so']);
const bare = w => String(w).toLowerCase().replace(/[^\p{L}\p{N}']/gu, '').replace(/’/g, "'");

// Returns [{ start, end, text, first, last }]: first/last are indexes into words.
function wordsToLines(words, opts = {}) {
  const MIN = opts.minWords ?? 5, MAX = opts.maxWords ?? 12, IDEAL = opts.idealWords ?? 8;
  const HARD = opts.hardMaxWords ?? MAX + 3;        // never more words than this in one line
  const MAX_SEC = opts.maxSeconds ?? 6.5;           // lines longer than this on screen get a penalty
  const FORCE_GAP = opts.forceGap ?? 1.2;           // a silence this long always ends the line
  const joiner = opts.joiner ?? ' ';
  const n = words.length;
  if (!n) return [];

  // How good a break after word i is: 3 sentence end or long pause, 2 comma or short pause,
  // 1.5 before and/but/because..., 1 before in/with/from..., 0 in the middle of a phrase.
  const brk = new Float64Array(n), gap = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (i === n - 1) { brk[i] = 3; continue; }
    const t = String(words[i].w);
    gap[i] = Math.max(0, words[i + 1].start - words[i].end);
    let s = 0;
    if (STRONG.test(t) && !ABBREV.test(t)) s = 3;
    else if (MEDIUM.test(t)) s = 2;
    if (gap[i] >= 0.6) s = Math.max(s, 3);
    else if (gap[i] >= 0.3) s = Math.max(s, 2);
    if (s < 1) {
      const next = bare(words[i + 1].w);
      if (CONJ.has(next)) s = 1.5;
      else if (PREP.has(next)) s = 1;
    }
    brk[i] = s;
  }
  const endCost = s => (s >= 3 ? 0 : s >= 2 ? 1 : s >= 1.5 ? 2.5 : s >= 1 ? 3.5 : 7);

  // Dynamic programming: choose the line ends with the lowest total cost.
  const best = new Float64Array(n + 1).fill(Infinity), from = new Int32Array(n + 1).fill(-1);
  best[0] = 0;
  for (let k = 1; k <= n; k++) {                      // a line made of words j .. k-1
    let inner = 0;
    for (let j = k - 1; j >= 0 && k - j <= HARD; j--) {
      if (j < k - 1) {                                // the break after word j is now inside the line
        if (gap[j] >= FORCE_GAP) break;
        inner += brk[j] >= 3 ? 3 : brk[j] >= 2 ? 0.3 : 0;
      }
      const len = k - j, dur = words[k - 1].end - words[j].start;
      let c = endCost(brk[k - 1]) + inner + 0.04 * Math.abs(len - IDEAL);
      if (len < MIN) c += (MIN - len) * 1.3;
      if (len > MAX) c += (len - MAX) * 2.5;
      if (dur > MAX_SEC) c += (dur - MAX_SEC) * 1.5;
      if (brk[k - 1] < 2 && NO_END.has(bare(words[k - 1].w))) c += 3;
      if (best[j] + c < best[k]) { best[k] = best[j] + c; from[k] = j; }
    }
  }
  const spans = [];
  for (let k = n; k > 0; k = from[k]) spans.push([from[k], k - 1]);
  spans.reverse();
  // "simple—" + "hard" -> "simple—hard" (no space after a dash at the end of a word)
  const lineText = (a, b) => words.slice(a, b + 1).reduce((s, w, i) => (i === 0 ? w.w : s + (/[—–]$/.test(s) ? '' : joiner) + w.w), '').trim();
  return spans.map(([a, b]) => ({
    start: words[a].start,
    end: Math.max(words[b].end, words[a].start + 0.1),
    text: lineText(a, b),
    first: a,
    last: b,
  }));
}

module.exports = { toTs, fromTs, parseSrt, buildSrt, wordsToLines };
