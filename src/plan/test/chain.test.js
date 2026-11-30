'use strict';
// The owner's free-first order for prompts, stock keywords and the style (29 Nov 2026, changed the same day):
// 1. his Gmail accounts in Gemini web (every ready account in turn) 2. the Gemini API key (free tier) 3. OpenRouter
// DeepSeek V4 Pro, paid, only with the user's yes. "hamesha pehli priority deni hai free wali cheez ko".
// Fake Google, fake OpenRouter, fake browser: free, no network.   Run:  node --test src/plan/test/chain.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const L = require('../llm.js');
const { plan } = require('../index.js');

const ANSWER = { items: [{ id: '1', query: 'farm' }] };
const geminiOk = [200, { candidates: [{ content: { parts: [{ text: JSON.stringify(ANSWER) }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 } }];
const routerOk = [200, { choices: [{ message: { content: JSON.stringify(ANSWER) } }], usage: { prompt_tokens: 1000, completion_tokens: 200 } }];
// a fake internet: Google answers `google`, OpenRouter answers `router`; every call is kept
function net({ google = geminiOk, router = routerOk } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    const who = /generativelanguage/.test(url) ? 'google' : /openrouter/.test(url) ? 'router' : 'other';
    calls.push({ who, url, body: JSON.parse(init.body) });
    const [status, body] = who === 'google' ? google : router;
    return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
  };
  fn.calls = calls;
  return fn;
}
const KEYS = { GEMINI_API_KEY: 'g-key', OPENROUTER_API_KEY: 'or-key' };
const err = (code, message) => Object.assign(new Error(message), { code });
// Gemini web's own answer when an account is at its limit: no JSON, so the browser part says "gave no JSON"
const atLimit = () => err('gemini_refused', 'Gemini gave no JSON: "You\'ve reached your limit for today. Try again later."');

test('the Gmail accounts answer first; the Gemini key and DeepSeek are not touched', async () => {
  const f = net();
  const asked = [];
  const c = L.createClient({ provider: 'auto', env: KEYS, fetchImpl: f, allowPaid: true, webAccounts: ['acc1', 'acc2'],
    webAsk: async (p, o) => { asked.push(o.account); return { answer: ANSWER }; } });
  assert.equal(c.label, 'free first: Gmail accounts, then Gemini key, then DeepSeek V4 Pro');
  assert.deepEqual(await c.askJson('s', 'u'), ANSWER);
  assert.deepEqual(await c.askJson('s', 'u2'), ANSWER);
  assert.deepEqual(asked, ['acc1', 'acc2'], 'each question on the next account');
  assert.equal(f.calls.length, 0);
  assert.equal(c.usage.costUsd, 0, 'free');
  assert.deepEqual(c.used, ['Gemini (your Gmail accounts)']);
  assert.deepEqual(c.accounts, ['acc1', 'acc2']);
  assert.equal(L.createClient({ provider: 'auto', env: KEYS, webAsk: async () => ({ answer: ANSWER }) }).label,
    'free first: Gmail accounts, then Gemini key', 'no yes: the paid step is not in the order');
});

test('one account at its limit: the next account answers at once; every account at its limit: the Gemini key takes over for good', async () => {
  const f = net();
  const lines = [];
  const asked = [];
  let full = new Set(['acc1']);
  const c = L.createClient({ provider: 'auto', env: KEYS, fetchImpl: f, log: l => lines.push(l), webAccounts: ['acc1', 'acc2'],
    webAsk: async (p, o) => { asked.push(o.account); if (full.has(o.account)) throw atLimit(); return { answer: ANSWER }; } });
  assert.deepEqual(await c.askJson('s', 'u'), ANSWER);
  assert.deepEqual(asked, ['acc1', 'acc2'], 'acc1 at its limit → acc2 in the same request');
  assert.equal(f.calls.length, 0, 'the Gemini key is not needed while an account is left');
  assert.ok(lines.some(l => /acc1 hit its limit - switching to the next account \(1 left\)/.test(l)), lines.join('\n'));

  full = new Set(['acc1', 'acc2']);
  assert.deepEqual(await c.askJson('s', 'u2'), ANSWER);
  assert.deepEqual(asked, ['acc1', 'acc2', 'acc2'], 'acc1 is not asked again');
  assert.equal(f.calls.filter(x => x.who === 'google').length, 1, 'the Gemini key answered');
  assert.ok(lines.some(l => /stopped \(every Gmail account stopped \(acc1: limit reached, acc2: limit reached\)\) - the next one in the free-first order takes over/.test(l)), lines.join('\n'));
  assert.deepEqual(await c.askJson('s', 'u3'), ANSWER);
  assert.equal(asked.length, 3, 'the Gmail accounts are not tried again in this job');
  assert.equal(f.calls.filter(x => x.who === 'google').length, 2);
  assert.deepEqual(c.used, ['Gemini (your Gmail accounts)', 'Google Gemini']);
});

test('a Gmail answer that is not usable (bad JSON) sends only that request to the Gemini key; the next goes back to Gmail', async () => {
  const f = net();
  let web = 0;
  const c = L.createClient({ provider: 'auto', env: KEYS, fetchImpl: f, webAccounts: ['acc1'],
    webAsk: async () => { web++; if (web === 1) throw err('gemini_refused', 'Gemini\'s answer was not valid JSON: "{items: ["'); return { answer: ANSWER }; } });
  assert.deepEqual(await c.askJson('s', 'u'), ANSWER);
  assert.equal(f.calls.length, 1, 'the Gemini key answered the first request');
  assert.deepEqual(await c.askJson('s', 'u2'), ANSWER);
  assert.equal(web, 2, 'the second request is back on the Gmail account');
  assert.equal(f.calls.length, 1);
});

test('no Gmail account left and the Gemini free quota used up: with the yes DeepSeek V4 Pro answers', async () => {
  const f = net({ google: [429, { error: { code: 429, message: 'You exceeded your current quota: GenerateRequestsPerDayPerProjectPerModel-FreeTier', status: 'RESOURCE_EXHAUSTED' } }] });
  const c = L.createClient({ provider: 'auto', env: KEYS, fetchImpl: f, retryWaitMs: 1, allowPaid: true, webAccounts: ['acc1'],
    webAsk: async () => { throw err('not_logged_in', 'Gemini asks acc1 to sign in'); } });
  assert.deepEqual(await c.askJson('s', 'u'), ANSWER);
  assert.equal(f.calls.filter(x => x.who === 'router').length, 1);
});

test('no Gmail account and no yes for the paid step: the AI stops (the free basic path is used), DeepSeek is never called', async () => {
  const f = net({ google: [401, { error: { message: 'API key not valid' } }] });
  const c = L.createClient({ provider: 'auto', env: KEYS, fetchImpl: f,
    webAsk: async () => { throw err('no_account', 'no ready Gemini account'); } });
  await assert.rejects(c.askJson('s', 'u'), e => e.fatal === true);
  assert.ok(c.dead);
  assert.equal(f.calls.filter(x => x.who === 'router').length, 0, 'no paid call without the yes');
});

test('with the yes: DeepSeek V4 Pro on OpenRouter is the last step, and its cost is counted', async () => {
  const f = net({ google: [401, { error: { message: 'API key not valid' } }] });
  const c = L.createClient({ provider: 'auto', env: KEYS, fetchImpl: f, allowPaid: true,
    webAsk: async () => { throw err('blocked', 'Google shows "unusual traffic"'); } });
  assert.deepEqual(await c.askJson('s', 'u'), ANSWER);
  const paid = f.calls.filter(x => x.who === 'router');
  assert.equal(paid.length, 1);
  assert.equal(paid[0].body.model, 'deepseek/deepseek-v4-pro');
  assert.ok(c.usage.costUsd > 0 && c.usage.costUsd < 0.01, `cost ${c.usage.costUsd}`);
});

test('a step that is not set up is skipped: no Gmail account → the Gemini key first', async () => {
  const f = net();
  const c = L.createClient({ provider: 'auto', env: KEYS, fetchImpl: f, noWeb: true });
  assert.equal(c.label, 'free first: Gemini key');
  assert.deepEqual(await c.askJson('s', 'u'), ANSWER);
  assert.deepEqual(f.calls.map(x => x.who), ['google']);
  assert.equal(L.createClient({ provider: 'auto', env: { OPENROUTER_API_KEY: 'or-key' }, noWeb: true }), null, 'nothing free set up and no yes: no AI');
});

test('plan() with auto and no yes: the Gmail accounts write everything; summary says which step and which accounts, $0', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-'));
  fs.mkdirSync(path.join(dir, 'voice'));
  fs.copyFileSync(path.join(__dirname, 'sample.srt'), path.join(dir, 'voice', 'voiceover.srt'));
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify({ ratio: { avatar: 30, images: 40, stock: 30 }, images: { mode: 'single' } }));
  const f = net();
  let n = 0;
  const webAsk = async prompt => ({ account: `acc${(n++ % 2) + 1}`, answer: /visual director/.test(prompt)
    ? { topic: 'a lighthouse keeper', setting: 'a coast', look: 'soft light', characters: [], avoid: '' } : { items: [] } });
  const sum = await plan(dir, { env: KEYS, fetchImpl: f, webAsk, audioSeconds: 117.681 });
  assert.equal(sum.ai.provider, 'auto');
  assert.equal(sum.ai.costUsd, 0);
  assert.equal(f.calls.length, 0, 'the Gemini key was not needed');
  assert.deepEqual(sum.ai.used, ['Gemini (your Gmail accounts)']);
  assert.deepEqual(sum.ai.accounts, ['acc1', 'acc2']);
  const log = fs.readFileSync(path.join(dir, 'log.txt'), 'utf8');
  assert.match(log, /ai: free first: Gmail accounts, then Gemini key \(DeepSeek V4 Pro is off: it costs money and needs your yes\)/);
});

test('plan() with auto, its own env and no fake browser (the tests): the real Chrome is never started, the Gemini key answers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-'));
  fs.mkdirSync(path.join(dir, 'voice'));
  fs.copyFileSync(path.join(__dirname, 'sample.srt'), path.join(dir, 'voice', 'voiceover.srt'));
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify({ ratio: { avatar: 30, images: 40, stock: 30 }, images: { mode: 'single' } }));
  const f = net();
  const sum = await plan(dir, { env: KEYS, fetchImpl: f, audioSeconds: 117.681 });
  assert.equal(sum.ai.costUsd, 0);
  assert.ok(f.calls.length >= 3 && f.calls.every(x => x.who === 'google'), 'only the free Gemini key was used');
  assert.match(fs.readFileSync(path.join(dir, 'log.txt'), 'utf8'), /ai: free first: Gemini key \(DeepSeek V4 Pro is off/);
});
