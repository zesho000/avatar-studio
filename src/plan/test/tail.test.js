'use strict';
// The owner (30 Nov 2026): "ek minute ki video itna time kyun leti hai, cheezein instant karni hain". The plan is on the
// critical path, so the slowest answer counts. A question with no answer from the Gmail accounts after 20 s also goes to
// the free Gemini key; the first good answer wins. The paid DeepSeek step is never asked in parallel.
// Fake browser and fake internet, times scaled 1:250 (75 s → 300 ms, 20 s → 80 ms): free, no network.
// Run:  node --test src/plan/test/tail.test.js
const test = require('node:test');
const assert = require('node:assert/strict');

const L = require('../llm.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const ANSWER = { items: [{ id: '1', query: 'farm' }] };
const WAIT = 300, HEDGE = 80;                                  // 75 s and 20 s, scaled
// a Gmail account that never answers (Gemini web's own timeout ends it) unless it is stopped first
function stuckWeb() {
  const w = { asks: [] };
  w.webAsk = (prompt, o) => new Promise((resolve, reject) => {
    const a = { at: Date.now() };
    w.asks.push(a);
    const end = (code, msg) => { a.end = code; reject(Object.assign(new Error(msg), { code })); };
    o.signal.addEventListener('abort', () => end('stopped', 'stopped'), { once: true });
    setTimeout(() => end('timeout', `Gemini did not finish its answer in ${o.timeoutMs} ms`), o.timeoutMs);
  });
  return w;
}
// a fake internet: Google answers after googleMs (or with an error), OpenRouter answers at once; every call is kept
function net({ googleMs = 10, google = null } = {}) {
  const calls = [];
  const fn = async url => {
    const who = /generativelanguage/.test(url) ? 'google' : 'router';
    calls.push({ who, at: Date.now() });
    if (who === 'google') await sleep(googleMs);
    const [status, body] = who === 'google'
      ? (google || [200, { candidates: [{ content: { parts: [{ text: JSON.stringify(ANSWER) }] } }] }])
      : [200, { choices: [{ message: { content: JSON.stringify(ANSWER) } }], usage: { prompt_tokens: 1000, completion_tokens: 200 } }];
    return { ok: status < 300, status, text: async () => JSON.stringify(body) };
  };
  fn.calls = calls;
  return fn;
}
const auto = (extra = {}) => L.createClient({ provider: 'auto', webAccounts: ['acc1'], webWaitMs: WAIT, retryWaitMs: 1, ...extra });

test('worst case before / after: one Gmail account stuck - the Gemini key used to wait 2 x 75 s, now it starts after 20 s', async () => {
  const run = async hedge => {
    const w = stuckWeb(), f = net();
    const c = auto({ env: { GEMINI_API_KEY: 'g' }, fetchImpl: f, webAsk: w.webAsk, chainHedgeMs: hedge });
    const t0 = Date.now();
    assert.deepEqual(await c.askJson('s', 'u'), ANSWER);
    return { ms: Date.now() - t0, w, f, c };
  };
  const before = await run(100000);                          // no hedge: the old order, one after the other
  const after = await run(HEDGE);
  assert.ok(before.ms >= 2 * WAIT - 20, `before: ${before.ms} ms (2 x 75 s scaled)`);
  assert.ok(after.ms >= HEDGE - 5 && after.ms < HEDGE + 120, `after: ${after.ms} ms (20 s scaled + the key's answer)`);
  assert.equal(before.w.asks.length, 2, 'before: the stuck answer was asked twice');
  assert.equal(after.w.asks.length, 1);
  await sleep(5);
  assert.equal(after.w.asks[0].end, 'stopped', 'after: the stuck Gmail answer is dropped, its account is free again');
  assert.deepEqual(after.c.used, ['Google Gemini']);
  assert.equal(after.c.usage.costUsd, 0);
  console.log(`  worst case, scaled 1:250: before ${before.ms} ms (= ${Math.round(before.ms / 4)} s), after ${after.ms} ms (= ${Math.round(after.ms / 4)} s)`);
});

test('a normal Gmail answer: the Gemini key is never asked', async () => {
  const f = net();
  const c = auto({ env: { GEMINI_API_KEY: 'g' }, fetchImpl: f, chainHedgeMs: HEDGE, webAsk: async () => { await sleep(20); return { answer: ANSWER }; } });
  assert.deepEqual(await c.askJson('s', 'u'), ANSWER);
  await sleep(HEDGE + 20);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(c.used, ['Gemini (your Gmail accounts)']);
});

test('both asked: Gmail answers first, the key\'s later answer is dropped (and still counted, $0)', async () => {
  const f = net({ googleMs: 200 });
  const c = auto({ env: { GEMINI_API_KEY: 'g' }, fetchImpl: f, chainHedgeMs: 30,
    webAsk: async () => { await sleep(90); return { answer: { by: 'gmail' } }; } });
  assert.deepEqual(await c.askJson('s', 'u'), { by: 'gmail' });
  assert.equal(f.calls.length, 1, 'the key was asked after 30 ms');
  await sleep(220);
  assert.deepEqual(c.used, ['Gemini (your Gmail accounts)']);
  assert.equal(c.usage.calls, 2);
  assert.equal(c.usage.costUsd, 0);
});

test('the paid step is never asked in parallel: with no free key it starts only after Gmail failed', async () => {
  const w = stuckWeb(), f = net();
  const c = auto({ env: { OPENROUTER_API_KEY: 'o' }, allowPaid: true, fetchImpl: f, webAsk: w.webAsk, chainHedgeMs: 30 });
  const t0 = Date.now();
  assert.deepEqual(await c.askJson('s', 'u'), ANSWER);
  const router = f.calls.filter(x => x.who === 'router');
  assert.equal(router.length, 1);
  assert.ok(router[0].at - t0 >= 2 * WAIT - 20, `DeepSeek asked after ${router[0].at - t0} ms, only after both Gmail tries ended`);
  assert.ok(c.usage.costUsd > 0);
});

test('the key fails at its quota while Gmail still works: the paid step waits, Gmail\'s answer wins, nothing paid', async () => {
  const quota = [429, { error: { code: 429, message: 'You exceeded your current quota: GenerateRequestsPerDayPerProjectPerModel-FreeTier', status: 'RESOURCE_EXHAUSTED' } }];
  const f = net({ googleMs: 1, google: quota });
  const c = auto({ env: { GEMINI_API_KEY: 'g', OPENROUTER_API_KEY: 'o' }, allowPaid: true, fetchImpl: f, chainHedgeMs: 30,
    webAsk: async () => { await sleep(150); return { answer: { by: 'gmail' } }; } });
  assert.deepEqual(await c.askJson('s', 'u'), { by: 'gmail' });
  assert.ok(f.calls.some(x => x.who === 'google'), 'the key was hedged');
  assert.equal(f.calls.filter(x => x.who === 'router').length, 0, 'DeepSeek never asked');
  assert.equal(c.usage.costUsd, 0);
});

test('questions at the same time are counted once each (summary.json "calls")', async () => {
  const c = auto({ env: {}, webAccounts: ['acc1', 'acc2', 'acc3'], webAsk: async () => { await sleep(10); return { answer: ANSWER }; } });
  await Promise.all([1, 2, 3].map(k => c.askJson('s', String(k))));
  assert.equal(c.usage.calls, 3, 'was 6 before: each question counted the others still running');
});
