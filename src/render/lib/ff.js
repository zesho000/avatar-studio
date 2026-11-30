// ============================================================
//  ffmpeg / ffprobe helpers (async, so several clips can be made at once).
//  FFMPEG_PATH and FFPROBE_PATH override the binaries (default: from PATH).
// ============================================================
const { spawn } = require('child_process');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

// running child processes, so a cancelled render can stop them
const running = new Set();
function killAll() { for (const c of running) { try { c.kill('SIGKILL'); } catch {} } running.clear(); }

// Run a program, collect stdout (Buffer) and the end of stderr.
// onLine: called with each stdout line as it arrives (for ffmpeg -progress pipe:1).
function run(bin, args, { input = null, timeoutMs = 0, onLine = null, priority = null } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(bin, args, { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] }); }
    catch (e) { reject(e); return; }
    running.add(child);
    // priority: a lower one (e.g. 10) for background work; ignored where it is not allowed
    if (priority != null) { try { require('os').setPriority(child.pid, priority); } catch {} }
    const out = [];
    let err = '';
    let partial = '';
    let timer = null;
    if (timeoutMs > 0) timer = setTimeout(() => { child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', (d) => {
      if (!onLine) { out.push(d); return; }
      partial += d.toString();
      const lines = partial.split('\n');
      partial = lines.pop();
      for (const l of lines) { try { onLine(l.trim()); } catch {} }
    });
    child.stderr.on('data', (d) => { err += d.toString(); if (err.length > 20000) err = err.slice(-10000); });
    child.on('error', (e) => { if (timer) clearTimeout(timer); reject(e.code === 'ENOENT' ? new Error(`${bin} not found. Install ffmpeg (https://ffmpeg.org) or set FFMPEG_PATH / FFPROBE_PATH.`) : e); });
    child.on('close', (code, signal) => {
      running.delete(child);
      if (timer) clearTimeout(timer);
      resolve({ code: signal ? -1 : code, stdout: Buffer.concat(out), stderr: err });
    });
    if (input) { child.stdin.on('error', () => {}); child.stdin.end(input); }
  });
}

// ffmpeg with sane defaults; throws with the last stderr lines when it fails.
async function ffmpeg(args, opts = {}) {
  const r = await run(FFMPEG, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args], opts);
  if (r.code !== 0) {
    const tail = r.stderr.trim().split('\n').slice(-6).join(' | ');
    throw new Error(`ffmpeg failed (${r.code}): ${tail || 'no message'}`);
  }
  return r;
}

// Basic facts about a media file. Never throws; missing values are 0/false.
async function probe(file) {
  const r = await run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  let j = {};
  try { j = JSON.parse(r.stdout.toString() || '{}'); } catch {}
  const v = (j.streams || []).find((s) => s.codec_type === 'video');
  const a = (j.streams || []).find((s) => s.codec_type === 'audio');
  const rate = (s) => { if (!s) return 0; const [n, d] = String(s).split('/').map(Number); return d ? n / d : n || 0; };
  return {
    duration: parseFloat(j.format?.duration) || parseFloat(v?.duration) || parseFloat(a?.duration) || 0,
    width: v?.width || 0,
    height: v?.height || 0,
    fps: rate(v?.avg_frame_rate) || rate(v?.r_frame_rate),
    frames: parseInt(v?.nb_frames, 10) || 0,
    colorSpace: v?.color_space && v.color_space !== 'unknown' ? v.color_space : '',
    colorRange: v?.color_range && v.color_range !== 'unknown' ? v.color_range : '',
    hasVideo: !!v,
    hasAudio: !!a,
  };
}

// Raw pixels of one frame (for small checks such as "is the background one plain colour?").
async function grabFrame(file, atSec, width, pixFmt = 'rgb24', extraFilter = '') {
  const vf = `${extraFilter ? extraFilter + ',' : ''}scale=${width}:-2:flags=area,format=${pixFmt}`;
  const r = await run(FFMPEG, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-ss', String(Math.max(0, atSec)), '-i', file,
    '-frames:v', '1', '-vf', vf, '-f', 'rawvideo', 'pipe:1']);
  return r.code === 0 ? r.stdout : Buffer.alloc(0);
}

module.exports = { run, ffmpeg, probe, grabFrame, killAll, FFMPEG, FFPROBE };
