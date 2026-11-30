'use strict';
// ============================================================
//  RATIO → TIMELINE  (how much avatar / images / stock, and where)
//
//  The scheduler is copied from heygen-studio/engine/lib/ratio.js (tested there):
//    - deficit picker: before every slot, take the kind that is furthest BEHIND
//      its share of the time so far → the video lands near the asked split and
//      every kind is spread evenly (no clusters)
//    - run limits: max same-kind slots in a row (raised automatically when a
//      share cannot be reached otherwise, e.g. 80% images)
//    - the hook opens on the avatar (when avatar > 0) and the last thought is on
//      the avatar too
//    - back-to-back avatar slots are merged into one continuous take
//  New in this version:
//    - a slot is one or more WHOLE sentences (cuts only between sentences)
//    - a balance pass flips / swaps slot kinds to get closer to the asked split
//    - the slots tile the whole audio, 0 → end, with no gaps
//  Same input → same timeline, every time.
// ============================================================

const { endsOnJoiningWord } = require('./narration.js');

const KINDS = ['avatar', 'image', 'stock'];          // kinds inside the timeline ("images" is the ratio key)
const DEFAULT_RATIO = { avatar: 30, images: 40, stock: 30 };
// Calm pacing (15 Nov 2026, the owner found 2-4 s slots choppy): no part shorter than minSeconds (4 s)
// except the very end, image about 5 s, stock about 6 s, avatar about 6.5 s, and no fast cuts in the hook.
// input.json plan.shot / plan.hook still override every number.
const DEFAULT_HOOK = { seconds: 30, avatarOpenSeconds: 5, cutSeconds: 4, closeWithAvatar: true };
const DEFAULT_SHOT = {
  imageMin: 4, imageMax: 6, stockMin: 5, stockMax: 7, avatarMin: 5, avatarMax: 7,   // avatar ~6 s a part (owner, 29 Nov)
  maxAvatarRun: 1, maxStockRun: 1, maxImageRun: 3, minSeconds: 4,
};

const r3 = x => Math.round(x * 1000) / 1000;
const r1 = x => Math.round(x * 10) / 10;

// { avatar, images|image, stock } in % → { share: fractions summing to 1, warnings }
// Never throws: a missing or broken ratio falls back to 30 / 40 / 30.
function readRatio(r) {
  const warnings = [];
  const pick = (v, name) => {
    if (v === undefined || v === null || v === '') return 0;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) { warnings.push(`ratio.${name} "${v}" is not a number >= 0 - used 0`); return 0; }
    return n;
  };
  let raw = {
    avatar: pick(r && r.avatar, 'avatar'),
    image: pick(r && (r.images ?? r.image), 'images'),
    stock: pick(r && r.stock, 'stock'),
  };
  let sum = raw.avatar + raw.image + raw.stock;
  if (!(sum > 0)) {
    if (r) warnings.push('ratio is all zero - used avatar 30 / images 40 / stock 30');
    raw = { avatar: DEFAULT_RATIO.avatar, image: DEFAULT_RATIO.images, stock: DEFAULT_RATIO.stock };
    sum = 100;
  } else if (Math.abs(sum - 100) > 0.5) warnings.push(`ratio adds up to ${sum}, not 100 - scaled it to 100`);
  return { share: { avatar: raw.avatar / sum, image: raw.image / sum, stock: raw.stock / sum }, warnings };
}

// Ideal on-screen seconds per kind (outside the hook).
function shotSeconds(shot = {}) {
  const S = { ...DEFAULT_SHOT, ...shot };
  const avg = (a, b, d) => ((Number(a) || d) + (Number(b) || d)) / 2;
  return {
    image: avg(S.imageMin, S.imageMax, 3.5),
    stock: avg(S.stockMin, S.stockMax, 5),
    avatar: avg(S.avatarMin, S.avatarMax, 5),
  };
}

