'use strict';
// The owner (30 Nov 2026): every stock clip must fit the spoken sentence, no compromise. The stock part goes through the
// main query and then the alternatives, so each stock slot gets up to FOUR alternatives, specific → wide, all from the
// words of that moment. Fake writers, no network, free.   Run:  node --test src/plan/test/alts.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const B = require('../basic.js');
const K = require('../keywords.js');
const N = require('../narration.js');

const story = B.analyse(N.parseSrt(fs.readFileSync(path.join(__dirname, 'sample.srt'), 'utf8')).map(c => c.text).join(' '));
const BARN = { i: 3, start: 10, end: 14, dur: 4, text: 'The night was cold and the barn was dark.' };
const ask = (alt, query = 'dark barn at night') => {
  const seen = [];
  const client = { async askJson(system, user, o) { seen.push({ user, o }); return { items: [{ id: '3', query, alt }] }; } };
  return { client, seen };
};
const one = async (client, slot = BARN) => (await K.makeKeywords([slot], { client, bible: {}, ctx: story }))[0];

test('four AI alternatives are kept whole and in the AI\'s order (specific → wide)', async () => {
  const four = ['old barn interior night', 'wooden barn door', 'farm barn exterior', 'barn in countryside'];
  const { client, seen } = ask(four);
  const kw = await one(client);
  assert.equal(kw.src, 'llm');
  assert.deepEqual(kw.alt, four);
  // the request asks for four, in that order, and has room for the longer answer
  assert.match(seen[0].user, /up to FOUR alternative queries/);
  assert.match(seen[0].user, /\(a\) the same subject said another way.*\(b\) the concrete object or place.*\(c\) the broader subject.*\(d\) a generic shot/s);
  assert.match(seen[0].user, /"alt": \["\.\.\.", "\.\.\.", "\.\.\.", "\.\.\."\]/);
  assert.equal(seen[0].o.maxTokens, 6000);
});

test('duplicates are removed: the main query again, the same words in another order, more than four', async () => {
  const { client } = ask(['barn interior', 'Barn Interior!', 'interior barn', 'dark barn at night', 'night at barn dark', 'barn door', 'barn roof', 'barn wall', 'barn hay']);
  const kw = await one(client);
  assert.deepEqual(kw.alt, ['barn interior', 'barn door', 'barn roof', 'barn wall']);
});

test('an off-topic alternative is dropped and the gap is filled from the spoken words, after the AI\'s own', async () => {
  const { client } = ask(['barn interior', 'city skyline at night', 'spinning roulette wheel', 'barn door']);
  const kw = await one(client);
  assert.deepEqual(kw.alt.slice(0, 2), ['barn interior', 'barn door']);
  assert.equal(kw.alt.length, 4);
  assert.ok(!kw.alt.some(a => /city|skyline|roulette/.test(a)), JSON.stringify(kw.alt));
  for (const a of kw.alt) assert.ok(B.usesSpokenWords(a, BARN.text, story) || B.sharesSubject(a, kw.query), a);
  assert.equal(new Set(kw.alt).size, 4);
});

test('a thin AI answer (no alternatives) is filled up to four', async () => {
  const { client } = ask([]);
  const kw = await one(client);
  assert.equal(kw.src, 'llm');
  assert.equal(kw.alt.length, 4, JSON.stringify(kw.alt));
  assert.ok(!kw.alt.includes(kw.query));
});

test('no AI: the free path fills four too, all different, 2+ words, from the words of that moment', async () => {
  for (const slot of [BARN, { i: 3, start: 0, end: 4, dur: 4, text: 'But she just stared at the floor, her knuckles white on the butter churn.' }]) {
    const kw = await one(null, slot);
    assert.equal(kw.src, 'basic');
    assert.equal(kw.alt.length, 4, JSON.stringify(kw.alt));
    assert.equal(new Set([kw.query, ...kw.alt]).size, 5);
    for (const a of kw.alt) {
      assert.ok(a.split(' ').length >= 2, a);
      assert.ok(B.usesSpokenWords(a, slot.text, story) || B.sharesSubject(a, kw.query), a);
    }
  }
  // time words set the scene, they are not the subject ("night close up" found nothing about the barn)
  assert.ok(!B.keywordsFor(BARN.text, story).alt.some(a => /^night /.test(a)));
});
