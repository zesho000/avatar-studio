'use strict';
// A followed channel's pace (29 Nov 2026): the screen sends plan.subSeconds / plan.hook / plan.shot from the channel's
// seconds per shot; the video has to land on that pace, the mix and the opening avatar stay, and a stock clip still only
// changes at a full stop or comma. Very short voices: split trials + a plain warning. Free, no network.
// Run:  node --test src/plan/test/channel-pace.test.js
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
const cues = N.parseSrt(SAMPLE);
const sampleEnd = cues[cues.length - 1].end;
const srtTime = s => {
  const ms = Math.round(s * 1000), p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
// the same sums as refPace() in public/app.js
const n = x => Math.round(Math.min(30, Math.max(2, x)) * 10) / 10;
const channel = (s, av = s) => ({
  subSeconds: s, hook: { cutSeconds: n(s), avatarOpenSeconds: n(av) },
  shot: { imageMin: n(0.8 * s), imageMax: n(1.2 * s), stockMin: n(0.8 * s), stockMax: n(1.2 * s), avatarMin: n(0.8 * av), avatarMax: n(1.2 * av), minSeconds: n(0.8 * Math.min(s, av)) },
});

function job({ times = 1, upTo = Infinity, ratio, extra = {} }) {
  const all = [];
  for (let r = 0; r < times; r++) for (const c of cues) if (c.end <= upTo) all.push([c.start + r * (sampleEnd + 0.6), c.end + r * (sampleEnd + 0.6), c.text]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'channel-pace-'));
  fs.mkdirSync(path.join(dir, 'voice'));
  fs.writeFileSync(path.join(dir, 'voice', 'voiceover.srt'), all.map((c, k) => `${k + 1}\n${srtTime(c[0])} --> ${srtTime(c[1])}\n${c[2]}\n`).join('\n'));
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify({ ratio, images: { mode: 'multiple' }, plan: extra }));
  return { dir, seconds: all[all.length - 1][1] + 0.3 };
}
const readJ = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, 'plan', f), 'utf8'));
const CLAUSE_END = /[.!?…,;:—–]["'”’»)\]]*$/;

test('a followed channel: the 8-minute video lands on its pace (3.9 s and 7.5 s), mix and opening avatar kept', async () => {
  for (const [s, av, mix, slack] of [[3.9, 3.6, [23, 40, 37], 0.4], [7.5, 7.5, [30, 40, 30], 0.6]]) {
    const { dir, seconds } = job({ times: 4, ratio: { avatar: mix[0], images: mix[1], stock: mix[2] }, extra: channel(s, av) });
    const sum = await plan(dir, { env: {}, provider: 'none', audioSeconds: seconds });
    const tl = readJ(dir, 'timeline.json'), pics = readJ(dir, 'prompts.json'), kw = readJ(dir, 'keywords.json');
    const shots = pics.length + kw.reduce((a, k) => a + k.parts.length, 0) + tl.filter(x => x.kind === 'avatar').length;
    const perShot = seconds / shots;
    assert.ok(Math.abs(perShot - s) <= slack, `channel ${s} s: the video cuts every ${perShot.toFixed(2)} s`);
    assert.ok(sum.timeline.maxDiff <= 1, `mix off by ${sum.timeline.maxDiff}`);
    assert.equal(tl[0].kind, 'avatar');
    // a stock clip still only changes at a full stop or comma
    const nar = N.loadNarration(dir, { audio: seconds, maxSentenceSeconds: 12 });
    const lastWord = t => { let w = null; for (const k of nar.tokens) if ((k.start + k.end) / 2 < t) w = k.w; return w; };
    for (let j = 0; j + 1 < tl.length; j++) {
      if (tl[j].kind === 'stock' || tl[j + 1].kind === 'stock') assert.ok(CLAUSE_END.test(lastWord(tl[j].end)), `stock cut after "${lastWord(tl[j].end)}"`);
    }
    for (const k of kw) for (const p of k.parts.slice(1)) assert.ok(CLAUSE_END.test(lastWord(p.start)), `stock clip change after "${lastWord(p.start)}"`);
  }
});

test('a slow channel keeps long stock clips: a sentence end only cuts a clip when that is closer to the pace', () => {
  const slot = { start: 0, end: 8.2, text: '' };
  const sentences = [{ start: 0, end: 3 }, { start: 3, end: 8.2 }];
  assert.equal(S.stockParts(slot, sentences, [], { minSeconds: 2.5, target: 7.5 }).length, 1, '7.5 s channel: one 8.2 s clip');
  assert.equal(S.stockParts(slot, sentences, [], { minSeconds: 2.5 }).length, 2, 'no channel: a clip per sentence');
});

test('a very short voice (20 s): cutting a part in two gets close to the mix; when it cannot, the plan says so', async () => {
  const { dir, seconds } = job({ upTo: 20.5, ratio: { avatar: 30, images: 40, stock: 30 } });
  const sum = await plan(dir, { env: {}, provider: 'none', audioSeconds: seconds });
  assert.ok(sum.timeline.maxDiff <= 3, `30/40/30 on ${Math.round(seconds)} s is off by ${sum.timeline.maxDiff}`);
  const kinds = new Set(readJ(dir, 'timeline.json').map(s => s.kind));
  assert.deepEqual([...kinds].sort(), ['avatar', 'image', 'stock'], 'all three kinds are in the video');
  // whenever the mix is more than 2 points off, summary.json and the log say why
  for (const mix of [[30, 40, 30], [60, 20, 20]]) {
    const j = job({ upTo: 20.5, ratio: { avatar: mix[0], images: mix[1], stock: mix[2] } });
    const s = await plan(j.dir, { env: {}, provider: 'none', audioSeconds: j.seconds });
    const warned = s.warnings.some(w => /too short for this split/.test(w));
    assert.equal(warned, s.timeline.maxDiff > 2, `${mix.join('/')}: off ${s.timeline.maxDiff}, warning ${warned}`);
    if (warned) assert.match(fs.readFileSync(path.join(j.dir, 'log.txt'), 'utf8'), /too short for this split/);
  }
});