// Max slots of the same kind in a row, raised when a share needs longer runs.
function runLimits(shot = {}, share = null) {
  const S = { ...DEFAULT_SHOT, ...shot };
  const lim = {
    avatar: Math.max(1, Number(S.maxAvatarRun) || 1),
    stock: Math.max(1, Number(S.maxStockRun) || 1),
    image: Math.max(1, Number(S.maxImageRun) || 3),
  };
  if (share) {
    const sec = shotSeconds(shot);
    for (const k of KINDS) {
      if (share[k] <= 0 || share[k] >= 1) continue;
      const others = KINDS.filter(o => o !== k && share[o] > 0);
      const dOther = others.reduce((a, o) => a + sec[o] * share[o], 0) / others.reduce((a, o) => a + share[o], 0);
      const need = Math.ceil((share[k] / (1 - share[k])) * (dOther / sec[k]) - 1e-9);
      lim[k] = Math.max(lim[k], need);
    }
  }
  return lim;
}

// Stateful picker: next() gives the kind for the next slot, commit(kind, seconds) once its length is known.
function createPicker(share, limits) {
  const active = KINDS.filter(k => share[k] > 0);
  const order = [...active].sort((a, b) => share[b] - share[a] || KINDS.indexOf(a) - KINDS.indexOf(b));
  const used = { avatar: 0, image: 0, stock: 0 };
  let elapsed = 0, last = null, run = 0;
  const blocked = k => active.length > 1 && k === last && run >= limits[k];
  return {
    next() {
      const deficit = k => share[k] * elapsed - used[k];
      const pool = order.filter(k => !blocked(k));
      const list = pool.length ? pool : order;
      let best = list[0];
      for (const k of list) if (deficit(k) > deficit(best) + 1e-9) best = k;
      return best;
    },
    commit(kind, seconds) {
      used[kind] += seconds;
      elapsed += seconds;
      if (kind === last) run++; else { last = kind; run = 1; }
    },
    extend(kind, seconds) { used[kind] += seconds; elapsed += seconds; },   // the last part grew, no new part
  };
}

// ------------------------------------------------------------
//  Balance: after the first pass the split is usually a few % off (a slot is a
//  whole sentence, so it cannot be cut to the exact second). Flip one slot to
//  another kind, or swap the kinds of two slots, whenever that brings the split
//  closer and keeps the run limits. The opening avatar slot never changes.
// ------------------------------------------------------------
// The owner (29 Nov): the avatar is spread through the whole video ("6 s avatar, 6 s clip, 6 s avatar ..."), not
// bunched at the start and the end. Seconds by which the stretches without the avatar are longer than 1.5 x the even one.
function spreadExcess(list, share, avatarSeconds = 6) {
  if (!(share.avatar > 0 && share.avatar < 1)) return 0;
  const cap = 1.5 * avatarSeconds * (1 - share.avatar) / share.avatar;
  let run = 0, pen = 0;
  for (const s of list) {
    if (s.kind === 'avatar') { pen += Math.max(0, run - cap); run = 0; } else run += s.dur;
  }
  return pen + Math.max(0, run - cap);
}

