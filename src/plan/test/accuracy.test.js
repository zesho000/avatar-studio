'use strict';
// Accuracy of the pictures and stock searches (fake AI only, free).   Run:  node --test src/plan/test/accuracy.test.js
// What the owner saw on 15 Nov 2026: an invented "narrator" in 24 of 48 pictures, metaphors for stock
// ("old rotary phone" for "That was true once. It is not true today."), no screen shots in a screen tutorial.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const B = require('../basic.js');
const P = require('../prompts.js');
const K = require('../keywords.js');
const { plan } = require('../index.js');

// a screen tutorial in the owner's words (lines from his 15 Nov video)
const TUTORIAL = [
  'The people you are about to see are not real.',
  'Every guide online says you need a paid plan for this.',
  'That was true once. It is not true today.',
  'The tool is called Google Vids.',
  'It is free, it is from Google and most people have never opened it.',
  'Go to Google, type Google Vids, click the first result and sign in.',
  'You will land on a screen that looks a lot like Google Docs.',
  'The strip at the bottom is your timeline and every clip you make drops in there.',
  'On the right you will find AI video, image and voiceover.',
  'Click the avatar button on the right.',
  'Because a kitchen and an office make two completely different promises.',
  'Then name her. I called her Bella.',
  'Bella is an artist in a studio. So her script is about her art.',
];
const TEXT = TUTORIAL.join(' ');

test('the free path knows a screen tutorial and the apps it names', () => {
  const ctx = B.analyse(TEXT);
  assert.equal(ctx.kind, 'screen tutorial');
  assert.ok(ctx.products.includes('Google Vids'), JSON.stringify(ctx.products));
  assert.ok(ctx.products.includes('Google Docs'));
  // a story stays a story
  assert.equal(B.analyse('The door closed. I stood frozen on the wooden floor. The morning of my wedding, I woke to rain.').kind, 'other');
});

test('free stock searches: literal screen words for the app, real things stay real, no metaphors', () => {
  const ctx = B.analyse(TEXT);
  assert.equal(B.keywordsFor('The tool is called Google Vids.', ctx).query, 'google vids on laptop screen');
  assert.equal(B.keywordsFor('Go to Google, type Google Vids, click the first result and sign in.', ctx).query, 'google vids search results on laptop screen');
  assert.equal(B.keywordsFor('The strip at the bottom is your timeline and every clip you make drops in there.', ctx).query, 'google vids timeline on laptop screen');
  const abstract = B.keywordsFor('That was true once. It is not true today.', ctx);
  assert.equal(abstract.query, 'google vids on laptop screen', 'an abstract line shows the main subject, not a rotary phone');
  assert.equal(abstract.alt.length, 3);
  const real = B.keywordsFor('Because a kitchen and an office make two completely different promises.', ctx);
  assert.match(real.query, /kitchen.*office|office.*kitchen/);
  assert.deepEqual(real.alt, ['kitchen close up', 'office close up', 'kitchen interior', 'kitchen wide shot']);      // the line's own words, not the video's theme
  // the longest app name wins, and joining clips is about the app, not a sewing machine
  assert.equal(B.screenTarget('You will land on a screen that looks a lot like Google Docs.', ctx).named, 'Google Docs');
  assert.equal(B.keywordsFor('Or you are just stitching three different videos into one.', ctx).query, 'google vids on laptop screen');
});

test('stock alternatives keep all their words (cleanQuery is never fed an array index as a word limit)', async () => {
  const story = B.analyse('I was forced into an Amish marriage. We lived on a small dairy farm in Lancaster County. The night was cold.');
  const k = B.keywordsFor('The night was cold and the barn was dark.', story);
  assert.equal(k.alt.length, 4);
  assert.ok(k.alt.every(a => a.split(' ').length >= 2), JSON.stringify(k.alt));
  // the AI's own alternatives come through whole
  const client = { async askJson() { return { items: [{ id: '4', query: 'google vids editor on laptop screen', alt: ['google vids tool on computer screen', 'google vids website on laptop'] }] }; } };
  const [kw] = await K.makeKeywords([{ i: 4, start: 0, end: 5, dur: 5, text: 'The tool is called Google Vids.' }], { client, bible: {}, ctx: B.analyse(TEXT) });
  assert.deepEqual(kw.alt.slice(0, 2), ['google vids tool on computer screen', 'google vids website on laptop']);
  assert.deepEqual(kw.alt.slice(2), ['google vids tool on laptop', 'google vids on computer screen'], 'filled with screen searches');
});

