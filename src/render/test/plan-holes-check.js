// Self-check for the borrow safety net in lib/plan.js: one picture file never fills more than
// 1.3 x plan.shot.imageMax (else 6 s) in a row. Free, no ffmpeg.
//   node test/plan-holes-check.js            the 29 Nov 22:07 job numbers, plus a one-picture job
//   node test/plan-holes-check.js <jobDir>   also the plan of a real job folder (voice length from the timeline end)
const assert = require('assert');
const path = require('path');
const { buildPlan } = require('../lib/plan');

// avatar pieces and avatar stills are never one 'picture' (each piece its own key)
const fileOf = (p) => (p.vis?.type === 'image' && !p.vis.run.still ? p.vis.run.file : p.vis?.type === 'stock' ? p.vis.file : `#${p.n}`);
function longestRun(plan) {
  let best = { f: '', s: 0 }, cur = null;
  for (const p of plan.pieces) {
    const f = fileOf(p);
    cur = cur && cur.f === f ? { f, fr: cur.fr + p.b - p.a } : { f, fr: p.b - p.a };
    if (!f.startsWith('#') && cur.fr / plan.fps > best.s) best = { f, s: cur.fr / plan.fps };
  }
  return best;
}
function fakeJob(timeline, files, imageMax) {
  const has = (name) => files.includes(name) ? name : null;
  return {
    s: { canvas: { fps: 30 }, layout: { avatar: 'full' }, images: { mode: 'multiple' } },
    input: { plan: { shot: imageMax ? { imageMax } : {} } },
    timeline,
    assets: {
      image: (i) => has(`img_${i}.png`),
      subImages: (i) => files.filter((f) => f.startsWith(`img_${i}_`)).sort(),
      stock: (i) => has(`stk_${i}.mp4`),
      avatar: (i) => has(`avatar_${i}.mp4`),
    },
  };
}
const tl = (rows) => rows.map(([kind, start, end], i) => ({ i, kind, start, end, dur: end - start, text: '' }));

// 1. the 22:07 job: slots 2, 3 and 5 are stock slots with no clip, slot 4 has two pictures
const t2207 = tl([['avatar', 0, 9.367], ['stock', 9.367, 13.033], ['stock', 13.033, 20.833], ['stock', 20.833, 26.267],
  ['image', 26.267, 32.1], ['stock', 32.1, 35], ['image', 35, 39.167], ['image', 39.167, 43.8], ['image', 43.8, 47.067], ['avatar', 47.067, 50.733]]);
const f2207 = ['avatar_0.mp4', 'avatar_9.mp4', 'stk_1.mp4', 'img_4_0.png', 'img_4_1.png', 'img_6_0.png', 'img_7_0.png', 'img_8_0.png'];
const p1 = buildPlan(fakeJob(t2207, f2207, 4.3), 50.733, null);
const r1 = longestRun(p1);
console.log(`22:07 job: longest one-file stretch ${r1.s.toFixed(2)} s (${r1.f}); cap ${(4.3 * 1.3).toFixed(2)} s`);
p1.pieces.forEach((p) => console.log(`  slot ${p.slot} ${((p.b - p.a) / 30).toFixed(2)} s  ${p.vis ? fileOf(p) : 'avatar'}${p.borrowed ? `  (${p.borrowed})` : ''}`));
assert(r1.s <= 4.3 * 1.3 + 0.05, 'a picture runs too long in the 22:07 job');
assert(p1.pieces.filter((p) => !p.vis || p.vis.type !== 'color').every((p) => p.b > p.a));

// 2. default cap (no imageMax) = 6 s, and a job with ONE picture repeats it only with something in between
const tOne = tl([['image', 0, 4], ['stock', 4, 16], ['stock', 16, 20], ['image', 20, 24]]);
const p2 = buildPlan(fakeJob(tOne, ['img_0.png', 'stk_2.mp4', 'img_3.png'], 0), 24, null);
const r2 = longestRun(p2);
console.log(`two pictures + one stock, no imageMax: longest ${r2.s.toFixed(2)} s (${r2.f}); cap 6 s`);
assert(r2.s <= 6.05, 'default cap of 6 s broken');

// 3. ONE picture in the whole job and an avatar: a still of the avatar comes between repeats
const tSolo = tl([['avatar', 0, 5], ['image', 5, 9], ['stock', 9, 25], ['avatar', 25, 30]]);
const p4 = buildPlan(fakeJob(tSolo, ['avatar_0.mp4', 'avatar_3.mp4', 'img_1.png'], 4.3), 30, null);
const r4 = longestRun(p4);
console.log(`one picture + avatar: longest ${r4.s.toFixed(2)} s (${r4.f})`);
p4.pieces.forEach((p) => console.log(`  slot ${p.slot} ${((p.b - p.a) / 30).toFixed(2)} s  ${p.vis ? (p.vis.run?.still ? 'avatar still' : fileOf(p)) : 'avatar'}`));
assert(r4.s <= 4.3 * 1.3 + 0.05, 'the one picture runs too long');

// 4. a real job folder (plan only)
if (process.argv[2]) {
  const { loadJob } = require('../lib/job');
  const job = loadJob(path.resolve(process.argv[2]));
  const T = Math.max(...job.timeline.map((t) => t.end));
  const p3 = buildPlan(job, T, null);
  const r3 = longestRun(p3);
  const cap = (Number(job.input?.plan?.shot?.imageMax) || 6 / 1.3) * 1.3;
  console.log(`${path.basename(process.argv[2])}: longest one-file stretch ${r3.s.toFixed(2)} s (${path.basename(r3.f)}); cap ${cap.toFixed(2)} s`);
  p3.warnings.forEach((w) => console.log(`  ! ${w}`));
  assert(r3.s <= cap + 0.05, 'a picture runs too long in the real job');
}
console.log('plan-holes-check: ok');
