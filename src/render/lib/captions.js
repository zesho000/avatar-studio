// ============================================================
//  Captions: the ffmpeg build may have no text filter, so py/captions.py (Pillow) draws one
//  transparent picture per caption state and an ffconcat list with their durations; the final
//  pass lays that picture stream over the video. Cached by a hash of the words and settings.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { run } = require('./ff');

const VERSION = 'captions-v1';
const FONT_DIR = path.join(__dirname, '..', 'fonts');
const SCRIPT = path.join(__dirname, '..', 'py', 'captions.py');
const norm = (s) => String(s || '').toLowerCase().replace(/[\s_-]+/g, '');

// a font name from fonts/fonts.json, or a path to a .ttf/.otf; null when not found
function fontFile(name) {
  if (name && /\.(ttf|otf)$/i.test(name) && fs.existsSync(name)) return path.resolve(name);
  let map = {};
  try { map = JSON.parse(fs.readFileSync(path.join(FONT_DIR, 'fonts.json'), 'utf8')); } catch {}
  for (const [k, f] of Object.entries(map)) {
    if (k.startsWith('_')) continue;
    if (norm(k) === norm(name) && fs.existsSync(path.join(FONT_DIR, f))) return path.join(FONT_DIR, f);
  }
  return null;
}

const TOOL_ROOT = path.resolve(__dirname, '..', '..', '..');   // heygen-tool/
const venvPython = (dir) => (process.platform === 'win32'
  ? path.join(dir, '.venv', 'Scripts', 'python.exe')
  : path.join(dir, '.venv', 'bin', 'python'));

let pythonFound = null;
async function findPython(preferred) {
  if (pythonFound) return pythonFound;
  // the tool's own .venv (heygen-tool/ or up to 3 folders above, as src/voice/whisper.js) before system Pythons
  const venvs = [];
  for (let d = TOOL_ROOT, i = 0; i < 4; i++, d = path.dirname(d)) if (fs.existsSync(venvPython(d))) venvs.push(venvPython(d));
  const tries = [preferred, process.env.HG_PYTHON, ...venvs, process.platform === 'win32' ? 'python' : 'python3', 'python', 'py'].filter(Boolean);
  for (const p of [...new Set(tries)]) {
    try {
      const r = await run(p, ['-c', 'import PIL; print(PIL.__version__)']);
      if (r.code === 0) { pythonFound = p; return p; }
    } catch {}
  }
  throw new Error("Captions need Python 3 with Pillow. Install it into the tool's .venv (see README.md, Install), or set HG_PYTHON to a Python that has it, or turn captions off.");
}

// keepouts: [{ t0, t1, x0, y0, x1, y1 }] places (and times) where the avatar covers the screen
async function buildCaptions({ job, W, H, fps, T, F0, F1, keepouts, dir, python, log }) {
  const C = job.s.captions;
  if (!C.on) return null;
  const words = job.words.words;
  if (!words.length) { log.warn('captions are on but there is no voice/words.json or voiceover.srt: no captions'); return null; }
  if (job.words.source !== 'words.json') log.warn(`no voice/words.json: caption timing estimated from ${job.words.source}`);
  let font = fontFile(C.font);
  if (!font) { log.warn(`caption font "${C.font}" not found in src/render/fonts, using Anton`); font = path.join(FONT_DIR, 'Anton-Regular.ttf'); }
  const spec = {
    W, H, fps, T, t0: F0 / fps, t1: F1 / fps,
    style: {
      style: C.style, px: (C.size * Math.min(W, H)) / 1080, font, color: C.color, highlight: C.highlight,
      position: C.position, uppercase: !!C.uppercase, outline: C.outline, shadow: C.shadow !== false,
    },
    keepouts, words,
  };
  const st = fs.statSync(font);
  const key = crypto.createHash('sha1').update(JSON.stringify([VERSION, spec, st.size, fs.statSync(SCRIPT).mtimeMs])).digest('hex').slice(0, 12);
  const out = path.join(dir, key);
  const done = path.join(out, 'band.json');
  if (!fs.existsSync(done)) {
    const py = await findPython(python);
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    const specFile = path.join(out, 'spec.json');
    fs.writeFileSync(specFile, JSON.stringify({ ...spec, out }));
    const r = await run(py, [SCRIPT, specFile]);
    if (r.code !== 0 || !fs.existsSync(done)) {
      fs.rmSync(done, { force: true });
      throw new Error(`caption drawing failed: ${r.stderr.trim().split('\n').slice(-3).join(' | ')}`);
    }
  }
  const band = JSON.parse(fs.readFileSync(done, 'utf8'));
  return { ffconcat: path.join(out, 'captions.ffconcat'), y: band.y, h: band.h, states: band.states, key };
}

module.exports = { buildCaptions, fontFile, findPython };