test('stock searches come from the words spoken in that slot: a metaphor or mood is replaced', async () => {
  const ctx = B.analyse(TEXT);
  const slots = [
    { i: 1, start: 0, end: 5, dur: 5, text: 'Go to Google, type Google Vids, click the first result and sign in.' },
    { i: 2, start: 5, end: 9, dur: 4, text: 'Rerolling forever just burns four of your ten tries.' },
    { i: 3, start: 9, end: 13, dur: 4, text: 'That was true once. It is not true today.' },
  ];
  const client = { async askJson() { return { items: [
    { id: '1', query: 'typing google vids in google search', alt: ['dice rolling on table', 'google search page typing'] },
    { id: '2', query: 'dice rolling on table', alt: ['spinning roulette wheel'] },
    { id: '3', query: 'google vids editor on laptop screen', alt: ['old rotary phone dusty shelf'] },
  ] }; } };
  const lines = [];
  const kw = await K.makeKeywords(slots, { client, bible: { kind: 'screen tutorial', products: ['Google Vids', 'Google'] }, ctx, log: l => lines.push(l) });
  // 1: the AI search uses the spoken words → kept; its metaphor alternative is dropped for one from the words
  assert.equal(kw[0].src, 'llm');
  assert.equal(kw[0].query, 'typing google vids in google search');
  assert.ok(kw[0].alt.includes('google search page typing'));
  assert.ok(!kw[0].alt.includes('dice rolling on table'));
  // 2: a metaphor ("dice") for "rerolling ... tries" → replaced by a search from the words
  assert.equal(kw[1].src, 'basic');
  assert.doesNotMatch(kw[1].query, /dice|roulette/);
  // 3: an abstract line may show the main app, but not a rotary phone
  assert.equal(kw[2].src, 'llm');
  assert.ok(!kw[2].alt.some(a => /rotary/.test(a)));
  assert.ok(lines.some(l => /did not use the spoken words/.test(l)));
  // a metaphor that borrows a spoken verb is still a metaphor
  const stitch = 'Or you are just stitching three different videos into one. Same face, better room.';
  assert.equal(B.usesSpokenWords('sewing machine stitching fabric', stitch, ctx), false);
  assert.equal(B.usesSpokenWords('video clips joined on laptop screen', stitch, ctx), true);
  assert.equal(B.usesSpokenWords('fingers typing on laptop keyboard', 'Go to Google, type Google Vids.', ctx), true);
  // the free path's alternatives also use the spoken words
  const free = B.keywordsFor('Go to Google, type Google Vids, click the first result and sign in.', ctx);
  assert.ok(free.alt.includes('typing google vids on laptop'), JSON.stringify(free.alt));
  for (const q of [free.query, ...free.alt]) assert.ok(B.usesSpokenWords(q, slots[0].text, ctx), q);
});

