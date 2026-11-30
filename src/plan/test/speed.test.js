'use strict';
// The owner (29 Nov 2026): "ye slow kyun hai ... full fast". The first question (the style) goes to two Gmail accounts at
// once; an answer not there after 8 s also goes to a free account (the first answer wins, the other is stopped); the
// timeline is final, on disk and handed over (onTimeline) before the first AI call, so the avatar can start at once.
// Fake browser, no network, free.   Run:  node --test src/plan/test/speed.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const L = require('../llm.js');
const P = require('../prompts.js');
const { plan } = require('../index.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));
// a fake Gemini web: `plan` says how each account answers ({ ms, fail }), every ask is kept with its signal
function browser(plan) {
  const asks = [];
  const webAsk = (prompt, o) => new Promise((resolve, reject) => {
    const a = { account: o.account, signal: o.signal, at: Date.now() };
    asks.push(a);
    const how = plan[o.account] || {};
    const stop = () => { a.stopped = true; reject(Object.assign(new Error('stopped'), { code: 'stopped' })); };
    if (o.signal.aborted) return stop();
    o.signal.addEventListener('abort', stop, { once: true });
    if (how.ms == null) return;                       // stuck: answers only when stopped
    setTimeout(() => {
      if (how.fail) reject(Object.assign(new Error(how.fail), { code: 'gemini_refused' }));
      else resolve({ answer: { by: o.account } });
    }, how.ms);
  });
  return { webAsk, asks };
}

test('race: the style question goes to two free accounts at once, the first answer wins, the other is stopped', async () => {
  const lines = [];
  const b = browser({ acc1: { ms: 400 }, acc2: { ms: 20 }, acc3: { ms: 5 } });
  const c = L.createClient({ provider: 'gemini-web', webAsk: b.webAsk, webAccounts: ['acc1', 'acc2', 'acc3'], log: l => lines.push(l) });
  const t0 = Date.now();
  assert.deepEqual(await c.askJson('s', 'u', { race: 2 }), { by: 'acc2' });
  assert.ok(Date.now() - t0 < 300, `took ${Date.now() - t0} ms`);
  assert.deepEqual(b.asks.map(a => a.account), ['acc1', 'acc2'], 'two accounts, not three');
  await sleep(5);
  assert.equal(b.asks[0].stopped, true, 'the slower one is stopped (its account is free again)');
  assert.equal(c.usage.calls, 1, 'one question');
  assert.ok(lines.some(l => /goes to 2 accounts at once - the first answer wins/.test(l)), lines.join('\n'));
  // the next question is not held by the stopped one
  assert.deepEqual(await c.askJson('s', 'u2'), { by: 'acc3' });
});

test('race: a fast wrong answer (no JSON) does not win; the other account\'s answer is used', async () => {
  const b = browser({ acc1: { ms: 5, fail: 'Gemini gave no JSON: "I encountered an error doing what you asked."' }, acc2: { ms: 40 } });
  const c = L.createClient({ provider: 'gemini-web', webAsk: b.webAsk, webAccounts: ['acc1', 'acc2'] });
  assert.deepEqual(await c.askJson('s', 'u', { race: 2 }), { by: 'acc2' });
});

test('race with one account: just one ask', async () => {
  const b = browser({ acc1: { ms: 5 } });
  const c = L.createClient({ provider: 'gemini-web', webAsk: b.webAsk, webAccounts: ['acc1'] });
  assert.deepEqual(await c.askJson('s', 'u', { race: 2 }), { by: 'acc1' });
  assert.equal(b.asks.length, 1);
});

test('hedge: no answer after the hedge time → the same question on a free account, the stuck one is stopped', async () => {
  const lines = [];
  const b = browser({ acc1: {}, acc2: { ms: 10 } });               // acc1 is stuck
  const c = L.createClient({ provider: 'gemini-web', webAsk: b.webAsk, webAccounts: ['acc1', 'acc2'], webHedgeMs: 40, log: l => lines.push(l) });
  const t0 = Date.now();
  assert.deepEqual(await c.askJson('s', 'u'), { by: 'acc2' });
  const took = Date.now() - t0;
  assert.ok(took >= 35 && took < 400, `took ${took} ms (was the full wait before)`);
  await sleep(5);
  assert.equal(b.asks[0].stopped, true);
  assert.ok(lines.some(l => /asking the same question on one more account; the first answer wins/.test(l)), lines.join('\n'));
  assert.equal(c.dead, null);
});

test('hedge: a slow but good answer is not thrown away - it still wins when it comes first', async () => {
  const b = browser({ acc1: { ms: 70 }, acc2: { ms: 500 } });
  const c = L.createClient({ provider: 'gemini-web', webAsk: b.webAsk, webAccounts: ['acc1', 'acc2'], webHedgeMs: 30 });
  assert.deepEqual(await c.askJson('s', 'u'), { by: 'acc1' });
  assert.equal(b.asks.length, 2, 'the hedge was asked');
  await sleep(5);
  assert.equal(b.asks[1].stopped, true, 'the hedge is stopped once the first answer is in');
});

test('hedge: no free account → no extra ask (it never queues behind the other questions)', async () => {
  const b = browser({ acc1: { ms: 90 }, acc2: { ms: 90 } });
  const c = L.createClient({ provider: 'gemini-web', webAsk: b.webAsk, webAccounts: ['acc1', 'acc2'], webHedgeMs: 30 });
  await Promise.all([c.askJson('s', '1'), c.askJson('s', '2')]);
  assert.equal(b.asks.length, 2);
});

test('the style call races through the free-first chain (Gmail), never on the Gemini key or the paid step', async () => {
  const asked = [];
  const webAsk = async (p, o) => { asked.push(o.account); await sleep(o.account === 'acc1' ? 60 : 10); return { answer: { topic: 'a garage', look: 'soft light', characters: [] } }; };
  const calls = [];
  const fetchImpl = async url => { calls.push(url); return { ok: false, status: 500, text: async () => '{}' }; };
  const c = L.createClient({ provider: 'auto', env: { GEMINI_API_KEY: 'g', OPENROUTER_API_KEY: 'o' }, allowPaid: true, fetchImpl, webAsk, webAccounts: ['acc1', 'acc2'] });
  const bible = await P.makeBible({ client: c, text: 'The water sits in the garage next to the gasoline cans.' });
  assert.equal(bible.src, 'llm');
  assert.deepEqual(asked, ['acc1', 'acc2']);
  assert.equal(calls.length, 0, 'no key and nothing paid was asked');
});

test('plan(): timeline.json is final and handed over (onTimeline) before the first AI call; no temp file is left', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'speed-'));
  fs.mkdirSync(path.join(dir, 'voice'));
  fs.copyFileSync(path.join(__dirname, 'sample.srt'), path.join(dir, 'voice', 'voiceover.srt'));
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify({ ratio: { avatar: 30, images: 40, stock: 30 }, images: { mode: 'single' } }));
  const order = [];
  let handed = null;
  const webAsk = async prompt => {
    order.push('ai');
    return { answer: /visual director/.test(prompt) ? { topic: 'a lighthouse', look: 'soft light', characters: [] } : { items: [] } };
  };
  const onTimeline = slots => {
    order.push('timeline');
    handed = slots;
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'plan', 'timeline.json'), 'utf8')), slots, 'on disk already');
  };
  await plan(dir, { env: {}, webAsk, onTimeline, audioSeconds: 117.681 });
  assert.equal(order[0], 'timeline');
  assert.ok(order.length > 1 && order.slice(1).every(x => x === 'ai'), order.join(', '));
  assert.ok(handed.some(s => s.kind === 'avatar') && handed.every(s => s.kind && s.end > s.start));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'plan', 'timeline.json'), 'utf8')), handed, 'not changed after');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'plan')).filter(f => /\.tmp$/.test(f)), []);
});

