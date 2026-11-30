// ============================================================
//  Make one piece (a short silent clip, exactly b - a frames) with one ffmpeg call:
//    picture (image with gentle zoom/pan, stock clip, or plain colour)
//    + avatar in the chosen layout (its own audio is never used).
//  Pieces are cached by a hash of everything that shapes them, so a stopped render resumes
//  where it stopped and a re-render only remakes what changed.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ffmpeg, probe } = require('./ff');
const deco = require('./deco');

const VERSION = 'piece-v2';
const MID_CRF = '16';   // pieces are re-encoded once more in the final pass, so keep them clean

// One colour standard for every piece (HD video = BT.709, TV range). Pictures (RGB) are converted
// with the BT.709 matrix, and video without colour tags is taken as BT.709. Equal tags on every
// piece also matter for joining: ffmpeg restarts its filters when the tags change between files.
const TAG709 = 'setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv';
const to709 = (fmt) => `scale=out_color_matrix=bt709:out_range=tv,format=${fmt},${TAG709}`;
const srcTag = (info) => (info.colorSpace ? '' : `,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709${info.colorRange ? '' : ':range=tv'}`);
const ENC_709 = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];

const hashOf = (o) => crypto.createHash('sha1').update(JSON.stringify(o)).digest('hex').slice(0, 12);
const stamp = (f) => { try { const st = fs.statSync(f); return `${f}|${st.size}|${Math.round(st.mtimeMs)}`; } catch { return String(f); } };
const num = (v, d = 3) => Number(v.toFixed(d));

const probeCache = new Map();
const probeOnce = (f) => { if (!probeCache.has(f)) probeCache.set(f, probe(f)); return probeCache.get(f); };

// several clips can share one picture: make each shared file only once
const inflight = new Map();
const once = (key, fn) => {
  if (!inflight.has(key)) inflight.set(key, fn().finally(() => inflight.delete(key)));
  return inflight.get(key);
};
const tmpName = (file) => file.replace(/(\.\w+)$/, `.${process.pid}-${Math.random().toString(36).slice(2, 8)}.tmp$1`);

// image → a still exactly the canvas size (cover crop; a very different shape gets a blurred fill)
function prepareStill(file, W, H, dir, at = 0) {
  const out = path.join(dir, `still_${hashOf([stamp(file), W, H, 'still-v1', at])}.png`);
  if (fs.existsSync(out)) return Promise.resolve(out);
  return once(out, async () => {
    const info = await probeOnce(file);
    const ar = info.width && info.height ? info.width / info.height : W / H;
    const fill = Math.abs(ar / (W / H) - 1) > 0.25;
    const graph = fill
      ? `[0:v]split[a][b];[a]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=40:2,eq=brightness=-0.08:saturation=0.85[bg];` +
        `[b]scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,format=rgb24[o]`
      : `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H},setsar=1,format=rgb24[o]`;
    const tmp = tmpName(out);
    await ffmpeg([...(at > 0 ? ['-ss', (at * (info.duration || 0)).toFixed(3)] : []), '-i', file, '-filter_complex', graph, '-map', '[o]', '-frames:v', '1', tmp]);
    fs.renameSync(tmp, out);
    return out;
  });
}

// Gentle Ken Burns with the perspective filter: the crop window moves in sub-pixel steps
// (zoompan rounds to whole pixels and shakes; measured: perspective is smooth and as fast).
function motionFilter(run, piece, W, H, fps, strength) {
  if (!(strength > 0)) return 'null';
  const len = Math.max(1, run.b - run.a);
  const sec = len / fps;
  const P = `((on+${piece.a - run.a})/${Math.max(1, len - 1)})`;
  let Z, X0, Y0;
  if (run.motion === 'in' || run.motion === 'out') {
    const dz = num(Math.min(0.1, 0.025 * sec) * strength, 5);
    Z = run.motion === 'in' ? `(1.004+${dz}*${P})` : `(1.004+${dz}*(1-${P}))`;
    X0 = `(${W / 2}-${W / 2}/${Z})`;
    Y0 = `(${H / 2}-${H / 2}/${Z})`;
  } else {
    const z = 1 + 0.09 * Math.min(1.5, strength);
    const free = W - W / z;
    const travel = Math.min(free, 34 * (W / 1920) * strength * sec);
    const from = run.motion === 'right' ? (free - travel) / 2 : (free + travel) / 2;
    Z = String(num(z, 5));
    X0 = `(${num(from)}${run.motion === 'right' ? '+' : '-'}${num(travel)}*${P})`;
    Y0 = String(num((H - H / z) / 2));
  }
  const X1 = `${X0}+(${W}/${Z})`, Y1 = `${Y0}+(${H}/${Z})`;
  return `perspective=x0='${X0}':y0='${Y0}':x1='${X1}':y1='${Y0}':x2='${X0}':y2='${Y1}':x3='${X1}':y3='${Y1}':interpolation=cubic:eval=frame`;
}

