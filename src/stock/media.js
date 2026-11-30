'use strict';
// ffmpeg / ffprobe work for the stock part:
//   probe()          size, length and fps of a clip
//   motionProfile()  per-frame movement, brightness and cut scores (low-res, fast)
//   pickWindow()     the liveliest part of the clip that has no hard cut (pure function)
//   cutClip()        cut that part to exactly the slot length, at the canvas size, no audio
//   isGoodOutput()   is a finished stk_<i>.mp4 the right size and length?
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

const lastLines = (s, n = 3) => String(s || '').trim().split('\n').slice(-n).join(' | ').slice(0, 400);

function run(cmd, args, { timeoutMs = 600000 } = {}) {
  const { current, stopErr } = require('./stop.js');
  const sig = current();                                // the job's Stop (stop.js): kills the child at once
  return new Promise((resolve, reject) => {
    if (sig && sig.aborted) return reject(stopErr());
    let child;
    try { child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); }
    catch (e) { return reject(e); }
    const out = [];
    let err = '';
    let killed = false, stopped = false;
    const timer = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, timeoutMs);
    const onStop = () => { stopped = true; child.kill('SIGKILL'); };
    if (sig) sig.addEventListener('abort', onStop, { once: true });
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', d => { err += d; if (err.length > 40000) err = err.slice(-20000); });
    child.on('error', e => {
      clearTimeout(timer);
      reject(e.code === 'ENOENT' ? new Error(`${path.basename(cmd)} is not installed or not on PATH`) : e);
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (sig) sig.removeEventListener('abort', onStop);
      if (stopped) return reject(stopErr());
      const name = path.basename(cmd);
      if (killed) return reject(new Error(`${name} took too long (over ${Math.round(timeoutMs / 1000)}s)`));
      if (code !== 0) return reject(new Error(`${name} failed (exit ${code}): ${lastLines(err)}`));
      resolve({ stdout: Buffer.concat(out).toString('utf8'), stderr: err });
    });
  });
}

const ratio = s => {
  const [a, b] = String(s || '').split('/').map(Number);
  return b ? a / b : a || 0;
};

// fps as ffmpeg likes it: 29.97 → 30000/1001
function fpsArg(fps) {
  for (const [f, r] of [[23.976, '24000/1001'], [29.97, '30000/1001'], [59.94, '60000/1001']]) {
    if (Math.abs(fps - f) < 0.01) return r;
  }
  return String(Math.round(fps * 1000) / 1000);
}

const frameCount = (dur, fps) => Math.max(1, Math.round(dur * fps));

// How a source picture of w x h fits the canvas: zoom needed (scale) and share of the picture kept (visible).
function fitInfo(w, h, canvas) {
  const scale = Math.max(canvas.width / w, canvas.height / h);
  const ca = canvas.width / canvas.height, sa = w / h;
  return { scale, visible: Math.min(ca / sa, sa / ca) };
}

async function probe(file) {
  const { stdout } = await run(FFPROBE, ['-v', 'error', '-show_entries',
    'format=duration:stream=codec_type,width,height,avg_frame_rate,r_frame_rate,nb_frames,duration:stream_side_data=rotation',
    '-of', 'json', file], { timeoutMs: 60000 });
  const j = JSON.parse(stdout || '{}');
  const streams = Array.isArray(j.streams) ? j.streams : [];
  const v = streams.find(s => s.codec_type === 'video');
  if (!v) return null;
  let width = Number(v.width) || 0, height = Number(v.height) || 0;
  const rot = (v.side_data_list || []).map(d => Number(d.rotation)).find(r => Number.isFinite(r)) || 0;
  if (Math.abs(rot) === 90 || Math.abs(rot) === 270) [width, height] = [height, width];
  const duration = parseFloat(j.format && j.format.duration) || parseFloat(v.duration) || 0;
  return {
    width, height, duration,
    fps: ratio(v.avg_frame_rate) || ratio(v.r_frame_rate) || 0,
    frames: Number(v.nb_frames) || 0,
    hasAudio: streams.some(s => s.codec_type === 'audio'),
  };
}