test('pictures must show their own words: a made-up scene is replaced, a screen shot of a screen line is fine', async () => {
  const ctx = B.analyse(TEXT);
  const slots = [
    { i: 1, kind: 'image', start: 0, end: 4, dur: 4, text: 'That sounds small, but here is why it still beats everything else.' },
    { i: 2, kind: 'image', start: 4, end: 8, dur: 4, text: 'You will land on a screen that looks a lot like Google Docs.' },
    { i: 3, kind: 'image', start: 8, end: 12, dur: 4, text: 'Bella is an artist in a studio.' },
  ];
  const client = { async askJson() { return { items: [
    { id: '1', prompt: 'A tiny green seedling beside a towering oak tree in a sunny meadow' },
    { id: '2', prompt: 'Close-up of a document editing page with a toolbar along the top' },
    { id: '3', prompt: 'Bella, a 45-year-old artist, paints at an easel in her bright studio, medium shot' },
  ] }; } };
  const lines = [];
  const bible = { kind: 'screen tutorial', products: ['Google Vids', 'Google Docs'], characters: [{ name: 'Bella', look: '45, artist' }] };
  const out = await P.makePrompts(slots, { client, bible, ctx, log: l => lines.push(l) });
  assert.equal(out[0].src, 'basic');                                    // the seedling is a metaphor
  assert.doesNotMatch(out[0].prompt, /seedling|oak/);
  assert.equal(out[1].src, 'llm');                                      // a screen shot for a screen line (synonyms are fine)
  assert.equal(out[2].src, 'llm');                                      // the named person, as the words say
  assert.ok(lines.some(l => /did not show the spoken words/.test(l)));
});

test('free picture prompts: the named screen, no invented person', () => {
  const ctx = B.analyse(TEXT);
  const s = B.basicScene('You will land on a screen that looks a lot like Google Docs.', ctx);
  assert.match(s, /^Close-up of a laptop screen with Google Docs open/);
  assert.match(s, /no people/);
  assert.match(B.basicScene('Click the avatar button on the right.', ctx), /laptop screen with Google Vids open, showing the button/);
  assert.match(B.basicScene('Bella is an artist in a studio.', ctx), /^A scene that shows: Bella is an artist in a studio/);
});

test('style.json: never the narrator or "you"; only people and apps the words name', () => {
  const basic = P.basicBible(B.analyse(TEXT), '');
  const res = {
    topic: 'Free AI avatars in Google Vids', kind: 'screen tutorial', style: 'clean close-ups of the Google Vids app on a laptop screen',
    look: 'bright flat interface, soft daylight', setting: '', products: ['Google Vids', 'Google Docs', 'Photoshop'],
    characters: [
      { name: 'the narrator', look: '30s, slim, short dark hair, grey t-shirt' },
      { name: 'You', look: 'the viewer' },
      { name: 'Bella', look: '45, American woman, casual clothes, artist' },
      { name: 'John', look: 'a man the words never mention' },
    ],
    avoid: 'unrelated apps',
  };
  const b = P.cleanBible(res, '', basic, TEXT);
  assert.deepEqual(b.characters.map(c => c.name), ['Bella']);
  assert.equal(b.kind, 'screen tutorial');
  assert.equal(b.style, 'clean close-ups of the Google Vids app on a laptop screen');
  assert.deepEqual(b.products, ['Google Vids', 'Google Docs']);        // Photoshop is not in the words
  // a broken answer still gives a usable thread
  const empty = P.cleanBible({}, '', basic, TEXT);
  assert.equal(empty.kind, 'screen tutorial');
  assert.ok(empty.style.length > 10);
  assert.equal(basic.topic, 'Google Vids tutorial');
});

test('the AI gets the literal rules and one shared thread', () => {
  const bible = { topic: 'Free AI avatars in Google Vids', kind: 'screen tutorial', style: 'clean close-ups of the app on a laptop screen',
    products: ['Google Vids'], characters: [{ name: 'Bella', look: '45, artist' }], avoid: '' };
  const slot = { i: 3, start: 10, end: 14, dur: 4, text: 'The tool is called Google Vids.', parts: [{ id: '3a', text: 'The tool is called Google Vids.' }] };
  const msg = P.promptsMessage([slot], bible, true);
  for (const must of [/Kind of video: screen tutorial/, /Style of every picture: clean close-ups/, /Apps, websites and products named: Google Vids/,
    /literally/, /Never invent a person/, /Never show the narrator/, /screen on a laptop or computer monitor/, /never a symbol/, /- Bella: 45, artist/]) {
    assert.match(msg, must);
  }
  assert.doesNotMatch(msg, /turn feelings and ideas into a person/);
  const kmsg = K.userMessage([{ i: 2, start: 5, text: 'That was true once. It is not true today.' }], bible);
  for (const must of [/literally/, /No metaphors/, /plain screen words/, /main subject plainly/, /Apps, websites and products named: Google Vids/]) assert.match(kmsg, must);
  assert.doesNotMatch(kmsg, /turn abstract lines .* into a fitting real scene/);
});