// Build the inputs + filter graph of one piece. Returns { inputs, graph, key, n }.
// The cache key is a hash of the whole graph and the input files, so any change remakes the clip.
async function pieceJob(piece, ctx) {
  const { W, H, fps, s, g, av, dirs } = ctx;
  const L = s.layout;
  const n = piece.b - piece.a;
  const inputs = [];
  const graph = [];
  const addInput = (...args) => { inputs.push(...args); return inputs.filter((x) => x === '-i').length - 1; };
  const loopStill = (idx, label, fmt) => `[${idx}:v]loop=loop=-1:size=1:start=0,setpts=N/(${fps}*TB),format=${fmt}[${label}]`;

  // ---- the picture ----
  let vis = null;
  const v = piece.vis;
  if (v?.type === 'image') {
    const still = await prepareStill(v.run.file, W, H, dirs.stills, v.run.at || 0);
    const i = addInput('-framerate', String(fps), '-i', still);
    graph.push(`[${i}:v]loop=loop=-1:size=1:start=0,setpts=N/(${fps}*TB),${motionFilter(v.run, piece, W, H, fps, s.render.motion)},setsar=1,${to709('yuv420p')}[vis]`);
    vis = '[vis]';
  } else if (v?.type === 'stock') {
    const info = await probeOnce(v.file);
    const need = n / fps;
    const slow = info.duration > 0 && info.duration < need ? Math.min(1.35, need / info.duration) : 1;
    const ar = info.width && info.height ? info.width / info.height : W / H;
    const i = addInput('-i', v.file);
    const pre = `[${i}:v]setpts=(PTS-STARTPTS)*${num(slow, 4)}${srcTag(info)},fps=${fps}`;
    if (Math.abs(ar / (W / H) - 1) > 0.25) {
      graph.push(`${pre},split[s1][s2];[s1]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=40:2,eq=brightness=-0.08[sb];` +
        `[s2]scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos[sf];[sb][sf]overlay=(W-w)/2:(H-h)/2,setsar=1,tpad=stop=-1:stop_mode=clone,${to709('yuv420p')}[vis]`);
    } else {
      graph.push(`${pre},scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H},setsar=1,tpad=stop=-1:stop_mode=clone,${to709('yuv420p')}[vis]`);
    }
    vis = '[vis]';
  } else if (v?.type === 'color' || !piece.avatar) {
    const i = addInput('-f', 'lavfi', '-i', `color=c=0x16161A:s=${W}x${H}:r=${fps}`);
    graph.push(`[${i}:v]setsar=1,${to709('yuv420p')}[vis]`);
    vis = '[vis]';
  }

  // ---- the avatar ----
  let out = vis;
  if (piece.avatar) {
    const a = piece.avatar;
    const info = await probeOnce(a.file);
    const i = addInput('-i', a.file);
    const lead = a.lead > 0 ? `,tpad=start=${a.lead}:start_mode=clone` : a.lead < 0 ? `,trim=start_frame=${-a.lead},setpts=PTS-STARTPTS` : '';
    // every clip is brought to the first clip's frame size, then any plain bars are cut off
    const full = av ? [av.fullW || av.srcW, av.fullH || av.srcH] : null;
    const resize = full && info.width && (info.width !== full[0] || info.height !== full[1]) ? `,scale=${full[0]}:${full[1]}` : '';
    const cut = av?.cut ? `,${av.cut}` : '';
    const pre = `[${i}:v]setpts=PTS-STARTPTS${srcTag(info)}${resize}${cut},fps=${fps}${lead},tpad=stop=-1:stop_mode=clone,setsar=1`;
    const keyF = g.keyed ? `,${av.filter}` : '';
    const F = Math.round(L.fade * fps);
    const fade = F > 0 && n > 2 * F ? `,fade=t=in:s=0:n=${F}:alpha=1,fade=t=out:s=${n - F}:n=${F}:alpha=1` : '';
    const c = g.crop;

    if (g.layout === 'full' && !g.keyed && g.fillPad) {
      // plain background kept: the whole clip at full height, sides filled with its own background colour
      graph.push(`${pre},scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=0x${deco.hex(g.fillPad)}[out]`);
      out = '[out]';
    } else if (g.layout === 'full' && !g.keyed) {
      graph.push(g.contain
        ? `${pre},split[a1][a2];[a1]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=40:2,eq=brightness=-0.1[ab];` +
          `[a2]scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos[af];[ab][af]overlay=(W-w)/2:(H-h)/2[out]`
        : `${pre},scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H}:(iw-${W})/2:${g.fillTop ? `(ih-${H})*${(g.fillFrac || 0).toFixed(4)}` : `(ih-${H})/2`}[out]`);
      out = '[out]';
    } else if (g.layout === 'full') {
      // cut-out person at full height (never cropped) standing on the bottom edge, over the picture
      graph.push(`${pre}${keyF},scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos[ak];${vis}[ak]overlay=(W-w)/2:H-h[out]`);
      out = '[out]';
    } else if (g.layout === 'corner' && g.out) {
      // cut-out person standing on the bottom edge
      const o = g.out;
      graph.push(`${pre}${keyF},crop=${c.w}:${c.h}:${c.x}:${c.y},scale=${o.w}:${o.h}:flags=lanczos${fade}[ak];${vis}[ak]overlay=${o.x}:${o.y}[out]`);
      out = '[out]';
    } else if (g.layout === 'corner' || g.layout === 'circle') {
      // rounded box or circle: masked avatar + soft shadow + frame line
      const bx = g.box, r = Math.round(g.radius), t = g.border;
      const maskF = await deco.mask(dirs.deco, bx.w, bx.h, r);
      const shadowF = await deco.shadow(dirs.deco, bx.w, bx.h, r, g.shadowPad, g.shadowBlur, 0.55);
      const mi = addInput('-framerate', String(fps), '-i', maskF);
      const si = addInput('-framerate', String(fps), '-i', shadowF);
      graph.push(loopStill(mi, 'm', 'gray'));
      graph.push(`${loopStill(si, 'sh0', 'rgba')};[sh0]null${fade}[sh]`);
      if (g.fill) {
        graph.push(`${pre}${keyF},crop=${c.w}:${c.h}:${c.x}:${c.y},scale=${bx.w}:${bx.h}:flags=lanczos[pk];` +
          `color=c=0x${deco.hex(g.fill)}:s=${bx.w}x${bx.h}:r=${fps},format=yuva444p[fl];[fl][pk]overlay=0:0:format=yuv444,format=yuva444p[ac]`);
      } else {
        graph.push(`${pre},crop=${c.w}:${c.h}:${c.x}:${c.y},scale=${bx.w}:${bx.h}:flags=lanczos,format=yuva444p[ac]`);
      }
      graph.push(`[ac][m]alphamerge${fade}[ab]`);
      graph.push(`${vis}[sh]overlay=${bx.x - g.shadowPad}:${bx.y - g.shadowPad + g.shadowY}[v1];[v1][ab]overlay=${bx.x}:${bx.y}[v2]`);
      if (t > 0) {
        const ringF = await deco.ring(dirs.deco, bx.w, bx.h, r, t, L.border);
        const ri = addInput('-framerate', String(fps), '-i', ringF);
        graph.push(`${loopStill(ri, 'rg0', 'rgba')};[rg0]null${fade}[rg];[v2][rg]overlay=${bx.x - t}:${bx.y - t}[out]`);
      } else {
        graph.push('[v2]null[out]');
      }
      out = '[out]';
    } else if (g.layout === 'side') {
      const p = g.panel, vr = g.vis;
      const cropVis = (w, h) => `crop=${w}:${h}:${(W - w) / 2}:${(H - h) / 2}`;
      if (g.keyed && g.out) {
        const o = g.out;
        // backdrop behind the cut-out person: the picture blurred into soft colour (no shapes left)
        graph.push(`${vis}split[va][vb];[va]${cropVis(vr.w, vr.h)}[vl];[vb]${cropVis(p.w, p.h)},scale=4:4:flags=area,` +
          `scale=${p.w}:${p.h}:flags=bicubic,eq=brightness=-0.1:saturation=0.9,noise=alls=3:allf=t[bk];` +
          `${pre}${keyF},crop=${c.w}:${c.h}:${c.x}:${c.y},scale=${o.w}:${o.h}:flags=lanczos[pk];[bk][pk]overlay=${o.x}:${o.y}[ap]`);
      } else {
        graph.push(`${vis}${cropVis(vr.w, vr.h)}[vl];${pre},crop=${c.w}:${c.h}:${c.x}:${c.y},scale=${p.w}:${p.h}:flags=lanczos[ap]`);
      }
      graph.push(`[vl]pad=${W}:${H}:${vr.x}:${vr.y}[b0];[b0][ap]overlay=${p.x}:${p.y}[out]`);
      out = '[out]';
    }
  }
  graph.push(`${out}${to709('yuv420p')},setsar=1[final]`);
  const text = graph.join(';');
  const key = hashOf([VERSION, text, inputs.map((x) => (x.includes(path.sep) ? stamp(x) : x)), n, v?.type === 'image' ? stamp(v.run.file) : null]);
  return { inputs, graph: text, key, n };
}

