'use strict';
// Offline tests of verify-batch.js: fake servers and a fake Gemini web, never a real key or network call.
//   node src/stock/verify-batch-test.js
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { makeJudge, promptFor } = require('./verify-batch.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-batch-'));
const img = n => { const f = path.join(tmp, `sheet${n}.jpg`); fs.writeFileSync(f, Buffer.from([0xff, 0xd8, 0xff, n, 0xff, 0xd9])); return f; };
const items = [
  { id: 'slot 5', image: img(1), query: 'wooden door closing', text: 'She shut the door.' },
  { id: 'slot 7', image: img(2), query: 'cows in a barn', text: 'The cows waited.' },
];
const story = { topic: 'An Amish wedding thirty years ago', setting: 'A small Amish dairy farm in Lancaster County' };
const GOOD_BAD = { results: [{ n: 1, verdict: 'GOOD', reason: 'a wooden barn door' }, { n: 2, verdict: 'BAD', reason: 'subway doors' }] };

// a fake API: handler(req, bodyJson) → [status, answerObject]; every request is kept
function fake(handler) {
  return new Promise(resolve => {
    const seen = [];
    const server = http.createServer((req, res) => {
      let s = '';
      req.on('data', d => { s += d; });
      req.on('end', () => {
        const body = s ? JSON.parse(s) : null;
        seen.push({ url: req.url, headers: req.headers, body });
        const [status, answer] = handler(req, body);
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(typeof answer === 'string' ? answer : JSON.stringify(answer));
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, seen, base: `http://127.0.0.1:${server.address().port}` }));
  });
}
const geminiAnswer = (obj, usage) => ({ candidates: [{ content: { parts: [{ text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] } }], ...(usage ? { usageMetadata: usage } : {}) });

let passed = 0;
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { process.exitCode = 1; console.log(`  FAIL ${name}\n       ${e.stack || e.message}`); }
}

(async () => {
  const KEY = 'gm-test-key-123456';

  await check('(a) Gemini API answers: results per item, $0, key only in the header, story + narrator lines in the prompt', async () => {
    const g = await fake(() => [200, geminiAnswer(GOOD_BAD)]);
    try {
      const lines = [];
      const judge = makeJudge({ env: { GEMINI_API_KEY: KEY, GEMINI_API_URL: `${g.base}/v1beta/models` }, story, log: l => lines.push(l) });
      const r = await judge.check(items);
      assert.strictEqual(r.provider, 'gemini-api');
      assert.strictEqual(r.costUsd, 0);
      assert.deepStrictEqual(r.results, { 'slot 5': { ok: true, reason: 'a wooden barn door' }, 'slot 7': { ok: false, reason: 'subway doors' } });
      const req = g.seen[0];
      assert.ok(/\/v1beta\/models\/gemini-3\.5-flash-lite:generateContent$/.test(req.url) && !req.url.includes(KEY));
      assert.strictEqual(req.headers['x-goog-api-key'], KEY);
      const c = req.body.contents[0];
      assert.strictEqual(c.role, 'user');
      assert.strictEqual(c.parts.length, 3);                                        // the prompt + 2 pictures
      assert.ok(c.parts[1].inline_data.mime_type === 'image/jpeg' && c.parts[1].inline_data.data);
      const text = c.parts[0].text;
      assert.ok(/Story: "An Amish wedding/.test(text) && /Setting: "A small Amish dairy farm/.test(text), text);
      assert.ok(text.includes('Image 1: the narrator says "She shut the door."; hint: "wooden door closing"') &&
        text.includes('Image 2: the narrator says "The cows waited."; hint: "cows in a barn"'), text);
      assert.deepStrictEqual(judge.state.used, { 'gemini-api': 1 });
      assert.deepStrictEqual(lines, []);
    } finally { g.server.close(); }
  });

  await check('(b) Gemini API daily limit (429) → off with one log line, the batch goes to Gemini web; not asked again', async () => {
    const g = await fake(() => [429, { error: { code: 429, message: 'Quota exceeded for metric: generate_content_free_tier_requests, limit: 20 per day' } }]);
    try {
      const lines = [], webCalls = [];
      const geminiWeb = { async askJsonWithGemini(prompt, o) { webCalls.push(o.files); return { answer: GOOD_BAD }; } };
      const judge = makeJudge({ env: { GEMINI_API_KEY: KEY, GEMINI_API_URL: `${g.base}/v1beta/models` }, story, log: l => lines.push(l), deps: { geminiWeb } });
      const r = await judge.check(items);
      assert.strictEqual(r.provider, 'gemini-web');
      assert.deepStrictEqual(webCalls[0], items.map(i => i.image));                 // the same pictures, uploaded
      await judge.check(items);
      assert.strictEqual(g.seen.length, 1);                                         // off: never asked again
      assert.strictEqual(lines.length, 1);
      assert.ok(/gemini-api is off for this job \(Gemini API: today's limit is used up/.test(lines[0]), lines[0]);
      assert.ok(!lines.join('\n').includes(KEY));
    } finally { g.server.close(); }
  });

  await check('(c) Gemini web has no ready account and paid is not allowed → { unavailable }', async () => {
    const lines = [];
    const geminiWeb = { async askJsonWithGemini() { throw Object.assign(new Error('no ready Gemini account'), { code: 'no_account' }); } };
    const judge = makeJudge({ env: { OPENLUX_API_KEY: 'lux-key-123456' }, story, log: l => lines.push(l), deps: { geminiWeb } });
    const r = await judge.check(items);
    assert.ok(r.unavailable && /gemini-web: Gemini web: no ready Gemini account/.test(r.unavailable), JSON.stringify(r));
    assert.strictEqual(lines.length, 1);
    const stopped = makeJudge({ deps: { geminiWeb: { async askJsonWithGemini() { throw Object.assign(new Error('stopped'), { code: 'stopped' }); } } } });
    await assert.rejects(stopped.check(items), /stopped/);                          // Stop is not "off"
  });

  await check('(d) paid allowed: OpenLux gets role user + both headers and costs > 0; OpenLux 402 → off → OpenRouter', async () => {
    const noWeb = { async askJsonWithGemini() { throw Object.assign(new Error('no ready Gemini account'), { code: 'no_account' }); } };
    const LUX = 'lux-test-key-123456', OR = 'or-test-key-123456';
    let luxStatus = 200;
    const lux = await fake(() => (luxStatus === 200
      ? [200, geminiAnswer(GOOD_BAD, { promptTokenCount: 2700, candidatesTokenCount: 60 })]
      : [402, { error: { message: 'insufficient balance' } }]));
    const or = await fake(() => [200, { choices: [{ message: { content: JSON.stringify(GOOD_BAD) } }], usage: { prompt_tokens: 2600, completion_tokens: 50 } }]);
    try {
      const lines = [];
      const env = { OPENLUX_API_KEY: LUX, OPENLUX_API_URL: `${lux.base}/v1beta/models`, OPENROUTER_API_KEY: OR, OPENROUTER_API_URL: `${or.base}/api/v1` };
      const judge = makeJudge({ env, story, verifyPaid: true, log: l => lines.push(l), deps: { geminiWeb: noWeb } });
      const r = await judge.check(items);
      assert.strictEqual(r.provider, 'openlux');
      const req = lux.seen[0];
      assert.ok(/\/gemini-3\.1-flash-lite:generateContent$/.test(req.url));
      assert.strictEqual(req.body.contents[0].role, 'user');
      assert.ok(req.headers['x-goog-api-key'] === LUX && req.headers.authorization === `Bearer ${LUX}`);
      assert.ok(Math.abs(r.costUsd - (2700 * 0.25 + 60 * 1.5) / 1e6) < 1e-9, String(r.costUsd));

      luxStatus = 402;
      const r2 = await judge.check(items);
      assert.strictEqual(r2.provider, 'openrouter');
      assert.strictEqual(lux.seen.length, 2);                                       // one 402, no retry of a paid POST
      const oreq = or.seen[0];
      assert.ok(oreq.url === '/api/v1/chat/completions' && oreq.headers.authorization === `Bearer ${OR}`);
      assert.strictEqual(oreq.body.model, 'google/gemini-3.1-flash-lite');
      assert.ok(/^data:image\/jpeg;base64,/.test(oreq.body.messages[0].content[1].image_url.url));
      assert.ok(r2.costUsd > 0 && judge.state.costUsd > r.costUsd);
      assert.ok(lines.some(l => /openlux is off for this job \(OpenLux: no credit left \(HTTP 402\)\)/.test(l)), lines.join('\n'));
      assert.ok(!lines.join('\n').includes(LUX) && !lines.join('\n').includes(OR));
    } finally { lux.server.close(); or.server.close(); }
  });

  await check('(e) a missing item or an unclear verdict counts as BAD ("no clear answer")', async () => {
    const three = [...items, { id: 'slot 9', image: img(3), query: 'rain on a field', text: 'It rained.' }];
    const g = await fake(() => [200, geminiAnswer({ results: [{ n: 1, verdict: 'GOOD', reason: 'ok' }, { n: 2, verdict: 'maybe', reason: 'a door?' }] })]);
    try {
      const judge = makeJudge({ env: { GEMINI_API_KEY: KEY, GEMINI_API_URL: `${g.base}/v1beta/models` }, story });
      const r = await judge.check(three);
      assert.deepStrictEqual(r.results, { 'slot 5': { ok: true, reason: 'ok' }, 'slot 7': { ok: false, reason: 'no clear answer' },
        'slot 9': { ok: false, reason: 'no clear answer' } });
    } finally { g.server.close(); }
  });

  await check('(f) JSON inside code fences and extra text is read; an unreadable answer twice → off, next provider', async () => {
    let n = 0;
    const g = await fake(() => [200, geminiAnswer(++n === 1 ? `Sure!\n\`\`\`json\n${JSON.stringify(GOOD_BAD)}\n\`\`\`` : 'I cannot tell.')]);
    try {
      const lines = [];
      const geminiWeb = { async askJsonWithGemini() { return { answer: GOOD_BAD }; } };
      const judge = makeJudge({ env: { GEMINI_API_KEY: KEY, GEMINI_API_URL: `${g.base}/v1beta/models` }, story, log: l => lines.push(l), deps: { geminiWeb } });
      const r = await judge.check(items);
      assert.strictEqual(r.provider, 'gemini-api');
      assert.strictEqual(r.results['slot 5'].ok, true);
      const r2 = await judge.check(items);                                          // 'I cannot tell.' twice → off
      assert.strictEqual(r2.provider, 'gemini-web');
      assert.strictEqual(g.seen.length, 3);
      assert.ok(/gemini-api is off for this job \(gemini-api: the answer was not JSON, twice\)/.test(lines[0]), lines[0]);
    } finally { g.server.close(); }
  });

  await check('(g) prompt: the narrator line\'s main subject decides (it may act or sit elsewhere), the hint is a clue; every hard reject is kept', async () => {
    const p = promptFor([
      { query: 'lawn mower parked next to water', text: 'the lawn mower parked 8 inches from the whole stack.' },   // 29 Nov 2026
      { query: 'firewood stacked against a barn wall', text: '' },
      { query: 'cows in a barn', text: 'Cows in a  barn' },
      { query: 'neat stacks of firewood by a farmhouse', text: 'And the folks who stack them there think they\'re ready.' },
    ], story);
    for (const re of [/A wrong clip is worse than no clip/, /Then name the main subject of the narrator's line/,
      /If the line is abstract, take it from the hint and the story/, /GOOD when that subject is clearly visible/,
      /it may do something else, be in\nanother place or be seen from any angle/, /a mower that is mowing fits "the mower parked by the wall"/,
      /The hint's extra words \(place, action, nearby\nobjects\) never decide/,
      /the subject is not visible, or the clip shows another kind of thing/, /only a loose link is not enough/,
      /setting, era or culture/, /talking head/, /a news broadcast or a TV studio/, /a cartoon, an animation, a 3D render/,
      // the clean-only rule comes first (owner, 30 Nov 2026: strike risk, double captions)
      /^FIRST, answer BAD for ANY text or mark laid over the picture, even when the subject fits/m,
      /a watermark, a logo or a channel bug, in a corner or in the middle, even small or faint/,
      /a news lower-third, ticker, banner, chyron or TV station mark/, /burned-in subtitles, captions, titles/,
      /a stock-site preview stamp/, /a screen recording, an app or computer interface, split screen, picture-in-picture/,
      /politics or news footage/,
      /\{"results":\[\{"n":1,"subject":"the main subject","verdict":"GOOD or BAD","reason":"a few words"\}\]\}/]) assert.ok(re.test(p), `${re}\n${p}`);
    assert.deepStrictEqual(p.split('\n').filter(l => /^Image \d/.test(l)), [
      'Image 1: the narrator says "the lawn mower parked 8 inches from the whole stack."; hint: "lawn mower parked next to water"',
      'Image 2: the narrator says "firewood stacked against a barn wall"',                    // no line: the query is the line
      'Image 3: the narrator says "cows in a barn"',                                          // the same as the query
      'Image 4: the narrator says "And the folks who stack them there think they\'re ready."; hint: "neat stacks of firewood by a farmhouse"',
    ]);
    assert.ok(!/should show/.test(p) && !/corner logos are fine/i.test(p), p);
    assert.ok(p.indexOf('FIRST, answer BAD') < p.indexOf('Then name the main subject'), 'the overlay rule comes first');
  });

  await check('(h) queueJudge: clips of many slots share calls of up to 8; "unavailable" stays for the job', async () => {
    const { queueJudge } = require('./verify-batch.js');
    const calls = [];
    const judge = { async check(items) { calls.push(items.length); return { results: Object.fromEntries(items.map(it => [it.id, { ok: it.id !== 'x3', reason: 'r' }])), provider: 'fake' }; } };
    const q = queueJudge(judge, { batch: 8, waitMs: 30 });
    const v = await Promise.all(Array.from({ length: 10 }, (x, k) => q.ask({ id: `x${k}`, image: 'i', query: 'q', text: 't' })));
    assert.deepStrictEqual(calls, [8, 2]);
    assert.ok(v[3].ok === false && v[0].ok === true && v[0].provider === 'fake');
    let n = 0;
    const off = queueJudge({ async check() { n++; return { unavailable: 'no key' }; } }, { waitMs: 10 });
    assert.deepStrictEqual(await off.ask({ id: 'a' }), { unavailable: 'no key' });
    assert.deepStrictEqual(await off.ask({ id: 'b' }), { unavailable: 'no key' });
    assert.strictEqual(n, 1);
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(process.exitCode ? `\nSome tests FAILED (${passed} passed).` : `\nAll ${passed} verify-batch tests passed.`);
})();
