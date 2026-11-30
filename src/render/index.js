// ============================================================
//  render(jobDir, options) → <job>/final/final.mp4
//
//  Reads a job folder (docs/CONTRACT.md): input.json, plan/timeline.json, avatar/avatar_<i>.mp4,
//  images/img_<i>.png (or img_<i>_<sub>.png), stock/stk_<i>.mp4, voice/voiceover.mp3,
//  voice/words.json. Writes final/final.mp4 and progress lines to log.txt.
//
//    1. avatar clips: plain/green background? (then it is removed) and where the person is
//    2. timeline → frame-exact pieces; each piece = picture (+ avatar in the layout), made with
//       ffmpeg, several at once, cached (a stopped render resumes)
//    3. caption pictures (Pillow) in parallel
//    4. final pass: pieces joined + captions laid over + ONE voiceover.mp3 under the whole video
//
//  Options: { from, to (seconds, render only that part), out (file, relative to the job),
//             set ({ 'layout.avatar': 'corner', ... } overrides input.json), force (rebuild all),
//             python (path), concurrency, quiet, onProgress({ step, done, total, pct, message }),
//             signal (an AbortSignal: abort() stops the render; finished clips stay for a resume) }
// ============================================================
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { ffmpeg, probe, killAll } = require('./lib/ff');
const { loadJob } = require('./lib/job');
const { makeLogger } = require('./lib/log');
const { analyzeAvatar } = require('./lib/avatar');
const { geometry, layoutFor } = require('./lib/layout');
const { buildPlan } = require('./lib/plan');
const { makePiece, to709, ENC_709 } = require('./lib/pieces');
const { buildCaptions } = require('./lib/captions');

