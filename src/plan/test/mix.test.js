'use strict';
// Exact mix (29 Nov 2026): the finished video must have the avatar / images / stock split the user set.
// Long voiceovers within 1 point, short ones (45 s) within 2 points where a part of 4 s fits the share.
// Free, no network.   Run:  node --test src/plan/test/mix.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const N = require('../narration.js');
const T = require('../timeline.js');

const SAMPLE = fs.readFileSync(path.join(__dirname, 'sample.srt'), 'utf8');   // 2-minute story, 50 subtitle lines

const srtTime = s => {
  const ms = Math.round(s * 1000), p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
const cues = N.parseSrt(SAMPLE).map(c => [c.start, c.end, c.text]);
const sampleEnd = cues[cues.length - 1][1];

// the sample `times` times in a row (4 = about 8 minutes), or only the cues that end by `upTo` seconds
function narration({ times = 1, upTo = Infinity } = {}) {
  const all = [];
  for (let r = 0; r < times; r++) {
    const off = r * (sampleEnd + 0.6);
    for (const [a, b, text] of cues) if (b <= upTo) all.push([a + off, b + off, text]);
  }
  const srt = all.map((c, k) => `${k + 1}\n${srtTime(c[0])} --> ${srtTime(c[1])}\n${c[2]}\n`).join('\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mix-'));
  fs.mkdirSync(path.join(dir, 'voice'));
  fs.writeFileSync(path.join(dir, 'voice', 'voiceover.srt'), srt);
  return N.loadNarration(dir, { audio: all[all.length - 1][1] + 0.3 });
}

function build(nar, [avatar, images, stock]) {
  const { share } = T.readRatio({ avatar, images, stock });
  const slots = T.buildSlots(nar.sentences, { share, tokens: nar.tokens, fps: 30 });
  return { slots, sum: T.summarize(slots, share), share };
}

