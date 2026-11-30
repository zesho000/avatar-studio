// ============================================================
//  Where the avatar goes on the canvas for each layout, and which part of the avatar clip is used.
//    full    the avatar fills the screen (a removed background is replaced by the picture)
//    corner  small avatar in a corner over the picture: a rounded box, or the cut-out person
//            standing on the bottom edge when the background was removed
//    side    split screen: picture on one side, avatar on the other
//    circle  round avatar bubble in a corner
//    box     rounded box in a corner with its own shape (boxRatio 1 = square, 16/9 = wide); used by mix
//  A per-slot layout name "kind@position" (from the mix playlist) sets the corner or side for that slot
//  only: circle@top-left, corner@bottom-right, side@left, half@left (side at 50%), square@bottom-left,
//  wide@top-right. See layoutFor().
//  All sizes scale with the canvas (numbers below are for 1920x1080).
// ============================================================
const even = (v) => Math.max(2, Math.round(v / 2) * 2);
const evenDown = (v) => Math.max(2, Math.floor(v / 2) * 2);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// largest rect with aspect `ar` inside sw x sh; horizontal centre cx, vertical bias (0 = top, 0.5 = centre)
function fitCrop(sw, sh, ar, cx = sw / 2, bias = 0.15) {
  let cw, ch;
  if (sw / sh > ar) { ch = sh; cw = sh * ar; } else { cw = sw; ch = sw / ar; }
  cw = evenDown(Math.min(sw, cw)); ch = evenDown(Math.min(sh, ch));
  return { w: cw, h: ch, x: evenDown(clamp(cx - cw / 2, 0, sw - cw)), y: evenDown(clamp((sh - ch) * bias, 0, sh - ch)) };
}

