// ============================================================
//  Turn plan/timeline.json into frame-exact "pieces" (one short clip each).
//
//  Timing rule: every slot starts at round(start * fps) on the voiceover clock, so the picture
//  never drifts from the audio. The first slot starts at frame 0, gaps are filled by the slot
//  before, and the last slot runs to the end of the voiceover. An avatar clip is placed at its
//  slot's exact start (its lips match that part of voiceover.mp3); if the slot was stretched to
//  frame 0, the first avatar frame is held until the clip's own start.
//
//  Images: a "run" is one picture with one gentle motion. When a slot has no picture of its own
//  (an avatar shown over a picture, or a missing image/stock file) it borrows one:
//    1. the previous slot's picture keeps moving (same run, no visible cut),
//    2. else the next slot's picture starts early,
//    3. else the nearest picture in time (a new run with a different motion),
//    4. else the nearest stock clip, else a still of the avatar, else a plain dark background.
//  One file never fills more than 1.3 x plan.shot.imageMax (else 6 s) in a row: a longer hole is cut
//  into pieces, each with a different picture.
// ============================================================
const MOTIONS = ['in', 'right', 'out', 'left'];
// the mix playlist: each avatar slot takes the next one (never three alike in a row), then again from the top
const MIX = ['fill', 'circle@bottom-right', 'side@right', 'square@bottom-left', 'half@left', 'wide@top-right',
  'side@left', 'circle@top-left', 'corner@bottom-right'];

