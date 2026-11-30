'use strict';
// Picture-safe wording (27 Nov 2026): Gemini refused to write prompts for "forced into an Amish marriage at 16 ...
// wedding night", and the image model refused the quoted line. Free, fake AI only.   Run:  node --test src/plan/test/safety.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const B = require('../basic.js');
const { plan } = require('../index.js');

const LINES = [
  [0, 3.3, 'The door closed with a sound I will never forget.'],
  [3.5, 7.7, 'I stood frozen on the wooden floor, my new husband just inches away.'],
  [7.8, 13.7, 'I was forced into an Amish marriage at 16, and what happened on my wedding night still follows me.'],
  [13.8, 20, 'I didn\'t know it yet, but that night would plant a cold seed in my chest that grows even now, 30 years later.'],
];
const TRIGGER = /\bat 16\b|\b1[0-7][- ]year[- ]old\b|\bforced into\b|\bwedding night\b|\bsixteen-year-old\b/i;

test('the softener: minor ages, "forced into", "wedding night", sex and gore words; adult ages and times stay', () => {
  assert.equal(B.softenForPictures('I was forced into an Amish marriage at 16, and what happened on my wedding night still follows me.'),
    'I was placed in an Amish marriage when young, and what happened on the evening after the wedding still follows me.');
  assert.equal(B.softenForPictures('a 16-year-old Amish girl'), 'a young Amish girl');
  assert.equal(B.softenForPictures('I was only sixteen, just two months past my birthday'), 'I was very young, just two months past my birthday');
  for (const keep of ['30 years later', 'at 9 am we left', 'just 5 minutes', 'at 16:30 the bus came', 'a 45 year old woman']) {
    assert.equal(B.softenForPictures(keep), keep);
  }
  assert.doesNotMatch(B.softenForPictures('the blood on the floor after the rape'), /blood|rape/);
});

test('the free path: no trigger words, the narrator is the woman the words say, stock leans on the setting', () => {
  const ctx = B.analyse(LINES.map(l => l[2]).join(' '));
  assert.equal(ctx.narrator, 'a woman');
  const scene = B.basicScene(LINES[2][2], ctx);
  assert.doesNotMatch(scene, TRIGGER);
  assert.match(scene, /Main person: a woman\./);
  assert.match(B.keywordsFor(LINES[1][2], ctx).query, /^amish .*floor/);
});

test('plan(): no AI request carries the trigger words, so the AI answers (instead of refusing)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-safety-'));
  fs.mkdirSync(path.join(dir, 'voice'));
  const f = s => { const ms = Math.round(s * 1000), p = (n, w = 2) => String(n).padStart(w, '0'); return `00:00:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`; };
  fs.writeFileSync(path.join(dir, 'voice', 'voiceover.srt'), LINES.map((l, k) => `${k + 1}\n${f(l[0])} --> ${f(l[1])}\n${l[2]}\n`).join('\n'));
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify({ ratio: { avatar: 0, images: 50, stock: 50 }, images: { mode: 'single' } }));
  const seen = [];
  // like Gemini on 27 Nov: a request with those words gets "I'm sorry ..." instead of JSON
  const mock = async (system, user) => {
    seen.push(user);
    if (TRIGGER.test(user)) throw new Error('Gemini gave no JSON: "I\'m sorry ... may go against my guidelines."');
    if (/visual director/.test(system)) return { kind: 'story', topic: 'an arranged Amish marriage', look: 'oil lamp light', characters: [{ name: 'the narrator', look: '16-year-old Amish girl, plain dark dress' }] };
    const ids = [...user.matchAll(/^\s*(\d+[a-j]?) \|(?: \d+s \|)? (.*)$/gm)].map(m => m[1]);
    if (/stock video/.test(system)) return { items: ids.map(id => ({ id, query: 'amish farmhouse wooden floor door', alt: ['amish farmhouse interior'] })) };
    return { items: ids.map(id => ({ id, prompt: 'The narrator, a young Amish woman, sits by an oil lamp in a plain farmhouse room at night' })) };
  };
  await plan(dir, { env: {}, mockLlm: mock, audioSeconds: 20 });
  assert.ok(seen.length >= 3);
  assert.ok(seen.every(u => !TRIGGER.test(u)), 'a trigger word reached the AI');
  const pr = JSON.parse(fs.readFileSync(path.join(dir, 'plan', 'prompts.json'), 'utf8'));
  const kw = JSON.parse(fs.readFileSync(path.join(dir, 'plan', 'keywords.json'), 'utf8'));
  assert.ok(pr.every(p => !TRIGGER.test(p.prompt)));
  assert.ok(kw.every(k => k.src === 'llm'), JSON.stringify(kw));
});