const VERSION = 'render-v1';
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const hashOf = (o) => crypto.createHash('sha1').update(JSON.stringify(o)).digest('hex').slice(0, 12);
const pad = (n) => String(n).padStart(2, '0');
const nowTag = () => { const d = new Date(); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`; };

// input.json.avatar.resolution: the size the avatar was asked to be made in, before it was made
// ("1920x1080", or a shape such as "9:16"). The clips are checked against it; a mismatch is a warning.
async function checkAskedResolution(avatarInput, files, av, log, warn) {
  const asked = String(avatarInput?.resolution || (avatarInput?.width && avatarInput?.height ? `${avatarInput.width}x${avatarInput.height}` : '')).trim();
  if (!asked) return;
  const size = asked.match(/^(\d+)\s*[x×]\s*(\d+)$/i);
  const shape = asked.match(/^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/);
  if (!size && !shape) { warn(`avatar.resolution "${asked}" not understood (use "1920x1080" or "9:16")`); return; }
  const infos = await Promise.all(files.map(probe));
  const off = [];
  infos.forEach((x, k) => {
    if (size && (x.width !== +size[1] || x.height !== +size[2])) off.push(`${path.basename(files[k])} ${x.width}x${x.height}`);
  });
  if (shape) {
    // compare the shape of the picture itself (inside any bars)
    const want = +shape[1] / +shape[2], got = av.srcW / av.srcH;
    if (Math.abs(got / want - 1) > 0.03) off.push(`picture ${av.srcW}x${av.srcH} (${got.toFixed(2)}:1, asked ${asked})`);
  }
  if (off.length) warn(`avatar was asked as ${asked}, but got: ${off.slice(0, 5).join(', ')}${off.length > 5 ? ` and ${off.length - 5} more` : ''} (fitted anyway)`);
  else log.info(`avatar clips match the asked resolution ${asked}`);
}

// a picture for a piece whose own clip could not be made
function fallbackVis(plan, p) {
  let best = null, bd = Infinity;
  for (const r of plan.runs) { const d = Math.abs((r.a + r.b) / 2 - (p.a + p.b) / 2); if (d < bd) { bd = d; best = r; } }
  return best ? { type: 'image', run: { file: best.file, a: p.a, b: p.b, motion: 'in' } } : { type: 'color' };
}

// The caption list for frames [a, b) of the video: the entries from the one shown at frame a on, behind
// one blank picture as long as everything before it (summed in whole microseconds, as ffmpeg does), so each
// caption starts at exactly the time it has in the full list.
function captionList(cap, fps) {
  const lines = fs.readFileSync(cap.ffconcat, 'utf8').split('\n');
  const entries = [];
  let us = 0;
  lines.forEach((l, i) => {
    const d = lines[i + 1]?.match(/^duration ([\d.]+)$/);
    if (/^file /.test(l) && d) { const dur = Math.round(+d[1] * 1e6); entries.push({ line: l, durLine: lines[i + 1], start: us, end: us + dur }); us += dur; }
  });
  return (a, b, file) => {
    if (!entries.length) { fs.copyFileSync(cap.ffconcat, file); return; }
    const t0 = Math.round((a / fps) * 1e6), t1 = Math.round((b / fps) * 1e6);
    let i = entries.findIndex((e) => e.end > t0);
    if (i < 0) i = entries.length - 1;
    const out = ['ffconcat version 1.0'];
    if (entries[i].start > 0) out.push("file 'blank.png'", `duration ${(entries[i].start / 1e6).toFixed(6)}`);
    let last = null;
    for (; i < entries.length && (last === null || entries[i].start < t1); i++) { out.push(entries[i].line, entries[i].durLine); last = entries[i].line; }
    out.push(last);
    fs.writeFileSync(file, out.join('\n') + '\n');
  };
}

// Steps 1-3, shared by render() and the prebuilder (so both get the same clip cache keys):
// avatar analysis, geometry per layout, the plan, and the caption pictures (a promise).
async function prepare(job, { T, work, dirs, F0, F1, python, log, warn, avatarsPending = false }) {
  const s = job.s;
  const { width: W, height: H, fps } = s.canvas;
  const avFiles = job.timeline.filter((t) => t.kind === 'avatar').map((t) => job.assets.avatar(t.i)).filter(Boolean);
  const av = avFiles.length && !avatarsPending ? await analyzeAvatar(avFiles, s.layout, path.join(work, 'avatar.json'), s.render.key || {}) : null;
  // one geometry per layout in use (mixed uses full and side)
  const geo = {};
  const gFor = (name) => (geo[name] ||= geometry({ ...s, layout: layoutFor(s.layout, name) }, av));
  const plan = buildPlan(job, T, av);
  const keepouts = plan.pieces.filter((p) => p.avatar && gFor(p.layout).keepout).map((p) => ({ t0: p.a / fps, t1: p.b / fps, ...gFor(p.layout).keepout }));
  const capWork = buildCaptions({ job, W, H, fps, T, F0, F1, keepouts, dir: dirs.captions, python, log: { ...log, warn } })
    .catch((e) => ({ error: e }));
  return { av, avFiles, gFor, plan, capWork };
}
const directOf = (s, cap, fps) => ({ crf: s.render.crf, preset: s.render.preset, cap: cap ? { key: cap.key, y: cap.y, dir: path.dirname(cap.ffconcat), list: captionList(cap, fps) } : null });
const workDirs = (job) => {
  const work = path.join(job.dir, 'final', '_render');
  return { work, pieces: path.join(work, 'pieces'), stills: path.join(work, 'stills'), deco: path.join(work, 'deco'), captions: path.join(work, 'captions') };
};

async function render(jobDir, opts = {}) {
  const started = Date.now();
  const job = loadJob(jobDir, opts.set || {});
  const log = makeLogger(job.dir, { quiet: !!opts.quiet, onProgress: opts.onProgress });
  const s = job.s;
  const { width: W, height: H, fps } = s.canvas;
  if (opts.concurrency) s.render.concurrency = clamp(Math.round(+opts.concurrency) || 1, 1, 12);
  const warnings = [];
  const warn = (t) => { warnings.push(t); log.warn(t); };
  const stopped = () => opts.signal?.aborted;
  const onAbort = () => killAll();
  opts.signal?.addEventListener?.('abort', onAbort);

  try {
    if (!job.voice) throw new Error(`no voice/voiceover.mp3 in ${job.dir} (the voice part makes it)`);
    const T = (await probe(job.voice)).duration;
    if (!(T > 0)) throw new Error('voice/voiceover.mp3 has no length (broken file?)');
    const N = Math.max(1, Math.round(T * fps));
    const F0 = clamp(Math.round((+opts.from || 0) * fps), 0, N - 1);
    const F1 = opts.to ? clamp(Math.round(+opts.to * fps), F0 + 1, N) : N;
    const isPart = F0 > 0 || F1 < N;
    const outRel = opts.out || (isPart ? 'final/preview.mp4' : 'final/final.mp4');
    const outFile = path.isAbsolute(outRel) ? outRel : path.join(job.dir, outRel);

    const dirs = workDirs(job), work = dirs.work;
    if (opts.force) fs.rmSync(work, { recursive: true, force: true });
    for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
    fs.mkdirSync(path.dirname(outFile), { recursive: true });

    log.progress('start', 0, 1, 0, `start ${path.basename(job.dir)}: ${W}x${H} ${fps}fps, voice ${T.toFixed(2)}s, layout ${s.layout.avatar}, ` +
      `captions ${s.captions.on ? s.captions.style : 'off'}${isPart ? `, only ${(F0 / fps).toFixed(2)}s to ${(F1 / fps).toFixed(2)}s` : ''}`);

    // ---- 1-3. avatar clips, plan, captions (started; they are drawn while the clips are made) ----
    const { av, avFiles, gFor, plan, capWork } = await prepare(job, { T, work, dirs, F0, F1, python: opts.python, log, warn });
    if (av) log.info(`avatar clips ${av.fullW || av.srcW}x${av.fullH || av.srcH}: ${av.reason}`);
    if (av) await checkAskedResolution(job.input.avatar, avFiles, av, log, warn);
    plan.warnings.forEach(warn);
    const pieces = plan.pieces.filter((p) => p.b > F0 && p.a < F1);

    // ---- 2b. clips ----
    // A whole video is made "direct": each clip at the final quality with its captions on, then the clips are
    // only joined (one encode instead of two; measured ~30% faster). A part (preview) keeps the old way.
    const direct = !isPart && ![false, 'false', 0, '0'].includes(s.render.direct);
    let cap = null;
    if (direct) {
      cap = await capWork;
      if (cap?.error) { warn(`captions skipped: ${cap.error.message}`); cap = null; }
      if (cap) log.progress('captions', 1, 1, 2, `captions ready: ${cap.states} pictures (${s.captions.style} style)`);
    }
    const directCtx = direct ? directOf(s, cap, fps) : null;
    const ctx = (p) => ({ W, H, fps, s, g: gFor(p.layout), av, dirs, direct: directCtx });
    const files = new Array(pieces.length);
    let next = 0, done = 0, made = 0;
    // seconds really shown per kind (inside the rendered part), for the caller to compare with the plan
    const shown = { avatar: 0, avatarLost: 0, avatarStill: 0, images: 0, stock: 0, borrowed: 0, empty: 0 };
    const count = (p, failed) => {
      const sec = (Math.min(p.b, F1) - Math.max(p.a, F0)) / fps;
      const k = p.kind === 'avatar' && (failed || !p.avatar) ? 'avatarLost' : p.avatar ? 'avatar'
        : p.vis?.run?.still ? 'avatarStill' : p.borrowed ? (p.vis?.type === 'color' ? 'empty' : 'borrowed')
        : p.vis?.type === 'image' ? 'images' : p.vis?.type === 'stock' ? 'stock' : 'empty';
      shown[k] += sec;
    };
    const worker = async () => {
      while (next < pieces.length && !stopped()) {
        const k = next++;
        const p = pieces[k];
        try {
          const r = await makePiece(p, ctx(p));
          files[k] = r.file;
          if (!r.cached) made++;
          count(p, false);
        } catch (e) {
          if (stopped()) return;
          warn(`clip ${p.n} (slot ${p.slot}, ${p.kind}) failed, a still picture is used instead: ${String(e.message).slice(0, 300)}`);
          files[k] = (await makePiece({ ...p, avatar: null, vis: fallbackVis(plan, p) }, ctx(p))).file;
          made++;
          count(p, true);
        }
        done++;
        const what = p.avatar ? `avatar${p.vis ? ' over ' + p.vis.type : ''}` : p.vis?.type || p.kind;
        log.progress('clips', done, pieces.length, (done / pieces.length) * 80, `clip ${done}/${pieces.length}: slot ${p.slot}, ${what}, ${((p.b - p.a) / fps).toFixed(2)}s`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(s.render.concurrency, pieces.length) }, worker));
    if (stopped()) throw new Error('cancelled (finished clips are kept; run again to continue)');

    if (!direct) {
      cap = await capWork;
      if (cap?.error) { warn(`captions skipped: ${cap.error.message}`); cap = null; }
      if (cap) log.progress('captions', 1, 1, 82, `captions ready: ${cap.states} pictures (${s.captions.style} style)`);
    }

    // ---- 4. final pass ----
    const finalKey = hashOf([VERSION, files.map((f) => path.basename(f)), cap?.key || null, fs.statSync(job.voice).size,
      fs.statSync(job.voice).mtimeMs, F0, F1, s.render.crf, s.render.preset, cap ? cap.y : null, direct]);
    const stateFile = path.join(work, 'state.json');
    let state = {};
    try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch {}
    state.outputs = state.outputs || {};
    if (fs.existsSync(outFile) && state.outputs[outRel] === finalKey) {
      log.progress('done', 1, 1, 100, `already up to date: ${path.relative(job.dir, outFile)}`);
    } else {
      const list = path.join(work, `list-${finalKey}.txt`);
      fs.writeFileSync(list, files.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n');
      const tmp = path.join(path.dirname(outFile), `.${path.basename(outFile, '.mp4')}.part.mp4`);
      const total = (F1 - F0) / fps;
      if (direct) {
        // the clips already have their final picture and captions: join them (stream copy) and add the voiceover
        log.progress('final', 0, 100, 85, `final pass: joining ${files.length} clips + voiceover (${total.toFixed(1)}s, no re-encode)`);
        await ffmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-i', job.voice,
          '-filter_complex', `[1:a]atrim=start=0:end=${total.toFixed(6)},asetpts=PTS-STARTPTS[a]`,
          '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', tmp]);
        log.progress('final', 100, 100, 100, 'final pass 100%');
      } else {
      const a0 = pieces[0].a;
      // -reinit_filter 0 and fresh frame numbers: the joined clips form one even 30 fps stream
      const args = ['-reinit_filter', '0', '-f', 'concat', '-safe', '0', '-i', list];
      let graph = `[0:v]setpts=N/(${fps}*TB),trim=start_frame=${F0 - a0}:end_frame=${F1 - a0},setpts=PTS-STARTPTS`;
      if (cap) {
        args.push('-f', 'concat', '-safe', '0', '-i', cap.ffconcat);
        graph += `[v0];[1:v]format=rgba,${to709('yuva420p')}[cap];[v0][cap]overlay=0:${cap.y}:eof_action=pass,${to709('yuv420p')}[v]`;
      } else {
        graph += `,${to709('yuv420p')}[v]`;
      }
      args.push('-i', job.voice);
      graph += `;[${cap ? 2 : 1}:a]atrim=start=${(F0 / fps).toFixed(6)}:end=${(F1 / fps).toFixed(6)},asetpts=PTS-STARTPTS[a]`;
      let lastPct = -10;
      log.progress('final', 0, 1, 85, `final pass: joining ${files.length} clips${cap ? ' + captions' : ''} + voiceover (${total.toFixed(1)}s)`);
      await ffmpeg([...args, '-filter_complex', graph, '-map', '[v]', '-map', '[a]',
        '-c:v', 'libx264', '-preset', s.render.preset, '-crf', String(s.render.crf), '-pix_fmt', 'yuv420p', '-r', String(fps), ...ENC_709,
        '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', tmp], {
        onLine: (l) => {
          const m = l.match(/^out_time_us=(\d+)/);
          if (!m) return;
          const pct = Math.min(100, (+m[1] / 1e6 / total) * 100);
          if (pct - lastPct >= 10) { lastPct = pct; log.progress('final', Math.round(pct), 100, 85 + pct * 0.15, `final pass ${Math.round(pct)}%`); }
        },
      });
      }
      // keep the earlier version instead of overwriting it
      if (fs.existsSync(outFile)) {
        const oldDir = path.join(path.dirname(outFile), 'old');
        fs.mkdirSync(oldDir, { recursive: true });
        const keep = path.join(oldDir, `${path.basename(outFile, '.mp4')}-${nowTag()}.mp4`);
        fs.renameSync(outFile, keep);
        log.info(`earlier version kept: ${path.relative(job.dir, keep)}`);
      }
      fs.renameSync(tmp, outFile);
      fs.rmSync(list, { force: true });
      state.outputs[outRel] = finalKey;
      fs.writeFileSync(stateFile, JSON.stringify(state, null, 1));
    }

    // a full render drops cached clips that it no longer uses
    if (!isPart) {
      const keep = new Set(files.map((f) => path.basename(f)));
      for (const f of fs.readdirSync(dirs.pieces)) if (!keep.has(f)) fs.rmSync(path.join(dirs.pieces, f), { force: true });
    }

    const info = await probe(outFile);
    const took = (Date.now() - started) / 1000;
    log.progress('done', 1, 1, 100, `done: ${path.relative(job.dir, outFile)} ${info.duration.toFixed(2)}s, ${info.width}x${info.height}, ` +
      `${(fs.statSync(outFile).size / 1048576).toFixed(1)} MB, ${made} new clips, ${pieces.length - made} reused, ${took.toFixed(0)}s`);
    return {
      ok: true, file: outFile, seconds: info.duration, width: info.width, height: info.height, fps,
      clips: pieces.length, newClips: made, captions: !!cap, layout: s.layout.avatar,
      avatarBackground: av ? (av.keyed ? `removed ${av.keyColor}` : 'kept') : 'no avatar clips', warnings, tookSec: Math.round(took),
      shown: Object.fromEntries(Object.entries(shown).map(([k, v]) => [k, Math.round(v * 10) / 10])),
    };
  } catch (e) {
    log.warn(`render stopped: ${e.message}`);
    throw e;
  } finally {
    opts.signal?.removeEventListener?.('abort', onAbort);
  }
}

// ============================================================
//  startPrebuilder(jobDir, { log, signal, maxParallel }) → { stop(): Promise<void> }
//  While the other steps still run, makes the direct clips (captions on) of the parts whose inputs are final,
//  with the same cache keys as render(), so the final render finds them ready and only joins. It reads
//  status.json every ~3 s:
//    - voice + plan done: the caption pictures are drawn
//    - images done: the clips of slots with their own picture (stock slots count as "clip coming")
//    - stock done too (or warning): every clip without the avatar (stock, borrowed pictures)
//    - avatar done as well: the avatar clips too
//  Until the avatar step is done, avatar slots count as "clip coming" and the clips are assumed to keep their
//  background (the usual HeyGen case). Whatever turns out different later (a stock clip that never came, a
//  removed background), the final render simply makes those clips again: a clip is only used when its whole
//  cache key matches, so the video is exactly the same with or without the prebuilder. Low priority, at most maxParallel ffmpeg at a time
//  (default half the cores); stop() waits for the clips in progress (a few seconds). Errors: one log line.
// ============================================================
function startPrebuilder(jobDir, { log = null, signal = null, maxParallel = Math.max(1, Math.floor(os.availableParallelism() / 2)), everyMs = 3000 } = {}) {
  let stopped = false, busy = null;
  const say = (t) => { try { if (typeof log === 'function') log(t); else log?.info?.(t); } catch {} };
  const ok = (st) => !!st && ['done', 'warning'].includes(st.state);
  let finished = false;
  const tick = async () => {
    let status;
    try { status = JSON.parse(fs.readFileSync(path.join(jobDir, 'status.json'), 'utf8')); } catch { return; }
    const S = status.steps || {};
    if (!ok(S.voice) || !ok(S.plan)) return;
    if (S.render && ['running', 'done', 'warning'].includes(S.render.state)) return;   // the render itself has started
    const job = loadJob(jobDir);
    if (!job.voice || [false, 'false', 0, '0'].includes(job.s.render.direct)) return;
    const hasAvatar = job.timeline.some((t) => t.kind === 'avatar');
    const avatarsDone = !hasAvatar || ok(S.avatar);
    const imagesDone = ok(S.images), stockDone = ok(S.stock);
    const coming = (kind, sub, name, ext) => {
      const real = job.assets[kind];
      job.assets = { ...job.assets, [kind]: (i) => real(i) || (job.timeline.some((t) => t.i === i && t.kind === kind) ? path.join(job.dir, sub, `${name}_${i}.${ext}`) : null) };
    };
    if (!avatarsDone) coming('avatar', 'avatar', 'avatar', 'mp4');
    if (!stockDone) coming('stock', 'stock', 'stk', 'mp4');
    const s = job.s, { width: W, height: H, fps } = s.canvas;
    const T = (await probe(job.voice)).duration;
    const N = Math.max(1, Math.round(T * fps));
    const dirs = workDirs(job);
    for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
    const quiet = { info() {}, warn() {}, progress() {} };
    const { av, gFor, plan, capWork } = await prepare(job, { T, work: dirs.work, dirs, F0: 0, F1: N, log: quiet, warn() {}, avatarsPending: !avatarsDone });
    const cap0 = await capWork;
    if (!imagesDone) return;
    const cap = cap0?.error ? null : cap0;
    const direct = directOf(s, cap, fps);
    // a clip already made is found by its cache key (cheap), so every round simply goes over all of them
    const todo = plan.pieces.filter((p) => (avatarsDone || (!p.avatar && !p.vis?.run?.still))
      && (stockDone || (p.vis?.type === 'image' && !p.borrowed && !p.vis.run.still && !p.avatar)));
    let next = 0, n = 0;
    const worker = async () => {
      while (!stopped && next < todo.length) {
        const p = todo[next++];
        const r = await makePiece(p, { W, H, fps, s, g: gFor(p.layout), av, dirs, direct, priority: 10 });
        if (!r.cached) n++;
      }
    };
    await Promise.all(Array.from({ length: Math.min(maxParallel, todo.length) }, worker));
    if (n) say(`prebuild: ${n} clips made, ${todo.length} of ${plan.pieces.length} ready${avatarsDone ? '' : ' (the avatar clips wait for the avatar step)'}`);
    if (avatarsDone && stockDone && !stopped) finished = true;
  };
  const loop = async () => {
    while (!stopped && !finished) {
      busy = tick().catch((e) => say(`prebuild: skipped a round (${String(e.message).split('\n')[0].slice(0, 200)})`));
      await busy;
      for (let t = 0; t < everyMs && !stopped; t += 250) await new Promise((r) => setTimeout(r, 250));
    }
  };
  const running = loop();
  const stop = async () => { stopped = true; await running; };
  signal?.addEventListener?.('abort', () => { stopped = true; });
  return { stop };
}

module.exports = render;
module.exports.render = render;
module.exports.startPrebuilder = startPrebuilder;