// One entry per sampled frame: { t, ydif (movement), yavg (brightness), scene (0..1, high = hard cut) }
async function motionProfile(file, { sampleFps = 15 } = {}) {
  const vf = `fps=${sampleFps},scale=160:-2:flags=fast_bilinear,select='gte(scene,0)',signalstats,metadata=mode=print:file=-`;
  const { stdout } = await run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', file,
    '-map', '0:v:0', '-an', '-sn', '-dn', '-vf', vf, '-f', 'null', '-'], { timeoutMs: 300000 });
  const frames = [];
  let cur = null;
  for (const line of stdout.split('\n')) {
    if (line.startsWith('frame:')) {
      const m = line.match(/pts_time:\s*([-\d.e+]+)/);
      cur = { t: m ? parseFloat(m[1]) : frames.length / sampleFps, ydif: 0, yavg: 128, scene: 0 };
      frames.push(cur);
      continue;
    }
    if (!cur) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const k = line.slice(0, eq).trim();
    const val = parseFloat(line.slice(eq + 1));
    if (!Number.isFinite(val)) continue;
    if (k === 'lavfi.scene_score') cur.scene = val;
    else if (k === 'lavfi.signalstats.YDIF') cur.ydif = val;
    else if (k === 'lavfi.signalstats.YAVG') cur.yavg = val;
  }
  const t0 = frames.length ? frames[0].t : 0;
  for (const f of frames) f.t = Math.max(0, f.t - t0);
  return frames;
}

const quantile = (a, q) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(s.length * q))];
};
const median = a => quantile(a, 0.5);

// Which sampled frames start a new shot (a hard cut). A strong scene score is always a cut. A weaker one counts
// when it jumps far above its neighbours (about 1 s each side). Found in a test: a cut between two similar,
// moving shots scored only 0.346 (neighbours 0.03-0.07) while its movement jumped to 54 (neighbours 13-20).
function markCuts(frames, { hard = 0.4, soft = 0.2, ratio = 5, ydifRatio = 2.5, ydifMin = 20, around = 15 } = {}) {
  const n = frames.length;
  const cut = new Array(n).fill(false);
  for (let k = 1; k < n; k++) {
    const f = frames[k];
    if (f.scene >= hard) { cut[k] = true; continue; }
    const sc = [], yd = [];
    for (let j = Math.max(1, k - around); j <= Math.min(n - 1, k + around); j++) {
      if (j !== k) { sc.push(frames[j].scene); yd.push(frames[j].ydif); }
    }
    if (f.scene >= soft && f.scene >= ratio * Math.max(median(sc), 0.01)) cut[k] = true;
    else if (f.ydif >= ydifMin && f.ydif >= ydifRatio * Math.max(median(yd), 1)) cut[k] = true;
  }
  return cut;
}

// Choose the source part [start, start + len) to use for a slot of `dur` seconds.
// - lively: the most movement that holds for at least 3/4 of the part (25th percentile), so one whip pan
//   or flash does not win, and a part that is half still loses to one that moves all the time
// - no hard cut inside (stock compilations), not black, away from the fade at both ends
// - if the clip is a bit too short, it is slowed down (stretch > 1), up to maxStretch
// Returns null when the clip cannot fill the slot even when slowed down.
function pickWindow(frames, { clipDur, dur, maxStretch = 1.5, edge = 0.4, step = 0.2 } = {}) {
  if (!(clipDur > 0) || !(dur > 0)) return null;
  const avail = Math.max(0, clipDur - 0.08);                  // the last frame ends a little before the end
  const edgeUsed = Math.min(edge, Math.max(0, (avail - dur) / 2));
  let len = dur, stretch = 1;
  if (avail - 2 * edgeUsed < dur) {
    stretch = dur / Math.max(0.01, avail - 2 * edgeUsed);
    if (stretch > maxStretch) return null;
    len = dur / stretch;
  }
  const isCut = markCuts(frames);
  const cutTimes = frames.filter((f, k) => isCut[k]).map(f => f.t);

  const first = edgeUsed;
  const lastStart = Math.max(first, avail - edgeUsed - len);
  let best = null;
  for (let s = first; s <= lastStart + 1e-6; s += step) {
    const win = frames.filter(f => f.t >= s && f.t < s + len);
    const inner = win.slice(1);                                  // the first frame's diff looks outside the window
    const motion = quantile(inner.map(f => f.ydif), 0.25);
    const mean = inner.length ? inner.reduce((a, f) => a + f.ydif, 0) / inner.length : 0;   // small tie-breaker
    const cuts = cutTimes.filter(t => t > s - 0.15 && t < s + len + 0.15).length;
    const darkAvg = win.length ? win.reduce((a, f) => a + f.yavg, 0) / win.length : 128;
    const blackFrames = win.filter(f => f.yavg < 20).length;
    // a fade or dip to black between two shots (seen in a test: brightness 114 → 23 → 114 within a second).
    // The darker the dip, the bigger the penalty; normal light changes (up to 15%) cost nothing.
    const ys = win.map(f => f.yavg);
    const medY = median(ys);
    const ratioY = ys.length && medY > 30 ? Math.min(...ys) / medY : 1;
    const dip = ratioY < 0.5;
    const score = motion + 0.1 * mean - cuts * 100 - blackFrames * 2 - (darkAvg < 24 ? 20 : 0) -
      60 * Math.max(0, 0.85 - ratioY);
    if (!best || score > best.score + 1e-9) best = { start: s, len, stretch, motion, cuts, dip, darkAvg, blackFrames, score };
  }
  if (!best) best = { start: 0, len, stretch, motion: 0, cuts: 0, dip: false, darkAvg: 128, blackFrames: 0, score: 0 };
  for (const k of ['start', 'len', 'stretch', 'motion', 'darkAvg', 'score']) best[k] = Math.round(best[k] * 1000) / 1000;
  return best;
}

