'use strict';
// checkKey(): the API keys page's Test button, with free calls only (fake network).   Run:  node --test src/plan/test/checkkey.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkKey, plan } = require('../index.js');

// a fake server: answers [status, body] for every request and remembers the URLs and headers
function fake(status, body) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    if (status === 'down') throw Object.assign(new TypeError('fetch failed'), { cause: new Error('ENOTFOUND') });
    return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
  };
  fn.calls = calls;
  return fn;
}

test('a working key: a free call (OpenRouter key info, others list models), and the credit left', async () => {
  const or = fake(200, { data: { label: 'my key', limit_remaining: 4.5 } });
  assert.deepEqual(await checkKey('OPENROUTER_API_KEY', { env: { OPENROUTER_API_KEY: 'sk-or-1' }, fetchImpl: or }),
    { ok: true, message: 'OpenRouter key works ($4.50 credit left).' });
  assert.equal(or.calls[0].url, 'https://openrouter.ai/api/v1/key');
  assert.equal(or.calls[0].init.headers.Authorization, 'Bearer sk-or-1');
  assert.equal(or.calls[0].init.method, undefined, 'a GET, nothing is generated');
  const g = fake(200, { models: [] });
  assert.equal((await checkKey('GEMINI_API_KEY', { env: { GEMINI_API_KEY: 'AIza-1' }, fetchImpl: g })).ok, true);
  assert.ok(g.calls[0].url.endsWith('/v1beta/models?pageSize=1'));
  assert.equal(g.calls[0].init.headers['x-goog-api-key'], 'AIza-1');
  for (const [name, host] of [['OPENAI_API_KEY', 'https://api.openai.com/v1/models'], ['OPENLUX_API_KEY', 'https://api.openlux.ai/v1/models']]) {
    const f = fake(200, { data: [] });
    assert.deepEqual(await checkKey(name, { env: { [name]: 'k' }, fetchImpl: f }), { ok: true, message: `${name === 'OPENAI_API_KEY' ? 'OpenAI' : 'OpenLux'} key works.` });
    assert.equal(f.calls[0].url, host);
  }
});

test('a dead key, no credits, busy, no internet, not saved: plain messages, the key never shown', async () => {
  const dead = await checkKey('OPENROUTER_API_KEY', { env: { OPENROUTER_API_KEY: 'sk-or-dead' }, fetchImpl: fake(401, { error: { message: 'User not found. sk-or-dead' } }) });
  assert.deepEqual(dead, { ok: false, message: 'OpenRouter refused this key (401). Make a new key.' });
  const gemBad = await checkKey('GEMINI_API_KEY', { env: { GEMINI_API_KEY: 'AIza-x' }, fetchImpl: fake(400, { error: { status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' } }) });
  assert.deepEqual(gemBad, { ok: false, message: 'Google Gemini refused this key (400). Make a new key.' });
  const empty = await checkKey('OPENLUX_API_KEY', { env: { OPENLUX_API_KEY: 'lux' }, fetchImpl: fake(401, { error: { message: 'Token quota exhausted' } }) });
  assert.deepEqual(empty, { ok: false, message: 'OpenLux has no credits left on this key (401). Top up the account.' });
  assert.match((await checkKey('OPENAI_API_KEY', { env: { OPENAI_API_KEY: 'k' }, fetchImpl: fake(429, {}) })).message, /busy \(429\)/);
  assert.match((await checkKey('OPENAI_API_KEY', { env: { OPENAI_API_KEY: 'k' }, fetchImpl: fake('down') })).message, /Could not reach OpenAI \(network problem\)/);
  assert.deepEqual(await checkKey('OPENAI_API_KEY', { env: {} }), { ok: false, message: 'No OpenAI key is saved.' });
  assert.ok(!JSON.stringify(dead).includes('sk-or-dead'));
});

test('a key name that is not ours → null', async () => {
  assert.equal(await checkKey('PEXELS_API_KEY', { env: { PEXELS_API_KEY: 'x' } }), null);
  assert.equal(await checkKey('', {}), null);
});

test('a plan run with a dead key says plainly why the free path was used', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-deadkey-'));
  fs.mkdirSync(path.join(dir, 'voice'));
  fs.writeFileSync(path.join(dir, 'voice', 'voiceover.srt'), '1\n00:00:00,000 --> 00:00:05,000\nThe old barn stood at the end of the road.\n\n2\n00:00:05,200 --> 00:00:10,000\nRain fell on the tin roof all night.\n');
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify({ ratio: { avatar: 0, images: 50, stock: 50 } }));
  const lines = [];
  await plan(dir, { env: {}, provider: 'openrouter', apiKey: 'sk-or-dead', fetchImpl: fake(401, { error: { message: 'User not found.' } }), audioSeconds: 10, onLog: l => lines.push(l) });
  assert.ok(lines.some(l => /ai: stopped - OpenRouter refused this key \(401\)\. Make a new key .*free basic keywords and prompts were used/.test(l)), lines.join('\n'));
  assert.ok(!fs.readFileSync(path.join(dir, 'log.txt'), 'utf8').includes('sk-or-dead'));
});