function balance(slots, share, limits, { lockFirst = false, closeIdx = -1, closePenalty = 0, avatarSeconds = 6 } = {}) {
  const active = KINDS.filter(k => share[k] > 0);
  if (active.length < 2 || slots.length < 2) return;
  const n = slots.length;
  const total = slots.reduce((a, s) => a + s.dur, 0);
  const want = { avatar: share.avatar * total, image: share.image * total, stock: share.stock * total };
  const got = { avatar: 0, image: 0, stock: 0 };
  for (const s of slots) got[s.kind] += s.dur;
  const kinds = slots.map(s => s.kind);
  // the opening avatar stays; so does the closing one when the spread is on (it would be the first to be moved away)
  const locked = j => (lockFirst && j === 0) || (j === closeIdx && n <= 150);
  const runOk = j => {
    const k = kinds[j];
    let c = 1;
    for (let x = j - 1; x >= 0 && kinds[x] === k; x--) c++;
    for (let x = j + 1; x < n && kinds[x] === k; x++) c++;
    return c <= limits[k];
  };
  const spreadOn = n <= 150;                              // O(n) per look: up to about 15 minutes
  const cost = g => KINDS.reduce((a, k) => a + Math.abs(g[k] - want[k]), 0)
    + (closeIdx >= 0 && kinds[closeIdx] !== 'avatar' ? closePenalty : 0)
    + (spreadOn ? 0.5 * spreadExcess(slots.map((s, j) => ({ kind: kinds[j], dur: s.dur })), share, avatarSeconds) : 0);
  let cur = cost(got);
  const trySwaps = n <= 300;                              // pair swaps are O(n²); long videos are fine-grained anyway
  for (let iter = 0; iter < Math.min(200, 4 * n); iter++) {
    let best = null;
    for (let j = 0; j < n; j++) {                         // single flips
      if (locked(j)) continue;
      const from = kinds[j];
      for (const to of active) {
        if (to === from) continue;
        kinds[j] = to;
        if (runOk(j)) {
          const g = { ...got }; g[from] -= slots[j].dur; g[to] += slots[j].dur;
          const c = cost(g);
          if (c < cur - 0.01 && (!best || c < best.c)) best = { c, g, moves: [[j, to]] };
        }
        kinds[j] = from;
      }
    }
    if (trySwaps) {                                       // swaps: fine-tune by the difference of two slots
      for (let j1 = 0; j1 < n; j1++) {
        if (locked(j1)) continue;
        for (let j2 = j1 + 1; j2 < n; j2++) {
          const A = kinds[j1], B = kinds[j2];
          if (A === B || locked(j2)) continue;
          kinds[j1] = B; kinds[j2] = A;
          if (runOk(j1) && runOk(j2)) {
            const d = slots[j2].dur - slots[j1].dur;
            const g = { ...got }; g[A] += d; g[B] -= d;
            const c = cost(g);
            if (c < cur - 0.1 && (!best || c < best.c)) best = { c, g, moves: [[j1, B], [j2, A]] };
          }
          kinds[j1] = A; kinds[j2] = B;
        }
      }
    }
    if (!best) break;
    for (const [j, to] of best.moves) kinds[j] = to;
    Object.assign(got, best.g);
    cur = best.c;
  }
  slots.forEach((s, j) => { s.kind = kinds[j]; });
}

