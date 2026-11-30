'use strict';
// ============================================================
//  NARRATION TIMING → SENTENCES
//
//  Reads voice/voiceover.srt (the text, with punctuation) and, when it is
//  there, voice/words.json (exact time of every word). Returns every
//  sentence with its exact start and end, so the timeline can cut ONLY
//  between sentences.
//
//  Without words.json the time of each subtitle line is shared out over
//  its words by length (good enough to find sentence ends inside a line).
// ============================================================
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// ---------- SRT ----------
function toSec(t) {
  const m = String(t).trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[,.](\d{1,3}))?$/);
  if (!m) return NaN;
  const [, h = '0', mi, s, ms = '0'] = m;
  return Number(h) * 3600 + Number(mi) * 60 + Number(s) + Number(ms.padEnd(3, '0')) / 1000;
}

function parseSrt(txt) {
  const cues = [];
  const blocks = String(txt || '').replace(/^﻿/, '').replace(/\r/g, '').split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    const ti = lines.findIndex(l => l.includes('-->'));
    if (ti < 0) continue;
    const [a, b] = lines[ti].split('-->').map(x => x.trim().split(/\s+/)[0]);
    const start = toSec(a), end = toSec(b);
    const text = lines.slice(ti + 1).join(' ')
      .replace(/<[^>]+>/g, '')            // <i>, <font> tags
      .replace(/\{\\[^}]*\}/g, '')        // {\an8} style tags
      .replace(/\s+/g, ' ').trim();
    if (!Number.isFinite(start) || !Number.isFinite(end) || !text) continue;
    cues.push({ start, end: Math.max(start, end), text });
  }
  cues.sort((x, y) => x.start - y.start);
  return cues;
}

