'use strict';
// Search queries for one stock slot, from exact to wide:
//   1. the main query   2. the alternative queries   3. shorter forms of them
// Pure functions, no network.

const STOP = new Set((
  'a an the of in on at to for with and or but from by into onto over under near as is are was were be been being ' +
  'this that these those it its his her their our my your very just some any out up off than then there here while ' +
  'when where who whom which what through across behind between around toward towards against along among beside ' +
  'beyond during without within upon about like after before above below inside outside'
).split(' '));

// Words that do not describe the picture. They are dropped from the shorter queries.
const FILLER = new Set(['cinematic', 'footage', 'video', 'videos', 'clip', 'clips', 'stock', 'broll', 'b-roll', '4k', '8k',
  'hd', 'uhd', '1080p', 'shot', 'shots', 'scene', 'free', 'royalty-free', 'no-copyright']);

// A shorter query should not end on a describing word ("woman long", "cows old"): those are skipped.
const DESCRIBING = new Set((
  'old young little small big large huge tiny long short tall plain wooden dark bright rainy sunny cloudy foggy misty ' +
  'snowy windy stormy quiet empty busy beautiful golden green white black red blue yellow brown gray grey orange pink ' +
  'purple warm cold hot wet dry early late ancient modern rural urban rustic vintage traditional simple lonely happy ' +
  'sad calm peaceful slow fast open closed soft heavy wide narrow deep high low thick thin fresh dusty muddy ' +
  'giant massive enormous rough spiral coastal distant gentle'
).split(' '));

// Words that are rarely what a shot is about: people in general, body parts, light, time of day, seasons, numbers,
// camera words. They never become the subject of a query (see keyWord).
const GENERIC = new Set((
  'man men woman women person people guy girl boy kid child children someone family couple hand finger face ' +
  'light morning evening night day daytime time winter summer spring autumn one two three four five ' +
  'view scene background interior exterior close closeup aerial landscape place area way thing'
).split(' '));
// Camera words: they say how, not what ("loud close up" is one word of content).
const CAMERA = new Set('view scene background interior exterior close closeup aerial landscape shot'.split(' '));

const endsWell = words => words.length > 0 && !DESCRIBING.has(words[words.length - 1]) && !/ly$/.test(words[words.length - 1]);

