'use strict';
// The owner (29 Nov 2026, via the render chat): the avatar time is spread through the whole video in parts of about
// 6 s ("6 s avatar, 6 s clip, 6 s avatar ..."), not shown at the start. Free, no network.
// Run:  node --test src/plan/test/avatar-spread.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const N = require('../narration.js');
const T = require('../timeline.js');

function narration(srt, audio) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avatar-spread-'));
  fs.mkdirSync(path.join(dir, 'voice'));
  fs.writeFileSync(path.join(dir, 'voice', 'voiceover.srt'), srt);
  return N.loadNarration(dir, { audio });
}
const avatarParts = slots => slots.filter(s => s.kind === 'avatar').map(s => s.dur);
function longestGap(slots) {
  let gap = 0, run = 0;
  for (const s of slots) { if (s.kind === 'avatar') { gap = Math.max(gap, run); run = 0; } else run += s.dur; }
  return Math.max(gap, run);
}

test('the 2-minute sample: avatar parts of about 6 s, spread evenly, mix kept', () => {
  const nar = narration(fs.readFileSync(path.join(__dirname, 'sample.srt'), 'utf8'), 117.681);
  for (const m of [[30, 70, 0], [30, 40, 30], [50, 25, 25], [20, 40, 40], [40, 30, 30]]) {
    const { share } = T.readRatio({ avatar: m[0], images: m[1], stock: m[2] });
    const slots = T.buildSlots(nar.sentences, { share, tokens: nar.tokens, fps: 30 });
    const parts = avatarParts(slots);
    const even = 6 * (1 - share.avatar) / share.avatar;                // the stretch between 6 s avatar parts
    assert.ok(Math.max(...parts) <= 10, `${m.join('/')}: an avatar part of ${Math.max(...parts).toFixed(1)} s`);
    assert.ok(parts.length >= Math.floor(share.avatar * nar.total / 8), `${m.join('/')}: only ${parts.length} avatar parts`);
    assert.ok(longestGap(slots) <= 2 * even, `${m.join('/')}: ${longestGap(slots).toFixed(1)} s without the avatar (even: ${even.toFixed(1)} s)`);
    assert.ok(T.summarize(slots, share).maxDiff <= 1, `${m.join('/')}: mix off`);
    assert.equal(slots[0].kind, 'avatar');
  }
});

test('a short first sentence + a long second one: the opening avatar is cut at a comma, not 12 s long', () => {
  // the real 1-minute job: 3.1 s + 8.9 s gave a 12 s opening that ate the avatar share (then 21 s of pictures)
  const srt = [
    '1\n00:00:00,200 --> 00:00:03,000\nThe door closed behind me.\n',
    '2\n00:00:03,300 --> 00:00:12,000\nI stood alone on the wooden floor, my hands shaking, the lamp still burning on the table.\n',
    '3\n00:00:12,300 --> 00:00:17,000\nOutside the snow kept falling on the quiet farm.\n',
    '4\n00:00:17,300 --> 00:00:22,000\nNobody came to the door that night.\n',
    '5\n00:00:22,300 --> 00:00:27,500\nI waited by the window until the sky turned grey.\n',
    '6\n00:00:27,800 --> 00:00:33,000\nThen I heard the horses on the road.\n',
  ].join('\n');
  const nar = narration(srt, 33.3);
  const { share } = T.readRatio({ avatar: 30, images: 70, stock: 0 });
  const slots = T.buildSlots(nar.sentences, { share, tokens: nar.tokens, fps: 30 });
  assert.equal(slots[0].kind, 'avatar');
  assert.ok(slots[0].dur <= 9, `opening avatar ${slots[0].dur} s`);
  // cut at a comma or just before a small word ("I stood alone | on the wooden floor"), never on "the" or "of"
  assert.ok(!N.endsOnJoiningWord(slots[0].text.split(' ').pop()), `the opening ends on "${slots[0].text}"`);
  assert.ok(slots[0].text.split(' ').length > 5, 'the cut is inside the long second sentence');
});
