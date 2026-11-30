'use strict';
// Checker findings on the free path (basic.js), 15 Nov 2026. Free, no network.
// Run:  node --test src/plan/test/basic-fixes.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const B = require('../basic.js');
const N = require('../narration.js');

const REAL_JOB = path.join(__dirname, '..', '..', '..', 'data', 'jobs', '20261115-105424-full-voiceover-e096');

test('screen tutorial needs strong screen words: stories, Roman Urdu and run-on text stay "other"', () => {
  // a farm story with everyday words that are also UI words (field, search, account, menu, box)
  const farm = 'The field was wet. We went to search for the lost calf. By his account the barn was empty. '
    + 'Mam read the menu at the inn. A box of apples sat by the door. The night was cold.';
  assert.equal(B.analyse(farm).kind, 'other');
  // Roman Urdu: "tab" = then
  const urdu = 'Tab woh ghar aaya. Tab maine dekha ke darwaza khula tha. Tab hum sab ro pade. Tab Abba ne kaha chalo.';
  assert.equal(B.analyse(urdu).kind, 'other');
  // one long sentence with no punctuation and one UI-looking word
  const runOn = 'she walked across the field and over the hill and past the river where the old mill stood and she never looked back at the farm';
  assert.equal(B.analyse(runOn).kind, 'other');
  // a real walkthrough still counts
  const tut = 'Click the avatar button. The screen shows a panel on the right. Click generate. Open the editor. '
    + 'The toolbar is at the top. Click save. Sign in to the website. Upload your file.';
  assert.equal(B.analyse(tut).kind, 'screen tutorial');
});

test("the owner's real Google Vids narration is still a screen tutorial", { skip: !fs.existsSync(path.join(REAL_JOB, 'voice', 'voiceover.srt')) }, () => {
  const nar = N.loadNarration(REAL_JOB, { fps: 30, audio: 352.184 });          // reads only
  const ctx = B.analyse(nar.sentences.map(s => s.text).join(' '));
  assert.equal(ctx.kind, 'screen tutorial');
  assert.ok(ctx.products.includes('Google Vids'));
});

test('non-English lines are not judged: a correct English AI answer is kept', () => {
  const ctx = B.analyse('Kapre keechar se bhare hue the.');
  assert.equal(B.isEnglishLine('کپڑے کیچڑ سے بھرے ہوئے تھے'), false);
  assert.equal(B.isEnglishLine('Kapre keechar se bhare hue the aur woh ro rahi thi'), false);
  assert.equal(B.isEnglishLine('The door closed with a sound I will never forget.'), true);
  assert.equal(B.isEnglishLine('Age.'), true);
  assert.equal(B.usesSpokenWords('muddy clothes on a wooden floor', 'کپڑے کیچڑ سے بھرے ہوئے تھے', ctx), true);
  assert.equal(B.usesSpokenWords('muddy clothes on a wooden floor', 'Kapre keechar se bhare hue the aur woh ro rahi thi', ctx), true);
  // English is still judged
  assert.equal(B.usesSpokenWords('dice rolling on table', 'Rerolling forever just burns four of your ten tries.', ctx), false);
});

test('a verb counts when it is all the line says, but never alongside other words', () => {
  const ctx = B.analyse('I nodded. My throat was tight.');
  assert.equal(B.usesSpokenWords('girl nodding in bedroom', 'I nodded.', ctx), true);
  const stitch = 'Or you are just stitching three different videos into one. Same face, better room.';
  assert.equal(B.usesSpokenWords('sewing machine stitching fabric', stitch, ctx), false);
});

test('people and "Today I" are not products; real apps still are', () => {
  const text = 'Hi, I am Sam Carter. Today I show you Canva. A tool called Canva is free. '
    + 'I made a woman named Bella. Meet Sarah Khan, my friend. Open Google Vids and click the button. Google Vids is free.';
  const p = B.detectProducts(text);
  assert.ok(p.includes('Canva'), JSON.stringify(p));
  assert.ok(p.includes('Google Vids'));
  for (const bad of ['Sam Carter', 'Today I', 'Bella', 'Sarah Khan']) assert.ok(!p.includes(bad), `${bad} in ${JSON.stringify(p)}`);
  assert.ok(!p.some(n => n.split(' ').includes('I')));
});

test('screen line with no app and no screen part: a real query and 2 alternatives (4 with an app)', () => {
  const ctx = { kind: 'screen tutorial', products: [], theme: [], themeQuery: '' };
  const k = B.keywordsFor('That was true once. It is not true today.', ctx);
  assert.equal(k.query, 'computer screen close up');
  assert.equal(k.alt.length, 2);
  assert.ok(!k.alt.includes(k.query));
  assert.ok([k.query, ...k.alt].every(q => q !== 'on laptop screen'));
  // with an app the old query stays, and 4 alternatives
  const k2 = B.keywordsFor('The tool is called Google Vids.', { ...ctx, products: ['Google Vids'] });
  assert.equal(k2.query, 'google vids on laptop screen');
  assert.equal(k2.alt.length, 4);
});
