'use strict';
// ============================================================
//  "multiple" images mode: an image slot shows one new picture about
//  every plan.subSeconds (sub 0, 1, 2, ...). No picture is shorter than
//  minPart = min(4 s, 0.8 × subSeconds). The cut between two pictures sits
//  between words, on a comma or a short pause when one is close, and on a
//  frame boundary.
// ============================================================

const SENT_MARK = /[.!?…。！？؟۔।]["'”’»)\]]*$/;
const PHRASE_MARK = /[,;:—–]["'”’»)\]]*$|[—–-]$/;
const r3 = x => Math.round(x * 1000) / 1000;
const { endsOnJoiningWord } = require('./narration.js');

// the shortest picture allowed: 4 s, or less when the user picked a faster pace (3 s → 2.4 s)
const minPartFor = ideal => r3(Math.min(4, 0.8 * (Number(ideal) > 0 ? Number(ideal) : 3)));

// how many pictures for a slot of `dur` seconds: one new picture about every `ideal` seconds
// (the screen's "A new picture every 5 s / 3 s" = input.json plan.subSeconds), never one shorter
// than minPartFor(ideal), at most `max`.
// 10 s with 5 → 2 pictures; 7.6 s with 5 → 1 (2 would be 3.8 s); 10 s with 3 → 3; 12 s with 3 → 4; 4 s with 5 → 1.
function subCount(dur, ideal = 3, max = 6) {
  const step = Number(ideal) > 0 ? Number(ideal) : 3;
  const cap = Math.max(1, Math.floor(Number(max) || 6));
  return Math.max(1, Math.min(cap, Math.round(dur / step), Math.floor(dur / minPartFor(step) + 1e-9)));
}

// slot: { i, start, end, dur, text }; tokens: every word with start/end (narration.js)
// → [{ sub, start, end, dur, text }] that tile the slot exactly.
// A cut on a sentence end, comma or pause beats a cut exactly in the middle:
// the pictures then follow the phrases ("I caught my reflection in the dark glass," | "a thin girl ...").
function splitSlot(slot, tokens, { fps = 30, ideal = 3, max = 6, minSeconds } = {}) {
  const n = subCount(slot.dur, ideal, max);
  if (minSeconds == null) minSeconds = minPartFor(ideal);         // a cut never leaves a picture shorter than this
  const inside = (tokens || []).filter(t => {
    const m = (t.start + t.end) / 2;
    return m >= slot.start && m < slot.end;
  });
  const snap = t => Math.round(t * fps) / fps;
  const cuts = [slot.start];
  for (let m = 1; m < n; m++) {
    const prevCut = cuts[cuts.length - 1];
    const room = (slot.end - prevCut) / (n - m + 1);      // fair length of each picture still to place
    const goal = prevCut + room;                          // keeps the pace even after a cut moved to a comma
    let best = null;
    for (let k = 0; k + 1 < inside.length; k++) {
      const t = (inside[k].end + inside[k + 1].start) / 2;
      const left = t - prevCut, right = slot.end - t;
      if (left < minSeconds || right < minSeconds * (n - m)) continue;
      const dist = Math.abs(t - goal);
      if (dist > Math.max(1, room * 0.5)) continue;
      // a sentence end, comma, line end or pause may pull the cut about 1 s away from the even point, not more
      let score = dist * 0.7;
      if (SENT_MARK.test(inside[k].w)) score -= 0.9;
      else if (PHRASE_MARK.test(inside[k].w)) score -= 0.7;
      if (inside[k].cue !== undefined && inside[k].cue !== inside[k + 1].cue) score -= 0.3;   // subtitle line ends here
      if (inside[k + 1].start - inside[k].end > 0.15) score -= 0.25;                            // a real pause
      if (endsOnJoiningWord(inside[k].w)) score += 5;                                            // "of the |" only if nothing else fits
      if (!best || score < best.score) best = { t, score };
    }
    let cut = snap(best ? best.t : goal);
    if (cut <= prevCut + 1 / fps) cut = snap(goal);
    cuts.push(cut);
  }
  cuts.push(slot.end);
  const subs = [];
  for (let m = 0; m < n; m++) {
    const a = cuts[m], b = cuts[m + 1];
    const words = inside.filter(t => { const mid = (t.start + t.end) / 2; return mid >= a && mid < b; });
    subs.push({ sub: m, start: r3(a), end: r3(b), dur: r3(b - a), text: words.map(t => t.w).join(' ') });
  }
  return subs;
}

// Stock parts (29 Nov, the owner: a clip about X starts where X is said and changes where that sentence ends,
// "laazmi"). A stock slot is cut at every sentence end inside it, except where a part would be shorter than
// minSeconds, 2.5 s (a shorter sentence then shares a clip with the next one). One search per part (keywords.json "parts").
// With a followed channel's pace (`target`, e.g. 7.5 s) a sentence end is a cut only when it brings the clip closer to
// that pace (a 7.5 s channel keeps ~7.5 s clips; target 0 = a cut at every sentence end allowed).
function stockParts(slot, sentences, tokens, { minSeconds = 2.5, target = 0 } = {}) {
  const ends = sentences.map(s => s.end).filter(t => t > slot.start + 1e-6 && t < slot.end - 1e-6);
  const cuts = [];
  let from = slot.start;
  ends.forEach((t, k) => {
    const len = t - from, lenNext = (k + 1 < ends.length ? ends[k + 1] : slot.end) - from;
    if (len < minSeconds - 1e-6 || slot.end - t < minSeconds - 1e-6) return;
    if (Math.abs(len - target) <= Math.abs(lenNext - target)) { cuts.push(t); from = t; }
  });
  const b = [slot.start, ...cuts, slot.end];
  return b.slice(0, -1).map((a, k) => ({
    sub: k, start: r3(a), end: r3(b[k + 1]), dur: r3(b[k + 1] - a),
    text: (tokens || []).filter(w => { const m = (w.start + w.end) / 2; return m >= a && m < b[k + 1]; }).map(w => w.w).join(' ').trim()
      || (k === 0 ? slot.text : ''),
  }));
}

module.exports = { subCount, splitSlot, minPartFor, stockParts };