// a part must not stop on a joining word ("…the narrow stairs of the" | "old lighthouse.") unless a comma or stop ends it
const JOINING = new Set('a an the of to in on at by for with from and or but his her its their this that'.split(' '));
function lastWord(nar, end) {
  let w = null;
  for (const t of nar.tokens) if ((t.start + t.end) / 2 < end) w = t.w;
  return w;
}
function checkEnds(nar, slots, label) {
  for (const s of slots.slice(0, -1)) {
    const w = lastWord(nar, s.end);
    const bad = !/[.,;:!?…—–]["'”’»)\]]*$/.test(w) && JOINING.has(w.toLowerCase().replace(/[^a-z']/g, ''));
    assert.ok(!bad, `${label}: part ${s.i} ends on "${w}" ("…${s.text.split(' ').slice(-4).join(' ')}")`);
  }
}

function checkShape(nar, slots, avatar, label) {
  assert.deepEqual(T.checkCoverage(slots, nar.total), [], `${label}: slots must tile the whole voice`);
  if (avatar > 0) assert.equal(slots[0].kind, 'avatar', `${label}: the video opens on the avatar`);
  for (const s of slots) assert.ok(s.end - s.start >= 4 - 0.05, `${label}: part ${s.i} is ${(s.end - s.start).toFixed(2)} s, under 4 s`);
  for (let j = 1; j < slots.length; j++) {
    assert.ok(!(slots[j].kind === 'avatar' && slots[j - 1].kind === 'avatar'), `${label}: two avatar parts back to back`);
  }
}

const MIXES = [[26, 51, 23], [15, 15, 70], [30, 40, 30], [0, 50, 50], [50, 25, 25], [10, 80, 10], [20, 20, 60], [70, 15, 15]];

test('long voiceover (about 8 min): every mix within 1 point', () => {
  const nar = narration({ times: 4 });
  assert.ok(nar.total > 400, `long sample is ${nar.total} s`);
  for (const m of MIXES) {
    const { slots, sum } = build(nar, m);
    const label = m.join('/');
    assert.ok(sum.maxDiff <= 1, `${label}: off by ${sum.maxDiff} points (got ${JSON.stringify(sum.got)})`);
    checkShape(nar, slots, m[0], label);
    checkEnds(nar, slots, label);
  }
});

test('short voiceover (45 s): mixes within 2 points when each share holds a 4 s part', () => {
  const nar = narration({ upTo: 45 });
  assert.ok(nar.total > 40 && nar.total < 50, `short sample is ${nar.total} s`);
  for (const m of MIXES) {
    const { slots, sum } = build(nar, m);
    const label = m.join('/');
    assert.ok(sum.maxDiff <= 2, `${label}: off by ${sum.maxDiff} points (got ${JSON.stringify(sum.got)})`);
    checkShape(nar, slots, m[0], label);
    checkEnds(nar, slots, label);
  }
});

test('short voiceover: a share smaller than one 4 s part still opens on the avatar and keeps 4 s parts', () => {
  const nar = narration({ upTo: 45 });
  const { slots, sum } = build(nar, [5, 90, 5]);
  checkShape(nar, slots, 5, '5/90/5');
  checkEnds(nar, slots, '5/90/5');
  // 5 % of 45 s is 2.2 s, but the shortest part is 4 s, so this one cannot be exact (the known limit)
  assert.ok(sum.got.avatar >= 5, `avatar got ${sum.got.avatar}`);
});

test('a cut inside a sentence never ends a part on "of the" and never splits "the old | lighthouse"', () => {
  // made-up 45 s story: the only gaps that could bring the avatar to 26 % are inside "the narrow stairs of the old lighthouse"
  const line = (a, b, words) => ({ a, b, words: words.split(' ') });
  const lines = [
    line(0.2, 5.0, 'Every night for forty years, Mara climbed the narrow stairs of the old lighthouse.'),
    line(5.2, 9.6, 'One hundred and twelve steps, worn smooth by her boots.'),
    line(9.8, 15.0, 'At the top she cleaned the glass and lit the lamp again.'),
    line(15.2, 21.0, 'Ships passed far out at sea and never knew her name.'),
    line(21.2, 27.4, 'One winter a storm pushed a small boat toward the rocks.'),
    line(27.6, 33.0, 'She swung the light again and again until it turned away.'),
    line(33.2, 39.0, 'The boat found the safe channel home before the sun came up.'),
    line(39.2, 44.6, 'That is what the light is for, she said.'),
  ];
  const tokens = [];
  for (const l of lines) {
    const step = (l.b - l.a) / l.words.length;
    l.words.forEach((w, k) => tokens.push({ w, start: l.a + k * step, end: l.a + (k + 1) * step - 0.02 }));
  }
  const nar = { tokens, total: 45 };
  const sentences = lines.map((l, k) => ({ start: k ? (lines[k - 1].b + l.a) / 2 : 0, end: k + 1 < lines.length ? (l.b + lines[k + 1].a) / 2 : 45, text: l.words.join(' ') }));
  for (const m of MIXES) {
    const { share } = T.readRatio({ avatar: m[0], images: m[1], stock: m[2] });
    const slots = T.buildSlots(sentences, { share, tokens, fps: 30 });
    checkEnds(nar, slots, m.join('/'));
    for (const s of slots.slice(0, -1)) {
      assert.ok(!/\bold$/.test(s.text), `${m.join('/')}: part ${s.i} splits "the old | lighthouse"`);
    }
  }
});

test('the trim moves cuts only when the mix is off (a mix already within 1 point is left alone)', () => {
  const slots = [
    { i: 0, kind: 'avatar', start: 0, end: 10, dur: 10, text: '' },
    { i: 1, kind: 'stock', start: 10, end: 20, dur: 10, text: '' },
  ];
  const tokens = [{ w: 'a', start: 0, end: 9.9 }, { w: 'b.', start: 10.1, end: 19.9 }];
  const { share } = T.readRatio({ avatar: 50, images: 0, stock: 50 });
  assert.equal(T.trimToMix(slots, tokens, share, { fps: 30 }), false);
  assert.equal(slots[0].end, 10);
});
