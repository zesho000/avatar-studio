'use strict';
// Calm pacing (15 Nov 2026): no part shorter than about 4 s, cuts on sentence ends, the picture pace
// (plan.subSeconds) still honoured. Free, no network.   Run:  node --test src/plan/test/pacing.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const N = require('../narration.js');
const T = require('../timeline.js');
const S = require('../subs.js');

const SAMPLE = fs.readFileSync(path.join(__dirname, 'sample.srt'), 'utf8');   // 2-minute story, 50 subtitle lines

function jobWith(srt) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pacing-'));
  fs.mkdirSync(path.join(dir, 'voice'));
  fs.writeFileSync(path.join(dir, 'voice', 'voiceover.srt'), srt);
  return dir;
}
const srtTime = s => {
  const ms = Math.round(s * 1000), p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
const toSrt = cues => cues.map((c, k) => `${k + 1}\n${srtTime(c[0])} --> ${srtTime(c[1])}\n${c[2]}\n`).join('\n');

// many short sentences, like a screen tutorial (1.3-2.6 s each): the case that used to give 2-3 s slots
function tutorialSrt(n = 140) {
  const cues = [];
  let t = 0.2;
  for (let k = 0; k < n; k++) {
    const len = 1.3 + (k % 5) * 0.33;
    cues.push([t, t + len, `Click the button number ${k} on the right.`]);
    t += len + 0.12;
  }
  return { srt: toSrt(cues), total: t + 0.3 };
}

function plan(srt, total, ratio, opts = {}) {
  const nar = N.loadNarration(jobWith(srt), { audio: total });
  const { share } = T.readRatio(ratio);
  const slots = T.buildSlots(nar.sentences, { share, ...opts });
  return { nar, slots, share };
}

test('no slot shorter than 4 s (sample story, several splits)', () => {
  for (const r of [{ avatar: 30, images: 40, stock: 30 }, { avatar: 16, images: 51, stock: 33 }, { avatar: 0, images: 50, stock: 50 }]) {
    const { nar, slots } = plan(SAMPLE, 117.681, r);
    assert.deepEqual(T.checkCoverage(slots, nar.total), []);
    for (const s of slots) assert.ok(s.dur >= 4 - 1e-6, `${JSON.stringify(r)}: slot ${s.i} is ${s.dur}s`);
  }
});

test('short tutorial sentences are gathered into calm parts of 4 s and more, cut on sentence ends', () => {
  const { srt, total } = tutorialSrt();
  const { nar, slots, share } = plan(srt, total, { avatar: 16, images: 51, stock: 33 });
  assert.deepEqual(T.checkCoverage(slots, nar.total), []);
  const ends = new Set(nar.sentences.map(s => s.end.toFixed(3)));
  for (const s of slots) {
    assert.ok(s.dur >= 4 - 1e-6, `slot ${s.i} is ${s.dur}s`);
    assert.ok(ends.has(s.end.toFixed(3)), `slot ${s.i} does not end on a sentence end`);
  }
  const sum = T.summarize(slots, share);
  assert.ok(sum.maxDiff <= 4, `split off by ${sum.maxDiff}%: ${JSON.stringify(sum.got)}`);
  const avg = slots.reduce((a, s) => a + s.dur, 0) / slots.length;
  assert.ok(avg >= 4.8, `average part ${avg.toFixed(2)}s`);
  assert.equal(slots[0].kind, 'avatar');                                            // still opens on the avatar
  for (let k = 1; k < slots.length; k++) assert.ok(!(slots[k].kind === 'avatar' && slots[k - 1].kind === 'avatar'));
});

test('the hook has no fast cuts any more (first 30 s: every part 4 s or longer)', () => {
  const { srt, total } = tutorialSrt();
  const { slots } = plan(srt, total, { avatar: 30, images: 40, stock: 30 });
  for (const s of slots.filter(x => x.start < 30)) assert.ok(s.dur >= 4 - 1e-6, `hook slot ${s.i} is ${s.dur}s`);
});

test('avatar parts are longer than image parts on average', () => {
  const { srt, total } = tutorialSrt(220);
  const { slots } = plan(srt, total, { avatar: 30, images: 40, stock: 30 });
  const avg = k => { const l = slots.filter(s => s.kind === k && s.i > 0); return l.reduce((a, s) => a + s.dur, 0) / l.length; };
  assert.ok(avg('avatar') > avg('image'), `avatar ${avg('avatar').toFixed(2)}s vs image ${avg('image').toFixed(2)}s`);
});

test('input.json plan.shot / plan.hook still override the calm defaults', () => {
  const { srt, total } = tutorialSrt();
  const fast = plan(srt, total, { avatar: 30, images: 40, stock: 30 }, {
    shot: { minSeconds: 1.5, imageMin: 2, imageMax: 3, stockMin: 2, stockMax: 3, avatarMin: 2, avatarMax: 3 },
    hook: { cutSeconds: 2 },
  });
  assert.ok(fast.slots.some(s => s.dur < 4), 'a user who asks for fast cuts still gets them');
  for (const s of fast.slots.slice(0, -1)) assert.ok(s.dur >= 1.5 - 1e-6);
});

test('a short tail is glued onto the slot before it', () => {
  const srt = toSrt([[0, 4.6, 'One.'], [4.7, 9.4, 'Two.'], [9.5, 14.2, 'Three.'], [14.3, 15.4, 'End.']]);
  const { slots } = plan(srt, 15.5, { avatar: 0, images: 100, stock: 0 });
  assert.ok(slots.every(s => s.dur >= 4 - 1e-6), slots.map(s => s.dur).join(' '));
  assert.equal(slots[slots.length - 1].end, 15.5);
});

test('pictures per slot: never shorter than 4 s at pace 5, about 3 s at pace 3', () => {
  assert.equal(S.minPartFor(5), 4);
  assert.equal(S.minPartFor(3), 2.4);
  assert.equal(S.subCount(10, 5), 2);
  assert.equal(S.subCount(7.6, 5), 1);       // 2 would be 3.8 s
  assert.equal(S.subCount(8, 5), 2);         // 2 × 4 s
  assert.equal(S.subCount(10, 3), 3);
  assert.equal(S.subCount(12, 3), 4);
  assert.equal(S.subCount(3, 5), 1);
  const words = [];
  for (let t = 0; t < 10; t += 0.5) words.push({ w: t % 2.5 === 2 ? 'word,' : 'word', start: t, end: t + 0.4 });
  const at5 = S.splitSlot({ i: 1, start: 0, end: 10, dur: 10, text: '' }, words, { fps: 30, ideal: 5 });
  assert.equal(at5.length, 2);
  for (const p of at5) assert.ok(p.dur >= 4 - 1e-6, `pace 5 picture ${p.dur}s`);
  const at3 = S.splitSlot({ i: 1, start: 0, end: 10, dur: 10, text: '' }, words, { fps: 30, ideal: 3 });
  assert.equal(at3.length, 3);
  for (const p of at3) assert.ok(p.dur >= 2.4 - 1e-6, `pace 3 picture ${p.dur}s`);
});

test('on the sample story at pace 5 no picture is shorter than 4 s; at pace 3 none shorter than 2.4 s', () => {
  const { nar, slots } = plan(SAMPLE, 117.681, { avatar: 0, images: 100, stock: 0 });
  for (const [pace, floor] of [[5, 4], [3, 2.4]]) {
    for (const s of slots) {
      const subs = S.splitSlot(s, nar.tokens, { fps: 30, ideal: pace });
      assert.equal(subs[0].start, s.start);
      assert.equal(subs[subs.length - 1].end, s.end);
      for (const p of subs) assert.ok(p.dur >= floor - 1e-6, `pace ${pace}: slot ${s.i} picture ${p.dur}s`);
    }
  }
});
