'use strict';
// Free, local speech-to-text with word times. Runs faster-whisper (Python) on the user's own computer: no key, no cost.
//
// Which Python: WHISPER_PYTHON if set, else a .venv in src/voice/, in heygen-tool/ or up to 3 folders above it,
// else python3 / python (py -3 on Windows). The first one that can import faster_whisper is used.
// Settings (all optional): WHISPER_MODEL (default "small"), WHISPER_LANGUAGE (default: auto-detect),
// WHISPER_THREADS, WHISPER_BEAM, WHISPER_COMPUTE (default int8), WHISPER_MODEL_DIR (where models are kept),
// WHISPER_JOBS (default auto: audio longer than 3 minutes is cut at pauses into pieces that run at once; 1 = off).
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceError } = require('./util.js');
const { mergePieces, snapToPauses } = require('./words.js');

const PY_SCRIPT = path.join(__dirname, 'whisper.py');
const TOOL_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_MODEL = 'small';
let found = null;

const venvPython = dir => (process.platform === 'win32'
  ? path.join(dir, '.venv', 'Scripts', 'python.exe')
  : path.join(dir, '.venv', 'bin', 'python'));

function candidates() {
  const list = [];
  if (process.env.WHISPER_PYTHON) list.push([process.env.WHISPER_PYTHON, []]);
  const dirs = [__dirname, TOOL_ROOT];
  for (let d = TOOL_ROOT, i = 0; i < 3; i++) { d = path.dirname(d); dirs.push(d); }
  for (const dir of dirs) { const p = venvPython(dir); if (fs.existsSync(p)) list.push([p, []]); }
  if (process.platform === 'win32') list.push(['py', ['-3']], ['python', []]);
  else list.push(['python3', []], ['python', []]);
  return list;
}

const tryPython = ([cmd, pre]) => new Promise(resolve => {
  execFile(cmd, [...pre, '-c', 'import faster_whisper; print(faster_whisper.__version__)'],
    { timeout: 120000, windowsHide: true },
    (err, stdout) => resolve(err ? null : { cmd, pre, version: String(stdout).trim() }));
});

async function findPython() {
  if (found) return found;
  for (const c of candidates()) {
    const ok = await tryPython(c);
    if (ok) return (found = ok);
  }
  throw new VoiceError('NO_WHISPER', 'faster-whisper was not found. Install it once (see src/voice/README.md): '
    + 'python3 -m venv .venv, then .venv/bin/pip install -r src/voice/requirements.txt. '
    + 'Or set WHISPER_PYTHON to a Python that has it.');
}

// audio: any file ffmpeg can read. Returns { language, duration, model, words: [{ w, start, end }] }.
async function transcribe(audio, opts = {}) {
  const py = await findPython();
  const log = opts.log || (() => {});
  const model = opts.model || process.env.WHISPER_MODEL || DEFAULT_MODEL;
  const language = String(opts.language || process.env.WHISPER_LANGUAGE || '').trim();
  const out = path.join(os.tmpdir(), `voice-whisper-${process.pid}-${Date.now()}.json`);
  const args = [...py.pre, PY_SCRIPT, '--audio', audio, '--out', out, '--model', model,
    '--vad', opts.vad === false ? '0' : '1'];
  if (language && language !== 'auto') args.push('--language', language);
  if (process.env.WHISPER_COMPUTE) args.push('--compute', process.env.WHISPER_COMPUTE);
  if (process.env.WHISPER_THREADS) args.push('--threads', process.env.WHISPER_THREADS);
  if (process.env.WHISPER_BEAM) args.push('--beam', process.env.WHISPER_BEAM);
  if (process.env.WHISPER_MODEL_DIR) args.push('--model-dir', process.env.WHISPER_MODEL_DIR);
  const jobs = opts.jobs || process.env.WHISPER_JOBS;   // default: auto (long audio in pieces at once)
  if (jobs) args.push('--jobs', String(jobs));

  const res = await new Promise((resolve, reject) => {
    const child = spawn(py.cmd, args, {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    });
    const tail = [];
    let buf = '', lastPct = -1;
    const timer = setTimeout(() => child.kill(), opts.timeoutMs || 3 * 60 * 60 * 1000);
    child.stdout.on('data', () => {});
    child.stderr.on('data', d => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.search(/[\r\n]/)) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        const p = line.match(/^PROGRESS ([\d.]+) ([\d.]+)/);
        if (p) {
          const pct = Math.min(100, Math.floor(100 * +p[1] / Math.max(1, +p[2])));
          if (pct >= lastPct + 20) { lastPct = pct - (pct % 20); log(`Whisper ${pct}%`); }
          continue;
        }
        const s = line.match(/^STATUS (.*)/);
        if (s) { log(s[1]); continue; }
        tail.push(line);
        if (tail.length > 40) tail.shift();
      }
    });
    child.on('error', e => { clearTimeout(timer); reject(new VoiceError('WHISPER_FAILED', `could not start Python: ${e.message}`)); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) {
        fs.rmSync(out, { force: true });
        const msg = tail.filter(l => !/warn/i.test(l)).slice(-4).join(' | ') || `exit code ${code}`;
        return reject(new VoiceError('WHISPER_FAILED', `Whisper failed: ${msg}`));
      }
      try { resolve(JSON.parse(fs.readFileSync(out, 'utf8'))); }
      catch (e) { reject(new VoiceError('WHISPER_FAILED', `Whisper gave no result: ${e.message}`)); }
      finally { fs.rmSync(out, { force: true }); }
    });
  });
  const words = mergePieces(res.words, { useSpaces: true });
  if (opts.snap !== false) snapToPauses(words, res.pauses);
  return { language: res.language, duration: res.duration, model: res.model, words, pauses: res.pauses || [] };
}

// Free check: is Python + faster-whisper available? Returns { python, version } or null.
async function check() {
  try { const p = await findPython(); return { python: p.cmd, version: p.version }; } catch { return null; }
}

module.exports = { transcribe, check, findPython, DEFAULT_MODEL };
