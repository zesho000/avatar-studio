// ============================================================
//  Look at the avatar clips once and decide how to treat them:
//    - keyed:  the background is one plain colour (HeyGen can render green or any solid colour)
//              → remove it with a chroma key and find where the person is (bounding box);
//    - not keyed: a real room or picture behind the person → keep it and use a centre crop.
//  layout.background: "auto" (decide from the picture) | "green" | "#RRGGBB" | "none".
//  First, plain bars around the picture are cut off: HeyGen puts a portrait avatar into a 16:9
//  frame with white side bars; only the picture inside is used.
// ============================================================
const fs = require('fs');
const { probe, grabFrame } = require('./ff');

const SMALL = 160;   // analysis width in pixels

function median(arr) { const a = [...arr].sort((x, y) => x - y); return a[Math.floor(a.length / 2)] || 0; }
const toHex = ([r, g, b]) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
const fromHex = (h) => { const m = String(h).replace('#', ''); return [0, 2, 4].map((i) => parseInt(m.slice(i, i + 2), 16)); };
const evenUp = (v) => Math.ceil(v / 2) * 2;
const evenDown = (v) => Math.floor(v / 2) * 2;

// one flat, colourless colour (white, grey or black), as bars are
function plain(cells) {
  const lo = [255, 255, 255], hi = [0, 0, 0];
  for (const c of cells) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], c[k]); hi[k] = Math.max(hi[k], c[k]); }
  if (!hi.every((v, k) => v - lo[k] <= 12)) return false;
  const mid = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2);
  return Math.max(...mid) - Math.min(...mid) <= 24;
}

// Share of the frame covered by plain bars on each side (small frame, rough).
function roughBars(buf, w) {
  const h = Math.floor(buf.length / (w * 3));
  if (!h) return null;
  const px = (x, y) => { const i = (y * w + x) * 3; return [buf[i], buf[i + 1], buf[i + 2]]; };
  const col = (x) => Array.from({ length: h }, (_, y) => px(x, y));
  const row = (y) => Array.from({ length: w }, (_, x) => px(x, y));
  let L = 0, R = 0, T = 0, B = 0;
  while (L < w / 2 && plain(col(L))) L++;
  while (R < w / 2 && plain(col(w - 1 - R))) R++;
  while (T < h / 2 && plain(row(T))) T++;
  while (B < h / 2 && plain(row(h - 1 - B))) B++;
  return { L: L / w, R: R / w, T: T / h, B: B / h };
}

// Exact bar width in source pixels along a full-resolution strip (n cells across, `depth` deep).
function exactBar(buf, n, depth, fromEnd) {
  const cell = (k, d) => { const i = (d * n + k) * 3; return [buf[i], buf[i + 1], buf[i + 2]]; };
  let k = 0;
  for (; k < n / 2; k++) {
    const idx = fromEnd ? n - 1 - k : k;
    if (!plain(Array.from({ length: depth }, (_, d) => cell(idx, d)))) break;
  }
  return k;
}

