'use strict';
// The owner (29 Nov 2026): "zyada lambe clips na hon" - no clip, picture or avatar take stays on screen too long.
// A part never takes in one more sentence past 1.3 x its kind's longest length, a short sentence joins the part before
// instead of a long one, and a long picture is cut into two. Free, no network.
// Run:  node --test src/plan/test/long-parts.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const N = require('../narration.js');
const T = require('../timeline.js');

const srtTime = s => {
  const ms = Math.round(s * 1000), p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
// a made-up voice: short sentences next to long ones without a comma (the kind that made 12-14 s parts)
const LINES = [
  [3.3, 'The river was quiet.'],
  [8.7, 'Nobody in the valley remembered the last time the water ran all the way down to the old stone bridge'],
  [5.0, 'Then the beavers came back to the creek.'],
  [10.0, 'They cut the young willows and dragged the branches into the channel and packed the gaps with mud and stones'],
  [2.8, 'It worked.'],
  [6.0, 'Within a year the pond behind the dam was deep enough for fish.'],
  [9.6, 'The ranchers who had laughed at the plan drove up from town to see the green strip with their own eyes'],
  [4.2, 'The meadow came back too.'],
];
function voice(times = 6) {
  const cues = [];
  let t = 0.2;
  for (let r = 0; r < times; r++) {
    for (const [len, text] of LINES) {
      cues.push([t, t + len, `${text}.`.replace(/\.\.$/, '.')]);
      t += len + 0.3;
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'long-parts-'));
  fs.mkdirSync(path.join(dir, 'voice'));
  fs.writeFileSync(path.join(dir, 'voice', 'voiceover.srt'), cues.map((c, k) => `${k + 1}\n${srtTime(c[0])} --> ${srtTime(c[1])}\n${c[2]}\n`).join('\n'));
  return N.loadNarration(dir, { audio: t + 0.2, maxSentenceSeconds: 8 });
}

test('a voice of long sentences without commas: far fewer long parts, no long pictures, mix kept', () => {
  // half of its sentences are 9-10 s with no comma: before 29 Nov 23-24 of 36 parts were over the cap and pictures ran
  // 12.6 s; a part that is one such sentence still stays whole (a stock clip changes only at a full stop or comma)
  const nar = voice();
  const CAP = { image: 7.8, stock: 9.1, avatar: 9.1 };
  for (const m of [[30, 40, 30], [20, 40, 40], [0, 50, 50], [40, 30, 30]]) {
    const { share } = T.readRatio({ avatar: m[0], images: m[1], stock: m[2] });
    const slots = T.buildSlots(nar.sentences, { share, tokens: nar.tokens, fps: 30 });
    const label = m.join('/');
    const over = slots.filter(s => s.dur > CAP[s.kind] + 0.05);
    assert.ok(over.length <= 15, `${label}: ${over.length} of ${slots.length} parts over the cap`);
    const pictures = slots.filter(s => s.kind === 'image').map(s => s.dur);
    assert.ok(Math.max(...pictures) <= 8.5, `${label}: a picture of ${Math.max(...pictures)} s`);
    assert.ok(Math.max(...slots.map(s => s.dur)) <= 13, `${label}: a part of ${Math.max(...slots.map(s => s.dur))} s`);
    assert.ok(T.summarize(slots, share).maxDiff <= 1, `${label}: mix off`);
    assert.deepEqual(T.checkCoverage(slots, nar.total), []);
  }
});