test('an AI prompt that brings in the narrator is thrown out for a literal one', async () => {
  const ctx = B.analyse(TEXT);
  const bible = P.basicBible(ctx, '');
  const slots = [
    { i: 1, kind: 'image', start: 0, end: 4, dur: 4, text: 'You will land on a screen that looks a lot like Google Docs.' },
    { i: 2, kind: 'image', start: 4, end: 8, dur: 4, text: 'Click the avatar button on the right.' },
  ];
  const client = {
    async askJson() {
      return { items: [
        { id: '1', prompt: 'The narrator sits at a home office desk, laptop open, frowning at the screen' },
        { id: '2', prompt: 'Close-up of the avatar button on the right side of the Google Vids editor screen' },
      ] };
    },
  };
  const lines = [];
  const out = await P.makePrompts(slots, { client, bible, ctx, log: l => lines.push(l) });
  assert.equal(out[0].src, 'basic');
  assert.doesNotMatch(out[0].prompt, /narrator/i);
  assert.match(out[0].prompt, /^Close-up of a laptop screen with Google Docs open/);
  assert.equal(out[1].src, 'llm');
  assert.ok(lines.some(l => /showed the narrator/.test(l)));
  // screen pictures may show small blurred UI text; other pictures get "No text"
  assert.match(out[1].prompt, /Any small interface text blurred and unreadable, no logos, no watermark\.$/);
  assert.match(P.finalPrompt('A painter at her easel in a sunny studio', 'cinematic photo', '16:9 landscape frame'), /No text, no letters, no logos, no watermark\.$/);
  // fine words that only look like it
  assert.ok(!P.INVENTED_PERSON.test('Close-up of the avatar creator screen of a web host dashboard'));
  assert.ok(P.INVENTED_PERSON.test("The narrator's hands on the keyboard"));
});

test('plan() on a screen tutorial with a fake AI: no narrator anywhere, the thread is saved', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-accuracy-'));
  fs.mkdirSync(path.join(dir, 'voice'));
  let t = 0;
  const srt = TUTORIAL.map((line, k) => {
    const a = t, b = t + 3.6; t = b + 0.3;
    const f = s => { const ms = Math.round(s * 1000), p = (n, w = 2) => String(n).padStart(w, '0'); return `00:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`; };
    return `${k + 1}\n${f(a)} --> ${f(b)}\n${line}\n`;
  }).join('\n');
  fs.writeFileSync(path.join(dir, 'voice', 'voiceover.srt'), srt);
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify({ ratio: { avatar: 20, images: 50, stock: 30 }, images: { mode: 'multiple' }, plan: { subSeconds: 5 } }));
  const mock = async (system, user) => {
    if (/visual director/.test(system)) {
      return { topic: 'Free AI avatars in Google Vids', kind: 'screen tutorial', style: 'clean close-ups of Google Vids on a laptop screen',
        look: 'bright flat interface', products: ['Google Vids'], characters: [{ name: 'the narrator', look: 'grey t-shirt' }], avoid: '' };
    }
    const ids = [...user.matchAll(/^\s*(\d+[a-j]?) \|/gm)].map(m => m[1]);
    if (/stock video/.test(system)) return { items: ids.map(id => ({ id, query: 'google vids editor on laptop screen', alt: ['video editing app'] })) };
    return { items: ids.map((id, k) => ({ id, prompt: k % 2 ? 'The narrator leans back at the desk with the laptop open' : `Close-up of the Google Vids editor screen, part ${id}` })) };
  };
  await plan(dir, { env: {}, mockLlm: mock, audioSeconds: t });
  const style = JSON.parse(fs.readFileSync(path.join(dir, 'plan', 'style.json'), 'utf8'));
  assert.equal(style.kind, 'screen tutorial');
  assert.deepEqual(style.characters, []);
  const prompts = JSON.parse(fs.readFileSync(path.join(dir, 'plan', 'prompts.json'), 'utf8'));
  assert.ok(prompts.length > 0);
  assert.ok(prompts.every(p => !/narrator/i.test(p.prompt)), 'no picture shows the narrator');
  assert.ok(prompts.every(p => p.dur >= 4 || prompts.filter(x => x.i === p.i).length === 1), 'pictures of at least about 4 s');
});