// ---------- words.json ----------
// Contract: [{ "w": "Hello", "start": 0.12, "end": 0.40 }, ...]. Also accepts { words: [...] }
// and "word"/"text" instead of "w", so a slightly different file does not break the plan.
function parseWords(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw && raw.words) ? raw.words : [];
  const out = [];
  for (const w of list) {
    if (!w) continue;
    const text = String(w.w ?? w.word ?? w.text ?? '').trim();
    const start = Number(w.start), end = Number(w.end);
    if (!text || !Number.isFinite(start) || !Number.isFinite(end)) continue;
    out.push({ w: text, start, end: Math.max(start, end) });
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

// Is words.json about the same audio as the SRT? (a stale file from an older voice would
// put every cut in the wrong place, so it is ignored when it clearly does not match)
function wordsMatchCues(words, cues) {
  if (!words.length || !cues.length) return false;
  const srtWords = cues.reduce((a, c) => a + c.text.split(/\s+/).filter(Boolean).length, 0);
  const lastCue = cues[cues.length - 1].end, lastWord = words[words.length - 1].end;
  const countOk = Math.abs(words.length - srtWords) <= Math.max(3, srtWords * 0.25);
  const endOk = Math.abs(lastCue - lastWord) <= Math.max(2, lastCue * 0.05);
  return countOk && endOk;
}

// ---------- tokens: every spoken word with a start and end ----------
function spread(a, b, parts) {
  const weight = parts.map(w => w.length + 1);
  const sum = weight.reduce((x, y) => x + y, 0) || 1;
  const out = [];
  let t = a;
  for (const wt of weight) { const d = (b - a) * wt / sum; out.push([t, t + d]); t += d; }
  return out;
}

function buildTokens(cues, words) {
  const tokens = [];
  if (!cues.length) {                              // no SRT: the words themselves are the tokens
    for (const w of words || []) tokens.push({ w: w.w, start: w.start, end: w.end, cue: -1 });
    return tokens;
  }
  const W = words || [];
  const tol = 0.15;
  let p = 0;
  cues.forEach((c, ci) => {
    const parts = c.text.split(/\s+/).filter(Boolean);
    if (!parts.length) return;
    const mine = [];
    if (W.length) {
      while (p < W.length && (W[p].start + W[p].end) / 2 <= c.end + tol) mine.push(W[p++]);
      if (ci === cues.length - 1) while (p < W.length) mine.push(W[p++]);
    }
    let times;
    if (mine.length === parts.length) times = mine.map(w => [w.start, w.end]);
    else if (mine.length) {
      // counts differ (e.g. "don't" vs "do n't"): map by position
      times = parts.map((_, k) => {
        const a = Math.min(mine.length - 1, Math.floor(k * mine.length / parts.length));
        const b = Math.max(a, Math.min(mine.length - 1, Math.ceil((k + 1) * mine.length / parts.length) - 1));
        return [mine[a].start, mine[b].end];
      });
    } else times = spread(c.start, c.end, parts);
    parts.forEach((w, k) => tokens.push({ w, start: times[k][0], end: times[k][1], cue: ci }));
  });
  for (let k = 1; k < tokens.length; k++) {        // keep the times in order
    if (tokens[k].start < tokens[k - 1].start) tokens[k].start = tokens[k - 1].start;
    if (tokens[k].end < tokens[k].start) tokens[k].end = tokens[k].start;
  }
  return tokens;
}

// ---------- sentence ends ----------
const END_STRONG = /[。！？؟۔।]["'”’»)\]]*$/;      // Chinese, Arabic/Urdu, Hindi full stops
const END_LATIN = /[.!?…]["'”’»)\]]*$/;
const PHRASE_END = /[,;:—–]["'”’»)\]]*$/;
const OPEN_STRIP = /^["'“‘«(\[¿¡]+/;
// A part or picture must not stop on a joining word ("the narrow stairs of the | old lighthouse") unless a comma or stop
// closes it ("I called her, but").
const JOINING = new Set(('a an the of to in on at by for with from into onto and or but nor so as than ' +
  'his her its their my your our this that these those ' +
  'without within about through during against among between toward towards upon like').split(' '));
const endsOnJoiningWord = w => !/[.,;:!?…—–]["'”’»)\]]*$/.test(w) && JOINING.has(String(w).toLowerCase().replace(/[^\p{L}']/gu, ''));
const CLOSE_STRIP = /["'”’»)\]]+$/;
const ABBR = new Set(('mr mrs ms dr st jr sr prof vs etc e.g i.e no mt ft approx dept inc ltd co gen col lt sgt ' +
  'capt rev fr sen rep gov pres a.m p.m u.s u.k').split(' '));

function isSentenceEnd(tok, next) {
  if (END_STRONG.test(tok)) return true;
  if (!END_LATIN.test(tok)) return false;
  const core = tok.replace(CLOSE_STRIP, '').replace(OPEN_STRIP, '');
  if (/[^.]\.$/.test(core)) {                       // one full stop: maybe "Mr." or "J."
    const word = core.slice(0, -1).toLowerCase();
    if (ABBR.has(word) || /^\p{L}$/u.test(word) || /^(\p{L}\.)+\p{L}$/u.test(word)) return false;
  }
  if (!next) return true;
  // "Wait..." she said / "I knew... but" → the sentence goes on
  if (/^\p{Ll}/u.test(next.replace(OPEN_STRIP, ''))) return false;
  return true;
}

// Split one sentence that is too long at its best pause or comma (both halves >= 2 s).
function splitLong(g, tokens, maxSeconds, out) {
  const t0 = tokens[g[0]].start, t1 = tokens[g[g.length - 1]].end, dur = t1 - t0;
  if (dur <= maxSeconds || g.length < 4) { out.push(g); return; }
  let best = -1, bestScore = -Infinity;
  // a sentence of 12 s or less is only cut for a followed channel's pace, and then only at a comma: a stock clip
  // must never change in the middle of a clause (the owner, 29 Nov). Longer ones may still use a pause, as before.
  const clauseOnly = dur <= 12;
  for (let j = 1; j < g.length; j++) {
    const prev = tokens[g[j - 1]], nx = tokens[g[j]];
    const left = prev.end - t0, right = t1 - nx.start;
    if (left < 2 || right < 2 || endsOnJoiningWord(prev.w) || (clauseOnly && !PHRASE_END.test(prev.w))) continue;
    let score = Math.min(Math.max(0, nx.start - prev.end), 1.5) * 2;
    if (PHRASE_END.test(prev.w)) score += 1;
    if (prev.cue !== nx.cue) score += 0.5;
    score -= Math.abs(left - right) / dur;          // prefer the middle
    if (score > bestScore) { bestScore = score; best = j; }
  }
  if (best < 0) { out.push(g); return; }
  splitLong(g.slice(0, best), tokens, maxSeconds, out);
  splitLong(g.slice(best), tokens, maxSeconds, out);
}

function buildSentences(tokens, { maxSentenceSeconds = 12 } = {}) {
  if (!tokens.length) return [];
  const marks = tokens.filter(t => /[.!?…。！？؟۔।]/.test(t.w)).length;
  const span = tokens[tokens.length - 1].end - tokens[0].start;
  const usePauses = marks < Math.max(1, span / 30);   // text has (almost) no punctuation → cut on pauses
  const groups = [];
  let cur = [];
  tokens.forEach((t, k) => {
    cur.push(k);
    const next = tokens[k + 1];
    let end = !next || isSentenceEnd(t.w, next.w);
    if (!end && usePauses && next.start - t.end >= 0.45) end = true;
    if (end) { groups.push(cur); cur = []; }
  });
  if (cur.length) groups.push(cur);
  const out = [];
  for (const g of groups) splitLong(g, tokens, maxSentenceSeconds, out);
  return out.map(g => ({
    a: g[0], b: g[g.length - 1],
    speechStart: tokens[g[0]].start,
    speechEnd: tokens[g[g.length - 1]].end,
    text: g.map(k => tokens[k].w).join(' '),
  }));
}

// ---------- spans: sentences stretched so they tile 0 → total with no gaps ----------
// The cut between two sentences sits in the middle of the pause and on a frame boundary,
// so every part can turn start/end into whole frames: Math.round(t * fps).
function sentenceSpans(sentences, total, fps = 30) {
  const n = sentences.length;
  const f = 1 / fps;
  const snap = t => Math.round(t * fps) / fps;
  const cuts = [0];
  for (let j = 0; j + 1 < n; j++) cuts.push(snap((sentences[j].speechEnd + sentences[j + 1].speechStart) / 2));
  cuts.push(Math.ceil(total * fps - 1e-6) / fps);
  for (let k = 1; k < cuts.length; k++) if (cuts[k] < cuts[k - 1] + f - 1e-9) cuts[k] = cuts[k - 1] + f;
  return sentences.map((s, j) => ({ ...s, start: cuts[j], end: cuts[j + 1] }));
}

// ---------- audio length (so the last slot reaches the real end of the voice) ----------
function audioSeconds(jobDir) {
  for (const f of ['voiceover.mp3', 'voiceover.wav', 'voiceover.m4a', 'voiceover.aac']) {
    const p = path.join(jobDir, 'voice', f);
    if (!fs.existsSync(p)) continue;
    try {
      const r = spawnSync(process.env.FFPROBE || 'ffprobe',
        ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', p],
        { encoding: 'utf8', timeout: 20000 });
      const n = parseFloat(r.stdout);
      if (Number.isFinite(n) && n > 0) return n;
    } catch { /* ffprobe missing: fall back to the subtitles */ }
  }
  return 0;
}

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// ---------- everything together ----------
// Returns { cues, tokens, sentences (with start/end spans), total, source, warnings }.
function loadNarration(jobDir, { fps = 30, maxSentenceSeconds = 12, audio } = {}) {
  const warnings = [];
  const srtFile = path.join(jobDir, 'voice', 'voiceover.srt');
  const wordsFile = path.join(jobDir, 'voice', 'words.json');
  const cues = fs.existsSync(srtFile) ? parseSrt(fs.readFileSync(srtFile, 'utf8')) : [];
  let words = fs.existsSync(wordsFile) ? parseWords(readJson(wordsFile)) : [];
  if (words.length && cues.length && !wordsMatchCues(words, cues)) {
    warnings.push('voice/words.json does not match voiceover.srt (different word count or length) - ignored it');
    words = [];
  }
  if (!cues.length && !words.length) {
    throw new Error(fs.existsSync(srtFile)
      ? 'voice/voiceover.srt has no subtitles in it'
      : 'voice/voiceover.srt not found (make the voiceover first)');
  }
  const source = cues.length ? (words.length ? 'srt+words' : 'srt') : 'words';
  const tokens = buildTokens(cues, words);
  const sentences = buildSentences(tokens, { maxSentenceSeconds });
  const lastSpeech = Math.max(tokens[tokens.length - 1].end, cues.length ? cues[cues.length - 1].end : 0);
  const audioLen = audio != null ? audio : audioSeconds(jobDir);
  let total = lastSpeech;
  if (audioLen > 0) {
    if (audioLen + 0.5 < lastSpeech) warnings.push(`the audio (${audioLen.toFixed(2)} s) is shorter than the subtitles (${lastSpeech.toFixed(2)} s)`);
    total = Math.max(audioLen, lastSpeech);
  } else warnings.push('audio length unknown (no voice file or no ffprobe) - the timeline ends at the last subtitle');
  return { cues, tokens, sentences: sentenceSpans(sentences, total, fps), total, source, warnings };
}

module.exports = {
  toSec, parseSrt, parseWords, wordsMatchCues, buildTokens, isSentenceEnd,
  buildSentences, sentenceSpans, audioSeconds, loadNarration, readJson, endsOnJoiningWord,
};