test('the runner\'s two calls: only timeline (the avatar starts from it), then keywords + prompts keep the timeline untouched', async () => {
  // the job runner (29 Nov): plan({ only: 'timeline' }), the HeyGen avatar is cut from it, then
  // plan({ only: ['keywords', 'prompts'] }) while the avatar clips are being made - the timeline must not move
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'speed-'));
  fs.mkdirSync(path.join(dir, 'voice'));
  fs.copyFileSync(path.join(__dirname, 'sample.srt'), path.join(dir, 'voice', 'voiceover.srt'));
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify({ ratio: { avatar: 30, images: 40, stock: 30 }, images: { mode: 'multiple' } }));
  let asked = 0;
  const webAsk = async prompt => { asked++; return { answer: /visual director/.test(prompt) ? { topic: 'a lighthouse', look: 'soft light', characters: [] } : { items: [] } }; };
  const tl = path.join(dir, 'plan', 'timeline.json');
  await plan(dir, { env: {}, webAsk, only: 'timeline', audioSeconds: 117.681 });
  assert.equal(asked, 0, 'the timeline alone asks no AI');
  const text = fs.readFileSync(tl, 'utf8'), mtime = fs.statSync(tl).mtimeMs;
  assert.ok(JSON.parse(text).some(s => s.kind === 'avatar'));
  for (const extra of [{ webAsk }, { provider: 'none' }]) {
    const sum = await plan(dir, { env: {}, ...extra, only: ['keywords', 'prompts'], audioSeconds: 117.681 });
    assert.equal(sum.timeline.state, 'kept');
    assert.equal(fs.readFileSync(tl, 'utf8'), text, 'same timeline');
    assert.equal(fs.statSync(tl).mtimeMs, mtime, 'not even written again');
    assert.ok(sum.keywords.count > 0 && sum.prompts.count > 0);
  }
  assert.ok(asked > 0, 'the second call asked the AI');
  assert.ok(!fs.existsSync(path.join(dir, 'plan', 'old')) || !fs.readdirSync(path.join(dir, 'plan', 'old')).some(f => /^timeline\./.test(f)));
});
