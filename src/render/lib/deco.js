// ============================================================
//  Small still pictures used by the avatar layouts, drawn once with ffmpeg (no Python needed):
//  rounded-box mask, circle mask, frame / ring, soft drop shadow. Cached by their size.
// ============================================================
const fs = require('fs');
const path = require('path');
const { ffmpeg } = require('./ff');

const hex = (c, d = 'FFFFFF') => { const m = String(c || '').replace('#', '').match(/^[0-9a-fA-F]{6}$/); return m ? m[0].toUpperCase() : d; };
const rgb = (c) => { const h = hex(c); return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]; };

// coverage (0..1) of a rounded box centred at (cx,cy), half size (hw,hh), corner radius r
const cover = (cx, cy, hw, hh, r) =>
  `clip(0.5-(hypot(max(abs(X+0.5-${cx})-(${hw}-${r}),0),max(abs(Y+0.5-${cy})-(${hh}-${r}),0))-${r}),0,1)`;

// several clips may ask for the same picture at once: draw it only once
const inflight = new Map();
function draw(file, w, h, filter) {
  if (fs.existsSync(file)) return Promise.resolve(file);
  if (!inflight.has(file)) {
    inflight.set(file, (async () => {
      const tmp = file.replace(/\.png$/, `.${process.pid}-${Math.random().toString(36).slice(2, 8)}.tmp.png`);
      await ffmpeg(['-f', 'lavfi', '-i', `color=c=black:s=${w}x${h}`, '-filter_complex', filter, '-frames:v', '1', tmp]);
      fs.renameSync(tmp, file);
      return file;
    })().finally(() => inflight.delete(file)));
  }
  return inflight.get(file);
}

// grey mask: white inside the shape (rounded box; a circle is a box with r = w/2)
function mask(dir, w, h, r) {
  return draw(path.join(dir, `mask_${w}x${h}_r${r}.png`), w, h,
    `[0:v]format=gray,geq=lum='255*${cover(w / 2, h / 2, w / 2, h / 2, r)}'`);
}

// frame line of width t around a w x h shape (the picture is (w+2t) x (h+2t))
function ring(dir, w, h, r, t, color) {
  const W = w + 2 * t, H = h + 2 * t;
  const [R, G, B] = rgb(color);
  const outer = cover(W / 2, H / 2, W / 2, H / 2, r + t);
  const inner = cover(W / 2, H / 2, w / 2, h / 2, r);
  return draw(path.join(dir, `ring_${w}x${h}_r${r}_t${t}_${hex(color)}.png`), W, H,
    `[0:v]format=rgba,geq=r=${R}:g=${G}:b=${B}:a='255*clip(${outer}-${inner},0,1)'`);
}

// soft shadow of the shape; the picture is (w+2p) x (h+2p), shape centred
function shadow(dir, w, h, r, p, blur, opacity) {
  const W = w + 2 * p, H = h + 2 * p;
  return draw(path.join(dir, `shadow_${w}x${h}_r${r}_p${p}_b${blur}_o${opacity}.png`), W, H,
    `[0:v]format=gray,geq=lum='255*${opacity}*${cover(W / 2, H / 2, w / 2, h / 2, r)}',gblur=sigma=${blur}[a];` +
    `color=c=black:s=${W}x${H},format=rgba[c];[c][a]alphamerge`);
}

module.exports = { mask, ring, shadow, hex };