// Cut [start, start + len) of src, slow it down by `stretch`, fill the canvas (center crop),
// and write exactly round(dur * fps) frames with no audio. `out` gets the mp4 (any file name).
async function cutClip(src, out, { start, len, stretch = 1, dur, canvas, crf = 20, preset = 'veryfast' }) {
  const { width: W, height: H, fps } = canvas;
  const n = frameCount(dur, fps);
  const rate = fpsArg(fps);
  const vf = [
    stretch > 1.001 ? `setpts=${stretch.toFixed(4)}*(PTS-STARTPTS)` : 'setpts=PTS-STARTPTS',
    `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos`,
    `crop=${W}:${H}`,
    'setsar=1',
    `fps=${rate}`,
    `tpad=stop_mode=clone:stop_duration=${Math.ceil(dur) + 2}`,   // never short: the last frame is held if needed
    'format=yuv420p',
  ].join(',');
  await run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-nostdin',
    '-ss', Math.max(0, start).toFixed(3), '-t', (len + 0.6).toFixed(3), '-i', src,
    '-map', '0:v:0', '-an', '-sn', '-dn', '-map_metadata', '-1',
    '-vf', vf, '-frames:v', String(n), '-r', rate,
    '-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', '-f', 'mp4', out], { timeoutMs: 600000 });
  return n;
}

// Clips made by cutClip (same size, fps and codec) joined end to end without re-encoding (a slot's sentence parts).
async function joinClips(files, out) {
  const list = `${out}.txt`;
  fs.writeFileSync(list, files.map(f => `file '${String(f).replace(/'/g, "'\\''")}'`).join('\n'));
  try {
    await run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'concat', '-safe', '0', '-i', list,
      '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', out], { timeoutMs: 300000 });
  } finally { fs.rmSync(list, { force: true }); }
}

// The AI check's picture of a clip (or of one part of it): 3 frames side by side (at 20%, 50% and 80% of
// [from, from + len]), each 640x360 (small corner logos must stay visible) → one JPG. One picture per clip keeps a batch of 8 clips cheap.
async function makeSheet(file, out, { from = 0, len } = {}) {
  const d = len > 0 ? len : (await probe(file)).duration;
  const at = [0.2, 0.5, 0.8].map(f => Math.max(0, from + d * f));
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-nostdin'];
  for (const t of at) args.push('-ss', t.toFixed(3), '-i', file);
  args.push('-filter_complex', at.map((_, n) => `[${n}:v]scale=640:360:force_original_aspect_ratio=increase,crop=640:360,setsar=1[f${n}]`).join(';') +
    `;${at.map((_, n) => `[f${n}]`).join('')}hstack=inputs=${at.length}`, '-frames:v', '1', '-q:v', '4', out);
  await run(FFMPEG, args, { timeoutMs: 60000 });
  return out;
}

// A small, low-fps copy for the optional Gemini check.
async function makePreview(src, out) {
  await run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-nostdin', '-i', src, '-an',
    '-vf', 'scale=640:-2,fps=4', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-pix_fmt', 'yuv420p',
    '-f', 'mp4', out], { timeoutMs: 120000 });
}

// tolerance: frames more or less that are still fine (the resume check allows 1, the render pads or trims a frame)
async function isGoodOutput(file, canvas, frames, tolerance = 0) {
  try {
    const p = await probe(file);
    if (!p || p.hasAudio) return false;
    if (p.width !== canvas.width || p.height !== canvas.height) return false;
    if (p.frames) return Math.abs(p.frames - frames) <= tolerance;
    return Math.abs(p.duration * canvas.fps - frames) <= Math.max(1, tolerance);
  } catch { return false; }
}

module.exports = {
  run, probe, motionProfile, markCuts, pickWindow, cutClip, joinClips, makeSheet, makePreview, isGoodOutput, frameCount, fpsArg, fitInfo,
  FFMPEG, FFPROBE,
};
