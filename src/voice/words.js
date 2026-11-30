'use strict';
// Word list helpers. A word is { w, start, end } with times in seconds; w keeps its punctuation ("floor,").

const HAS_TEXT = /[\p{L}\p{N}]/u;
const CONT = /^[-'’.,!?;:…)\]}"”»%]/;   // pieces that belong to the word before them

// Join pieces that are not words of their own onto the word before them: a lone "—", and (with useSpaces, for
// Whisper output where every new word starts with a space) pieces like "-soaked" or "'s".
function mergePieces(list, { useSpaces = false } = {}) {
  const out = [];
  for (const x of list || []) {
    const raw = String(x.w ?? x.text ?? x.word ?? '');
    const lead = /^\s/.test(raw);
    const w = raw.replace(/\s+/g, ' ').trim();
    if (!w) continue;
    const prev = out[out.length - 1];
    const start = Number(x.start), end = Number(x.end);
    if (prev && (!HAS_TEXT.test(w) || (useSpaces && !lead && CONT.test(w)))) {
      prev.w += w;
      if (isFinite(end)) prev.end = Math.max(prev.end, end);
      continue;
    }
    out.push({ w, start: isFinite(start) ? start : 0, end: isFinite(end) ? end : 0 });
  }
  return out;
}

// Make times safe: inside [0, total], in order, no overlaps, each word at least 20 ms long.
function fixTimes(words, total = Infinity) {
  let prevEnd = 0;
  for (const w of words) {
    let s = Math.min(Math.max(0, Number(w.start) || 0), total);
    let e = Math.min(Math.max(0, Number(w.end) || 0), total);
    if (s < prevEnd) s = prevEnd;
    if (e < s + 0.02) e = Math.min(total, s + 0.02);
    w.start = s;
    w.end = Math.max(e, s);
    prevEnd = w.end;
  }
  return words;
}

// Shift word times by an offset (used when chunks are joined).
const shift = (words, by) => words.map(w => ({ w: w.w, start: w.start + by, end: w.end + by }));

// Whisper often starts a word up to ~0.2 s too early after a pause, and ends the word before it too early.
// pauses = real quiet stretches [[start, end], ...] measured from the audio. Where a pause sits at the boundary
// between two words, the first word now ends where the pause starts and the next word starts where it ends.
function snapToPauses(words, pauses, { near = 0.35, minInside = 0.25 } = {}) {
  if (!pauses?.length || !words.length) return words;
  let p = 0;
  for (let i = 0; i <= words.length; i++) {
    const a = i > 0 ? words[i - 1] : null, b = i < words.length ? words[i] : null;
    const lo = a ? a.start + 0.05 : -Infinity;      // the pause must start after a has begun ...
    const hi = b ? b.end - 0.03 : Infinity;         // ... and end before b is over
    const ga = Math.min(a ? a.end : b.start, b ? b.start : a.end);
    const gb = Math.max(a ? a.end : b.start, b ? b.start : a.end);
    while (p < pauses.length && pauses[p][1] <= lo) p++;
    let best = null, bestScore = -Infinity;
    for (let k = p; k < pauses.length && pauses[k][0] < hi; k++) {
      const [s0, s1] = pauses[k];
      if (s0 < lo || s1 > hi) continue;
      const dist = Math.max(0, s0 - gb, ga - s1);
      if (dist > near) continue;
      if (a && b && gb - ga < 0.02 && s1 - s0 < minInside) continue;   // Whisper heard no gap: only clear pauses
      const score = (s1 - s0) - 2 * dist;
      if (score > bestScore) { bestScore = score; best = pauses[k]; }
    }
    if (!best) continue;
    if (a) a.end = Math.max(a.start + 0.05, best[0]);
    if (b) b.start = Math.min(b.end - 0.03, best[1]);
  }
  return words;
}

module.exports = { mergePieces, fixTimes, shift, snapToPauses };