// ctx.direct (a whole video): the clip is made at the final quality with its captions drawn on, so the
// final pass only joins the clips (stream copy) instead of encoding the whole video a second time.
// ctx.direct = { crf, preset, cap: null | { key, y, list(a, b, file) } }; list() writes the caption
// list for frames [a, b) with each caption at its time in the whole video.
async function makePiece(piece, ctx) {
  const job = await pieceJob(piece, ctx);
  const D = ctx.direct;
  const key = D ? hashOf([job.key, 'direct-v4', piece.a, piece.b, D.crf, D.preset, D.cap ? [D.cap.key, D.cap.y] : null]) : job.key;
  const file = path.join(ctx.dirs.pieces, `p${String(piece.n).padStart(4, '0')}_${key}.${D ? 'ts' : 'mp4'}`);
  if (fs.existsSync(file)) return { file, cached: true };
  const tmp = tmpName(file);
  if (!D) {
    await ffmpeg([...job.inputs, '-filter_complex', job.graph, '-map', '[final]', '-frames:v', String(job.n),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', MID_CRF, '-pix_fmt', 'yuv420p', '-r', String(ctx.fps),
      ...ENC_709, '-video_track_timescale', '90000', '-an', tmp]);
  } else {
    let graph = job.graph, inputs = job.inputs, list = null;
    if (D.cap) {
      // frame j of this clip has the time (a + j) / fps on the 1/90000 clock of one long pass (the clips' time
      // scale), so each caption change lands on exactly the same frame
      list = tmpName(path.join(D.cap.dir, `clip-${key}.ffconcat`));   // next to the caption pictures it names
      D.cap.list(piece.a, piece.b, list);
      const ci = inputs.filter((x) => x === '-i').length;
      inputs = [...inputs, '-f', 'concat', '-safe', '0', '-i', list];
      graph += `;[final]settb=1/90000,setpts=(N+${piece.a})/(${ctx.fps}*TB)[m];[${ci}:v]format=rgba,${to709('yuva420p')}[cap];` +
        `[m][cap]overlay=0:${D.cap.y}:eof_action=pass,${to709('yuv420p')},setpts=PTS-STARTPTS[out]`;   // back to 0, or -r would pad the start
    } else {
      graph += ';[final]null[out]';
    }
    try {
      await ffmpeg([...inputs, '-filter_complex', graph, '-map', '[out]', '-frames:v', String(job.n),
        '-c:v', 'libx264', '-preset', D.preset, '-crf', String(D.crf), '-pix_fmt', 'yuv420p', '-r', String(ctx.fps),
        ...ENC_709, '-an', tmp], { priority: ctx.priority });
    } finally {
      if (list) fs.rmSync(list, { force: true });
    }
  }
  fs.renameSync(tmp, file);
  return { file, cached: false };
}

module.exports = { makePiece, pieceJob, prepareStill, motionFilter, to709, ENC_709 };
