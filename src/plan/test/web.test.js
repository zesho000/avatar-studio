'use strict';
// Gemini web speed (29 Nov 2026): one answer stuck for 214 s held a 1-minute video. Now an answer gets a time limit,
// then one more try in a new chat; keywords and prompts are asked at the same time. The owner (29 Nov): every ready
// Gmail account is used in turn, and one at its limit is left at once for the next. Free, no browser, no network.
// Run:  node --test src/plan/test/web.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const L = require('../llm.js');
const { plan } = require('../index.js');

const SAMPLE = fs.readFileSync(path.join(__dirname, 'sample.srt'), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const timeout = () => Object.assign(new Error('Gemini did not finish its answer in 75 s'), { code: 'timeout' });

test('a stuck answer is asked once more in a new chat; the second answer is used', async () => {
  const lines = [];
  let calls = 0;
  const webAsk = async (prompt, o) => {
    calls++;
    assert.equal(o.timeoutMs, 75000, 'each answer gets 75 s');
    if (calls === 1) throw timeout();
    return { answer: { ok: 1 } };
  };
  const c = L.createClient({ provider: 'gemini-web', webAsk, log: l => lines.push(l) });
  assert.deepEqual(await c.askJson('system', 'user'), { ok: 1 });
  assert.equal(calls, 2);
  assert.ok(lines.some(l => /asking once more/.test(l)), lines.join('\n'));
  assert.equal(c.dead, null);
});

test('two stuck answers: the batch fails (basic fallback for it), the AI stays on for the next batch', async () => {
  let calls = 0;
  const c = L.createClient({ provider: 'gemini-web', webAsk: async () => { calls++; throw timeout(); } });
  await assert.rejects(c.askJson('s', 'u'), /did not finish/);
  assert.equal(calls, 2, 'one try more, not more');
  assert.equal(c.dead, null);
});

test('a signed-out account or "unusual traffic" still stops the AI at once (no second try)', async () => {
  let calls = 0;
  const c = L.createClient({ provider: 'gemini-web', webAsk: async () => { calls++; throw Object.assign(new Error('Gemini asks acc1 to sign in'), { code: 'not_logged_in' }); } });
  await assert.rejects(c.askJson('s', 'u'), e => e.fatal === true);
  assert.equal(calls, 1);
  assert.match(c.dead, /sign in/);
});

test('every ready account works at the same time, never two questions on one account, and they go round', async () => {
  // the owner: "dus ke dus accounts se" - all the ready accounts at once, none sitting on one account
  const seen = [], on = {};
  let active = 0, most = 0, shared = 0;
  const webAsk = async (prompt, o) => {
    active++; most = Math.max(most, active);
    on[o.account] = (on[o.account] || 0) + 1;
    if (on[o.account] > 1) shared++;
    seen.push({ account: o.account, active });
    await sleep(20);
    active--; on[o.account]--;
    return { answer: { ok: 1 } };
  };
  const c = L.createClient({ provider: 'gemini-web', webAsk, webAccounts: ['acc1', 'acc2', 'acc3'] });
  await Promise.all(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(q => c.askJson('s', q)));
  assert.equal(seen.length, 7);
  assert.equal(most, 3, 'all three accounts at once, not more');
  assert.deepEqual(seen.slice(0, 3).map(x => x.account), ['acc1', 'acc2', 'acc3'], 'the first three at once are on three accounts');
  assert.equal(shared, 0, 'never two questions at once on one account');
  assert.deepEqual(c.accounts, ['acc1', 'acc2', 'acc3']);
  // one after the other: round and round
  const one = [];
  const r = L.createClient({ provider: 'gemini-web', webAccounts: ['acc1', 'acc2', 'acc3'], webAsk: async (p, o) => { one.push(o.account); return { answer: {} }; } });
  for (const q of [1, 2, 3, 4]) await r.askJson('s', String(q));
  assert.deepEqual(one, ['acc1', 'acc2', 'acc3', 'acc1']);
});

test('the owner: an account that hits its limit is left at once for the next; signed out too; when all are out the AI stops', async () => {
  // "ek account ki limit hit ho gayi toh woh dusre account pe switch kar jaye"
  const lines = [];
  const asked = [];
  const state = { acc1: 'ok', acc2: 'limit', acc3: 'ok' };
  const webAsk = async (p, o) => {
    asked.push(o.account);
    if (state[o.account] === 'limit') throw Object.assign(new Error('Gemini gave no JSON: "You\'ve reached your limit. Try again later."'), { code: 'gemini_refused' });
    if (state[o.account] === 'out') throw Object.assign(new Error(`Gemini asks ${o.account} to sign in`), { code: 'not_logged_in' });
    return { answer: { by: o.account } };
  };
  const c = L.createClient({ provider: 'gemini-web', webAsk, webAccounts: ['acc1', 'acc2', 'acc3'], log: l => lines.push(l) });
  assert.deepEqual(await c.askJson('s', '1'), { by: 'acc1' });
  assert.deepEqual(await c.askJson('s', '2'), { by: 'acc3' }, 'acc2 at its limit: acc3 answers in the same request');
  assert.ok(lines.some(l => /acc2 hit its limit - switching to the next account \(2 left\)/.test(l)), lines.join('\n'));
  assert.deepEqual(await c.askJson('s', '3'), { by: 'acc1' });
  assert.deepEqual(await c.askJson('s', '4'), { by: 'acc3' }, 'acc2 is not asked again');
  assert.deepEqual(asked, ['acc1', 'acc2', 'acc3', 'acc1', 'acc3']);
  assert.equal(c.dead, null);

  state.acc1 = 'out';
  state.acc3 = 'limit';
  await assert.rejects(c.askJson('s', '5'), e => e.fatal === true);
  assert.match(c.dead, /every Gmail account stopped \(acc2: limit reached, acc1: signed out, acc3: limit reached\)/);
  assert.ok(lines.some(l => /acc3 hit its limit - no Gmail account left/.test(l)), lines.join('\n'));
  await assert.rejects(c.askJson('s', '6'), e => e.fatal === true);
  assert.equal(asked.length, 7, 'nothing is asked once every account is out');
});

test('a stuck answer on one account is asked once more on the next account', async () => {
  const asked = [];
  const c = L.createClient({ provider: 'gemini-web', webAccounts: ['acc1', 'acc2'], webAsk: async (p, o) => {
    asked.push(o.account);
    if (asked.length === 1) throw timeout();
    return { answer: { ok: 1 } };
  } });
  assert.deepEqual(await c.askJson('s', 'u'), { ok: 1 });
  assert.deepEqual(asked, ['acc1', 'acc2']);
  assert.equal(c.dead, null, 'a slow answer does not take the account out');
});

test('plan() with Gemini web: keywords and prompts are asked at the same time, after the style', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-web-'));
  fs.mkdirSync(path.join(dir, 'voice'));
  fs.writeFileSync(path.join(dir, 'voice', 'voiceover.srt'), SAMPLE);
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify({ ratio: { avatar: 0, images: 50, stock: 50 }, images: { mode: 'single' } }));
  let active = 0, most = 0;
  const order = [];
  const webAsk = async prompt => {
    active++; most = Math.max(most, active);
    const kind = /visual director/.test(prompt) ? 'style' : /stock video/.test(prompt) ? 'keywords' : 'prompts';
    order.push(`${kind} start`);
    await sleep(40);
    order.push(`${kind} end`);
    active--;
    if (kind === 'style') return { answer: { topic: 'a lighthouse keeper', setting: 'a coast', look: 'soft light', characters: [], avoid: '' } };
    return { answer: { items: [] } };                               // nothing usable: the free searches and prompts fill in
  };
  const sum = await plan(dir, { env: {}, provider: 'gemini-web', webAsk, audioSeconds: 117.681 });
  assert.equal(order[0], 'style start');
  assert.equal(order[1], 'style end', 'the style comes first: keywords and prompts use it');
  assert.equal(most, 2, `keywords and prompts overlap (order: ${order.join(', ')})`);
  assert.ok(sum.keywords.count > 0 && sum.prompts.count > 0);
  assert.ok(fs.existsSync(path.join(dir, 'plan', 'keywords.json')) && fs.existsSync(path.join(dir, 'plan', 'prompts.json')));
});
