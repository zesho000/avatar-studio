'use strict';
// Free tests for src/plan (no network, no paid calls).   Run:  node --test src/plan/test/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const N = require('../narration.js');
const T = require('../timeline.js');
const S = require('../subs.js');
const B = require('../basic.js');
const L = require('../llm.js');
const P = require('../prompts.js');
const { plan, estimate } = require('../index.js');

const SAMPLE = fs.readFileSync(path.join(__dirname, 'sample.srt'), 'utf8');   // 2-minute story, 50 subtitle lines
const NO_KEYS = {};                                                             // never touch the real keys in tests

function makeJob(name, { srt = SAMPLE, input = {}, words = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `plan-${name}-`));
  fs.mkdirSync(path.join(dir, 'voice'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'voice', 'voiceover.srt'), srt);
  if (words) fs.writeFileSync(path.join(dir, 'voice', 'words.json'), JSON.stringify(words));
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify(input));
  return dir;
}
const readJ = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
// a fake AI that does the right thing: it answers each moment with words taken from that moment
// ("id | 12s | text" or "  12a | text" lines in the request)
function momentWords(user) {
  // like a good AI: the moment's own nouns (not stop words, not -ing / -ed verbs)
  const pick = t => t.toLowerCase().replace(/[^a-z' ]+/g, ' ').split(/\s+/)
    .filter(w => w.length >= 4 && !B.STOP.has(w) && !/(ing|ed)$/.test(w)).slice(0, 3).join(' ');
  const out = [];
  let line = '';                                                     // "line 12 (34s-41s): text" before its parts
  for (const row of user.split('\n')) {
    const l = row.match(/^line \d+ \([^)]*\): (.*)$/);
    if (l) { line = l[1]; continue; }
    const m = row.match(/^\s*(\d+[a-j]?) \|(?: \d+s \|)? (.*)$/);
    if (m) out.push({ id: m[1], words: pick(m[2]) || pick(line) || 'quiet scene' });
  }
  return out;
}
const srtTime = s => {
  const ms = Math.round(s * 1000);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
const toSrt = cues => cues.map((c, k) => `${k + 1}\n${srtTime(c[0])} --> ${srtTime(c[1])}\n${c[2]}\n`).join('\n');

// ---------- narration ----------
test('SRT: all 50 lines read, no words lost in the sentences', () => {
  const cues = N.parseSrt(SAMPLE);
  assert.equal(cues.length, 50);
  assert.equal(cues[0].start, 0.24);
  const nar = N.loadNarration(makeJob('srt'), { audio: 117.681 });
  const allCue = cues.map(c => c.text).join(' ').split(/\s+/).join(' ');
  assert.equal(nar.sentences.map(s => s.text).join(' '), allCue);
  assert.equal(nar.source, 'srt');
  for (const s of nar.sentences.slice(0, -1)) assert.match(s.text, /[.!?…]["'”’]?$/, `"${s.text}" is not a whole sentence`);
});

test('sentence ends: abbreviations and lowercase follow-ups do not cut', () => {
  assert.equal(N.isSentenceEnd('Mr.', 'Smith'), false);
  assert.equal(N.isSentenceEnd('door.', 'Then'), true);
  assert.equal(N.isSentenceEnd('“Wait...”', 'she'), false);
  assert.equal(N.isSentenceEnd('decided."', 'I'), true);
  assert.equal(N.isSentenceEnd('ہے۔', 'وہ'), true);
  assert.equal(N.isSentenceEnd('glass,', 'a'), false);
});

test('words.json: a sentence end INSIDE a subtitle line is cut at the real pause', () => {
  const srt = toSrt([[0, 4, 'It was cold. We ran to the barn and hid.'], [4.2, 8, 'The storm came at night, and the roof shook.']]);
  const w = (word, a, b) => ({ w: word, start: a, end: b });
  const words = [w('It', 0, 0.3), w('was', 0.3, 0.6), w('cold.', 0.6, 1.0),
    w('We', 1.6, 1.8), w('ran', 1.8, 2.1), w('to', 2.1, 2.2), w('the', 2.2, 2.3), w('barn', 2.3, 2.8), w('and', 2.8, 3.0), w('hid.', 3.0, 3.9),
    w('The', 4.2, 4.4), w('storm', 4.4, 4.9), w('came', 4.9, 5.2), w('at', 5.2, 5.3), w('night,', 5.3, 5.9), w('and', 6.0, 6.2),
    w('the', 6.2, 6.3), w('roof', 6.3, 6.7), w('shook.', 6.7, 8.0)];
  const nar = N.loadNarration(makeJob('words', { srt, words }), { audio: 8.2 });
  assert.equal(nar.source, 'srt+words');
  assert.deepEqual(nar.sentences.map(s => s.text), ['It was cold.', 'We ran to the barn and hid.', 'The storm came at night, and the roof shook.']);
  assert.ok(Math.abs(nar.sentences[0].end - 1.3) < 0.001);          // middle of the 1.0 → 1.6 pause
  assert.ok(Math.abs(nar.sentences[1].end - 4.05) < 0.02);          // middle of 3.9 → 4.2
  assert.ok(Math.abs(nar.sentences[2].end - 8.2) < 0.001);          // stretched to the end of the audio
  // without words.json the inner cut is estimated, but still between the two sentences
  const est = N.loadNarration(makeJob('nowords', { srt }), { audio: 8.2 });
  assert.equal(est.sentences.length, 3);
  assert.ok(est.sentences[0].end > 0.5 && est.sentences[0].end < 2);
});

test('words.json that does not match the SRT is ignored with a note', () => {
  const nar = N.loadNarration(makeJob('badwords', { words: [{ w: 'Hello', start: 0, end: 0.5 }] }), { audio: 117.681 });
  assert.equal(nar.source, 'srt');
  assert.ok(nar.warnings.some(x => /does not match/.test(x)));
});

test('no punctuation and very long sentences still give sensible pieces', () => {
  const cues = [];
  for (let k = 0; k < 20; k++) cues.push([k * 3, k * 3 + 2.5, `this is line number ${k} without any marks`]);
  const nar = N.loadNarration(makeJob('nopunct', { srt: toSrt(cues) }), { audio: 60 });
  assert.ok(nar.sentences.length >= 5, `only ${nar.sentences.length} pieces`);
  const long = toSrt([[0, 25, 'We walked past the river, over the hill, through the old forest, across the fields, past the barn, and into the village where everyone waited for us.']]);
  const nar2 = N.loadNarration(makeJob('long', { srt: long }), { audio: 25 });
  assert.ok(nar2.sentences.length >= 2);
  for (const s of nar2.sentences) assert.ok(s.end - s.start <= 13, `piece of ${s.end - s.start}s`);
});

// ---------- timeline ----------
function checkTimeline(ratio, { maxDiff = 3 } = {}) {
  const nar = N.loadNarration(makeJob('tl'), { audio: 117.681 });
  const { share } = T.readRatio(ratio);
  const slots = T.buildSlots(nar.sentences, { share });
  assert.deepEqual(T.checkCoverage(slots, nar.total), [], 'every second covered, no gaps');
  const sum = T.summarize(slots, share);
  assert.ok(sum.maxDiff <= maxDiff, `split off by ${sum.maxDiff}% for ${JSON.stringify(ratio)}: ${JSON.stringify(sum.got)}`);
  const cuts = new Set(nar.sentences.map(s => s.end.toFixed(3)));
  for (const s of slots) assert.ok(cuts.has(s.end.toFixed(3)), `slot ${s.i} does not end on a sentence end`);
  for (let k = 1; k < slots.length; k++) {
    assert.ok(!(slots[k].kind === 'avatar' && slots[k - 1].kind === 'avatar'), 'avatar slots are merged');
  }
  return { slots, sum, nar };
}

test('timeline 30/40/30: covered, close split, opens and closes on the avatar', () => {
  const { slots, sum } = checkTimeline({ avatar: 30, images: 40, stock: 30 });
  assert.equal(slots[0].kind, 'avatar');
  assert.equal(slots[0].start, 0);
  assert.equal(slots[slots.length - 1].kind, 'avatar');
  assert.equal(slots[slots.length - 1].end, 117.7);                 // 117.681 s of audio, up to the next frame
  for (let k = 1; k < slots.length; k++) assert.ok(!(slots[k].kind === 'stock' && slots[k - 1].kind === 'stock'), 'no stock twice in a row');
  assert.ok(sum.count.images >= 5 && sum.count.stock >= 4);
});

test('timeline 0/50/50: no avatar at all, close split', () => {
  const { slots } = checkTimeline({ avatar: 0, images: 50, stock: 50 });
  assert.ok(slots.every(s => s.kind !== 'avatar'));
});

test('timeline: other splits stay close too', () => {
  for (const r of [{ avatar: 20, images: 50, stock: 30 }, { avatar: 50, images: 25, stock: 25 }, { avatar: 10, images: 80, stock: 10 },
    { avatar: 0, images: 100, stock: 0 }, { avatar: 100, images: 0, stock: 0 }, { avatar: 0, images: 0, stock: 100 }]) {
    checkTimeline(r, { maxDiff: 4 });
  }
});

test('timeline: cuts sit on frame boundaries', () => {
  const { slots } = checkTimeline({ avatar: 30, images: 40, stock: 30 });
  for (const s of slots) {
    const f = s.start * 30;
    assert.ok(Math.abs(f - Math.round(f)) < 0.02, `start ${s.start} is not on a frame`);
  }
});

test('ratio: missing, text numbers, wrong sum, all zero never crash', () => {
  assert.deepEqual(T.readRatio(undefined).share, { avatar: 0.3, image: 0.4, stock: 0.3 });
  assert.equal(T.readRatio({ avatar: '50', images: '50' }).share.avatar, 0.5);
  const scaled = T.readRatio({ avatar: 1, images: 1, stock: 2 });
  assert.equal(scaled.share.stock, 0.5);
  assert.ok(scaled.warnings.length === 1);
  const zero = T.readRatio({ avatar: 0, images: 0, stock: 0 });
  assert.equal(zero.share.image, 0.4);
  assert.ok(zero.warnings.length === 1);
  assert.equal(T.readRatio({ avatar: -5, images: 'abc', stock: 10 }).share.stock, 1);
});

test('simulate: counts before any voice exists', () => {
  const { summary } = T.simulate(600, { avatar: 30, images: 40, stock: 30 });
  assert.ok(summary.maxDiff <= 3);
  assert.ok(summary.slots > 50);
});

// ---------- multiple images ----------
test('picture pace: one new picture about every plan.subSeconds (10 s scene: 5 → 2, 3 → 3)', () => {
  assert.equal(S.subCount(10, 5), 2);
  assert.equal(S.subCount(10, 3), 3);
  assert.equal(S.subCount(12, 3), 4);
  assert.equal(S.subCount(4, 5), 1);
  assert.equal(S.subCount(30, 3), 6);                               // capped at 6 per slot
  assert.equal(S.subCount(30, 3, 3), 3);                            // plan.maxSubs = 3
  const words = [];
  for (let t = 0; t < 10; t += 0.5) words.push({ w: t % 2.5 === 2 ? 'word,' : 'word', start: t, end: t + 0.4 });
  for (const [pace, n] of [[5, 2], [3, 3]]) {
    const subs = S.splitSlot({ i: 7, start: 0, end: 10, dur: 10, text: '' }, words, { fps: 30, ideal: pace });
    assert.equal(subs.length, n, `pace ${pace}`);
    assert.equal(subs[0].start, 0);
    assert.equal(subs[n - 1].end, 10);
    for (const x of subs) assert.ok(Math.abs(x.dur - 10 / n) < 1.2, `pace ${pace}: picture of ${x.dur}s`);
  }
});

test('multiple mode: pictures tile each slot, about 2-4 s each', () => {
  const nar = N.loadNarration(makeJob('subs'), { audio: 117.681 });
  const { share } = T.readRatio({ avatar: 0, images: 100, stock: 0 });
  const slots = T.buildSlots(nar.sentences, { share });
  for (const s of slots) {
    const subs = S.splitSlot(s, nar.tokens, { fps: 30 });
    assert.ok(subs.length >= 1 && subs.length <= 6);
    assert.equal(subs[0].start, s.start);
    assert.equal(subs[subs.length - 1].end, s.end);
    for (let k = 1; k < subs.length; k++) assert.equal(subs[k].start, subs[k - 1].end);
    if (subs.length > 1) for (const x of subs) assert.ok(x.dur >= 1.7 && x.dur <= 5.5, `picture of ${x.dur}s in slot ${s.i}`);
    assert.equal(subs.map(x => x.text).filter(Boolean).join(' '), nar.sentences.slice(s.a, s.b + 1).map(x => x.text).join(' '));
  }
});

// ---------- free fallback ----------
test('basic keywords: filmable words, theme, 4 different alternatives', () => {
  const ctx = B.analyse(N.parseSrt(SAMPLE).map(c => c.text).join(' '));
  assert.equal(ctx.themeQuery, 'amish farm');
  const k = B.keywordsFor('But she just stared at the floor, her knuckles white on the butter churn.', ctx);
  assert.match(k.query, /floor|churn|butter/);
  assert.equal(k.alt.length, 4);
  assert.ok(!k.alt.includes(k.query) && new Set(k.alt).size === 4);
  assert.equal(B.cleanQuery('Woman TALKING to camera, text overlay!'), 'woman to camera overlay');
});

// ---------- the whole module ----------
test('plan() without a key: all files in the contract format, log written', async () => {
  const dir = makeJob('full', { input: { ratio: { avatar: 30, images: 40, stock: 30 }, images: { mode: 'single', style: 'cinematic photo' } } });
  const lines = [];
  const sum = await plan(dir, { env: NO_KEYS, audioSeconds: 117.681, onLog: m => lines.push(m) });
  const tl = readJ(dir, 'plan/timeline.json');
  const kw = readJ(dir, 'plan/keywords.json');
  const pr = readJ(dir, 'plan/prompts.json');
  for (const s of tl) assert.deepEqual(Object.keys(s), ['i', 'kind', 'start', 'end', 'dur', 'text']);
  assert.deepEqual(kw.map(k => k.i), tl.filter(s => s.kind === 'stock').map(s => s.i));
  for (const k of kw) { assert.ok(k.query); assert.ok(k.alt.length >= 2 && k.alt.length <= 4, JSON.stringify(k.alt)); assert.equal(k.src, 'basic'); }
  assert.deepEqual(pr.map(p => p.i), tl.filter(s => s.kind === 'image').map(s => s.i));
  for (const p of pr) { assert.match(p.prompt, /Cinematic photo, 16:9 landscape frame\. No text/); assert.equal(p.sub, undefined); }
  assert.equal(sum.timeline.covered, true);
  assert.equal(sum.ai, null);
  // 'auto' = the free-first order: no Gmail account, no Gemini key here, and the paid DeepSeek step needs a key and a yes
  assert.ok(lines.some(l => /no ready Gmail account, no GEMINI_API_KEY, and DeepSeek V4 Pro needs OPENROUTER_API_KEY and your yes/.test(l)));
  assert.match(fs.readFileSync(path.join(dir, 'log.txt'), 'utf8'), /\[plan\] timeline: \d+ slots/);
  assert.ok(fs.existsSync(path.join(dir, 'plan', 'summary.json')));
});

test('plan() multiple mode writes { i, sub } entries; a re-run keeps old versions in plan/old', async () => {
  const dir = makeJob('multi', { input: { ratio: { avatar: 0, images: 50, stock: 50 }, images: { mode: 'multiple', style: 'oil painting' } } });
  await plan(dir, { env: NO_KEYS, audioSeconds: 117.681 });
  const pr = readJ(dir, 'plan/prompts.json');
  assert.ok(pr.length > readJ(dir, 'plan/timeline.json').filter(s => s.kind === 'image').length);
  for (const p of pr) { assert.equal(typeof p.sub, 'number'); assert.match(p.prompt, /Oil painting, 16:9/); }
  await plan(dir, { env: NO_KEYS, audioSeconds: 117.681 });                       // same result: nothing copied
  assert.equal(fs.existsSync(path.join(dir, 'plan', 'old')), false);
  await plan(dir, { env: NO_KEYS, audioSeconds: 117.681, ratio: { avatar: 30, images: 40, stock: 30 } });
  const old = fs.readdirSync(path.join(dir, 'plan', 'old'));
  assert.ok(old.some(f => f.startsWith('timeline.')), 'the old timeline was kept');
});

test('plan() keeps the timeline once pictures exist (unless force)', async () => {
  const dir = makeJob('lock', { input: { ratio: { avatar: 30, images: 40, stock: 30 } } });
  await plan(dir, { env: NO_KEYS, audioSeconds: 117.681 });
  const first = fs.readFileSync(path.join(dir, 'plan', 'timeline.json'), 'utf8');
  fs.mkdirSync(path.join(dir, 'images'));
  fs.writeFileSync(path.join(dir, 'images', 'img_1.png'), 'x');
  const sum = await plan(dir, { env: NO_KEYS, audioSeconds: 117.681, ratio: { avatar: 0, images: 50, stock: 50 } });
  assert.equal(fs.readFileSync(path.join(dir, 'plan', 'timeline.json'), 'utf8'), first);
  assert.match(sum.timeline.state, /kept/);
  await plan(dir, { env: NO_KEYS, audioSeconds: 117.681, ratio: { avatar: 0, images: 50, stock: 50 }, force: true });
  assert.ok(readJ(dir, 'plan/timeline.json').every(s => s.kind !== 'avatar'));
});

test('plan() with an AI (mocked): its answers are used, gaps get basic ones', async () => {
  const dir = makeJob('mock', { input: { ratio: { avatar: 30, images: 40, stock: 30 }, images: { mode: 'single', style: 'cinematic photo' } } });
  const mock = async (system, user) => {
    if (/visual director/.test(system)) {
      return { topic: 'forced Amish marriage', setting: 'Amish dairy farm, 1990s', look: 'soft window light, muted earth tones, 35mm grain',
        characters: [{ name: 'the narrator', look: 'thin 16-year-old girl, pale blonde hair, white prayer cap, plain blue dress' }], avoid: 'phones, cars' };
    }
    const moments = momentWords(user);
    if (/stock video/.test(system)) return { items: moments.map(m => ({ id: m.id, query: `${m.words} footage`, alt: [`${m.words} close up`] })) };
    return { items: moments.slice(1).map(m => ({ id: m.id, prompt: `Wide shot of ${m.words}, moment ${m.id}, no text` })) };
  };
  const sum = await plan(dir, { env: NO_KEYS, mockLlm: mock, audioSeconds: 117.681 });
  const style = readJ(dir, 'plan/style.json');
  assert.match(style.look, /^cinematic photo, soft window light/);
  assert.deepEqual(style.characters, [], 'the narrator is never a character');
  const kw = readJ(dir, 'plan/keywords.json');
  assert.ok(kw.every(k => k.src === 'llm' && /footage$/.test(k.query) && k.alt.length === 4));
  const pr = readJ(dir, 'plan/prompts.json');
  assert.equal(pr[0].src, 'basic');                                  // the mock skipped the first picture
  assert.ok(pr.slice(1).every(p => p.src === 'llm'));
  assert.match(pr[1].prompt, /^Wide shot of .*\. Cinematic photo, soft window light.*16:9 landscape frame\. No text, no letters, no logos, no watermark\.$/);
  assert.ok(!/no text, no text/i.test(pr[1].prompt));
  assert.equal(sum.ai.provider, 'mock');
  assert.ok(sum.ai.calls >= 3);
});

test('estimate(): counts calls, calls nothing, writes nothing', () => {
  const dir = makeJob('est', { input: { ratio: { avatar: 30, images: 40, stock: 30 }, images: { mode: 'multiple' } } });
  const e = estimate(dir, { audioSeconds: 117.681, env: NO_KEYS });
  assert.ok(e.calls >= 3 && e.calls <= 5);
  assert.ok(e.inTokens > 500 && e.outTokens > 500);
  const deepseek = e.costs.find(c => c.provider === 'openrouter' && c.tags.includes('recommended'));
  assert.equal(deepseek.model, 'deepseek/deepseek-v4.1-flash');
  assert.ok(deepseek.usd > 0 && deepseek.usd < 0.01);
  assert.equal(e.costs.filter(c => c.provider === 'gemini').length, L.PROVIDERS.gemini.catalog.length);
  assert.ok(e.costs.every(c => c.usd > 0));
  assert.equal(fs.existsSync(path.join(dir, 'plan')), false);
});

// ---------- the AI client (fake network) ----------
function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const [status, body] = handler(url, init, calls.length);
    return { ok: status >= 200 && status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
  };
  fn.calls = calls;
  return fn;
}

test('Gemini client: key in a header (never in the URL), JSON answer read, usage counted', async () => {
  const f = fakeFetch(() => [200, { candidates: [{ content: { parts: [{ text: '```json\n{"items":[{"id":"1","query":"farm"}]}\n```' }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 } }]);
  const c = L.createClient({ provider: 'gemini', env: { GEMINI_API_KEY: 'test-key-123' }, fetchImpl: f });
  const out = await c.askJson('sys', 'user');
  assert.deepEqual(out, { items: [{ id: '1', query: 'farm' }] });
  assert.ok(!f.calls[0].url.includes('test-key-123'));
  assert.equal(f.calls[0].init.headers['x-goog-api-key'], 'test-key-123');
  assert.ok(f.calls[0].url.includes(`/models/${L.PROVIDERS.gemini.models[0]}:generateContent`));
  assert.deepEqual(f.calls[0].body.generationConfig.thinkingConfig, { thinkingLevel: 'low' });   // Gemini 3: think a little
  assert.equal(f.calls[0].body.generationConfig.temperature, undefined);                        // Gemini 3: Google's default
  assert.equal(c.usage.inTokens, 100);
});

test('Gemini client: a retired model (404) is skipped for good and the replacement it names is tried', async () => {
  const seen = [];
  const f = fakeFetch(url => {
    const model = decodeURIComponent(url.split('/models/')[1].split(':')[0]);
    seen.push(model);
    if (model === 'old-model') return [404, { error: { code: 404, message: 'This model models/old-model is no longer available to new users. Please update your code to use models/gemini-9-flash for the latest features.' } }];
    return [200, { candidates: [{ content: { parts: [{ text: '{"ok":1}' }] } }] }];
  });
  const c = L.createClient({ provider: 'gemini', model: 'old-model,other-model', env: { GEMINI_API_KEY: 'k' }, fetchImpl: f });
  assert.deepEqual(await c.askJson('s', 'u'), { ok: 1 });
  assert.deepEqual(seen, ['old-model', 'gemini-9-flash']);
  assert.equal(c.model, 'gemini-9-flash');
  await c.askJson('s', 'u');
  assert.deepEqual(seen, ['old-model', 'gemini-9-flash', 'gemini-9-flash']);                  // the retired one is not asked again
});

test('Gemini client: a model without the thinking setting is asked again without it', async () => {
  const f = fakeFetch((url, init, n) => (n === 1
    ? [400, { error: { code: 400, message: 'Unknown name "thinkingLevel" at generation_config.thinking_config' } }]
    : [200, { candidates: [{ content: { parts: [{ text: '{"ok":2}' }] } }] }]));
  const c = L.createClient({ provider: 'gemini', model: 'gemini-flash-latest', env: { GEMINI_API_KEY: 'k' }, fetchImpl: f });
  assert.deepEqual(await c.askJson('s', 'u'), { ok: 2 });
  assert.ok(f.calls[0].body.generationConfig.thinkingConfig);
  assert.equal(f.calls[1].body.generationConfig.thinkingConfig, undefined);
});

test('AI client: a refused key stops at once and the message never shows the key', async () => {
  const f = fakeFetch(() => [401, { error: { message: 'bad key test-key-123' } }]);
  const c = L.createClient({ provider: 'openrouter', env: { OPENROUTER_API_KEY: 'test-key-123' }, fetchImpl: f });
  await assert.rejects(c.askJson('sys', 'user'), e => e.fatal && !e.message.includes('test-key-123') && /OpenRouter refused this key \(401\)\. Make a new key/.test(e.message));
  assert.equal(f.calls.length, 1);
  await assert.rejects(c.askJson('sys', 'user'), /refused/);       // no more calls after that
  assert.equal(f.calls.length, 1);
});

test('AI client: a missing model moves on to the next one; OpenRouter cost is read', async () => {
  let n = 0;
  const g = fakeFetch(() => (++n === 1
    ? [404, { error: { message: 'model not found' } }]
    : [200, { choices: [{ message: { content: '{"ok":true}' } }], usage: { prompt_tokens: 50, completion_tokens: 5, cost: 0.00002 } }]));
  const c = L.createClient({ provider: 'openrouter', env: { OPENROUTER_API_KEY: 'k' }, fetchImpl: g });
  assert.deepEqual(await c.askJson('s', 'u'), { ok: true });
  assert.equal(g.calls[0].body.model, L.PROVIDERS.openrouter.models[0]);
  assert.equal(g.calls[1].body.model, L.PROVIDERS.openrouter.models[1]);
  assert.equal(c.usage.costUsd, 0.00002);
});

test('AI client: no internet → gives up once, later calls fail at once (basic path takes over)', async () => {
  let n = 0;
  const offline = async () => { n++; throw new TypeError('fetch failed'); };
  const c = L.createClient({ provider: 'gemini', env: { GEMINI_API_KEY: 'k' }, fetchImpl: offline, retryWaitMs: 1 });
  await assert.rejects(c.askJson('s', 'u'), e => e.fatal && /network problem/.test(e.message));
  const tries = n;
  assert.equal(tries, 3 * L.PROVIDERS.gemini.models.length);          // 3 tries on every model, then stop
  await assert.rejects(c.askJson('s', 'u'), /cannot reach Google Gemini/);
  assert.equal(n, tries);
});

test('AI client: no key → null (free basic path); provider none → null', () => {
  assert.equal(L.createClient({ env: {}, noWeb: true }), null);   // noWeb: no real Gmail accounts in a test
  assert.equal(L.createClient({ provider: 'none', env: { GEMINI_API_KEY: 'x' } }), null);
  assert.equal(L.pickProvider('auto', { OPENROUTER_API_KEY: 'x' }), 'openrouter');
  assert.equal(L.pickProvider('auto', { OPENROUTER_API_KEY: 'x', GEMINI_API_KEY: 'y' }), 'openrouter');   // DeepSeek first
  assert.equal(L.pickProvider('auto', { OPENAI_API_KEY: 'x', GEMINI_API_KEY: 'y' }), 'gemini');
  assert.equal(L.pickProvider('auto', { OPENLUX_API_KEY: 'x', OPENAI_API_KEY: 'y' }), 'openlux');
  assert.throws(() => L.pickProvider('claude', {}), /unknown AI provider/);
});

// ---------- providers for the settings screen ----------
test('providers(): up to 10 models each, cheapest first, every one tagged and priced', () => {
  const list = L.providers();
  assert.deepEqual(list.map(p => p.id), ['openrouter', 'openlux', 'gemini', 'openai']);
  const TAGS = ['cheapest', 'recommended', 'fast', 'value', 'quality', 'best'];
  for (const p of list) {
    assert.ok(p.keyName && p.keyUrl && p.name && p.priceSource);
    assert.match(p.pricesChecked, /^\d{4}-\d\d-\d\d$/);                       // each provider's own check date
    assert.ok(p.models.length >= 4 && p.models.length <= 10, `${p.id}: ${p.models.length} models`);
    assert.equal(p.models.filter(m => m.tags.includes('recommended')).length, 1, `${p.id}: one recommended`);
    assert.equal(p.models.filter(m => m.tags.includes('best')).length, 1, `${p.id}: one most accurate`);
    assert.equal(p.defaultModel, p.models.find(m => m.tags.includes('recommended')).id);
    for (let k = 1; k < p.models.length; k++) assert.ok(p.models[k].usdPer10Min >= p.models[k - 1].usdPer10Min, `${p.id}: cheapest first`);
    assert.ok(p.models[0].tags.includes('cheapest'), `${p.id}: the first is the cheapest`);
    for (const m of p.models) {
      assert.ok(m.tags.length >= 1 && m.tags.every(t => TAGS.includes(t)), `${m.id} has a known tag`);
      assert.ok(m.usdPer1M.in >= 0 && m.usdPer1M.out > 0 && m.usdPer10Min > 0, `${m.id} has a price`);
      assert.ok(m.tagText);
    }
    assert.equal(new Set(p.models.map(m => m.id)).size, p.models.length, `${p.id}: no model twice`);
  }
  const ids = id => list.find(p => p.id === id).models.map(m => m.id);
  assert.ok(ids('openrouter').includes('deepseek/deepseek-v4-pro') && ids('openrouter').includes('deepseek/deepseek-v4.1-flash'));
  assert.equal(list[0].defaultModel, 'deepseek/deepseek-v4.1-flash');
  assert.equal(list[1].defaultModel, 'deepseek-v4.1-flash');
  assert.equal(list[2].defaultModel, 'gemini-3.5-flash-lite');
  assert.equal(list[3].defaultModel, 'gpt-6-luna');
  assert.equal(list[3].models[0].id, 'gpt-6-luna');                                  // OpenAI leads with its cheapest
  assert.equal(list[3].models[0].tagText, 'Cheapest · Recommended · Fast');
  assert.ok(!ids('openai').some(id => /gpt-5-(mini|nano)|gpt-4o-mini/.test(id)), 'no models that shut down soon');
  const gem = list[2].models.find(m => m.id === 'gemini-4-carbon');
  assert.equal(gem.freeTier, false);
  assert.match(gem.priceNote, /1 Dec 2026/);
});

test('prices: the provider\'s own price wins (the same model costs more on OpenLux)', () => {
  assert.ok(L.priceUsd('deepseek-v4.1-flash', 1e6, 0, 'openlux') === 0.30);
  assert.ok(L.priceUsd('gemini-3.8-flash', 1e6, 1e6, 'gemini') === 0.75 + 3.75);
  assert.ok(L.priceUsd('google/gemini-3.8-flash', 1e6, 1e6, 'openrouter') === 0.825 + 4.125);
  assert.equal(L.priceUsd('no-such-model', 1e6, 1e6, 'openai'), null);
});

// a fake OpenAI-style server: answers each call by what the system prompt asks for
function fakeChatServer({ quota = false } = {}) {
  return fakeFetch((url, init) => {
    if (quota) return [401, { error: { message: 'Token quota exhausted', type: 'new_api_error' } }];
    const body = JSON.parse(init.body);
    const system = body.messages[0].content, user = body.messages[1].content;
    const moments = momentWords(user);
    let answer;
    if (/visual director/.test(system)) answer = { topic: 'a forced marriage', setting: 'Amish farm', look: 'warm lantern light', characters: [], avoid: '' };
    else if (/stock video/.test(system)) answer = { items: moments.map(m => ({ id: m.id, query: `${m.words} footage`, alt: [`${m.words} close up`, `${m.words} wide`] })) };
    else if (/image generator/.test(system)) answer = { items: moments.map(m => ({ id: m.id, prompt: `A quiet scene of ${m.words} for moment ${m.id}, medium shot` })) };
    else answer = { ok: true };
    return [200, { choices: [{ message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 100, completion_tokens: 50 } }];
  });
}

test('OpenAI client: GPT-6 gets max_completion_tokens + low reasoning, no temperature', async () => {
  const f = fakeChatServer();
  const c = L.createClient({ provider: 'openai', apiKey: 'sk-test-1', env: {}, fetchImpl: f });
  assert.deepEqual(await c.askJson('s', 'u'), { ok: true });
  const call = f.calls[0];
  assert.equal(call.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(call.init.headers.Authorization, 'Bearer sk-test-1');
  assert.equal(call.body.model, 'gpt-6-luna');
  assert.equal(call.body.reasoning_effort, 'low');
  assert.ok(call.body.max_completion_tokens > 4000);
  assert.equal(call.body.temperature, undefined);
  assert.equal(call.body.max_tokens, undefined);
});

test('Claude 5 through OpenLux: no temperature (it only takes its default), normal max_tokens', async () => {
  const f = fakeChatServer();
  const c = L.createClient({ provider: 'openlux', model: 'claude-haiku-5-5', env: { OPENLUX_API_KEY: 'k' }, fetchImpl: f });
  await c.askJson('s', 'u', { temperature: 0.7, maxTokens: 800 });
  assert.equal(f.calls[0].body.model, 'claude-haiku-5-5');
  assert.equal(f.calls[0].body.temperature, undefined);
  assert.equal(f.calls[0].body.max_tokens, 800);
  assert.equal(f.calls.length, 1, 'no retry needed');
  assert.equal(L.fixedTemperature('anthropic/claude-sonnet-5.5'), true);
  assert.equal(L.fixedTemperature('deepseek/deepseek-v4-pro'), false);
});

test('OpenLux client: DeepSeek through api.openlux.ai with temperature and JSON mode', async () => {
  const f = fakeChatServer();
  const c = L.createClient({ provider: 'openlux', env: { OPENLUX_API_KEY: 'lux-1' }, fetchImpl: f });
  await c.askJson('s', 'u', { temperature: 0.4, maxTokens: 900 });
  assert.equal(f.calls[0].url, 'https://api.openlux.ai/v1/chat/completions');
  assert.equal(f.calls[0].body.model, 'deepseek-v4.1-flash');
  assert.equal(f.calls[0].body.temperature, 0.4);
  assert.equal(f.calls[0].body.max_tokens, 900);
  assert.deepEqual(f.calls[0].body.response_format, { type: 'json_object' });
});

test('OpenLux "Token quota exhausted" → a clear "no credits" stop, the key never shown', async () => {
  const c = L.createClient({ provider: 'openlux', env: { OPENLUX_API_KEY: 'lux-secret-9' }, fetchImpl: fakeChatServer({ quota: true }) });
  await assert.rejects(c.askJson('s', 'u'), e => e.fatal && /no credits left on OpenLux/.test(e.message) && !e.message.includes('lux-secret-9'));
});

test('a model that refuses one setting is asked again with the bare minimum', async () => {
  const f = fakeFetch((url, init, n) => (n === 1
    ? [400, { error: { message: "Unsupported parameter: 'temperature' is not supported with this model." } }]
    : [200, { choices: [{ message: { content: 'Here you go: {"ok": 3}' } }] }]));
  const c = L.createClient({ provider: 'openlux', model: 'some-model', env: { OPENLUX_API_KEY: 'k' }, fetchImpl: f });
  assert.deepEqual(await c.askJson('s', 'u'), { ok: 3 });
  assert.equal(f.calls[1].body.temperature, undefined);
  assert.equal(f.calls[1].body.response_format, undefined);
  assert.equal(f.calls[1].body.max_tokens, undefined);
});

test('testKey(): works / refused / no key / unknown provider; only the chosen model is tried', async () => {
  const good = await L.testKey({ provider: 'openrouter', key: 'k1', fetchImpl: fakeChatServer() });
  assert.equal(good.ok, true);
  assert.equal(good.model, 'deepseek/deepseek-v4.1-flash');
  assert.match(good.message, /works with deepseek/);
  const f = fakeFetch(() => [401, { error: { message: 'Incorrect API key provided: sk-abc' } }]);
  const bad = await L.testKey({ provider: 'openai', key: 'sk-abc', model: 'gpt-5-nano', fetchImpl: f });
  assert.equal(bad.ok, false);
  assert.match(bad.message, /OpenAI refused this key \(401\)\. Make a new key/);
  assert.ok(!JSON.stringify(bad).includes('sk-abc'));
  assert.equal(f.calls.length, 1);
  const missing404 = fakeFetch(() => [404, { error: { message: 'The model `gpt-9` does not exist' } }]);
  const gone = await L.testKey({ provider: 'openai', key: 'k', model: 'gpt-9', fetchImpl: missing404 });
  assert.equal(gone.ok, false);
  assert.equal(missing404.calls.length, 1, 'no silent switch to another model');
  assert.equal((await L.testKey({ provider: 'openai', key: '' })).ok, false);
  assert.equal((await L.testKey({ provider: 'claude', key: 'x' })).ok, false);
});

test('listModels(): public lists (OpenRouter, OpenLux) and key lists (Gemini, OpenAI), cheapest first', async () => {
  const f = fakeFetch(url => {
    if (url.includes('openrouter.ai')) return [200, { data: [
      { id: 'a/expensive', pricing: { prompt: '0.000002', completion: '0.00001' }, architecture: { output_modalities: ['text'] } },
      { id: 'b/cheap', pricing: { prompt: '0.0000001', completion: '0.0000002' }, architecture: { output_modalities: ['text'] } },
      { id: 'c/painter', pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['image'] } }] }];
    if (url.includes('openlux.ai/api/pricing')) return [200, { data: [
      { model_name: 'deepseek-v4.1-flash', model_ratio: 0.15, completion_ratio: 4, quota_type: 0, supported_endpoint_types: ['openai'] },
      { model_name: 'gpt-5-mini', model_ratio: 0.125, completion_ratio: 8, quota_type: 0, supported_endpoint_types: ['openai-response'] },
      { model_name: 'gemini-3.1-flash-lite-image', model_ratio: 0, completion_ratio: 0, quota_type: 1, supported_endpoint_types: ['gemini'] }] }];
    if (url.includes('googleapis')) return [200, { models: [
      { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.8-flash-tts', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/text-embedding-9', supportedGenerationMethods: ['embedContent'] }] }];
    return [200, { data: [{ id: 'gpt-6.1-terra' }, { id: 'gpt-realtime-2' }, { id: 'dall-e-3' }, { id: 'gpt-6-luna' }] }];
  });
  f.calls.length = 0;
  const fetchGet = async (url, init) => f(url, { ...init, body: '{}' });
  const or = await L.listModels({ provider: 'openrouter', fetchImpl: fetchGet });
  assert.deepEqual(or.models.map(m => m.id), ['b/cheap', 'a/expensive']);
  assert.deepEqual(or.models[0].usdPer1M, { in: 0.1, out: 0.2 });
  const lux = await L.listModels({ provider: 'openlux', fetchImpl: fetchGet });
  assert.deepEqual(lux.models, [{ id: 'deepseek-v4.1-flash', usdPer1M: { in: 0.3, out: 1.2 } }]);
  const gem = await L.listModels({ provider: 'gemini', key: 'g', fetchImpl: fetchGet });
  assert.deepEqual(gem.models.map(m => m.id), ['gemini-3.5-flash-lite']);
  const oai = await L.listModels({ provider: 'openai', key: 'o', fetchImpl: fetchGet });
  assert.deepEqual(oai.models.map(m => m.id), ['gpt-6-luna', 'gpt-6.1-terra']);
  assert.deepEqual(oai.models[0].usdPer1M, { in: 0.1, out: 0.5 });
  assert.equal((await L.listModels({ provider: 'gemini', fetchImpl: fetchGet })).ok, false);   // needs the key
});

test('plan() with provider + apiKey from the screen: DeepSeek writes everything (fake OpenRouter)', async () => {
  const dir = makeJob('apikey', { input: { ratio: { avatar: 30, images: 40, stock: 30 }, images: { mode: 'multiple', style: 'cinematic photo' } } });
  const f = fakeChatServer();
  const sum = await plan(dir, { env: NO_KEYS, provider: 'openrouter', apiKey: 'or-key-1', fetchImpl: f, audioSeconds: 117.681 });
  assert.equal(sum.ai.provider, 'openrouter');
  assert.equal(sum.ai.model, 'deepseek/deepseek-v4.1-flash');
  assert.equal(sum.ai.calls, 3);
  assert.ok(f.calls.every(c => c.init.headers.Authorization === 'Bearer or-key-1'));
  assert.ok(readJ(dir, 'plan/keywords.json').every(k => k.src === 'llm'));
  // the fake AI pictures any long word; a part whose words are only time words ("six weeks before. He didn't ask.")
  // gets the literal basic prompt by design (accuracy rule), so one such part is allowed
  const prompts = readJ(dir, 'plan/prompts.json');
  assert.ok(prompts.filter(p => p.src === 'llm').length >= prompts.length - 1, JSON.stringify(prompts.filter(p => p.src !== 'llm')));
  assert.ok(!fs.readFileSync(path.join(dir, 'log.txt'), 'utf8').includes('or-key-1'));
  assert.ok(!fs.readFileSync(path.join(dir, 'plan', 'summary.json'), 'utf8').includes('or-key-1'));
});

test('JSON repair: fences, trailing commas, an answer cut off half way', () => {
  assert.deepEqual(L.parseJson('Sure!\n```json\n{"a":[1,2,],}\n```'), { a: [1, 2] });
  assert.deepEqual(L.parseJson('{"items":[{"id":"1","p":"x"},{"id":"2","p":"y"},{"id":"3","p":"z'), { items: [{ id: '1', p: 'x' }, { id: '2', p: 'y' }] });
});

test('prompt helpers: ids, "no text" endings, frame names', () => {
  assert.equal(P.normId('12', true), '12a');
  assert.equal(P.normId(12, false), '12');
  assert.equal(P.normId('12.1', true), '12b');
  assert.equal(P.cleanScene('"A barn at dawn, mist over the field, no text, no logos."'), 'A barn at dawn, mist over the field');
  assert.equal(P.frameLabel(1080, 1920), '9:16 vertical frame');
  assert.equal(P.frameLabel(1080, 1080), '1:1 square frame');
});
