// Offline check for startPrebuilder (free, ~1-2 minutes, own small job in a temp folder):
//   - nothing is built before the images step; then only the picture clips; stock clips only after the
//     stock step (a fake status.json moves step by step)
//   - after that the clips without the avatar are built; stop() works (no new clips after it)
//   - a restart picks up where it was; after the avatar step the avatar clips are built too
//   - the final render then finds every clip ready (0 new clips) and the video equals one made without the
//     prebuilder (same frame count, audio length, every frame the same picture)
//   node src/render/test/prebuild-check.js [--keep]
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { render, startPrebuilder } = require('../index');

const ff = (args) => execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args]);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-prebuild-'));
const dir = path.join(root, 'job'), assets = path.join(root, 'assets'), plain = path.join(root, 'plain');
const T = 30, W = 640, H = 360, fps = 30;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the job: pictures, one stock slot, one avatar slot (corner layout, so the captions move aside for it)
for (const sub of ['images', 'stock', 'avatar', 'voice', 'plan']) { fs.mkdirSync(path.join(dir, sub), { recursive: true }); fs.mkdirSync(path.join(assets, sub), { recursive: true }); }
const timeline = [];
for (let i = 0, t = 0; t < T; i++, t += 5) {
  const kind = i === 2 ? 'stock' : i === 4 ? 'avatar' : 'image';
  timeline.push({ i, kind, start: t, end: Math.min(T, t + 5), dur: Math.min(T, t + 5) - t, text: '' });
  if (kind === 'image') ff(['-f', 'lavfi', '-i', `testsrc2=s=800x450:d=1,hue=h=${i * 40}`, '-frames:v', '1', path.join(assets, 'images', `img_${i}.png`)]);
  if (kind === 'stock') ff(['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=5', '-pix_fmt', 'yuv420p', path.join(assets, 'stock', `stk_${i}.mp4`)]);
  if (kind === 'avatar') ff(['-f', 'lavfi', '-i', 'testsrc=s=640x360:r=30:d=5', '-pix_fmt', 'yuv420p', path.join(assets, 'avatar', `avatar_${i}.mp4`)]);
}
fs.writeFileSync(path.join(dir, 'plan', 'timeline.json'), JSON.stringify(timeline));
ff(['-f', 'lavfi', '-i', `sine=f=220:d=${T}`, '-c:a', 'libmp3lame', path.join(dir, 'voice', 'voiceover.mp3')]);
const words = [];
for (let t = 0.1, k = 0; t < T - 0.3; t += 0.3, k++) words.push({ w: `w${k}`, start: t, end: t + 0.25 });
fs.writeFileSync(path.join(dir, 'voice', 'words.json'), JSON.stringify(words));
fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify({ canvas: { width: W, height: H, fps }, layout: { avatar: 'corner' } }));

const steps = { voice: 'done', plan: 'done', images: 'running', stock: 'running', avatar: 'running', render: 'waiting' };
const writeStatus = () => fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ steps: Object.fromEntries(Object.entries(steps).map(([k, v]) => [k, { state: v }])) }));
const arrive = (sub) => { for (const f of fs.readdirSync(path.join(assets, sub))) fs.copyFileSync(path.join(assets, sub, f), path.join(dir, sub, f)); };
const clips = () => { const d = path.join(dir, 'final', '_render', 'pieces'); return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.ts')) : []; };
const frames = (f) => +execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', f]).toString().trim();
const aDur = (f) => +execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', f]).toString().trim();
async function waitFor(fn, ms) { for (let t = 0; t < ms; t += 200) { if (fn()) return true; await sleep(200); } return false; }

(async () => {
  const notes = [];
  const log = (t) => notes.push(t);
  writeStatus();
  let pb = startPrebuilder(dir, { log, maxParallel: 2, everyMs: 300 });
  await sleep(1500);
  assert.strictEqual(clips().length, 0, 'built before the images were there');

  arrive('images'); steps.images = 'done'; writeStatus();
  assert(await waitFor(() => clips().length >= 4, 60000), 'the picture clips were not built after the images step');
  await sleep(1500);
  assert.strictEqual(clips().length, 4, 'built a stock or avatar clip before its step was done');
  console.log('images done: the 4 picture clips are built, stock and avatar wait');

  arrive('stock'); steps.stock = 'warning'; writeStatus();
  assert(await waitFor(() => clips().length >= 5, 60000), 'the clips without the avatar were not built');
  await sleep(1000);
  await pb.stop();
  const afterStop = clips().length;
  console.log(`images + stock done: ${afterStop} clips built (the avatar clip waits)`);
  assert.strictEqual(afterStop, timeline.length - 1, 'expected every clip but the avatar one');
  await sleep(1000);
  assert.strictEqual(clips().length, afterStop, 'a clip was built after stop()');

  // restart, then the avatar step finishes
  pb = startPrebuilder(dir, { log, maxParallel: 2, everyMs: 300 });
  arrive('avatar'); steps.avatar = 'done'; writeStatus();
  assert(await waitFor(() => clips().length >= timeline.length, 60000), 'the avatar clip was not built after a restart');
  await pb.stop();
  console.log(`after a restart and the avatar step: ${clips().length} clips; log: ${notes.join(' | ')}`);

  steps.render = 'running'; writeStatus();
  const withPb = await render(dir, { quiet: true });
  assert.strictEqual(withPb.newClips, 0, `the final render made ${withPb.newClips} clips again (cache keys differ)`);

  // the same job made without the prebuilder
  fs.cpSync(dir, plain, { recursive: true });
  fs.rmSync(path.join(plain, 'final'), { recursive: true, force: true });
  const without = await render(plain, { quiet: true });
  const N = Math.round(T * fps);
  assert.strictEqual(frames(withPb.file), N);
  assert.strictEqual(frames(without.file), N);
  assert(Math.abs(aDur(withPb.file) - aDur(without.file)) < 0.001, 'audio length differs');
  const stats = path.join(root, 'psnr.txt');
  ff(['-i', withPb.file, '-i', without.file, '-lavfi', `[0:v][1:v]psnr=stats_file=${stats.replace(/:/g, '\\:')}`, '-f', 'null', '-']);
  const p = fs.readFileSync(stats, 'utf8').trim().split('\n').map((l) => { const m = l.match(/psnr_avg:(\S+)/); return m[1] === 'inf' ? 99 : +m[1]; });
  console.log(`with vs without the prebuilder: worst frame PSNR ${Math.min(...p).toFixed(1)} dB (99 = identical)`);
  assert(Math.min(...p) > 45, 'the video differs from one made without the prebuilder');

  if (!process.argv.includes('--keep')) fs.rmSync(root, { recursive: true, force: true });
  else console.log(`kept: ${root}`);
  console.log('prebuild-check: ok');
})().catch((e) => { console.error(e); process.exit(1); });
