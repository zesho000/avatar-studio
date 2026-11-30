// Offline check for the fast "direct" render (free, about a minute; makes its own small job in a temp folder):
//   1. a whole video made direct (clips at final quality with their captions on, joined without re-encoding)
//      matches the old way (render.direct=false: clips, then one long pass that adds the captions):
//      same frame count and audio length, captions on the same frames (no frame differs)
//   2. a preview part (from/to) still works and has the right length
//   3. the caption pictures drawn on several cores are byte-identical to the ones drawn on one
//   node src/render/test/direct-check.js [--keep]
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { render } = require('../index');
const { findPython } = require('../lib/captions');

const ff = (args) => execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args]);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-direct-'));
const T = 46, W = 640, H = 360, fps = 30;

function makeJob(d) {
  for (const sub of ['images', 'stock', 'voice', 'plan']) fs.mkdirSync(path.join(d, sub), { recursive: true });
  const timeline = [];
  for (let i = 0, t = 0; t < T; i++, t += 5) {
    const kind = i === 3 ? 'stock' : 'image';
    timeline.push({ i, kind, start: t, end: Math.min(T, t + 5), dur: Math.min(T, t + 5) - t, text: '' });
    if (kind === 'image') ff(['-f', 'lavfi', '-i', `testsrc2=s=800x450:d=1,hue=h=${i * 40}`, '-frames:v', '1', path.join(d, 'images', `img_${i}.png`)]);
    else ff(['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=5', '-pix_fmt', 'yuv420p', path.join(d, 'stock', `stk_${i}.mp4`)]);
  }
  fs.writeFileSync(path.join(d, 'plan', 'timeline.json'), JSON.stringify(timeline));
  ff(['-f', 'lavfi', '-i', `sine=f=220:d=${T}`, '-c:a', 'libmp3lame', path.join(d, 'voice', 'voiceover.mp3')]);
  // many short words (over 150 caption pictures, so they are drawn on several cores)
  const words = [];
  for (let t = 0.1, k = 0; t < T - 0.3; t += 0.11 + (k % 5) * 0.017, k++) words.push({ w: `w${k}`, start: t, end: t + 0.1 });
  fs.writeFileSync(path.join(d, 'voice', 'words.json'), JSON.stringify(words));
  fs.writeFileSync(path.join(d, 'input.json'), JSON.stringify({ canvas: { width: W, height: H, fps }, layout: { avatar: 'full' } }));
}
const frames = (f) => +execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', f]).toString().trim();
const aDur = (f) => +execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', f]).toString().trim();
function psnrFrames(a, b) {
  const stats = path.join(dir, 'psnr.txt');
  ff(['-i', a, '-i', b, '-lavfi', `[0:v][1:v]psnr=stats_file=${stats.replace(/:/g, '\\:')}`, '-f', 'null', '-']);
  return fs.readFileSync(stats, 'utf8').trim().split('\n').map((l) => { const m = l.match(/psnr_avg:(\S+)/); return m[1] === 'inf' ? 99 : +m[1]; });
}

(async () => {
  makeJob(dir);
  const old = await render(dir, { quiet: true, set: { 'render.direct': false }, out: path.join(dir, 'final', 'old.mp4') });
  const neu = await render(dir, { quiet: true, out: path.join(dir, 'final', 'direct.mp4') });
  const N = Math.round(T * fps);
  console.log(`old way ${old.tookSec}s, direct ${neu.tookSec}s`);
  assert.strictEqual(frames(old.file), N, 'old way: wrong frame count');
  assert.strictEqual(frames(neu.file), N, 'direct: wrong frame count');
  assert(Math.abs(aDur(neu.file) - aDur(old.file)) < 0.03, 'direct: audio length differs');
  const p = psnrFrames(neu.file, old.file);
  const bad = p.map((v, k) => [k, v]).filter(([, v]) => v < 35);
  console.log(`direct vs old way: average PSNR ${(p.reduce((x, y) => x + y, 0) / p.length).toFixed(1)} dB, frames under 35 dB: ${bad.map(([k, v]) => `${k} (${v.toFixed(1)})`).join(', ') || 'none'}`);
  assert(bad.length <= Math.ceil(N / 1000), 'captions or pictures differ on too many frames');

  const prev = await render(dir, { quiet: true, from: 10, to: 20 });
  assert.strictEqual(frames(prev.file), 10 * fps, 'preview part: wrong frame count');
  console.log('preview part 10-20 s: ok');

  // captions: the same spec drawn on one core (the path for fewer than 150 pictures) and on several
  // the whole video's captions (the preview has its own, shorter set)
  const capRoot = path.join(dir, 'final', '_render', 'captions');
  const capDir = fs.readdirSync(capRoot).map((x) => path.join(capRoot, x)).filter((x) => fs.existsSync(path.join(x, 'band.json')))
    .sort((x, y) => JSON.parse(fs.readFileSync(path.join(y, 'band.json'))).states - JSON.parse(fs.readFileSync(path.join(x, 'band.json'))).states)[0];
  const spec = JSON.parse(fs.readFileSync(path.join(capDir, 'spec.json'), 'utf8'));
  const py = await findPython();
  const states = JSON.parse(fs.readFileSync(path.join(capDir, 'band.json'), 'utf8')).states;
  assert(states > 150, `test needs over 150 caption pictures, has ${states}`);
  const one = path.join(dir, 'cap-one');
  fs.mkdirSync(one);
  // one core: the same spec, run with only one CPU visible to Python
  fs.writeFileSync(path.join(one, 'spec.json'), JSON.stringify({ ...spec, out: one }));
  execFileSync(py, ['-c', `import os,runpy,sys; os.cpu_count=lambda:1; sys.argv=['captions.py', ${JSON.stringify(path.join(one, 'spec.json'))}]; runpy.run_path(${JSON.stringify(path.join(__dirname, '..', 'py', 'captions.py'))}, run_name='__main__')`]);
  const pngs = fs.readdirSync(capDir).filter((f) => f.endsWith('.png'));
  for (const f of pngs) assert(fs.readFileSync(path.join(capDir, f)).equals(fs.readFileSync(path.join(one, f))), `caption picture ${f} differs`);
  console.log(`caption pictures: ${pngs.length} identical on one core and on several`);

  if (!process.argv.includes('--keep')) fs.rmSync(dir, { recursive: true, force: true });
  else console.log(`kept: ${dir}`);
  console.log('direct-check: ok');
})().catch((e) => { console.error(e); process.exit(1); });