function geometry(s, av) {
  const { width: W, height: H } = s.canvas;
  const L = s.layout;
  const base = Math.min(W, H);
  const m = even(base * 0.04);
  const sw = av?.srcW || 1920, sh = av?.srcH || 1080;
  const keyed = !!av?.keyed;
  const box = av?.box || null;
  const right = L.corner.endsWith('right');
  const top = L.corner.startsWith('top');
  const place = (w, h) => ({ x: right ? W - m - w : m, y: top ? m : H - m - h });
  const decoSizes = { border: L.border ? Math.max(2, Math.round(base * 0.004)) : 0, shadowPad: even(base * 0.03), shadowBlur: Math.round(base * 0.012), shadowY: Math.round(base * 0.008) };
  const g = { layout: L.avatar, keyed, W, H, margin: m, keepout: null, ...decoSizes };

  // where the person is: the keyed box, else a box from a plain background (key refused), else the moving face
  const pb = box ? { ...box, kind: 'person' } : av?.placeBox || null;
  // a real room: the head (top of hair or cap, and its width) from the motion analysis
  const head = !box && pb?.head ? { cx: ((pb.head.x0 + pb.head.x1) / 2) * sw, w: (pb.head.x1 - pb.head.x0) * sw, top: pb.head.y0 * sh } : null;
  // the crop starts a little above the head (6% of the crop), never above the clip's top
  const headTop = (h) => Math.floor(clamp(head.top - h * 0.06, 0, sh - h) / 2) * 2;
  const person = pb ? (() => {
    const box = pb;
    const x0 = clamp(box.x0 - 0.04, 0, 1) * sw, x1 = clamp(box.x1 + 0.04, 0, 1) * sw;
    const y0 = clamp(box.y0 - 0.03, 0, 1) * sh, y1 = clamp(box.y1, 0, 1) * sh;
    return { x: even(x0), y: even(y0), w: Math.min(sw - even(x0), even(x1 - x0)), h: Math.min(sh - even(y0), even(y1 - y0)) };
  })() : null;

  if (L.avatar === 'full' || L.avatar === 'fill') {
    // fill (full inside mix): always covers the whole screen; the crop keeps the clip's top edge, so the head is never cut
    g.layout = 'full';
    g.fillTop = L.avatar === 'fill';
    // a plain background that was kept: no crop at all, the whole person at full height on that colour
    g.fillPad = g.fillTop && !keyed && av?.plainColor ? av.plainColor : null;
    // a real room: cover the screen, window centred on the moving face (else 30% of the clip height)
    const s = Math.max(W / sw, H / sh), extra = sh * s - H;
    const want = pb?.kind === 'person' ? (pb.y0 - 0.04) * sh * s
      : head ? (head.top / sh - 0.04) * sh * s
      : (pb ? ((pb.y0 + pb.y1) / 2) * sh * s : 0.3 * sh * s) - H / 2;
    g.fillFrac = extra > 0 ? Math.min(1, Math.max(0, want / extra)) : 0;
    g.contain = !g.fillTop && !keyed && Math.abs((sw / sh) / (W / H) - 1) > 0.25;   // e.g. a portrait clip on a landscape canvas
  } else if ((L.avatar === 'corner' || L.avatar === 'box') && keyed && person) {
    // (box: a removed background gives the same cut-out person as corner, on the box's side)
    // cut-out person standing on the bottom edge (a removed background always sits at the bottom)
    let ph = even(base * (L.size || 58) / 100);
    let pw = even(person.w * ph / person.h);
    if (pw > W * 0.45) { pw = even(W * 0.45); ph = even(person.h * pw / person.w); }
    const x = right ? W - m - pw : m;
    g.crop = person;
    g.out = { x, y: H - ph, w: pw, h: ph };
    g.keepout = { x0: x - m / 2, y0: H - ph, x1: x + pw + m / 2, y1: H };
  } else if (L.avatar === 'corner') {
    const bh = even(base * (L.size || 40) / 100), bw = even(bh * 0.8);
    const cx = head ? head.cx : person ? person.x + person.w / 2 : sw / 2;
    // head and chest: the upper ~78% of the clip (HeyGen frames the head in the upper third)
    const top = Math.round(sh * 0.03);
    g.crop = fitCrop(sw, Math.round(sh * 0.78), 0.8, cx, 0);
    g.crop.y = head ? headTop(g.crop.h) : evenDown(Math.min(sh - g.crop.h, top));
    g.box = { ...place(bw, bh), w: bw, h: bh };
    g.radius = Math.round(bw * 0.07);
    g.fill = keyed ? L.fill : null;
    g.keepout = { x0: g.box.x - m / 2, y0: g.box.y - m / 2, x1: g.box.x + bw + m / 2, y1: g.box.y + bh + m / 2 };
  } else if (L.avatar === 'box') {
    // square (about 38% of the short side) or wide 16:9 (about 62% wide); the whole head inside, as in circle
    const r = L.boxRatio || 1;
    const bw = even(base * (r >= 1.5 ? 0.62 : 0.38)), bh = even(bw / r);
    const cx = head ? head.cx : person ? person.x + person.w / 2 : sw / 2;
    if (r < 1.5 && head) {
      const q = even(clamp(head.w * 2.2, sh * 0.6, Math.min(sh, sw)));
      g.crop = { w: q, h: q, x: even(clamp(cx - q / 2, 0, sw - q)), y: headTop(q) };
    } else {
      // wide: the clip's own 16:9 frame (no zoom on a 16:9 clip); square without a head box: from the top
      g.crop = fitCrop(sw, r < 1.5 ? Math.round(sh * 0.78) : sh, r, cx, 0);
      g.crop.x = Math.min(g.crop.x, sw - g.crop.w);   // a full-width crop must start at 0 (evenDown gives 2)
      g.crop.y = head ? headTop(g.crop.h) : evenDown(Math.min(sh - g.crop.h, pb?.kind === 'person' ? Math.max(0, person.y - sh * 0.03) : Math.round(sh * 0.03)));
    }
    g.layout = 'corner';
    g.box = { ...place(bw, bh), w: bw, h: bh };
    g.radius = Math.round(Math.min(bw, bh) * 0.07);
    g.fill = keyed ? L.fill : null;
    g.keepout = { x0: g.box.x - m / 2, y0: g.box.y - m / 2, x1: g.box.x + bw + m / 2, y1: g.box.y + bh + m / 2 };
  } else if (L.avatar === 'circle') {
    const d = even(base * (L.size || 34) / 100);
    // a wider square than the face (head, ears and shoulders) so the round edge never cuts the head
    // a real room: about 2.2 head widths (cap, ears, beard and some room around), from just above the head
    const q = head ? even(clamp(head.w * 2.2, sh * 0.6, Math.min(sh, sw))) : even(Math.min(sh * 0.74, sw));
    const cx = head ? head.cx : person ? person.x + person.w / 2 : sw / 2;
    // the whole head in the bubble: from the person's top or the head's top, else centred on the moving area
    const y = pb?.kind === 'person' ? person.y - sh * 0.06 : head ? head.top - q * 0.06 : pb ? ((pb.y0 + pb.y1) / 2) * sh - q * 0.45 : sh * 0.04;
    g.crop = { w: q, h: q, x: even(clamp(cx - q / 2, 0, sw - q)), y: even(clamp(y, 0, sh - q)) };
    g.box = { ...place(d, d), w: d, h: d };
    g.radius = d / 2;
    g.border = L.border ? Math.max(3, Math.round(base * 0.007)) : 0;
    g.fill = keyed ? L.fill : null;
    g.keepout = { x0: g.box.x - m / 2, y0: g.box.y - m / 2, x1: g.box.x + d + m / 2, y1: g.box.y + d + m / 2 };
  } else if (L.avatar === 'side') {
    const portrait = H > W;
    if (!portrait) {
      const aw = even(W * L.sideWidth / 100), vw = W - aw;
      const onRight = L.side !== 'left';
      g.panel = { x: onRight ? vw : 0, y: 0, w: aw, h: H };
      g.vis = { x: onRight ? 0 : aw, y: 0, w: vw, h: H };
    } else {
      const ah = even(H * L.sideWidth / 100), vh = H - ah;
      const onBottom = !['top', 'left'].includes(L.side);
      g.panel = { x: 0, y: onBottom ? vh : 0, w: W, h: ah };
      g.vis = { x: 0, y: onBottom ? 0 : ah, w: W, h: vh };
    }
    if (keyed && person) {
      let ph = even(g.panel.h * 0.9);
      let pw = even(person.w * ph / person.h);
      if (pw > g.panel.w * 0.96) { pw = even(g.panel.w * 0.96); ph = even(person.h * pw / person.w); }
      g.crop = person;
      g.out = { x: even((g.panel.w - pw) / 2), y: g.panel.h - ph, w: pw, h: ph };   // inside the panel
    } else {
      g.crop = fitCrop(sw, sh, g.panel.w / g.panel.h, head ? head.cx : person ? person.x + person.w / 2 : sw / 2, 0.15);
      if (head) g.crop.y = headTop(g.crop.h);
    }
    g.keepout = { x0: g.panel.x, y0: g.panel.y, x1: g.panel.x + g.panel.w, y1: g.panel.y + g.panel.h };
  }
  return g;
}

// the layout settings for one slot: a plain name ("corner") uses the job's own corner/side settings;
// "kind@position" (the mix playlist) sets them for that slot only
function layoutFor(L, name = 'full') {
  const [kind, pos] = String(name || 'full').split('@');
  if (!pos) return { ...L, avatar: kind };
  if (kind === 'side') return { ...L, avatar: 'side', side: pos };
  if (kind === 'half') return { ...L, avatar: 'side', side: pos, sideWidth: 50 };
  if (kind === 'square' || kind === 'wide') return { ...L, avatar: 'box', corner: pos, boxRatio: kind === 'square' ? 1 : 16 / 9 };
  return { ...L, avatar: kind, corner: pos };
}

module.exports = { geometry, layoutFor };
