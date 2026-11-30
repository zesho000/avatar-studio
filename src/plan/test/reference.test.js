'use strict';
// Reference channel (docs/CONTRACT.md): its look is the style line of every call; the spoken words still decide what is shown.
// Free, fake AI only.   Run:  node --test src/plan/test/reference.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { plan } = require('../index.js');

const LINES = [
  'The old farmhouse stood alone at the end of the road.',
  'Rain fell on the tin roof all night long.',
  'In the morning the river had flooded the lower field.',
  'My father walked out to the barn without a word.',
  'The cows were standing in water up to their knees.',
  'We spent the whole day moving hay to the high loft.',
];
const LOOK = 'cinematic photo-real, warm golden light, slow drone shots';

function job(name, input) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `plan-ref-${name}-`));
  fs.mkdirSync(path.join(dir, 'voice'));
  let t = 0;
  const f = s => { const ms = Math.round(s * 1000), p = (n, w = 2) => String(n).padStart(w, '0'); return `00:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`; };
  fs.writeFileSync(path.join(dir, 'voice', 'voiceover.srt'), LINES.map((l, k) => { const a = t, b = t + 4.6; t = b + 0.3; return `${k + 1}\n${f(a)} --> ${f(b)}\n${l}\n`; }).join('\n'));
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify(input));
  return { dir, seconds: t };
}

// a fake AI that records what it was told and answers one prompt with a metaphor
function fakeAi(seen) {
  return async (system, user) => {
    seen.push({ system, user });
    if (/visual director/.test(system)) return { topic: 'a farm flood', kind: 'story', style: 'plain photo', look: 'soft light', characters: [] };
    const ids = [...user.matchAll(/^\s*(\d+[a-j]?) \|(?: \d+s \|)? (.*)$/gm)].map(m => ({ id: m[1], text: m[2] }));
    const words = s => s.toLowerCase().replace(/[^a-z ]+/g, ' ').split(/\s+/).filter(w => w.length >= 5).slice(0, 3).join(' ');
    if (/stock video/.test(system)) return { items: ids.map(x => ({ id: x.id, query: `${words(x.text)} drone`, alt: [`${words(x.text)} golden light`] })) };
    return { items: ids.map((x, k) => ({ id: x.id, prompt: k === 0 ? 'A lonely candle melting slowly in the dark' : `Wide shot of ${words(x.text)} in the rain` })) };
  };
}

test('plan.styleLine is the style line of every picture and keyword call, saved in style.json', async () => {
  const { dir, seconds } = job('line', { ratio: { avatar: 0, images: 50, stock: 50 }, images: { mode: 'multiple' }, plan: { styleLine: LOOK, subSeconds: 5 } });
  const seen = [];
  await plan(dir, { env: {}, mockLlm: fakeAi(seen), audioSeconds: seconds });
  const style = JSON.parse(fs.readFileSync(path.join(dir, 'plan', 'style.json'), 'utf8'));
  assert.equal(style.style, LOOK);                                           // replaces the AI's own "plain photo"
  assert.equal(style.reference, LOOK);
  const promptCall = seen.find(c => /image generator/.test(c.system));
  const keywordCall = seen.find(c => /stock video/.test(c.system));
  assert.match(promptCall.user, new RegExp(`Style of every picture: ${LOOK}`));
  assert.match(promptCall.user, /never decides what a picture shows: that always comes from the spoken words/);
  assert.match(keywordCall.user, new RegExp(`Look of the reference channel: ${LOOK}`));
  // accuracy first: the metaphor (a candle) is still thrown out, whatever the look
  const pr = JSON.parse(fs.readFileSync(path.join(dir, 'plan', 'prompts.json'), 'utf8'));
  assert.equal(pr[0].src, 'basic');
  assert.doesNotMatch(pr[0].prompt, /candle/);
  // pace 5 from the reference, with cuts on sentence ends: no picture under 4 s
  assert.ok(pr.every(p => p.dur >= 3.99), JSON.stringify(pr.map(p => p.dur)));
});

test('reference.look alone works too; no reference means no reference line', async () => {
  const a = job('look', { ratio: { avatar: 0, images: 50, stock: 50 }, reference: { id: 'r1', look: LOOK } });
  const seenA = [];
  await plan(a.dir, { env: {}, mockLlm: fakeAi(seenA), audioSeconds: a.seconds });
  assert.equal(JSON.parse(fs.readFileSync(path.join(a.dir, 'plan', 'style.json'), 'utf8')).style, LOOK);
  const b = job('none', { ratio: { avatar: 0, images: 50, stock: 50 } });
  const seenB = [];
  await plan(b.dir, { env: {}, mockLlm: fakeAi(seenB), audioSeconds: b.seconds });
  assert.ok(!seenB.some(c => /reference channel/.test(c.user)));
  assert.equal(JSON.parse(fs.readFileSync(path.join(b.dir, 'plan', 'style.json'), 'utf8')).style, 'plain photo');
});

test('changing the reference look makes style.json again', async () => {
  const { dir, seconds } = job('change', { ratio: { avatar: 0, images: 50, stock: 50 }, plan: { styleLine: LOOK } });
  await plan(dir, { env: {}, mockLlm: fakeAi([]), audioSeconds: seconds });
  const input = JSON.parse(fs.readFileSync(path.join(dir, 'input.json'), 'utf8'));
  input.plan.styleLine = 'black and white film, grainy, handheld';
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify(input));
  await plan(dir, { env: {}, mockLlm: fakeAi([]), audioSeconds: seconds });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'plan', 'style.json'), 'utf8')).style, 'black and white film, grainy, handheld');
});