// The picture inside plain bars, in source pixels: { x, y, w, h } (the whole frame when there are none).
async function contentArea(file, dur, W, H) {
  const whole = { x: 0, y: 0, w: W, h: H };
  const r1 = roughBars(await grabFrame(file, dur * 0.3, SMALL), SMALL);
  const r2 = roughBars(await grabFrame(file, dur * 0.7, SMALL), SMALL);
  if (!r1 || !r2) return whole;
  // bars count only on both opposite sides and about equal (a centred picture, as HeyGen makes it)
  const pair = (a, b) => a >= 0.02 && b >= 0.02 && Math.abs(a - b) <= 0.03;
  const sideBars = pair(Math.min(r1.L, r2.L), Math.min(r1.R, r2.R));
  const topBars = pair(Math.min(r1.T, r2.T), Math.min(r1.B, r2.B));
  if (!sideBars && !topBars) return whole;
  let L = 0, R = 0, T = 0, B = 0;
  const D = 6;
  for (const f of [0.3, 0.5, 0.7]) {   // three strips; the narrowest bar wins (content may be white too)
    if (sideBars) {
      const s = await grabFrame(file, dur * 0.5, W, 'rgb24', `crop=iw:${D}:0:ih*${f}`);
      const l = exactBar(s, W, D, false), r = exactBar(s, W, D, true);
      L = L ? Math.min(L, l) : l; R = R ? Math.min(R, r) : r;
    }
    if (topBars) {
      const s = await grabFrame(file, dur * 0.5, D, 'rgb24', `crop=${D}:ih:iw*${f}:0,transpose=1`);
      const t = exactBar(s, H, D, false), b = exactBar(s, H, D, true);
      T = T ? Math.min(T, t) : t; B = B ? Math.min(B, b) : b;
    }
  }
  const x0 = evenUp(L ? L + 2 : 0), x1 = evenDown(W - (R ? R + 2 : 0));
  const y0 = evenUp(T ? T + 2 : 0), y1 = evenDown(H - (B ? B + 2 : 0));
  if (x1 - x0 < W * 0.25 || y1 - y0 < H * 0.25) return whole;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// Border of the frame (top band + upper part of the left/right bands): one colour?
function borderColour(buf, w) {
  const h = Math.floor(buf.length / (w * 3));
  if (!h) return null;
  const px = [];
  const bandY = Math.max(2, Math.round(h * 0.08)), bandX = Math.max(2, Math.round(w * 0.06));
  for (let y = 0; y < h * 0.65; y++) {
    for (let x = 0; x < w; x++) {
      if (y >= bandY && x >= bandX && x < w - bandX) continue;
      const i = (y * w + x) * 3;
      px.push([buf[i], buf[i + 1], buf[i + 2]]);
    }
  }
  const med = [0, 1, 2].map((c) => median(px.map((p) => p[c])));
  const close = px.filter((p) => Math.max(Math.abs(p[0] - med[0]), Math.abs(p[1] - med[1]), Math.abs(p[2] - med[2])) <= 30).length;
  return { color: med, share: close / px.length };
}

function keyFilter(color, isGreen, sim, blend) {
  const c = '0x' + toHex(color).slice(1);
  // chromakey compares colour only (good for green, ignores shading); colorkey compares the full RGB colour
  // back to YUV with the BT.709 matrix (the rest of the render uses BT.709)
  const back = 'scale=out_color_matrix=bt709:out_range=tv,format=yuva444p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv';
  if (isGreen) return `chromakey=${c}:${sim ?? 0.12}:${blend ?? 0.06},format=gbrap,despill=type=green:mix=0.6:expand=0.1,${back}`;
  const isBlue = color[2] > color[0] + 40 && color[2] > color[1] + 30;
  if (isBlue) return `chromakey=${c}:${sim ?? 0.12}:${blend ?? 0.06},format=gbrap,despill=type=blue:mix=0.6:expand=0.1,${back}`;
  return `colorkey=${c}:${sim ?? 0.14}:${blend ?? 0.08},${back}`;
}

// Guard: a key may only remove background that touches the frame edge. Transparent pixels that a
// flood fill from the border cannot reach are holes inside the person (white teeth on a white
// background). Checked on several frames; returns the largest hole share found (0 = clean).
async function holeShare(files, filter, durs) {
  const w = 320;
  let worst = 0;
  const shots = [];
  files.slice(0, 3).forEach((f, k) => { const d = durs[k] || 1; for (const p of [0.15, 0.35, 0.55, 0.75, 0.92]) shots.push([f, d * p]); });
  for (const [f, t] of shots) {
    const a = await grabFrame(f, t, w, 'gray', `${filter},alphaextract`);
    const h = Math.floor(a.length / w);
    if (!h) continue;
    const clear = (i) => a[i] < 128;
    const seen = new Uint8Array(w * h);
    const stack = [];
    for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
    for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);
    while (stack.length) {
      const i = stack.pop();
      if (seen[i] || !clear(i)) continue;
      seen[i] = 1;
      const x = i % w, y = (i - x) / w;
      if (x > 0) stack.push(i - 1);
      if (x < w - 1) stack.push(i + 1);
      if (y > 0) stack.push(i - w);
      if (y < h - 1) stack.push(i + w);
    }
    let holes = 0;
    for (let i = 0; i < w * h; i++) if (clear(i) && !seen[i]) holes++;
    worst = Math.max(worst, holes / (w * h));
  }
  return worst;
}

