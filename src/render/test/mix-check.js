// Offline check for the mix playlist (free, instant, no ffmpeg):
//   - avatar slots take the 9 playlist entries in order and start again; never three alike in a row
//   - each variant sits where it should (corner / side) on a 1920x1080 canvas
//   - the whole head stays inside the crop in every variant (circle: inside the round edge too)
//   node src/render/test/mix-check.js [avatar.json]   (an avatar analysis with a head box, e.g.
//   <job>/final/_render/avatar.json of a real HeyGen clip; default: a measured one built in)
const assert = require('assert');
const fs = require('fs');
const { buildPlan } = require('../lib/plan');
const { geometry, layoutFor } = require('../lib/layout');
const { DEFAULTS } = require('../lib/job');

const W = 1920, H = 1080;
const L0 = { ...DEFAULTS.layout, avatar: 'mix' };
// "Will" (HeyGen, 1920x1080, real room): cap top y≈12, head x 768-1176 (measured with lib/avatar.js)
let av = { srcW: 1920, srcH: 1080, keyed: false, box: null, placeBox: { x0: 0.12, y0: 0.011, x1: 0.9, y1: 1, kind: 'motion', head: { x0: 0.4, x1: 0.6125, y0: 0.011 } } };
if (process.argv[2]) av = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).result;

// 1. playlist order
const timeline = [];
for (let i = 0; i < 24; i++) timeline.push({ i, kind: i % 2 ? 'avatar' : 'image', start: i * 3, end: i * 3 + 3, dur: 3, text: '' });
const job = { s: { canvas: { width: W, height: H, fps: 30 }, layout: L0, images: { mode: 'single' } }, input: {}, timeline,
  assets: { image: (i) => (i % 2 ? null : `img_${i}.png`), subImages: () => [], stock: () => null, avatar: (i) => (i % 2 ? `avatar_${i}.mp4` : null) } };
const plan = buildPlan(job, 72, av);
const got = plan.slots.filter((x) => x.kind === 'avatar').map((x) => x.layout);
const MIX = ['fill', 'circle@bottom-right', 'side@right', 'square@bottom-left', 'half@left', 'wide@top-right', 'side@left', 'circle@top-left', 'corner@bottom-right'];
assert.deepStrictEqual(got, [...MIX, ...MIX].slice(0, got.length), `playlist order: ${got.join(', ')}`);
const kind = (x) => x.split('@')[0].replace('half', 'side');
for (let k = 2; k < got.length; k++) assert(!(kind(got[k]) === kind(got[k - 1]) && kind(got[k]) === kind(got[k - 2])), `three alike in a row at ${k}`);
console.log(`playlist: ${got.slice(0, 9).join(', ')} (then again)`);

// 2 + 3. position and head per variant
const s = { canvas: { width: W, height: H, fps: 30 }, layout: L0 };
const h = av.placeBox?.head;
const head = h && { x0: h.x0 * av.srcW, x1: h.x1 * av.srcW, y0: h.y0 * av.srcH };
if (head) head.y1 = Math.min(av.srcH, head.y0 + (head.x1 - head.x0) * 1.45);   // head + beard: about 1.45 head widths tall
for (const name of MIX) {
  const g = geometry({ ...s, layout: layoutFor(L0, name) }, av);
  const pos = name.split('@')[1] || '';
  const box = g.box || g.panel || g.out || null;
  if (box) {
    const midX = box.x + box.w / 2, midY = box.y + box.h / 2;
    if (/right/.test(pos)) assert(midX > W / 2, `${name}: not on the right`);
    if (/left/.test(pos)) assert(midX < W / 2, `${name}: not on the left`);
    if (/^top/.test(pos)) assert(midY < H / 2, `${name}: not at the top`);
    if (/^bottom/.test(pos)) assert(midY > H / 2, `${name}: not at the bottom`);
  }
  let note = 'whole frame';
  if (g.crop && head) {
    const c = g.crop;
    assert(c.x >= 0 && c.y >= 0 && c.x + c.w <= av.srcW && c.y + c.h <= av.srcH, `${name}: crop ${JSON.stringify(c)} goes outside the clip`);
    const inside = head.x0 >= c.x && head.x1 <= c.x + c.w && head.y0 >= c.y && head.y1 <= c.y + c.h;
    assert(inside, `${name}: the head (${JSON.stringify(head)}) is cut by the crop ${JSON.stringify(c)}`);
    note = `crop ${c.w}x${c.h} at ${c.x},${c.y}`;
    if (g.layout === 'circle') {
      const cx = c.x + c.w / 2, cy = c.y + c.h / 2, r = c.w / 2;
      const hx = (head.x0 + head.x1) / 2;
      for (const [x, y] of [[hx, head.y0], [head.x0, (head.y0 + head.y1) / 2], [head.x1, (head.y0 + head.y1) / 2], [hx, head.y1]]) {
        assert(Math.hypot(x - cx, y - cy) <= r, `${name}: the round edge cuts the head at ${Math.round(x)},${Math.round(y)}`);
      }
    }
  }
  console.log(`${name.padEnd(20)} ${g.layout.padEnd(7)} ${box ? `${box.w}x${box.h} at ${box.x},${box.y}` : 'full screen'}; ${note}`);
}
console.log('mix-check: ok');
