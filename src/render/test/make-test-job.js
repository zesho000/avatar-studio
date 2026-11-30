#!/usr/bin/env node
// ============================================================
//  Build a free test job for the render part from the old sample job.
//
//    node src/render/test/make-test-job.js <newJobDir> --sample <old job folder> [options]
//
//  --sample DIR        (required) old job to copy from; old heygen-studio and faceless-studio jobs both work
//                      (timeline.json + voice/voiceover.mp3 + time-tagged images/stock/avatar files)
//  --avatar-src PATH   folder of .mp4 talking-head clips (or one .mp4) used as placeholder avatar clips;
//                      each avatar slot gets the next clip, cut to exactly the slot length (audio kept,
//                      so the test also proves that the render mutes it). Without it, the sample's own
//                      avatar/avatar_<tag>.mp4 clips are used when it has them (real lip sync).
//  --words FILE        a ready words.json (e.g. from test/whisper-words.py); default: the sample's own
//                      voice/words.json, else built from the SRT
//  --until SEC         keep only the first SEC seconds of the sample (voice, timeline, words)
//  --multiple          also write img_<i>_<sub>.png files (images.mode = "multiple")
//
//  The sample has timeline.json at its root, images/stock named by time tags (img_00005_00010.jpg);
//  this script converts that to the contract layout (plan/timeline.json, images/img_<i>.png,
//  stock/stk_<i>.mp4, avatar/avatar_<i>.mp4, voice/words.json, input.json). The sample is only read.
// ============================================================
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const USAGE = 'Usage: node src/render/test/make-test-job.js <newJobDir> --sample <old job folder> [--avatar-src PATH] [--words FILE] [--until SEC] [--multiple]';

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(`--${name}`); return i > -1 ? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true) : undefined; };
const jobDir = argv[0] && !argv[0].startsWith('--') ? path.resolve(argv[0]) : null;
if (!jobDir) { console.log(USAGE); process.exit(1); }
if (typeof opt('sample') !== 'string') {
  console.log('Pass --sample <job folder>: an old heygen-studio or faceless-studio job with timeline.json and voice/voiceover.mp3.\n' + USAGE);
  process.exit(1);
}
const sample = path.resolve(opt('sample'));
if (!fs.existsSync(path.join(sample, 'timeline.json')) || !fs.existsSync(path.join(sample, 'voice', 'voiceover.mp3'))) {
  console.log(`Not a sample job (it needs timeline.json and voice/voiceover.mp3): ${sample}`);
  process.exit(1);
}
const ff = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'inherit'] });
const seconds = (f) => parseFloat(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f], { encoding: 'utf8' }));
const tag = (s) => `${String(Math.floor(s.start)).padStart(5, '0')}_${String(Math.floor(s.tagEnd ?? s.end)).padStart(5, '0')}`;
const findTagged = (dir, prefix, t, exts) => {
  if (!fs.existsSync(dir)) return null;
  for (const e of exts) { const f = path.join(dir, `${prefix}_${t}.${e}`); if (fs.existsSync(f)) return f; }
  return null;
};

if (fs.existsSync(path.join(jobDir, 'input.json'))) { console.log(`Job already exists: ${jobDir} (delete it by hand or pick a new name)`); process.exit(1); }
for (const d of ['voice', 'plan', 'images', 'stock', 'avatar', 'final']) fs.mkdirSync(path.join(jobDir, d), { recursive: true });

// ---- timeline ----
const until = opt('until') ? +opt('until') : Infinity;
const old = JSON.parse(fs.readFileSync(path.join(sample, 'timeline.json'), 'utf8'));
const timeline = old.filter((s) => s.start < until).map((s) => ({ i: s.i, kind: s.kind, start: s.start, end: Math.min(s.end, until), dur: +(Math.min(s.end, until) - s.start).toFixed(3), text: s.text || '', file: s.file || '', tagEnd: s.end }));
fs.writeFileSync(path.join(jobDir, 'plan', 'timeline.json'), JSON.stringify(timeline.map(({ file, tagEnd, ...s }) => s), null, 1));

// ---- voice ----
if (Number.isFinite(until)) ff(['-i', path.join(sample, 'voice', 'voiceover.mp3'), '-t', String(until), '-c:a', 'libmp3lame', '-b:a', '192k', path.join(jobDir, 'voice', 'voiceover.mp3')]);
else fs.copyFileSync(path.join(sample, 'voice', 'voiceover.mp3'), path.join(jobDir, 'voice', 'voiceover.mp3'));
if (fs.existsSync(path.join(sample, 'voice', 'voiceover.srt'))) fs.copyFileSync(path.join(sample, 'voice', 'voiceover.srt'), path.join(jobDir, 'voice', 'voiceover.srt'));
const ownWords = path.join(sample, 'voice', 'words.json');
if (typeof opt('words') === 'string' || fs.existsSync(ownWords)) {
  const raw = JSON.parse(fs.readFileSync(typeof opt('words') === 'string' ? path.resolve(opt('words')) : ownWords, 'utf8'));
  const list = (Array.isArray(raw) ? raw : raw.words || []).map((w) => ({ w: String(w.w ?? w.word ?? w.text ?? '').trim(), start: +w.start, end: +w.end }))
    .filter((w) => w.w && w.start < until);
  fs.writeFileSync(path.join(jobDir, 'voice', 'words.json'), JSON.stringify(list));
} else {
  // words from the SRT: spread each cue's words over the cue, weighted by length
  const srt = fs.readFileSync(path.join(sample, 'voice', 'voiceover.srt'), 'utf8');
  const toSec = (t) => { const m = t.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/); return +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000; };
  const words = [];
  for (const block of srt.split(/\r?\n\r?\n/)) {
    const lines = block.trim().split(/\r?\n/);
    const tl = lines.findIndex((l) => l.includes('-->'));
    if (tl < 0) continue;
    const [a, b] = lines[tl].split('-->').map(toSec);
    const ws = lines.slice(tl + 1).join(' ').split(/\s+/).filter(Boolean);
    const total = ws.reduce((n, w) => n + w.length + 1, 0);
    let t = a;
    for (const w of ws) { const d = ((b - a) * (w.length + 1)) / total; words.push({ w, start: +t.toFixed(3), end: +(t + d).toFixed(3) }); t += d; }
  }
  fs.writeFileSync(path.join(jobDir, 'voice', 'words.json'), JSON.stringify(words));
}