// The part of the frame that moves over a dozen frames (a talking head in front of a still room):
// { x0, y0, x1, y1, kind: 'motion' } in fractions, or null.
async function motionBox(file, dur, cut) {
  const frames = [];
  for (let k = 0; k < 12; k++) {
    const f = await grabFrame(file, dur * (0.05 + 0.9 * k / 11), SMALL, 'gray', cut);
    if (f.length) frames.push(f);
  }
  if (frames.length < 4) return null;
  const n = Math.min(...frames.map((f) => f.length)), w = SMALL, h = Math.floor(n / w);
  const cols = new Array(w).fill(0), rows = new Array(h).fill(0);
  for (let i = 0; i < w * h; i++) {
    let lo = 255, hi = 0;
    for (const f of frames) { lo = Math.min(lo, f[i]); hi = Math.max(hi, f[i]); }
    if (hi - lo > 24) { cols[i % w]++; rows[Math.floor(i / w)]++; }
  }
  const x0 = cols.findIndex((c) => c >= 2), y0 = rows.findIndex((c) => c >= 2);
  if (x0 < 0 || y0 < 0) return null;
  const x1 = w - [...cols].reverse().findIndex((c) => c >= 2), y1 = h - [...rows].reverse().findIndex((c) => c >= 2);
  if ((x1 - x0) * (y1 - y0) > 0.8 * w * h) return null;   // the whole frame moves (camera move): no use
  // the head: the top of the moving area is the top of the head (hair or cap); its width is the moving
  // columns in a band just below that top (above the shoulders)
  const hc = new Array(w).fill(0);
  for (let y = y0; y < Math.min(h, y0 + Math.round(0.2 * h)); y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let lo = 255, hi = 0;
      for (const f of frames) { lo = Math.min(lo, f[i]); hi = Math.max(hi, f[i]); }
      if (hi - lo > 24) hc[x]++;
    }
  }
  const hx0 = hc.findIndex((c) => c >= 2), hx1 = w - [...hc].reverse().findIndex((c) => c >= 2);
  const head = hx0 >= 0 && hx1 > hx0 ? { x0: hx0 / w, x1: hx1 / w, y0: y0 / h } : null;
  return { x0: x0 / w, y0: y0 / h, x1: x1 / w, y1: y1 / h, kind: 'motion', head };
}

// Bounding box of the person after keying (fractions of the frame), over a few frames.
async function personBox(files, filter, durs) {
  let box = null;
  const shots = [];
  files.slice(0, 3).forEach((f, k) => { const d = durs[k] || 1; shots.push([f, d * 0.3], [f, d * 0.75]); });
  for (const [f, t] of shots) {
    const buf = await grabFrame(f, t, SMALL, 'gray', `${filter},alphaextract`);
    const w = SMALL, h = Math.floor(buf.length / w);
    if (!h) continue;
    const cols = new Array(w).fill(0), rows = new Array(h).fill(0);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (buf[y * w + x] > 128) { cols[x]++; rows[y]++; }
    const minCount = 2;
    const x0 = cols.findIndex((c) => c >= minCount), x1 = w - 1 - [...cols].reverse().findIndex((c) => c >= minCount);
    const y0 = rows.findIndex((c) => c >= minCount), y1 = h - 1 - [...rows].reverse().findIndex((c) => c >= minCount);
    if (x0 < 0 || y0 < 0 || x1 <= x0 || y1 <= y0) continue;
    const b = { x0: x0 / w, y0: y0 / h, x1: (x1 + 1) / w, y1: (y1 + 1) / h };
    box = box ? { x0: Math.min(box.x0, b.x0), y0: Math.min(box.y0, b.y0), x1: Math.max(box.x1, b.x1), y1: Math.max(box.y1, b.y1) } : b;
  }
  // a "person" that fills almost the whole frame means the key failed
  if (box && (box.x1 - box.x0) * (box.y1 - box.y0) > 0.9) return null;
  return box;
}

