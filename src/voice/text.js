'use strict';
// Script text helpers: clean it, split it into TTS chunks, split it into words.

// Lower case, no accents, letters and digits only: used to compare words ("Didn’t," == "didnt").
const norm = s => String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

function cleanScript(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const countWords = s => (String(s).trim().match(/\S+/g) || []).length;

// Sentence ends (closing quotes and brackets stay with their sentence).
const sentences = p => p.split(/(?<=[.!?…]["'”’»)\]]*)\s+(?=\S)/).map(s => s.trim()).filter(Boolean);
const clauses = s => s.split(/(?<=[,;:—–])\s+/).map(x => x.trim()).filter(Boolean);
function hardSplit(s, maxWords) {
  const w = s.split(/\s+/), out = [];
  for (let i = 0; i < w.length; i += maxWords) out.push(w.slice(i, i + maxWords).join(' '));
  return out;
}

// Split a long script into chunks for TTS. Chunks end at paragraph ends where possible, otherwise at sentence
// ends; a chunk never has more than maxWords words or maxChars characters. A very short last chunk is merged into
// the one before it, or gets a few sentences from it, so no chunk is tiny.
function splitScript(text, { minWords = 200, maxWords = 380, maxChars = 3500, tailWords = 60 } = {}) {
  const fits = s => countWords(s) <= maxWords && s.length <= maxChars;
  const units = [];   // { text, para, words }   para = this piece starts a new paragraph
  for (const par of cleanScript(text).split(/\n\s*\n/)) {
    const p = par.trim();
    if (!p) continue;
    const pieces = fits(p) ? [p] : sentences(p).flatMap(s => fits(s) ? [s]
      : clauses(s).flatMap(c => fits(c) ? [c] : hardSplit(c, maxWords)));
    pieces.forEach((t, i) => units.push({ text: t, para: i === 0, words: countWords(t) }));
  }
  const join = list => list.map((u, i) => (i === 0 ? '' : u.para ? '\n\n' : ' ') + u.text).join('');
  const words = list => list.reduce((a, u) => a + u.words, 0);
  const ok = list => words(list) <= maxWords && join(list).length <= maxChars;

  const chunks = [];
  let cur = [];
  for (const u of units) {
    if (cur.length && !ok([...cur, u])) { chunks.push(cur); cur = []; }
    cur.push(u);
  }
  if (cur.length) chunks.push(cur);

  if (chunks.length > 1 && words(chunks[chunks.length - 1]) < tailWords) {
    const last = chunks[chunks.length - 1], prev = chunks[chunks.length - 2];
    if (ok([...prev, ...last])) { prev.push(...last); chunks.pop(); }
    else {
      while (words(last) < tailWords && prev.length > 1 && words(prev) - prev[prev.length - 1].words >= minWords
        && ok([prev[prev.length - 1], ...last])) last.unshift(prev.pop());
    }
  }
  return chunks.map(join);
}

// The script as a list of words, each with its punctuation attached ("floor," "away."). An em dash between two
// words splits them ("simple—hard" -> "simple—", "hard"); a lone dash or quote joins its neighbour.
function tokenizeScript(text) {
  const raw = cleanScript(text).split(/\s+/).filter(Boolean)
    .flatMap(t => t.split(/(?<=[\p{L}\p{N}][—–])(?=[\p{L}\p{N}"“'‘(])/u));
  const out = [];
  let pending = '';
  for (const t of raw) {
    if (!/[\p{L}\p{N}]/u.test(t)) {
      if (out.length && !/^["“‘(\[]+$/.test(t)) out[out.length - 1] += t; else pending += t;
      continue;
    }
    out.push(pending + t);
    pending = '';
  }
  if (pending && out.length) out[out.length - 1] += pending;
  return out;
}

module.exports = { norm, cleanScript, countWords, splitScript, tokenizeScript, sentences };