function clean(q) {
  return String(q || '').replace(/[^\p{L}\p{N}\s'&-]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function contentWords(q) {
  return clean(q).toLowerCase().split(' ').filter(w => w.length > 1 && !STOP.has(w) && !FILLER.has(w));
}

// A query made from the narration text, for a slot that has no keyword.
function textQuery(text, n = 4) {
  return contentWords(text).slice(0, n).join(' ');
}

// [{ q, level }] where level is 'main' | 'alt' | 'shorter'. No duplicates, at most `max` entries.
function searchLadder(query, alts = [], max = 10) {
  const out = [];
  const add = (q, level) => {
    q = clean(q);
    if (!q || out.length >= max) return;
    if (out.some(o => o.q.toLowerCase() === q.toLowerCase())) return;
    out.push({ q, level });
  };
  const bases = [query, ...(Array.isArray(alts) ? alts : [])].map(clean).filter(Boolean);
  if (!bases.length) return out;

  add(bases[0], 'main');
  for (const a of bases.slice(1)) add(a, 'alt');

  // Shorter forms: the first 3 words, then the first 2 words (of the main query, then of each alternative).
  for (const b of bases) {
    const w = contentWords(b);
    for (let n = Math.min(w.length - 1, 3); n >= 2; n--) {
      if (endsWell(w.slice(0, n))) add(w.slice(0, n).join(' '), 'shorter');
    }
  }
  // Last resorts: the last two words of the main query, then its longest word (not an "-ing" or describing word).
  const w = contentWords(bases[0]);
  if (w.length >= 3 && endsWell(w.slice(-2))) add(w.slice(-2).join(' '), 'shorter');
  const single = w.filter(x => x.length >= 4 && !/ing$/.test(x) && !DESCRIBING.has(x)).sort((a, b) => b.length - a.length)[0];
  if (single) add(single, 'shorter');
  return out;
}

// ---------- how well a clip matches the slot (title, tags, description) ----------

const norm = w => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w);
const words = text => contentWords(String(text || '').replace(/[-_/|]/g, ' ')).map(norm);
// a light stem, so "shuffling" meets "shuffle" and "typing" meets "type"
const stem = w => (w.length > 4 ? w.replace(/(ing|ed|es|e)$/, '') : w);
const same = (q, t) => t === q || (Math.min(t.length, q.length) >= 4 && (t.startsWith(q) || q.startsWith(t) || stem(t) === stem(q)));
// the subject only meets itself or a longer form ("stair" → "staircase"), never a shorter word ("lighthouse" ≠ "light")
const keyIn = (key, tw) => tw.some(t => t === key || (key.length >= 4 && (t.startsWith(key) || stem(t) === stem(key))));
const matched = (qw, tw) => qw.filter(q => q.length >= 2 && tw.some(t => same(q, t)));

// The subject of a query: its first word that names a thing, not a describing, generic or -ing/-ed word.
// "man climbing old lighthouse stairs" → lighthouse, "sailors walking up hill morning" → sailor. '' if none.
// shortcut: a noun ending in -ing ("seedling", "clothing") is passed over; fine while queries are short phrases.
// With no such word, an -ing/-ed word ("woman cooking" → cooking). Only generic words ("night", "child close up"): ''.
function keyWord(q) {
  const ws = words(q).filter(w => !DESCRIBING.has(w) && !GENERIC.has(w) && !/ly$/.test(w));
  return ws.find(w => !/(ing|ed)$/.test(w)) || ws[0] || '';
}

// How many words of the query appear in the text ("farm" also matches "farmer", "cows" matches "cow").
function overlap(query, text) {
  return matched([...new Set(words(query))], words(text)).length;
}

// The best match of a clip against the slot's queries (main + alternatives):
//   hits    query words found in the title + tags (a description adds at most one more)
//   n       words in that query;  ratio = hits / n
//   need    the least that counts: 2 words for a query of 3 or more, else 1
//   strong  most of the query is there (at least 60%, and at least 2 words)
//   key     the query's subject (keyWord); with needKey, a query whose subject is not in the title/tags does not count
// Real case (27 Nov 2026, Pixabay): "flashing lighthouse lamp shining light" matched a plasma-ball toy with 4 of 5
// words, but not "lighthouse"; needKey drops it.
// Real case (15 Nov 2026): "casual clothes flat lay bed" matched "UK woman's flat is so damp her clothes ..." with
// 2 of 5 words: weak. "hands typing laptop home office" matched "Close-Up of Woman's Hands Typing on Laptop in
// Office" with 4 of 5: strong.
function matchInfo(queries, { title = '', tags = '', description = '' } = {}, { needKey = false } = {}) {
  const tw = words(`${title} ${Array.isArray(tags) ? tags.join(' ') : tags}`);
  const dw = description ? words(String(description).slice(0, 400)) : [];
  let best = null;
  for (const q of queries) {
    const qw = [...new Set(words(q))];
    if (!qw.length) continue;
    const key = keyWord(q);
    // free stock sites: a query counts only with its subject in the title/tags, and only with 2+ words: one-word or
    // all-generic alternatives ("night", "loud", "child close up") matched a Shanghai skyline, a VU meter and a toy
    // plane in an Amish story (1-hour test job, 29 Nov 2026)
    if (needKey && (!key || qw.filter(w => !CAMERA.has(w)).length < 2 || !keyIn(key, tw))) continue;
    const inTitle = matched(qw, tw);
    const extra = dw.length ? matched(qw.filter(w => !inTitle.includes(w)), dw).length : 0;
    const hits = inTitle.length + Math.min(1, extra);
    const n = qw.length;
    const info = {
      hits, n, ratio: hits / n, query: q, key,
      need: n >= 3 ? 2 : 1,
      strong: hits >= Math.max(Math.min(2, n), Math.ceil(0.6 * n)),
    };
    if (!best || info.ratio > best.ratio || (info.ratio === best.ratio && info.hits > best.hits)) best = info;
  }
  return best || { hits: 0, n: 1, ratio: 0, query: '', need: 1, strong: false };
}

// Titles of real footage uploads (the good YouTube picks on 15 Nov 2026 all had one of these).
const FOOTAGE = /(stock footage|stock video|b[- ]?roll|free footage|royalty[- ]?free|copyright[- ]free|no copyright|free to use|footage|close[- ]?up|slow[- ]?motion|\b4k\b|\bhd\b|full[- ]?hd|time[- ]?lapse|drone|aerial|cinematic)/i;

// Clips that are mostly a person talking, or text and graphics (also on stock sites). A word that is in the slot's
// own query is allowed ("podcast microphone on desk" may show a podcast microphone).
const TALK_OR_TEXT = /\b(talking|talks|speaking|speaks|speech|speaker|interview|podcast|vlog|vlogger|presenter|host|lecture|webinar|reaction|tutorial|lyrics?|intro|outro|subscribe|logo|text|typography|kinetic|lower ?third|title card|animation|animated|cartoon|infographic|slideshow|green ?screen|chroma ?key|whiteboard|explainer|abstract|texture|swirl|fractal|kaleidoscope|hologram|3d|cgi|render|rendered|rendering|vector|illustration|motion graphics?)\b/i;

// The first bad word in the text that is not part of the queries, or ''.
function badWord(text, queries, re = TALK_OR_TEXT) {
  const qset = new Set((queries || []).flatMap(words));
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  for (const m of String(text || '').matchAll(g)) {
    const w = words(m[0]);
    if (!w.length || !w.every(x => qset.has(x))) return m[0];
  }
  return '';
}

module.exports = { clean, contentWords, textQuery, searchLadder, words, keyWord, overlap, matchInfo, badWord, FOOTAGE, TALK_OR_TEXT };
