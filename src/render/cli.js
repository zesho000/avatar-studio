#!/usr/bin/env node
// ============================================================
//  node src/render/cli.js <jobDir> [options]
//
//    --from SEC --to SEC   render only that part (default output: final/preview.mp4)
//    --out FILE            output file (relative to the job folder or absolute)
//    --set key=value       override input.json, e.g. --set layout.avatar=corner --set captions.style=line
//                          (repeat --set for more)
//    --force               rebuild everything (ignore the cache in final/_render)
//    --python PATH         python with Pillow for the captions (or env HG_PYTHON)
//    --concurrency N       clips made at the same time (default 3)
//    --json                print one JSON line at the end (for the main tool)
//    --quiet               no progress lines on the console (log.txt still gets them)
// ============================================================
const path = require('path');
const render = require('./index.js');

const argv = process.argv.slice(2);
const jobDir = argv[0] && !argv[0].startsWith('--') ? argv[0] : null;
const val = (name) => { const i = argv.indexOf(`--${name}`); return i > -1 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined; };
const flag = (name) => argv.includes(`--${name}`);
const sets = {};
argv.forEach((a, i) => {
  if (a === '--set' && argv[i + 1]) {
    const [k, ...rest] = argv[i + 1].split('=');
    if (k && rest.length) sets[k.trim()] = rest.join('=');
  }
});

if (!jobDir || flag('help')) {
  console.log('Usage: node src/render/cli.js <jobDir> [--from SEC --to SEC] [--out FILE] [--set key=value ...] [--force] [--python PATH] [--concurrency N] [--json] [--quiet]');
  process.exit(jobDir ? 0 : 1);
}

const json = flag('json');
const stop = new AbortController();
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stop.abort(); });
render(path.resolve(jobDir), {
  signal: stop.signal,
  from: val('from') !== undefined ? +val('from') : undefined,
  to: val('to') !== undefined ? +val('to') : undefined,
  out: val('out'),
  set: sets,
  force: flag('force'),
  python: val('python'),
  concurrency: val('concurrency') ? +val('concurrency') : undefined,
  quiet: json || flag('quiet'),
}).then((r) => {
  if (json) console.log(JSON.stringify(r));
  else console.log(`\nOK: ${r.file}\n${r.seconds.toFixed(2)}s, ${r.width}x${r.height}, layout ${r.layout}, captions ${r.captions ? 'on' : 'off'}` +
    `${r.warnings.length ? `\n${r.warnings.length} warning(s), see log.txt` : ''}`);
  process.exit(0);
}).catch((e) => {
  if (json) console.log(JSON.stringify({ ok: false, error: e.message }));
  else console.error(`\nRender failed: ${e.message}`);
  process.exit(1);
});