async function analyzeAvatar(files, layout, cacheFile, keySettings = {}) {
  const list = files.filter(Boolean);
  if (!list.length) return null;
  const stamp = list.slice(0, 3).map((f) => { const st = fs.statSync(f); return `${f}:${st.size}:${st.mtimeMs}`; }).join('|');
  const want = `avatar-v8|${stamp}|${layout.background}|${JSON.stringify(keySettings)}`;
  try { const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); if (c.want === want) return c.result; } catch {}

  const infos = await Promise.all(list.slice(0, 3).map(probe));
  const info = infos[0];
  const fullW = info.width || 1920, fullH = info.height || 1080;
  const content = await contentArea(list[0], info.duration || 1, fullW, fullH);
  const cut = content.w !== fullW || content.h !== fullH ? `crop=${content.w}:${content.h}:${content.x}:${content.y}` : '';
  // srcW/srcH: size of the picture actually used (inside any bars)
  const result = { fullW, fullH, content, cut, srcW: content.w, srcH: content.h, keyed: false, keyColor: null, filter: '', box: null, reason: '' };
  const bars = cut ? `bars cut off (picture ${content.w}x${content.h} at ${content.x},${content.y}); ` : '';
  const pre = (f) => (cut ? `${cut}${f ? ',' + f : ''}` : f);
  const bg = String(layout.background || 'auto').toLowerCase();

  if (['none', 'crop', 'off', 'false', 'no'].includes(bg)) {
    result.reason = 'background kept (layout.background = none)';
  } else {
    // measure the border colour on two frames of the first clip
    const samples = [];
    for (const t of [info.duration * 0.25, info.duration * 0.7]) samples.push(borderColour(await grabFrame(list[0], t, SMALL, 'rgb24', pre('')), SMALL));
    const ok = samples.filter(Boolean);
    // a green or blue screen may be partly covered by the person (portrait framing): 60% of the edge is enough
    const keyish = (c) => (c[1] > c[0] + 40 && c[1] > c[2] + 30) || (c[2] > c[0] + 40 && c[2] > c[1] + 30);
    const uniform = ok.length === 2 && ok.every((s) => s.share >= (keyish(s.color) ? 0.6 : 0.9))
      && Math.max(...[0, 1, 2].map((c) => Math.abs(ok[0].color[c] - ok[1].color[c]))) <= 20;
    let color = uniform ? ok[0].color : null;
    if (/^#?[0-9a-f]{6}$/i.test(bg)) color = fromHex(bg);
    else if (bg === 'green' && !color) color = [0, 255, 0];
    if (color) {
      const isGreen = color[1] > color[0] + 40 && color[1] > color[2] + 30;
      result.filter = keyFilter(color, isGreen, keySettings.similarity, keySettings.blend);
      result.box = await personBox(list, pre(result.filter), infos.map((x) => x.duration));
      const holes = result.box ? await holeShare(list, pre(result.filter), infos.map((x) => x.duration)) : 0;
      // where the person is, kept even when the key is refused: used to place crops
      result.placeBox = result.box ? { ...result.box, kind: 'person' } : null;
      if (holes > 0.0002) {
        result.box = null;
        result.filter = '';
        result.plainColor = toHex(color);
        result.reason = `plain background ${toHex(color)} found, but removing it would cut holes inside the person ` +
          `(${(holes * 100).toFixed(2)}% of the frame, e.g. teeth or a white shirt); background kept`;
      } else if (result.box) {
        result.keyed = true;
        result.keyColor = toHex(color);
        result.reason = `plain ${isGreen ? 'green ' : ''}background ${result.keyColor} removed`;
      } else {
        result.filter = '';
        result.reason = 'background colour found but the key did not leave a clear person; background kept';
      }
    } else {
      result.reason = 'no plain background found; background kept (centre crop)';
    }
  }
  // no person box (a real room behind): where the frame moves while talking = the face
  if (!result.placeBox) result.placeBox = await motionBox(list[0], info.duration || 1, pre(''));
  result.reason = bars + result.reason;
  try { fs.writeFileSync(cacheFile, JSON.stringify({ want, result }, null, 1)); } catch {}
  return result;
}

module.exports = { analyzeAvatar };
