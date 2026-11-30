'use strict';
// ffmpeg / ffprobe helpers. Set FFMPEG and FFPROBE to full paths if they are not on the PATH.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceError } = require('./util.js');

const FFMPEG = () => process.env.FFMPEG || 'ffmpeg';
const FFPROBE = () => process.env.FFPROBE || 'ffprobe';

function run(cmd, args, { timeout = 60 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, timeout, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        if (err.code === 'ENOENT') {
          const name = cmd === FFPROBE() ? 'FFPROBE' : 'FFMPEG';
          return reject(new VoiceError('NO_FFMPEG', `${path.basename(cmd)} was not found. Install ffmpeg, or set ${name} to its full path.`));
        }
        const tail = String(stderr || '').trim().split('\n').slice(-4).join(' | ');
        return reject(new VoiceError('FFMPEG_FAILED', `${path.basename(cmd)} failed: ${tail || err.message}`));
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

// Length in seconds (exact for WAV, header-based for mp3).
async function duration(file) {
  const { stdout } = await run(FFPROBE(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  const n = parseFloat(stdout.trim());
  if (!isFinite(n) || n <= 0) throw new VoiceError('BAD_AUDIO', `could not read the length of ${path.basename(file)}`);
  return n;
}

async function hasAudio(file) {
  try {
    const { stdout } = await run(FFPROBE(), ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', file]);
    return /audio/.test(stdout);
  } catch { return false; }
}

// Any audio or video file -> clean constant-bitrate mp3 (44.1 kHz, 192 kb/s), so every later step reads the same
// exact length. The source file is never changed.
async function toMp3(input, output) {
  if (!(await hasAudio(input))) throw new VoiceError('BAD_AUDIO', `${path.basename(input)} has no sound in it (or ffmpeg cannot read it)`);
  const tmp = `${output}.part.mp3`;
  await run(FFMPEG(), ['-y', '-v', 'error', '-i', input, '-map', '0:a:0', '-vn', '-ar', '44100',
    '-c:a', 'libmp3lame', '-b:a', '192k', '-map_metadata', '-1', tmp]);
  fs.renameSync(tmp, output);
  return output;
}

// Join audio files end to end, sample-exact: decode each to WAV, join, encode one mp3.
// Returns the exact length of each part in seconds, so word times of part k can be shifted by the parts before it.
async function joinToMp3(inputs, output) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-join-'));
  try {
    const wavs = [], lens = [];
    for (let i = 0; i < inputs.length; i++) {
      const wav = path.join(tmpDir, `part_${String(i).padStart(3, '0')}.wav`);
      await run(FFMPEG(), ['-y', '-v', 'error', '-i', inputs[i], '-map', '0:a:0', '-ar', '44100', '-ac', '1', '-c:a', 'pcm_s16le', wav]);
      wavs.push(wav);
      lens.push(await duration(wav));
    }
    const list = path.join(tmpDir, 'list.txt');
    fs.writeFileSync(list, wavs.map(f => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n');
    const tmp = `${output}.part.mp3`;
    await run(FFMPEG(), ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-ar', '44100',
      '-c:a', 'libmp3lame', '-b:a', '192k', tmp]);
    fs.renameSync(tmp, output);
    return lens;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function check() {
  try { await run(FFMPEG(), ['-hide_banner', '-version']); await run(FFPROBE(), ['-hide_banner', '-version']); return true; }
  catch { return false; }
}

module.exports = { duration, hasAudio, toMp3, joinToMp3, check, run };
