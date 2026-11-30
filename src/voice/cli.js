#!/usr/bin/env node
'use strict';
// Voice module CLI (for testing and for the main tool).
//
//   node src/voice/cli.js <jobDir | jobId>            make voice/voiceover.mp3 + .srt + words.json + meta.json
//        --yes          allow paid TTS (ai33 / ElevenLabs). Without it a paid job only prints the cost and stops.
//        --force        make it again even if it is already made (old files are kept in voice/_old/)
//        --model small  Whisper model (tiny, base, small, medium...)   --language en   Whisper language
//        --json         print one JSON line at the end
//   node src/voice/cli.js --estimate <jobDir>          what it would cost (no paid call)
//   node src/voice/cli.js --from-audio <file> --out <dir> [--script <file.txt>] [--mp3] [--source heygen]
//                                                      only SRT + word times for any audio (free Whisper); --mp3 also
//                                                      replaces <dir>/voiceover.mp3 (made anyway if <dir> has none)
//   node src/voice/cli.js --check [--online]           ffmpeg / Whisper / keys set? (--online: credits left, free)
//
// Keys come from the environment. For testing, heygen-tool/.env is read if it exists (values are never printed);
// --env-file <path> reads another file.
const fs = require('fs');
const path = require('path');
const voice = require('./index.js');

const TOOL_ROOT = path.resolve(__dirname, '..', '..');

function loadEnv(file) {
  let txt;
  try { txt = fs.readFileSync(file, 'utf8'); } catch { return false; }
  for (const line of txt.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]]) continue;
    const v = m[2].trim().replace(/^(["'])(.*)\1$/, '$2');
    if (v) process.env[m[1]] = v;
  }
  if (!process.env.AI33_API_KEY && process.env.AI33_KEY) process.env.AI33_API_KEY = process.env.AI33_KEY;
  return true;
}

function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) { a._.push(t); continue; }
    const k = t.slice(2);
    if (['yes', 'force', 'json', 'estimate', 'check', 'online', 'mp3', 'help'].includes(k)) a[k] = true;
    else a[k] = argv[++i];
  }
  return a;
}

function jobPath(arg) {
  if (!arg) return '';
  if (fs.existsSync(arg)) return path.resolve(arg);
  return path.join(TOOL_ROOT, 'data', 'jobs', arg);
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  loadEnv(path.join(TOOL_ROOT, '.env'));
  if (a['env-file']) loadEnv(path.resolve(a['env-file']));
  const say = a.json ? () => {} : msg => console.log(`  ${msg}`);
  const done = obj => { if (a.json) console.log(JSON.stringify(obj)); };

  if (a.help || (!a._.length && !a.check && !a['from-audio'])) {
    const lines = fs.readFileSync(__filename, 'utf8').split('\n').slice(2);
    console.log(lines.slice(0, lines.findIndex(l => !l.startsWith('//'))).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
    return;
  }
  if (a.check) {
    const r = await voice.check({ online: !!a.online });
    if (a.json) return done(r);
    say(`ffmpeg: ${r.ffmpeg ? 'ok' : 'NOT FOUND'}`);
    say(`Whisper: ${r.whisper ? `ok (faster-whisper ${r.whisper.version}, ${r.whisper.python})` : 'NOT FOUND (see src/voice/README.md)'}`);
    for (const [k, v] of Object.entries(r.keys)) say(`${k}: ${v ? 'set' : 'not set'}`);
    if (r.ai33) say(`ai33: ${r.ai33.error ? r.ai33.error : `credits left ${r.ai33.credits ?? '?'}`}`);
    if (r.elevenlabs) say(`ElevenLabs: ${r.elevenlabs.error ? r.elevenlabs.error : `${r.elevenlabs.tier}, credits left ${r.elevenlabs.credits ?? '?'}`}`);
    return;
  }
  if (a['from-audio']) {
    if (!a.out) throw new Error('add --out <folder> (where voiceover.srt, words.json and meta.json go)');
    const out = path.resolve(a.out);
    const script = a.script ? fs.readFileSync(path.resolve(a.script), 'utf8') : '';
    const meta = await voice.fromAudio(a['from-audio'], out, {
      script, mp3: a.mp3 ? true : undefined, model: a.model, language: a.language, source: a.source, onLog: say,
    });
    say(`files in ${out}`);
    return done({ ok: true, dir: path.resolve(out), ...meta });
  }

  const jobDir = jobPath(a._[0]);
  if (a.estimate) {
    const e = voice.estimate(jobDir);
    if (a.json) return done(e);
    say(`${e.mode} / ${e.provider}: ${e.note}`);
    return;
  }
  try {
    const r = await voice.makeVoice(jobDir, { allowPaid: !!a.yes, force: !!a.force, model: a.model, language: a.language, onLog: say });
    say(r.skipped ? 'already made (use --force to make it again)' : `ready: ${path.relative(process.cwd(), r.dir) || r.dir}`);
    done(r);
  } catch (e) {
    if (e.code === 'NEEDS_OK') {
      say(e.message);
      done({ ok: false, code: e.code, estimate: e.estimate, error: e.message });
      process.exitCode = 2;
      return;
    }
    throw e;
  }
}

main().catch(e => {
  if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: false, code: e.code || 'ERROR', error: e.message }));
  else console.error(`  ✗ ${e.message}`);
  process.exitCode = 1;
});