// ---- images and stock (renamed from time tags to slot numbers) ----
const imgSlots = timeline.filter((s) => s.kind === 'image');
const allImgs = [];
for (const s of imgSlots) {
  const src = findTagged(path.join(sample, 'images'), 'img', tag(s), ['png', 'jpg', 'jpeg', 'webp']);
  if (!src) { console.log(`  image slot ${s.i}: no image in the sample (left missing on purpose)`); continue; }
  ff(['-i', src, path.join(jobDir, 'images', `img_${s.i}.png`)]);
  allImgs.push(src);
}
if (opt('multiple')) {
  // each image slot gets two sub-images: its own and the next slot's (just to test the split)
  imgSlots.forEach((s, k) => {
    const own = path.join(jobDir, 'images', `img_${s.i}.png`);
    if (!fs.existsSync(own)) return;
    fs.copyFileSync(own, path.join(jobDir, 'images', `img_${s.i}_0.png`));
    ff(['-i', allImgs[(k + 1) % allImgs.length], path.join(jobDir, 'images', `img_${s.i}_1.png`)]);
  });
}
for (const s of timeline.filter((x) => x.kind === 'stock')) {
  const src = findTagged(path.join(sample, 'stock'), 'stk', tag(s), ['mp4', 'mov', 'webm']);
  if (!src) { console.log(`  stock slot ${s.i}: no clip in the sample (left missing on purpose)`); continue; }
  fs.copyFileSync(src, path.join(jobDir, 'stock', `stk_${s.i}.mp4`));
}

// ---- avatar clips: the sample's own (matching voice, real lip sync) or placeholders ----
const avSrc = opt('avatar-src');
if (typeof avSrc !== 'string') {
  for (const s of timeline.filter((x) => x.kind === 'avatar')) {
    const own = (s.file && fs.existsSync(path.join(sample, s.file)) && path.join(sample, s.file)) || findTagged(path.join(sample, 'avatar'), 'avatar', tag(s), ['mp4', 'mov', 'webm']);
    if (!own) { console.log(`  avatar slot ${s.i}: no clip in the sample (left missing on purpose)`); continue; }
    ff(['-i', own, '-t', s.dur.toFixed(3), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(jobDir, 'avatar', `avatar_${s.i}.mp4`)]);
    console.log(`  avatar slot ${s.i}: sample clip ${path.basename(own)} (${s.dur}s)`);
  }
} else {
  const p = path.resolve(avSrc);
  const pool = fs.statSync(p).isDirectory()
    ? fs.readdirSync(p).filter((f) => /\.(mp4|mov|webm)$/i.test(f)).sort().map((f) => path.join(p, f))
    : [p];
  let k = 0;
  for (const s of timeline.filter((x) => x.kind === 'avatar')) {
    // next clip that is long enough; otherwise the longest one
    let pick = null;
    for (let tries = 0; tries < pool.length && !pick; tries++) { const c = pool[(k + tries) % pool.length]; if (seconds(c) >= s.dur) pick = c; }
    pick = pick || pool[k % pool.length];
    k++;
    ff(['-i', pick, '-t', s.dur.toFixed(3), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(jobDir, 'avatar', `avatar_${s.i}.mp4`)]);
    console.log(`  avatar slot ${s.i}: ${path.basename(pick)} cut to ${s.dur}s`);
  }
}

// ---- input.json (contract format) ----
const input = {
  mode: 'script',
  script: '',
  voice: { provider: 'ai33', voiceId: '', speed: 1.0 },
  avatar: { name: 'test placeholder' },
  ratio: { avatar: 30, images: 40, stock: 30 },
  images: { mode: opt('multiple') ? 'multiple' : 'single', style: 'cinematic photo' },
  layout: { avatar: 'full', corner: 'bottom-right' },
  captions: { on: true, font: 'Anton', size: 64, color: '#FFFFFF', highlight: '#F7A600', position: 'bottom', style: 'word' },
  canvas: { width: 1920, height: 1080, fps: 30 },
};
fs.writeFileSync(path.join(jobDir, 'input.json'), JSON.stringify(input, null, 2));
console.log(`Test job ready: ${jobDir}`);