// ---------- checker findings (15 Nov 2026): style.json reuse, people, products, first-person stories ----------
test('an old style.json (made with the old rules) is made again, not reused', async () => {
  const crypto = require('crypto');
  const N = require('../narration.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-oldstyle-'));
  fs.mkdirSync(path.join(dir, 'voice'));
  fs.mkdirSync(path.join(dir, 'plan'));
  fs.writeFileSync(path.join(dir, 'voice', 'voiceover.srt'), '1\n00:00:00,000 --> 00:00:05,000\nClick the avatar button in Google Vids.\n\n2\n00:00:05,200 --> 00:00:10,000\nThe tool is called Google Vids.\n');
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify({ ratio: { avatar: 0, images: 50, stock: 50 } }));
  const nar = N.loadNarration(dir, { audio: 10 });
  const full = nar.sentences.map(s => s.text).join(' ');
  const oldSig = crypto.createHash('sha1').update(`${full}||16:9 landscape frame`).digest('hex').slice(0, 12);
  fs.writeFileSync(path.join(dir, 'plan', 'style.json'), JSON.stringify({ topic: 'old', look: 'old look', characters: [{ name: 'the narrator', look: 'grey t-shirt' }], src: 'llm', sig: oldSig }));
  const mock = async (system) => (/visual director/.test(system)
    ? { topic: 'Google Vids tutorial', kind: 'screen tutorial', style: 'clean screens', look: 'bright', products: ['Google Vids'], characters: [] }
    : { items: [] });
  await plan(dir, { env: {}, mockLlm: mock, audioSeconds: 10 });
  const style = JSON.parse(fs.readFileSync(path.join(dir, 'plan', 'style.json'), 'utf8'));
  assert.equal(style.topic, 'Google Vids tutorial');
  assert.deepEqual(style.characters, []);
  assert.ok(fs.readdirSync(path.join(dir, 'plan', 'old')).some(f => f.startsWith('style.')), 'the old one is kept in plan/old');
});

test('characters need a real name or person word; the AI\'s product list is trusted; names are never products', () => {
  const basic = P.basicBible(B.analyse(TEXT), '');
  const text = 'Every guide online says you need a paid plan. I want a 45 year old American woman. I called her Bella.';
  const b = P.cleanBible({ kind: 'screen tutorial', characters: [
    { name: 'the guide', look: 'a man' }, { name: 'the woman', look: '45, American' }, { name: 'Bella', look: 'artist' },
  ], products: ['Bella', 'Google Vids'] }, '', basic, `${text} Open Google Vids.`);
  assert.deepEqual(b.characters.map(c => c.name), ['the woman', 'Bella']);
  assert.deepEqual(b.products, ['Google Vids']);
  assert.deepEqual(P.cleanBible({ kind: 'explainer', products: [] }, '', basic, text).products, [], 'an empty AI list stays empty');
  // a story's basic thread has no "products" (no Lancaster County / Samuel Lapp sent as apps)
  assert.deepEqual(P.basicBible(B.analyse('We lived in Lancaster County. Samuel Lapp came by. Samuel Lapp left.'), '').products, []);
});