// ------------------------------------------------------------
//  buildSlots(units, { share, hook, shot })
//  units: sentences that tile the audio: [{ start, end, text }] (from narration.js)
//  Returns [{ i, kind, start, end, dur, text, a, b }]  (a..b = sentence numbers inside)
// ------------------------------------------------------------
// ------------------------------------------------------------
//  Short videos: whole sentences are too coarse to hit the asked mix (a 45 s voice has ~8 parts of ~6 s, so one
//  part is ~12 points; the owner wants "26 % avatar → 26 % in the video"). Move the cut between two parts of
//  different kinds inside a sentence until every kind is within `maxPoints` of the ask, but only on a comma, stop
//  or pause, or just before a small word ("stairs | of the old lighthouse"); never "of the |" or
//  "the old | lighthouse". Every part keeps minSlot, the video still opens on the avatar and the last avatar stays.
//  On a short video it also tries giving one part to another kind (26/51/23 on 45 s: 3 avatar parts of 4 s are too
//  much, 2 longer ones fit). Long videos are already within 1 point and keep their sentence-end cuts.
//  Returns true when anything changed.
// ------------------------------------------------------------
// Where a cut inside a sentence may go: tier 0 = comma, full stop or pause; 1 = before a small word ("ships | in the
// bay"). Any other word gap ("Near | midnight", "the old | lighthouse") splits a phrase and is never used.
// end = a full stop or comma (clause end): the only places a cut next to a stock part may go.
function cutGaps(tokens, fps) {
  const snap = t => Math.round(t * fps) / fps;
  const SMALL = /^(a|an|the|and|but|or|so|as|at|in|on|of|to|for|from|with|by|into|onto|over|under|when|while|until|after|before|that|which|who|where|because|if|then)$/i;
  const plain = w => String(w).toLowerCase().replace(/[^a-z']/g, '');
  const gaps = [];
  for (let k = 0; k + 1 < tokens.length; k++) {
    const a = tokens[k], b = tokens[k + 1];
    if (endsOnJoiningWord(a.w)) continue;   // never "stairs of the | old lighthouse", even at a pause
    const tier = /[.,;:!?…—–]["'”’»)\]]*$/.test(a.w) || b.start - a.end > 0.15 ? 0
      : SMALL.test(plain(b.w)) && !SMALL.test(plain(a.w)) && !/^(hundred|thousand|million|billion)$/.test(plain(a.w)) ? 1 : -1;
    if (tier >= 0) gaps.push({ t: snap((a.end + b.start) / 2), tier, end: /[.!?…。！？؟۔।,;:—–]["'”’»)\]]*$/.test(a.w) });
  }
  return gaps;
}

function mergeAvatars(slots) {
  for (let j = slots.length - 1; j > 0; j--) {
    if (slots[j].kind === 'avatar' && slots[j - 1].kind === 'avatar') { slots[j - 1].end = slots[j].end; slots[j - 1].b = slots[j].b; slots.splice(j, 1); }
  }
}

function trimToMix(slots, tokens, share, opts = {}) {
  if (!tokens || tokens.length < 2 || slots.length < 2) return false;
  const { maxPoints = 1, lockFirst = false } = opts;
  const total = slots[slots.length - 1].end - slots[0].start;
  const base = spreadExcess(slots.map(s => ({ kind: s.kind, dur: s.end - s.start })), share, opts.avatarSeconds);
  const lockLast = slots[slots.length - 1].kind === 'avatar';   // the last thought stays on the face
  const run = (list, flipped) => {
    const c = list.map(s => ({ ...s }));
    const r = trimOnce(c, tokens, share, opts);
    // a changed kind must not bunch the avatar more than before (half a point per 1 % of the video of extra gap)
    const bunched = Math.max(0, spreadExcess(c.map(s => ({ kind: s.kind, dur: s.end - s.start })), share, opts.avatarSeconds) - base) / total * 50;
    return { c, ...r, flipped, score: r.points + (flipped ? 0.1 : 0) + bunched };
  };
  let best = run(slots, false);
  // shortcut: one kind change at a time, only up to 24 parts (about 2.5 min); longer videos are within 1 point already
  if (best.points > maxPoints && slots.length <= 24) {
    for (let j = lockFirst ? 1 : 0; j < (lockLast ? slots.length - 1 : slots.length); j++) {
      for (const k of KINDS) {
        if (k === slots[j].kind || !(share[k] > 0)) continue;
        const c = slots.map(s => ({ ...s }));
        c[j].kind = k;
        mergeAvatars(c);
        const r = run(c, true);
        if (r.score < best.score) best = r;
      }
    }
  }
  // A very short voice (an 18 s voice can be just 2 parts: the opening avatar swallows a long sentence) cannot reach the
  // mix by moving cuts: try cutting one part in two at a clean gap, the new piece of another kind (8 parts at most)
  if (best.points > maxPoints && slots.length <= 8) {
    const minSlot = opts.minSlot || 4, eps = 1e-6;
    const gaps = cutGaps(tokens, opts.fps || 30);
    slots.forEach((s, j) => {
      for (const g of gaps) {
        if (g.t < s.start + minSlot - eps || g.t > s.end - minSlot + eps) continue;
        for (const k of KINDS) {
          if (k === s.kind || !(share[k] > 0)) continue;
          for (const newFirst of [false, true]) {
            if (newFirst && j === 0 && lockFirst) continue;                             // the video opens on the avatar
            if (!newFirst && j === slots.length - 1 && lockLast) continue;              // and closes on it
            const kinds = newFirst ? [k, s.kind] : [s.kind, k];
            if ((kinds[0] === 'stock' || kinds[1] === 'stock') && !g.end) continue;    // stock changes at a clause end
            const c = slots.map(x => ({ ...x }));
            c.splice(j, 1, { ...s, kind: kinds[0], end: g.t }, { ...s, kind: kinds[1], start: g.t });
            mergeAvatars(c);
            const r = run(c, true);
            if (r.score < best.score) best = r;
          }
        }
      }
    });
  }
  if (!best.moved && !best.flipped) return false;
  slots.splice(0, slots.length, ...best.c);
  return true;
}

function trimOnce(slots, tokens, share, { fps = 30, minSlot = 4, maxPoints = 1, lockFirst = false } = {}) {
  const total = slots[slots.length - 1].end - slots[0].start;
  const want = k => share[k] * total;
  const tally = () => { const g = { avatar: 0, image: 0, stock: 0 }; for (const s of slots) g[s.kind] += s.end - s.start; return g; };
  let got = tally();
  const err = g => KINDS.reduce((a, k) => a + Math.abs(g[k] - want(k)), 0);
  const worst = g => Math.max(...KINDS.map(k => Math.abs(g[k] - want(k)))) / total * 100;
  if (worst(got) <= maxPoints) return { moved: false, points: worst(got) };
  let moved = false;
  // a kind with more parts than its share can hold (15 % of 45 s = 6.7 s, but two avatar parts are >= 8 s) gives its
  // shortest part (never the opening avatar) to the kind furthest below its share; back-to-back avatars become one take
  for (let guard = 0; guard < slots.length; guard++) {
    const count = { avatar: 0, image: 0, stock: 0 };
    for (const s of slots) count[s.kind]++;
    const fits = (k, n) => n * minSlot <= want(k) + 0.01 * total;
    const over = KINDS.find(k => count[k] > 1 && !fits(k, count[k]));
    // only to a kind that can hold one more part (else the two kinds would hand the part back and forth)
    const to = KINDS.filter(k => k !== over && share[k] > 0 && fits(k, count[k] + 1))
      .sort((a, b) => (want(b) - got[b]) - (want(a) - got[a]))[0];
    const pick = slots.map((s, j) => ({ s, j })).filter(x => x.s.kind === over && !(lockFirst && x.j === 0))
      .sort((a, b) => (a.s.end - a.s.start) - (b.s.end - b.s.start))[0];
    if (!over || !to || !pick) break;
    pick.s.kind = to;
    mergeAvatars(slots);
    got = tally();
    moved = true;
  }
  const gaps = cutGaps(tokens, fps);
  const eps = 1e-6;
  // the owner (29 Nov): a stock clip changes where its sentence ends, never inside one ("laazmi")
  const stockCut = (k1, k2) => k1 === 'stock' || k2 === 'stock';
  // a gap in [lo, hi] (only sentence ends when `ends`), the most natural first, then nearest to `near`
  const gapIn = (lo, hi, near, ends) => gaps.filter(g => g.t >= lo - eps && g.t <= hi + eps && (!ends || g.end))
    .sort((a, b) => (a.tier - b.tier) || Math.abs(a.t - near) - Math.abs(b.t - near))[0];
  for (let iter = 0; iter < 4 * slots.length && worst(got) > maxPoints; iter++) {
    const base = err(got);
    let best = null;
    for (let j = 0; j + 1 < slots.length; j++) {
      const A = slots[j], N = slots[j + 1], P = slots[j - 1], Q = slots[j + 2];
      if (A.kind === N.kind) continue;
      for (const g of gaps) {
        if (Math.abs(g.t - A.end) < eps || (stockCut(A.kind, N.kind) && !g.end)) continue;
        // a part that would get too short pushes the cut to its same-kind neighbour along (the mix does not change)
        let push = null;
        if (g.t < A.start + minSlot - eps) {
          if (!P || P.kind !== A.kind) continue;
          push = gapIn(P.start + minSlot, g.t - minSlot, g.t - minSlot, A.kind === 'stock');
          if (!push) continue;
          push = { j: j - 1, t: push.t, tier: push.tier };
        } else if (g.t > N.end - minSlot + eps) {
          if (!Q || Q.kind !== N.kind) continue;
          push = gapIn(g.t + minSlot, Q.end - minSlot, g.t + minSlot, N.kind === 'stock');
          if (!push) continue;
          push = { j: j + 1, t: push.t, tier: push.tier };
        }
        const d = g.t - A.end;
        const n = { ...got }; n[A.kind] += d; n[N.kind] -= d;
        const e = err(n);
        // the more natural cut wins; then a small move beats a big one; one cut beats two
        const score = e + g.tier * 0.2 + Math.abs(d) * 0.01 + (push ? 0.1 + push.tier * 0.2 : 0);
        if (e < base - 0.05 && (!best || score < best.score)) best = { j, t: g.t, score, n, push };
      }
    }
    if (!best) break;
    slots[best.j].end = best.t;
    slots[best.j + 1].start = best.t;
    if (best.push) { slots[best.push.j].end = best.push.t; slots[best.push.j + 1].start = best.push.t; }
    Object.assign(got, best.n);
    moved = true;
  }
  for (const s of slots) s.dur = s.end - s.start;
  return { moved, points: worst(got) };
}

function buildSlots(units, { share, hook = {}, shot = {}, tokens = null, fps = 30 } = {}) {
  if (!units || !units.length) throw new Error('no sentences to plan');
  if (!share) share = readRatio(DEFAULT_RATIO).share;
  const H = { ...DEFAULT_HOOK, ...hook };
  const S = { ...DEFAULT_SHOT, ...shot };
  const sec = shotSeconds(S);
  const limits = runLimits(S, share);
  const minSlot = Number(S.minSeconds) > 0 ? Number(S.minSeconds) : DEFAULT_SHOT.minSeconds;
  const openSecs = Number(H.avatarOpenSeconds) || 0;
  const picker = createPicker(share, limits);
  const slots = [];
  const push = (kind, a, b) => {
    const s = { kind, a, b, start: units[a].start, end: units[b].end };
    s.dur = s.end - s.start;
    slots.push(s);
    picker.commit(kind, s.dur);
  };

  // 1) HOOK OPEN: the face first (only if the user wants any avatar at all)
  let u = 0;
  const t0 = units[0].start;
  const opensOnAvatar = share.avatar > 0 && openSecs > 0;
  if (opensOnAvatar) {
    let b = 0;
    while (b < units.length - 1 && units[b].end - t0 < Math.max(openSecs, minSlot)) b++;
    // that sentence runs far past the open: stop before it (but never below the minimum part length)
    if (b > 0 && units[b].end - t0 > openSecs * 1.6 && units[b - 1].end - t0 >= minSlot) b--;
    // still far too long (a 3 s first sentence + a 9 s one = a 12 s opening that eats the avatar share, 29 Nov):
    // cut that sentence at the full stop or comma nearest to the open length; the rest starts the next part
    const tooLong = Math.max(openSecs * 1.6, Number(S.avatarMax) || 7);
    if (tokens && units[b].end - t0 > tooLong) {
      const g = cutGaps(tokens, fps).filter(x => x.end && x.t > units[b].start + 2 && x.t < units[b].end - 2 && x.t - t0 >= minSlot)
        .sort((x, y) => Math.abs(x.t - t0 - openSecs) - Math.abs(y.t - t0 - openSecs))[0];
      if (g) {
        const words = (a, z) => tokens.filter(w => { const m = (w.start + w.end) / 2; return m >= a && m < z; }).map(w => w.w).join(' ');
        units = [...units.slice(0, b), { ...units[b], end: g.t, text: words(units[b].start, g.t) },
          { ...units[b], start: g.t, text: words(g.t, units[b].end) }, ...units.slice(b + 1)];
      } else if (b > 0 && units[b - 1].end - t0 >= 2.5) b--;   // no comma to cut at: a short opening beats a 12 s one
    }
    push('avatar', 0, b);
    u = b + 1;
  }

  // 2) THE REST: kind from the picker, length as close as possible to that kind's target
  const targetFor = (kind, start) => (start < Number(H.seconds) ? Number(H.cutSeconds) || sec[kind] : sec[kind]);
  // A slot closes on the sentence end that keeps ITS KIND's average on target (29 Nov: a followed channel's pace, e.g.
  // 3.9 s, has to come out as 3.9 s on average, not 4.9 s): `debt` = how far that kind's slots so far are over (+) or
  // under (-) their targets. Never below the minimum part length.
  const debt = { avatar: 0, image: 0, stock: 0 };
  // the owner (29 Nov): "zyada lambe clips na hon" - a part never grows past 1.3 x its kind's longest length by taking
  // in one more sentence (image 7.8 s, stock 9.1 s, avatar 9.1 s with the defaults); only the minimum length can force it
  const cap = { image: 1.3 * (Number(S.imageMax) || 6), stock: 1.3 * (Number(S.stockMax) || 7), avatar: 1.3 * (Number(S.avatarMax) || 7) };
  if (u < units.length) {
    let a = u;
    let kind = picker.next();
    let target = targetFor(kind, units[a].start);
    for (let k = a; k < units.length; k++) {
      const last = k === units.length - 1;
      const len = units[k].end - units[a].start;
      // a short sentence that would have to take in a long one (3.3 s + 8.7 s = a 12 s part): it joins the part before
      // instead, when that part stays within its own cap
      const prev = slots[slots.length - 1];
      if (!last && k === a && len < minSlot && prev && units[k + 1].end - units[a].start > cap[kind]
        && prev.dur + len <= cap[prev.kind] && prev.b === a - 1) {
        prev.b = a; prev.end = units[a].end; prev.dur = prev.end - prev.start;
        debt[prev.kind] += len;
        picker.extend(prev.kind, len);
        a = k + 1;
        target = targetFor(kind, units[a].start);
        continue;
      }
      let stop = last;
      if (!stop && len >= minSlot) {
        const lenNext = units[k + 1].end - units[a].start;
        stop = lenNext > cap[kind] || Math.abs(debt[kind] + len - target) <= Math.abs(debt[kind] + lenNext - target);
      }
      if (stop) {
        push(kind, a, k);
        debt[kind] += len - target;
        a = k + 1;
        if (!last) { kind = picker.next(); target = targetFor(kind, units[a].start); }
      }
    }
  }
  // a very short last slot is glued onto the one before it
  if (slots.length > 1 && slots[slots.length - 1].dur < minSlot) {
    const tail = slots.pop(), prev = slots[slots.length - 1];
    prev.b = tail.b; prev.end = tail.end; prev.dur = prev.end - prev.start;
  }

  // 3) CLOSE: last thought on the face (if avatar is used and the shot before is not already avatar)
  let closeIdx = -1;
  // only when the avatar time holds 3 parts or more: with 2 (30 % of 45 s) open + close left the whole middle without
  // the avatar; the owner wants it spread through the video (29 Nov)
  const voiceSeconds = slots.reduce((x, s) => x + s.dur, 0);
  if (H.closeWithAvatar && share.avatar > 0 && slots.length > 2 && share.avatar * voiceSeconds >= 3 * sec.avatar) {
    const last = slots[slots.length - 1], prev = slots[slots.length - 2];
    if (last.kind !== 'avatar' && prev.kind !== 'avatar') last.kind = 'avatar';
    else if (last.kind !== 'avatar') { prev.kind = last.kind; last.kind = 'avatar'; }   // the face one part later
    if (last.kind === 'avatar') closeIdx = slots.length - 1;
  }

  // 4) BALANCE towards the asked split (keeps the opening avatar, prefers keeping the closing one)
  const total = slots.reduce((x, s) => x + s.dur, 0);
  balance(slots, share, limits, { lockFirst: opensOnAvatar, closeIdx, closePenalty: Math.min(2, 0.015 * total), avatarSeconds: sec.avatar });

  // 5) back-to-back avatar slots are one continuous take → one clip
  const merged = [];
  for (const s of slots) {
    const prev = merged[merged.length - 1];
    if (prev && prev.kind === 'avatar' && s.kind === 'avatar') { prev.b = s.b; prev.end = s.end; prev.dur = prev.end - prev.start; }
    else merged.push({ ...s });
  }

  // 6) SHORT VIDEOS: move cuts to word gaps until the mix is within 1 point (see trimToMix)
  const trimmed = trimToMix(merged, tokens, share, { fps, minSlot, lockFirst: opensOnAvatar, avatarSeconds: sec.avatar });
  // 7) a picture still longer than its cap (one 10 s sentence with no comma) becomes two or more pictures, cut at a
  // comma, pause or just before a small word; the split does not change (owner, 29 Nov: no long clips)
  let split = false;
  if (tokens) {
    const gaps = cutGaps(tokens, fps);
    for (let j = 0; j < merged.length; j++) {
      const s = merged[j];
      if (s.kind !== 'image' || s.end - s.start <= cap.image) continue;
      const n = Math.ceil((s.end - s.start) / (Number(S.imageMax) || 6));
      const cuts = [];
      for (let m = 1; m < n; m++) {
        const goal = s.start + (s.end - s.start) * m / n, from = cuts.length ? cuts[cuts.length - 1] : s.start;
        const g = gaps.filter(x => x.t >= from + minSlot && x.t <= s.end - minSlot * (n - m))
          .sort((x, y) => (x.tier - y.tier) * 0.5 + Math.abs(x.t - goal) - Math.abs(y.t - goal))[0];
        if (g) cuts.push(g.t);
      }
      if (!cuts.length) continue;
      const b = [s.start, ...cuts, s.end];
      merged.splice(j, 1, ...b.slice(0, -1).map((t, q) => ({ ...s, start: t, end: b[q + 1], dur: b[q + 1] - t })));
      j += cuts.length;
      split = true;
    }
  }
  const wordsIn = s => tokens.filter(t => { const m = (t.start + t.end) / 2; return m >= s.start && m < s.end; })
    .map(t => t.w).join(' ').trim();
  return merged.map((s, i) => ({
    i, kind: s.kind, start: r3(s.start), end: r3(s.end), dur: r3(s.end - s.start),
    // after a cut inside a sentence, the text is the words spoken in the new span
    text: trimmed || split ? wordsIn(s) : units.slice(s.a, s.b + 1).map(x => x.text).join(' ').trim(),
    a: s.a, b: s.b,
  }));
}

// Asked vs real split. Percent numbers use the ratio key names (avatar / images / stock).
function summarize(slots, share) {
  const total = slots.reduce((a, s) => a + s.dur, 0) || 1;
  const out = { slots: slots.length, seconds: r3(total), asked: {}, got: {}, count: {}, secondsByKind: {} };
  let maxDiff = 0;
  for (const k of KINDS) {
    const key = k === 'image' ? 'images' : k;
    const list = slots.filter(s => s.kind === k);
    const secs = list.reduce((a, s) => a + s.dur, 0);
    out.asked[key] = r1(share[k] * 100);
    out.got[key] = r1(secs / total * 100);
    out.count[key] = list.length;
    out.secondsByKind[key] = r1(secs);
    maxDiff = Math.max(maxDiff, Math.abs(secs / total - share[k]) * 100);
  }
  out.maxDiff = r1(maxDiff);
  const firstStock = slots.find(s => s.kind === 'stock');
  out.firstStockAt = firstStock ? r1(firstStock.start) : null;
  out.shortestSlot = r3(Math.min(...slots.map(s => s.dur)));
  out.longestSlot = r3(Math.max(...slots.map(s => s.dur)));
  return out;
}

// Every second covered? Returns a list of problems (empty = all good).
function checkCoverage(slots, total) {
  const problems = [];
  if (!Array.isArray(slots) || !slots.length) return ['no slots'];
  if (Math.abs(slots[0].start) > 1e-6) problems.push(`the first slot starts at ${slots[0].start} s, not 0`);
  slots.forEach((s, k) => {
    if (s.i !== k) problems.push(`slot ${k} has i=${s.i}`);
    if (!KINDS.includes(s.kind)) problems.push(`slot ${k} has unknown kind "${s.kind}"`);
    if (!(s.end > s.start)) problems.push(`slot ${k} has no length`);
    if (Math.abs(s.end - s.start - s.dur) > 0.0015) problems.push(`slot ${k}: dur does not match end - start`);
    if (k && Math.abs(slots[k - 1].end - s.start) > 1e-6) problems.push(`gap or overlap between slot ${k - 1} and slot ${k}`);
  });
  if (total != null && slots[slots.length - 1].end + 0.001 < total) {
    problems.push(`the last slot ends at ${slots[slots.length - 1].end} s but the audio runs to ${r3(total)} s`);
  }
  return problems;
}

// Plan a timeline BEFORE a voiceover exists (counts for the screen): fake 4 s sentences.
function simulate(seconds, ratio, opts = {}) {
  const total = Math.max(5, Number(seconds) || 60);
  const units = [];
  for (let t = 0; t < total; t += 4) units.push({ start: t, end: Math.min(total, t + 4), text: '' });
  const { share } = readRatio(ratio);
  const slots = buildSlots(units, { share, hook: opts.hook, shot: opts.shot });
  return { slots, summary: summarize(slots, share) };
}

module.exports = {
  KINDS, DEFAULT_RATIO, DEFAULT_HOOK, DEFAULT_SHOT,
  readRatio, shotSeconds, runLimits, createPicker, balance, trimToMix, buildSlots, summarize, checkCoverage, simulate,
};
