#!/usr/bin/env node
// ============================================================
//  Free test: preview clips of every layout and both caption styles, plus one overview picture.
//
//    node src/render/test/run-previews.js <job> [<greenJob>] [--from 0 --to 28]
//
//  <job>       a test job (make-test-job.js) whose avatar has a normal background
//  <greenJob>  optional: the same job with avatar clips on a green background (shows background removal)
//
//  Writes into <job>/final/ (and <greenJob>/final/):
//    preview-full-word.mp4, preview-corner-line.mp4, preview-side-word.mp4, preview-circle-line.mp4
//    overview.png   (each layout with the background kept, and removed when <greenJob> is given)
// ============================================================
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const render = require('../index.js');
const { findPython } = require('../lib/captions.js');

const argv = process.argv.slice(2);
const jobs = argv.filter((a, i) => !a.startsWith('--') && !(argv[i - 1] || '').startsWith('--')).map((p) => path.resolve(p));
const val = (n, d) => { const i = argv.indexOf(`--${n}`); return i > -1 ? +argv[i + 1] : d; };
const from = val('from', 0), to = val('to', 28);
if (!jobs.length) { console.log('Usage: node src/render/test/run-previews.js <job> [<greenJob>] [--from 0 --to 28]'); process.exit(1); }
const [jobA, jobB = jobs[0]] = jobs;

const previews = [
  { job: jobA, layout: 'full', style: 'word' },
  { job: jobB, layout: 'corner', style: 'line' },
  { job: jobA, layout: 'side', style: 'word' },
  { job: jobB, layout: 'circle', style: 'line' },
];

(async () => {
  const made = [];
  for (const p of previews) {
    const out = `final/preview-${p.layout}-${p.style}.mp4`;
    console.log(`\n=== ${p.layout} + ${p.style} captions (${path.basename(p.job)}) ===`);
    const r = await render(p.job, { from, to, out, quiet: true, set: { 'layout.avatar': p.layout, 'captions.style': p.style } });
    console.log(`${r.file}  ${r.seconds.toFixed(1)}s  avatar background: ${r.avatarBackground}`);
    made.push(r.file);
  }

  // overview: a frame from the first avatar slot of each layout, background kept / removed
  const shots = [];
  const sheetJobs = jobs.length > 1 ? [jobA, jobB] : [jobA];
  for (const job of sheetJobs) {
    for (const layout of ['full', 'corner', 'side', 'circle']) {
      const r = await render(job, { from: 0, to: 6, out: `final/_overview/${layout}.mp4`, quiet: true, set: { 'layout.avatar': layout } });
      const png = path.join(path.dirname(r.file), `${layout}.png`);
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', '3', '-i', r.file, '-frames:v', '1', '-vf', 'scale=640:-2', png]);
      shots.push({ png, label: `${layout} - background ${r.avatarBackground.startsWith('removed') ? 'removed' : 'kept'}` });
    }
  }
  const sheet = path.join(jobA, 'final', 'overview.png');
  const py = await findPython();
  const code = `
import json, sys
from PIL import Image, ImageDraw, ImageFont
shots = json.loads(sys.argv[1]); out = sys.argv[2]; font = ImageFont.truetype(sys.argv[3], 26)
w, h = Image.open(shots[0]['png']).size
cols = 4; rows = (len(shots) + cols - 1) // cols
sheet = Image.new('RGB', (cols * w + (cols + 1) * 12, rows * (h + 44) + 12), (24, 24, 28))
for k, s in enumerate(shots):
    x = 12 + (k % cols) * (w + 12); y = 12 + (k // cols) * (h + 44)
    sheet.paste(Image.open(s['png']).convert('RGB'), (x, y + 38))
    ImageDraw.Draw(sheet).text((x, y + 4), s['label'], font=font, fill=(240, 240, 240))
sheet.save(out)
`;
  execFileSync(py, ['-c', code, JSON.stringify(shots), sheet, path.join(__dirname, '..', 'fonts', 'Inter-Black.ttf')]);
  console.log(`\nOverview: ${sheet}`);
  console.log('Previews:\n' + made.join('\n'));
})().catch((e) => { console.error('Failed:', e.message); process.exit(1); });