test('a first-person story keeps its hero; a tutorial never shows the narrator', () => {
  const story = 'I woke to the smell of rain. My sister watched me from her cot. I stood frozen on the wooden floor.';
  const res = { kind: 'story', characters: [{ name: 'the narrator', look: 'sixteen-year-old girl, pale hair, plain blue dress' }] };
  const b = P.cleanBible(res, '', P.basicBible(B.analyse(story), ''), story);
  assert.deepEqual(b.characters.map(c => c.name), ['the narrator']);
  assert.ok(P.storyHasHero(b));
  const msg = P.promptsMessage([{ i: 1, start: 0, end: 4, text: 'I stood frozen on the wooden floor.', parts: [{ id: '1', text: 'I stood frozen on the wooden floor.' }] }], b, false);
  assert.match(msg, /first-person story: "I" is the narrator, the main character/);
  const tut = P.cleanBible({ kind: 'screen tutorial', characters: res.characters }, '', P.basicBible(B.analyse(TEXT), ''), TEXT);
  assert.deepEqual(tut.characters, []);
});

test('tutorial pictures: a made-up man is thrown out, a person the line talks about stays, "speaker icon" is a screen part', async () => {
  const ctx = B.analyse(TEXT);
  const bible = { kind: 'screen tutorial', products: ['Google Vids'], characters: [{ name: 'Bella', look: '45, artist' }] };
  const slots = [
    { i: 1, kind: 'image', start: 0, end: 4, dur: 4, text: 'Every guide online says you need a paid plan for this.' },
    { i: 2, kind: 'image', start: 4, end: 8, dur: 4, text: 'Then name her. I called her Bella.' },
    { i: 3, kind: 'image', start: 8, end: 12, dur: 4, text: 'Click the speaker icon to hear the voice.' },
  ];
  const client = { async askJson() { return { items: [
    { id: '1', prompt: 'A man in his 30s sits at a home office desk, laptop open, frowning at the screen' },
    { id: '2', prompt: 'Bella, a 45-year-old woman, smiles on the Google Vids screen as her name is typed in' },
    { id: '3', prompt: 'Close-up of the speaker icon in the Google Vids editor screen being clicked' },
  ] }; } };
  const out = await P.makePrompts(slots, { client, bible, ctx });
  assert.equal(out[0].src, 'basic');
  assert.doesNotMatch(out[0].prompt, /\bman\b/);
  assert.equal(out[1].src, 'llm');
  assert.equal(out[2].src, 'llm');
  assert.ok(!P.INVENTED_PERSON.test('Close-up of the presenter view in the slides app'));
  assert.ok(P.INVENTED_PERSON.test('The speaker sits at a desk'));
});

test('stock alternatives keep the subject: no swap to the setting ("town morning" found a modern city)', async () => {
  const story = 'Every night for forty years, Thomas climbed the narrow stairs of the old lighthouse. ' +
    'He swung the great lamp toward the boat and flashed it again and again. ' +
    'The next morning, the whole crew climbed the hill to thank him. The small town below slept.';
  const ctx = B.analyse(story);
  const slots = [
    { i: 5, start: 0, end: 5, dur: 5, text: 'He swung the great lamp toward the boat and flashed it again and again.' },
    { i: 7, start: 5, end: 10, dur: 5, text: 'The next morning, the whole crew climbed the hill to thank him.' },
  ];
  const client = { async askJson() { return { items: [
    { id: '5', query: 'flashing lighthouse lamp shining light', alt: ['lighthouse beam at night', 'dice rolling on table'] },
    { id: '7', query: 'sailors walking up hill morning', alt: ['fishermen climbing coastal hill morning', 'town morning'] },
  ] }; } };
  const kw = await K.makeKeywords(slots, { client, bible: { kind: 'story', topic: 'a lighthouse keeper' }, ctx });
  assert.ok(kw[0].alt.includes('lighthouse beam at night'), JSON.stringify(kw[0].alt));   // the query's subject, though not spoken here
  assert.ok(!kw[0].alt.some(a => /dice|town/.test(a)), JSON.stringify(kw[0].alt));
  assert.ok(kw[1].alt.includes('fishermen climbing coastal hill morning'));
  assert.ok(!kw[1].alt.includes('town morning'), JSON.stringify(kw[1].alt));
  assert.ok(kw[1].alt.every(a => /sailors|fishermen|hill|crew/.test(a)), JSON.stringify(kw[1].alt));
  assert.deepEqual(B.altsAround('flashing lighthouse lamp shining light', ctx), ['lighthouse lamp shining', 'lighthouse close up']);
});
