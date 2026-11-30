'use strict';
// The owner (29 Nov 2026): a stock clip about X starts where X is said and changes where that sentence ends ("laazmi");
// and "my own number of seconds" per picture. Free, no network.   Run:  node --test src/plan/test/stock-parts.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const N = require('../narration.js');
const T = require('../timeline.js');
const S = require('../subs.js');
const { plan } = require('../index.js');

const SAMPLE = fs.readFileSync(path.join(__dirname, 'sample.srt'), 'utf8');   // 2-minute story, 50 subtitle lines
const srtTime = s => {
  const ms = Math.round(s * 1000), p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
function jobWith(srt, input) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-parts-'));
  fs.mkdirSync(path.join(dir, 'voice'));
  fs.writeFileSync(path.join(dir, 'voice', 'voiceover.srt'), srt);
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify(input));
  return dir;
}
const readJ = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
const CLAUSE_END = /[.!?…,;:—–]["'”’»)\]]*$/;
const lastWordBefore = (tokens, t) => { let w = null; for (const k of tokens) if ((k.start + k.end) / 2 < t) w = k.w; return w; };

test('stockParts: a stock slot is cut at its sentence ends, no clip under 2.5 s, the clips tile the slot', () => {
  const slot = { i: 4, kind: 'stock', start: 10, end: 21.5, text: '' };
  const sentences = [
    { start: 8, end: 10 }, { start: 10, end: 13.2 }, { start: 13.2, end: 14.4 },   // 1.2 s: shares a clip with the next
    { start: 14.4, end: 18.6 }, { start: 18.6, end: 21.5 },
  ];
  const tokens = [{ w: 'An', start: 10.1, end: 10.4 }, { w: 'ambulance', start: 10.4, end: 11 }, { w: 'came.', start: 11, end: 13 },
    { w: 'Quiet.', start: 13.3, end: 14.2 }, { w: 'Doctors', start: 14.5, end: 15 }, { w: 'ran.', start: 15, end: 18 }, { w: 'Then', start: 18.7, end: 19 }, { w: 'silence.', start: 19, end: 20.8 }];
  const parts = S.stockParts(slot, sentences, tokens);
  assert.deepEqual(parts.map(p => [p.start, p.end]), [[10, 13.2], [13.2, 18.6], [18.6, 21.5]]);
  assert.equal(parts[0].text, 'An ambulance came.');
  assert.equal(parts[1].text, 'Quiet. Doctors ran.');
  assert.ok(parts.every(p => p.dur >= 2.5));
  // a slot with one sentence is one clip
  assert.equal(S.stockParts({ start: 0, end: 6, text: 'x' }, [{ start: 0, end: 6 }], []).length, 1);
});

test('plan(): keywords.json has one search per clip ("parts"), clips change only at sentence ends, part 0 = the slot search', async () => {
  const dir = jobWith(SAMPLE, { ratio: { avatar: 20, images: 30, stock: 50 }, images: { mode: 'single' } });
  await plan(dir, { env: {}, provider: 'none', audioSeconds: 117.681 });
  const nar = N.loadNarration(dir, { audio: 117.681 });
  const timeline = readJ(dir, 'plan/timeline.json');
  const kw = readJ(dir, 'plan/keywords.json');
  const stock = timeline.filter(s => s.kind === 'stock');
  assert.deepEqual(kw.map(k => k.i), stock.map(s => s.i));
  const ends = new Set(nar.sentences.map(s => s.end.toFixed(3)));
  let inner = 0;
  for (const k of kw) {
    const s = stock.find(x => x.i === k.i);
    assert.ok(k.parts.length >= 1);
    assert.equal(k.query, k.parts[0].query, 'part 0 is also the slot search (for readers that do not know parts)');
    assert.equal(k.parts[0].start, s.start);
    assert.equal(k.parts[k.parts.length - 1].end, s.end);
    for (let j = 1; j < k.parts.length; j++) {
      inner++;
      assert.equal(k.parts[j].start, k.parts[j - 1].end, 'clips tile the slot');
      assert.ok(ends.has(k.parts[j].start.toFixed(3)), `slot ${k.i}: clip ${j} starts inside a sentence`);
    }
    for (const p of k.parts) {
      assert.ok(p.dur >= 2.5 - 1e-6 && p.query && p.alt.length >= 2 && p.alt.length <= 4);
    }
  }
  assert.ok(inner > 0, 'the sample has stock slots with more than one sentence');
});

test('the timeline never changes a stock clip inside a clause, on short or long voices, any mix', () => {
  const cues = N.parseSrt(SAMPLE);
  const short = cues.filter(c => c.end <= 45);
  for (const list of [short, cues]) {
    const srt = list.map((c, k) => `${k + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join('\n');
    const dir = jobWith(srt, {});
    const nar = N.loadNarration(dir, { audio: list[list.length - 1].end + 0.3 });
    for (const m of [[26, 51, 23], [15, 15, 70], [30, 40, 30], [0, 50, 50], [50, 25, 25], [70, 15, 15]]) {
      const { share } = T.readRatio({ avatar: m[0], images: m[1], stock: m[2] });
      const slots = T.buildSlots(nar.sentences, { share, tokens: nar.tokens, fps: 30 });
      for (let j = 0; j + 1 < slots.length; j++) {
        if (slots[j].kind !== 'stock' && slots[j + 1].kind !== 'stock') continue;
        const w = lastWordBefore(nar.tokens, slots[j].end);
        assert.ok(CLAUSE_END.test(w), `${m.join('/')} (${Math.round(nar.total)} s): a stock cut after "${w}" at ${slots[j].end}`);
      }
    }
  }
});

test('"my own number of seconds" for pictures: 8 s and 10 s are honoured (image parts get long enough)', async () => {
  for (const pace of [8, 10]) {
    const dir = jobWith(SAMPLE, { ratio: { avatar: 0, images: 60, stock: 40 }, images: { mode: 'multiple' }, plan: { subSeconds: pace } });
    await plan(dir, { env: {}, provider: 'none', audioSeconds: 117.681 });
    const pics = readJ(dir, 'plan/prompts.json').map(p => p.dur);
    const avg = pics.reduce((a, b) => a + b, 0) / pics.length;
    assert.ok(Math.abs(avg - pace) <= pace * 0.25, `${pace} s asked, pictures last ${avg.toFixed(1)} s on average`);
  }
});
