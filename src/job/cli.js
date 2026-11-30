#!/usr/bin/env node
// Make a video from the command line, the same way the Make video button does.
const fs = require('fs');
const path = require('path');
const job = require('./index.js');

const HELP = `Make a video (voice → plan → images → stock → avatar → final video).

  node src/job/cli.js <input.json>             new job from an input.json file, then run it
  node src/job/cli.js --job <id or folder>     continue a job that stopped, failed or waits for a yes
  node src/job/cli.js --redo <id|folder> --steps stock
                                               make those steps and the final video again, keep the rest
  node src/job/cli.js --estimate <id|folder>   what the job would spend (spends nothing)
  node src/job/cli.js --status <id|folder>     where a job is
  node src/job/cli.js --list                   the newest jobs

  --yes           allow the paid steps (ai33 / ElevenLabs voice, the AI prompt writer, HeyGen). Without it a paid
                  job stops and shows the cost first.
  --fake-images   coloured test images instead of Gemini (no browser, for tests)
  --json          one JSON line at the end

Free without --yes: your own recording (Whisper), the basic plan, Gemini images in your browser, Pexels and
Pixabay clips, the final render. Keys come from the environment or heygen-tool/.env (never printed).
Exit code: 0 = video ready, 2 = waiting for a yes or stopped, 1 = failed.`;

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const k = a.slice(2);
    if (['job', 'estimate', 'status', 'redo', 'steps'].includes(k)) out[k] = argv[++i];
    else out[k] = true;
  }
  return out;
}

// The tool's own .env (git-ignored) into process.env, like the server does. Values are never printed.
function loadEnv() {
  const file = path.resolve(__dirname, '..', '..', '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

function show(st, a) {
  if (a.json) return;
  console.log(`\n${st.state.toUpperCase()}: ${st.message}`);
  if (st.video) console.log(`Video: ${st.video.file}`);
}

async function main() {
  const a = args(process.argv.slice(2));
  if (a.help || a.h || (!a._.length && !a.job && !a.redo && !a.estimate && !a.status && !a.list)) { console.log(HELP); return 0; }
  loadEnv();

  if (a.list) {
    const rows = job.list();
    if (a.json) console.log(JSON.stringify(rows));
    else if (!rows.length) console.log('No jobs yet.');
    else rows.forEach(r => console.log(`${r.state.padEnd(9)} ${r.id}  ${r.message}`));
    return 0;
  }
  if (a.status) { const st = job.status(a.status); console.log(a.json ? JSON.stringify(st) : JSON.stringify(st, null, 2)); return 0; }
  if (a.estimate) {
    const e = await job.estimate(a.estimate);
    if (a.json) console.log(JSON.stringify(e));
    else { e.items.forEach(i => console.log(`${job.LABELS[i.step].padEnd(28)} ${i.amount}${i.note ? `  (${i.note})` : ''}`)); console.log(`\n${e.note}`); }
    return 0;
  }

  let dir;
  if (a.job) dir = a.job;
  else if (a.redo) dir = job.markRedo(a.redo, String(a.steps || '').split(',').map(s => s.trim()).filter(Boolean));
  else {
    const file = path.resolve(a._[0]);
    const input = JSON.parse(fs.readFileSync(file, 'utf8'));
    dir = job.create(input).dir;
    if (!a.json) console.log(`Job folder: ${dir}`);
  }

  const controller = new AbortController();
  process.on('SIGINT', () => { if (!controller.signal.aborted) { console.log('\nStopping after the step in progress… (Ctrl+C again to quit at once)'); controller.abort(); } else process.exit(130); });
  const seen = {};
  const st = await job.run(dir, {
    allowPaid: !!a.yes, fakeImages: !!a['fake-images'], signal: controller.signal,
    onStatus: s => {
      if (a.json) return;
      for (const step of job.STEPS) {
        const x = s.steps[step];
        const key = `${x.state}|${x.state === 'running' ? '' : x.note}`;
        if (seen[step] === key || x.state === 'waiting') continue;
        seen[step] = key;
        console.log(`${job.LABELS[step].padEnd(28)} ${x.state}${x.note && x.state !== 'running' ? `: ${x.note}` : ''}`);
      }
    },
  });
  if (a.json) console.log(JSON.stringify({ ok: st.state === 'done', id: st.id, state: st.state, message: st.message, needsOk: st.needsOk, video: st.video, cost: st.cost }));
  show(st, a);
  if (st.state === 'needs_ok' && !a.json) console.log(`Waiting for a yes (${st.needsOk && st.needsOk.step}). To go ahead with every paid step: node src/job/cli.js --job ${st.id} --yes`);
  return st.state === 'done' ? 0 : st.state === 'failed' ? 1 : 2;
}

main().then(code => process.exit(code), e => { console.error(e.code ? `${e.code}: ${e.message}` : (e.stack || e.message)); process.exit(1); });
