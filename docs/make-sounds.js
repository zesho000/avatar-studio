#!/usr/bin/env node
// Makes the two sounds the tool plays (public/sounds/done.wav and problem.wav) from plain notes: no sample from anywhere
// else, so there is nothing to license. Change a note or a length below, run it again, and the tool plays the new sound.
//   node docs/make-sounds.js
// done    = a bright C E G C run, twice (a video is ready)
// problem = a lower A then E, twice (a video failed or waits for your OK)
// 22,050 Hz, 16 bit, mono: about 90 KB each.
'use strict';
const fs = require('fs');
const path = require('path');

const RATE = 22050;
const shape = { triangle: p => 2 * Math.abs(2 * (p - Math.floor(p + 0.5))) - 1, sine: p => Math.sin(2 * Math.PI * p) };

function wav(notes, wave, ring, peak) {
  const out = new Float64Array(Math.ceil(RATE * (notes[notes.length - 1][1] + ring + 0.15)));
  for (const [hz, at] of notes) {
    const from = Math.round(at * RATE);
    for (let i = 0, n = Math.round(ring * RATE); i < n; i++) {
      const t = i / RATE;
      out[from + i] += shape[wave](hz * t) * Math.min(1, t / 0.02) * Math.pow(0.0001, t / ring);   // 20 ms in, then fades away
    }
  }
  let top = 0; for (const v of out) top = Math.max(top, Math.abs(v));
  const buf = Buffer.alloc(44 + out.length * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + out.length * 2, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(RATE, 24); buf.writeUInt32LE(RATE * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(out.length * 2, 40);
  out.forEach((v, i) => buf.writeInt16LE(Math.round((v / top) * peak * 32767), 44 + i * 2));
  return buf;
}

const dir = path.join(__dirname, '..', 'public', 'sounds');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'done.wav'), wav([[523.25, 0], [659.25, 0.17], [783.99, 0.34], [1046.5, 0.51], [523.25, 1.1], [659.25, 1.27], [783.99, 1.44], [1046.5, 1.61]], 'triangle', 0.55, 0.9));
fs.writeFileSync(path.join(dir, 'problem.wav'), wav([[440, 0], [329.63, 0.25], [440, 0.9], [329.63, 1.15]], 'sine', 0.7, 0.85));
console.log(`wrote ${path.join(dir, 'done.wav')} and problem.wav`);