function buildPlan(job, T, av) {
  const { s, timeline, assets } = job;
  const fps = s.canvas.fps;
  const N = Math.max(1, Math.round(T * fps));
  const L = s.layout;
  const warnings = [];

  // ---- 1. frame ranges ----
  let slots = timeline.map((t, k) => ({
    ...t,
    a: k === 0 ? 0 : Math.round(t.start * fps),
    b: k === timeline.length - 1 ? N : Math.round(timeline[k + 1].start * fps),
  })).map((x) => ({ ...x, a: Math.min(N, Math.max(0, x.a)), b: Math.min(N, Math.max(0, x.b)) }))
    .filter((x) => x.b > x.a);
  if (!slots.length) {
    warnings.push('timeline is empty: the whole video is one plain background');
    slots = [{ i: 0, kind: 'image', start: 0, end: T, dur: T, text: '', a: 0, b: N }];
  }
  slots[0].a = 0;
  for (let k = 1; k < slots.length; k++) slots[k].a = slots[k - 1].b;
  slots[slots.length - 1].b = N;

  // ---- 2. own pictures ----
  const runs = [];
  const newRun = (file, a, b) => { const r = { id: runs.length, file, a, b }; runs.push(r); return r; };
  let avatarCount = 0;
  // no picture or stock clip in the whole job: avatar slots fill the screen themselves (no picture to stand on)
  const anyPicture = slots.some((x) => assets.image(x.i) || assets.subImages(x.i).length || assets.stock(x.i));
  if (!anyPicture) warnings.push('no pictures or stock clips in this job: avatar parts fill the whole screen');
  for (const sl of slots) {
    sl.parts = [];
    sl.avatarFile = null;
    if (sl.kind === 'image') {
      const subs = assets.subImages(sl.i);
      const one = assets.image(sl.i);
      const files = s.images.mode === 'multiple' && subs.length ? subs : one ? [one] : subs;
      const n = files.length;
      files.forEach((f, k) => {
        const a = sl.a + Math.round(((sl.b - sl.a) * k) / n), b = sl.a + Math.round(((sl.b - sl.a) * (k + 1)) / n);
        if (b > a) sl.parts.push({ a, b, vis: { type: 'image', run: newRun(f, a, b) } });
      });
    } else if (sl.kind === 'stock') {
      const f = assets.stock(sl.i);
      if (f) sl.parts.push({ a: sl.a, b: sl.b, vis: { type: 'stock', file: f } });
    } else {
      sl.avatarFile = assets.avatar(sl.i);
      if (!sl.avatarFile) warnings.push(`avatar slot ${sl.i}: no avatar/avatar_${sl.i}.mp4, showing a picture instead`);
      // mixed: avatar clips take full and side in turn, starting full (never 3 alike in a row)
      // mix: the MIX playlist (full, circle, side, square, half screen, wide box, ... on both sides)
      sl.layout = L.avatar === 'mixed' ? (sl.avatarFile && avatarCount++ % 2 ? 'side' : 'full')
        : L.avatar === 'mix' ? (sl.avatarFile ? MIX[avatarCount++ % MIX.length] : 'full') : L.avatar;
      if (!anyPicture && sl.avatarFile && !av?.keyed) sl.layout = 'fill';
      const needsBg = !sl.avatarFile || !['full', 'fill'].includes(sl.layout) || av?.keyed;
      // an avatar slot may come with its own background picture or clip (optional, from the other parts)
      const ownImg = assets.image(sl.i), ownStk = assets.stock(sl.i);
      if (!needsBg) sl.parts.push({ a: sl.a, b: sl.b, vis: null });
      else if (ownImg) sl.parts.push({ a: sl.a, b: sl.b, vis: { type: 'image', run: newRun(ownImg, sl.a, sl.b) } });
      else if (ownStk) sl.parts.push({ a: sl.a, b: sl.b, vis: { type: 'stock', file: ownStk } });
    }
  }

  // ---- 3. borrow a picture where a slot has none ----
  // every borrowing slot is logged; avatar stills are never stretched, each slot gets another frame of the clip.
  // Safety net: one picture (or stock) file never fills more than cap frames in a row, even with a new crop
  // (a new crop of the same file does not look like a change). cap = 1.3 x plan.shot.imageMax, else 6 s.
  // A longer hole is cut into pieces of about imageMax, each with a different picture and its own motion.
  // Avatar slots are never cut (their clip is one piece); their background only avoids a too-long repeat.
  const imageMax = Number(job.input?.plan?.shot?.imageMax) > 0 ? Number(job.input.plan.shot.imageMax) : 0;
  const capF = Math.round((imageMax ? imageMax * 1.3 : 6) * fps);
  const pieceF = Math.max(1, Math.round((imageMax || 6 / 1.3) * fps));
  const nearF = Math.round(10 * fps);   // a picture shown within ~10 s of a piece is used again only if nothing else fits
  const fileOf = (p) => (p?.vis?.type === 'image' ? p.vis.run.file : p?.vis?.type === 'stock' ? p.vis.file : null);
  const allParts = () => slots.flatMap((x) => x.parts);
  // frames in a row that `file` would fill if it also covered [a, b) (the parts touching it on both sides)
  const sameRun = (file, a, b) => {
    const all = allParts();
    let len = b - a;
    for (let at = a, p; (p = all.find((x) => x.b === at)) && fileOf(p) === file; at = p.a) len += p.b - p.a;
    for (let at = b, p; (p = all.find((x) => x.a === at)) && fileOf(p) === file; at = p.b) len += p.b - p.a;
    return len;
  };
  // how far (in frames) a file is shown from [a, b); one still to come counts 1.5x (a repeat is preferred)
  const gapTo = (file, a, b) => Math.min(Infinity, ...allParts().filter((p) => fileOf(p) === file)
    .map((p) => (p.b <= a ? a - p.b : p.a >= b ? (p.a - b) * 1.5 + 1 : 0)));
  const pictureFiles = () => [...new Set(runs.filter((r) => !r.still).map((r) => r.file))];
  const stockFiles = () => [...new Set(allParts().filter((p) => p.vis?.type === 'stock').map((p) => p.vis.file))];
  // the best file for [a, b): within the cap, not shown within ~10 s, then nearest in time; null if none fits the cap
  const pickFile = (files, a, b) => files.filter((f) => sameRun(f, a, b) <= capF)
    .map((f) => { const g = gapTo(f, a, b); return { f, near: g < nearF ? 1 : 0, g }; })
    .sort((p, q) => p.near - q.near || p.g - q.g)[0]?.f || null;
  const fill = (k, a, b) => {
    const prev = allParts().find((x) => x.b === a), next = allParts().find((x) => x.a === b);
    const pr = prev?.vis?.type === 'image' ? prev.vis.run : null, nx = next?.vis?.type === 'image' ? next.vis.run : null;
    if (pr && !pr.still && (pr.borrows || 0) < 2 && sameRun(pr.file, a, b) <= capF) { pr.b = b; pr.borrows = (pr.borrows || 0) + 1; return { vis: { type: 'image', run: pr }, how: 'the previous picture keeps moving' }; }
    if (nx && !nx.still && sameRun(nx.file, a, b) <= capF) { nx.a = a; nx.borrows = (nx.borrows || 0) + 1; return { vis: { type: 'image', run: nx }, how: 'the next picture starts early' }; }
    const pics = pictureFiles(), stk = stockFiles();
    let f = pickFile(pics, a, b);
    if (f) { const run = newRun(f, a, b); run.borrows = 1; return { vis: { type: 'image', run }, how: 'the nearest picture' }; }
    if ((f = pickFile(stk, a, b))) return { vis: { type: 'stock', file: f }, how: 'the nearest stock clip' };
    const all = [...pics.map((x) => ({ f: x, img: true })), ...stk.map((x) => ({ f: x, img: false }))]
      .sort((p, q) => sameRun(p.f, a, b) - sameRun(q.f, a, b));
    // every picture would run too long (e.g. one picture in the whole job): a still of the avatar comes between
    // first, then the shortest repeat, logged
    const stillBetween = nearestAvatar(k) && !pr?.still;
    if (all.length && !stillBetween) {
      const c = all[0], sec = (sameRun(c.f, a, b) / fps).toFixed(1);
      warnings.push(`slot ${slots[k].i}: had to repeat ${require('path').basename(c.f)} for ${sec} s in a row (not enough other pictures)`);
      if (c.img) { const run = newRun(c.f, a, b); run.borrows = 1; return { vis: { type: 'image', run }, how: 'a repeat of a picture (not enough pictures)' }; }
      return { vis: { type: 'stock', file: c.f }, how: 'a repeat of a stock clip (not enough pictures)' };
    }
    // no pictures and no stock (or only ones that would run too long): a still of the nearest avatar clip
    if (all.length) warnings.push(`slot ${slots[k].i}: not enough other pictures, a still of the avatar comes between`);
    const av2 = nearestAvatar(k);
    if (av2) {
      const run = newRun(av2.f, a, b);
      run.still = true;
      run.at = [0.15, 0.5, 0.85, 0.3, 0.7][stillCount++ % 5];
      return { vis: { type: 'image', run }, how: 'a still of the avatar' };
    }
    return { vis: { type: 'color' }, how: 'nothing found: a plain dark screen' };
  };
  let stillCount = 0;
  const nearestAvatar = (k) => slots.map((x, j) => ({ j, f: x.avatarFile })).filter((x) => x.f).sort((p, q) => Math.abs(p.j - k) - Math.abs(q.j - k))[0];
  for (let k = 0; k < slots.length; k++) {
    const sl = slots[k];
    if (sl.parts.length) continue;
    const len = sl.b - sl.a;
    const n = sl.avatarFile || len <= capF ? 1 : Math.ceil(len / pieceF);
    const hows = [];
    for (let q = 0; q < n; q++) {
      const a = sl.a + Math.round((len * q) / n), b = sl.a + Math.round((len * (q + 1)) / n);
      const { vis, how } = fill(k, a, b);
      sl.parts.push({ a, b, vis, borrowed: how });
      hows.push(how);
    }
    warnings.push(`${sl.kind} slot ${sl.i}${sl.avatarFile ? ' (behind the avatar)' : ''} has no picture of its own: ${n > 1 ? `${n} pieces: ` : ''}${hows.join('; ')}`);
  }

  // ---- 4. a motion per picture run (in, right, out, left, ...) ----
  runs.sort((x, y) => x.a - y.a).forEach((r, k) => { r.motion = MOTIONS[k % MOTIONS.length]; });

  // ---- 5. pieces in frame order ----
  const pieces = [];
  for (const sl of slots) {
    for (const p of sl.parts) {
      const piece = { slot: sl.i, kind: sl.kind, layout: sl.layout, a: p.a, b: p.b, vis: p.vis, avatar: null, borrowed: p.borrowed || '' };
      if (sl.avatarFile) {
        // frames to hold the first avatar frame (only when the slot was stretched back to frame 0)
        piece.avatar = { file: sl.avatarFile, lead: Math.round(sl.start * fps) - sl.a };
      }
      pieces.push(piece);
    }
  }
  pieces.forEach((p, k) => { p.n = k; });
  return { fps, N, slots, runs, pieces, warnings };
}

module.exports = { buildPlan };
