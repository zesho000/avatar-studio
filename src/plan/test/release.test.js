'use strict';
// 30 Nov 2026 (job 20261130-112448): a race / hedge loser was stopped, but its account stayed locked while Gemini web
// closed its Chrome; the images step started in that gap and found no free Gmail account (0 of 7 pictures). Now a run
// (plan / fillHoles / backupPrompts) returns only once every account it used is free again.
// Fake browser: like Gemini web, an account is locked while its chat is open and unlocked when the chat is closed
// (closeMs after a stop). No network, free.   Run:  node --test src/plan/test/release.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const L = require('../llm.js');
const { plan } = require('../index.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));
// how: { [account]: ms to answer (null = stuck until stopped) }
function browser(how, closeMs = 60) {
  const locked = new Set(), asks = [];
  const webAsk = (prompt, o) => new Promise((resolve, reject) => {
    const a = { account: o.account, at: Date.now() };
    asks.push(a);
    locked.add(o.account);
    const close = (fn, v) => { locked.delete(o.account); a.end = Date.now(); fn(v); };
    o.signal.addEventListener('abort', () => { a.stopped = Date.now(); setTimeout(() => close(reject, Object.assign(new Error('stopped'), { code: 'stopped' })), closeMs); }, { once: true });
    const ms = how[o.account];
    if (ms != null) setTimeout(() => { if (!a.stopped) close(resolve, { answer: /visual director/.test(prompt) ? { topic: 'a barn', look: 'soft light', characters: [] } : { items: [], by: o.account } }); }, ms);
  });
  return { webAsk, locked, asks };
}

test('a slow Gmail chat that loses the race is stopped at once and its account is free right after release()', async () => {
  const b = browser({ acc1: 5000, acc2: 20 }, 60);
  const c = L.createClient({ provider: 'gemini-web', webAsk: b.webAsk, webAccounts: ['acc1', 'acc2'] });
  const res = await c.askJson('s', 'u', { race: 2 });
  const won = Date.now();
  assert.equal(res.by, 'acc2');
  assert.ok(b.asks[0].stopped - won < 20, 'the loser is stopped as soon as the winner answered');
  await c.release();
  assert.deepEqual([...b.locked], []);
  assert.ok(Date.now() - won < 2000, `free ${Date.now() - won} ms after the winner (never its own 5 s answer / 75 s wait)`);
});

test('the chain hedge: the Gemini key wins, the stuck Gmail chat is stopped and its account given back', async () => {
  const b = browser({ acc1: null }, 60);
  const google = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"by":"key"}' }] } }] }) });
  const c = L.createClient({ provider: 'auto', env: { GEMINI_API_KEY: 'g' }, fetchImpl: google, webAsk: b.webAsk, webAccounts: ['acc1'], chainHedgeMs: 30, webWaitMs: 5000 });
  assert.deepEqual(await c.askJson('s', 'u'), { by: 'key' });
  const won = Date.now();
  await c.release();
  assert.deepEqual([...b.locked], []);
  assert.ok(Date.now() - won < 2000);
  assert.ok(b.asks[0].stopped, 'stopped, not left to its own timeout');
});

test('plan(): when it returns, no Gmail account of the plan is still locked (a stopped style loser closed first)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-'));
  fs.mkdirSync(path.join(dir, 'voice'));
  fs.copyFileSync(path.join(__dirname, 'sample.srt'), path.join(dir, 'voice', 'voiceover.srt'));
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify({ ratio: { avatar: 30, images: 40, stock: 30 }, images: { mode: 'single' } }));
  const b = browser({ acc1: null, acc2: 5 }, 300);            // acc1 never answers; closing its chat takes 300 ms
  const lines = [];
  await plan(dir, { env: {}, webAsk: b.webAsk, webAccounts: ['acc1', 'acc2'], audioSeconds: 117.681, onLog: l => lines.push(l) });
  assert.ok(b.asks[0].account === 'acc1' && b.asks[0].stopped, 'the style race loser was stopped');
  assert.deepEqual([...b.locked], [], 'every account is free for the images step');
  assert.ok(lines.some(l => /closing 1 stopped chat so its account is free for the next step/.test(l)), lines.join('\n'));
});

test('a question the caller stopped is not handed on to the next step (the job stopped the backup prompts)', async () => {
  const b = browser({ acc1: null }, 5);
  const calls = [];
  const google = async url => { calls.push(url); return { ok: true, status: 200, text: async () => '{}' }; };
  const c = L.createClient({ provider: 'auto', env: { GEMINI_API_KEY: 'g' }, fetchImpl: google, webAsk: b.webAsk, webAccounts: ['acc1'], chainHedgeMs: 60, webWaitMs: 5000 });
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 20);
  await assert.rejects(c.askJson('s', 'u', { signal: ctl.signal }), /stopped/);
  await sleep(100);
  assert.equal(calls.length, 0, 'the Gemini key was never asked');
  assert.deepEqual([...b.locked], []);
});
