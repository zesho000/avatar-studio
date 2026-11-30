'use strict';
// The owner (29 Nov 2026): a stock slot that found no clip showed ONE picture for 16-20 s; "3.6 second ek image".
// fillHoles turns those stock slots into image slots with a new picture about every plan.subSeconds.
// Fake voice, fake browser, fake internet: free, no network.   Run:  node --test src/plan/test/holes.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { fillHoles, backupPrompts } = require('../index.js');
const T = require('../timeline.js');

const srtTime = s => {
  const ms = Math.round(s * 1000), p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
// 12 slots like the 22:07 job (avatar 24 / images 35 / stock 41, a picture every 3.6 s, at most 4.3 s); holes: 2, 3, 10
const SLOTS = [
  ['avatar', 9.4, 'There are forty gallons of drinking water stacked three feet from a row of red gasoline cans.'],
  ['stock', 3.7, 'The folks who stack them there think they are ready.'],
  ['stock', 7.8, 'One hot August afternoon and a slow fuel vapor leak is all it takes to ruin the whole supply of water.'],
  ['stock', 5.4, 'Keep stored water away from gasoline, pesticides, and anywhere the temperature runs hot.'],
  ['image', 5.8, 'The pallet of small bottles against the drywall, the jugs on the metal shelf next to the motor oil.'],
  ['stock', 2.9, 'The lawn mower parked next to the stack.'],
  ['image', 4.2, 'That garage is the worst place in the house.'],
  ['image', 4.6, 'It holds the one supply you cannot live three days without.'],
  ['image', 3.3, 'They watched a prepper video and hit buy.'],
  ['avatar', 6.0, 'Here is where it bites, and here is what to do instead.'],
  ['stock', 8.5, 'Move the water jugs to a cool dark closet inside the house, away from the garage heat and the fuel cans.'],
  ['image', 5.0, 'A cool closet keeps the water fresh for a whole year.'],
];
const HOLES = [2, 3, 10];
const STYLE = { topic: 'storing emergency water', kind: 'explainer', style: 'realistic photo of the thing being explained',
  setting: 'a suburban garage', look: 'muted earthy garage photo, natural light', products: [], characters: [], avoid: '', src: 'llm' };

function job() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holes-'));
  for (const d of ['voice', 'plan']) fs.mkdirSync(path.join(dir, d));
  let t = 0;
  const slots = SLOTS.map(([kind, dur, text], i) => { const s = { i, kind, start: t, end: Math.round((t + dur) * 1000) / 1000, dur, text }; t = s.end; return s; });
  fs.writeFileSync(path.join(dir, 'voice', 'voiceover.srt'), slots.map((s, k) => `${k + 1}\n${srtTime(s.start)} --> ${srtTime(s.end)}\n${s.text}\n`).join('\n'));
  const input = { ratio: { avatar: 24, images: 35, stock: 41 }, images: { mode: 'multiple' },
    plan: { provider: 'auto', subSeconds: 3.6, shot: { imageMin: 2.9, imageMax: 4.3 } } };
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify(input));
  const write = (f, o) => fs.writeFileSync(path.join(dir, 'plan', f), JSON.stringify(o));
  write('timeline.json', slots);
  write('style.json', STYLE);
  write('prompts.json', slots.filter(s => s.kind === 'image').map(s => ({ i: s.i, sub: 0, start: s.start, end: s.end, dur: s.dur, prompt: `old picture ${s.i}`, src: 'llm' })));
  const { share } = T.readRatio(input.ratio);
  write('summary.json', { job: 'holes', madeAt: 'x', timeline: { state: 'made', covered: true, ...T.summarize(slots, share) }, prompts: { state: 'made', count: 5 } });
  return { dir, slots, seconds: t };
}
const read = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, 'plan', f), 'utf8'));
const snapshot = dir => {
  const out = {};
  const walk = d => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else out[path.relative(dir, p)] = fs.readFileSync(p, 'utf8'); } };
  walk(path.join(dir, 'plan'));
  return out;
};
// a fake internet that only counts calls (no key may be used without the yes)
function net() { const calls = []; const f = async url => { calls.push(url); return { ok: false, status: 500, text: async () => '{}' }; }; f.calls = calls; return f; }

test('12 slots, 3 holes: a picture about every 3.6 s, none longer than 4.3 s, unique ids, the mix report updated; a second run changes nothing', async () => {
  const { dir, slots, seconds } = job();
  const before = read(dir, 'prompts.json');
  const f = net();
  const lines = [];
  const opts = { slots: HOLES, env: { OPENROUTER_API_KEY: 'or-key' }, fetchImpl: f, audioSeconds: seconds, onLog: l => lines.push(l) };
  const r = await fillHoles(dir, opts);
  assert.equal(f.calls.length, 0, 'no AI without the yes and no free key: the basic prompts, nothing paid');

  // slot 2 (7.8 s) → 2 x 3.9 s, slot 3 (5.4 s) → 2 x 2.7 s (one 5.4 s picture would be over 4.3), slot 10 (8.5 s) → 2 x 4.25 s
  assert.deepEqual(r.added.map(a => a.id), ['2_0', '2_1', '3_0', '3_1', '10_0', '10_1']);
  assert.deepEqual(r.skipped, []);
  for (const a of r.added) {
    assert.ok(a.dur <= 4.3 + 1 / 30, `${a.id}: ${a.dur} s`);
    assert.ok(a.text && a.prompt && a.src === 'basic', a.id);
    assert.match(a.prompt, /Muted earthy garage photo, natural light, 16:9 landscape frame/, 'the job\'s look');
  }
  for (const i of HOLES) {     // the parts tile the slot exactly
    const p = r.added.filter(a => a.slot === i);
    assert.equal(p[0].start, slots[i].start);
    assert.equal(p[p.length - 1].end, slots[i].end);
    p.slice(1).forEach((x, k) => assert.equal(x.start, p[k].end));
  }
  assert.match(r.added.find(a => a.id === '2_0').text, /^One hot August afternoon/);

  const prompts = read(dir, 'prompts.json');
  const keys = prompts.map(p => `${p.i}_${p.sub}`);
  assert.equal(new Set(keys).size, keys.length, 'ids unique');
  assert.equal(prompts.length, before.length + 6);
  assert.deepEqual(prompts.filter(p => !HOLES.includes(p.i)), before, 'the old pictures are untouched');
  assert.deepEqual(keys, [...keys].sort((a, b) => { const [i, s] = a.split('_').map(Number), [j, t] = b.split('_').map(Number); return i - j || s - t; }));

  const tl = read(dir, 'timeline.json');
  for (const s of tl) {
    if (HOLES.includes(s.i)) assert.deepEqual(s, { ...slots[s.i], kind: 'image', wasStock: true });
    else assert.deepEqual(s, slots[s.i]);
  }
  assert.deepEqual(T.checkCoverage(tl, seconds), []);
  const sum = read(dir, 'summary.json');
  assert.deepEqual(sum.holes.slots, HOLES);
  assert.equal(sum.holes.pictures, 6);
  assert.deepEqual(sum.timeline.asked, { avatar: 24, images: 35, stock: 41 });
  assert.ok(sum.timeline.got.images > 60 && sum.timeline.got.stock < 15, JSON.stringify(sum.timeline.got));
  assert.ok(lines.some(l => /holes: stock slot 3 \(5\.4 s\) has no clip - 2 pictures of about 2\.7 s/.test(l)), lines.join('\n'));

  const snap = snapshot(dir);
  const again = await fillHoles(dir, opts);
  assert.deepEqual(again.added, []);
  assert.deepEqual(again.skipped, HOLES.map(slot => ({ slot, why: 'already filled' })));
  assert.deepEqual(snapshot(dir), snap, 'a second run changes no file');

  const odd = await fillHoles(dir, { ...opts, slots: [0, 4, 99] });
  assert.deepEqual(odd.skipped, [{ slot: 0, why: 'not a stock slot (avatar)' }, { slot: 4, why: 'not a stock slot (image)' }, { slot: 99, why: 'no such slot' }]);
  assert.deepEqual(snapshot(dir), snap);
});

test('with the Gmail accounts: one AI call writes the prompts for the words of each part, $0', async () => {
  const { dir, seconds } = job();
  const asked = [];
  const webAsk = async prompt => {
    asked.push(prompt);
    const items = [...prompt.matchAll(/^ {2}(\d+[a-j]) \| (.+)$/gm)].map(m => ({ id: m[1], prompt: `Close-up of ${m[2].replace(/[.,]/g, '')}` }));
    return { account: 'acc1', answer: { items } };
  };
  const f = net();
  const r = await fillHoles(dir, { slots: HOLES, env: {}, fetchImpl: f, webAsk, audioSeconds: seconds });
  assert.equal(asked.length, 1, 'one batch');
  assert.match(asked[0], /line 2 \(13s-21s\): One hot August afternoon/);
  assert.match(asked[0], /Topic: storing emergency water/, 'the job\'s style.json');
  assert.equal(f.calls.length, 0);
  assert.ok(r.added.every(a => a.src === 'llm'), r.added.map(a => `${a.id} ${a.src}`).join(', '));
  assert.match(r.added.find(a => a.id === '10_1').prompt, /^Close-up of .*garage heat/);
  const sum = read(dir, 'summary.json');
  assert.equal(sum.holes.llm, 6);
  assert.equal(sum.holes.ai.costUsd, 0);
});

test('stopped (signal) before the prompts are written: no file changes', async () => {
  const { dir, seconds } = job();
  const snap = snapshot(dir);
  const stop = new AbortController();
  stop.abort(new Error('the user pressed stop'));
  await assert.rejects(fillHoles(dir, { slots: HOLES, env: {}, audioSeconds: seconds, signal: stop.signal }), /pressed stop/);
  assert.deepEqual(snapshot(dir), snap);
});

// a fake Gemini web that writes a prompt for the words of each part (like the real one), and counts the questions
function fakeWeb() {
  const w = { asked: 0 };
  w.webAsk = async prompt => {
    w.asked++;
    const items = [...prompt.matchAll(/^ {2}(\d+[a-j]) \| (.+)$/gm)].map(m => ({ id: m[1], prompt: `Close-up of ${m[2].replace(/[.,]/g, '')}` }));
    return { account: 'acc1', answer: { items } };
  };
  return w;
}

test('backupPrompts: rows for every stock slot go into prompts.json (backup: true) while stock searches; failed slots flip with no AI, the others\' rows go', async () => {
  const { dir, slots, seconds } = job();
  const STOCK = slots.filter(s => s.kind === 'stock').map(s => s.i);        // 1, 2, 3, 5, 10
  const before = read(dir, 'prompts.json');
  const KEEP = ['timeline.json', 'summary.json'];
  const kept = KEEP.map(f => fs.readFileSync(path.join(dir, 'plan', f), 'utf8'));
  const w = fakeWeb();
  const opts = { env: {}, webAsk: w.webAsk, audioSeconds: seconds };
  const b = await backupPrompts(dir, opts);
  assert.equal(w.asked, 1, 'one AI call for all stock slots');
  assert.deepEqual([...new Set(b.added.map(a => a.slot))], STOCK);
  assert.ok(b.added.every(a => a.src === 'llm' && a.dur <= 4.3 + 1 / 30), JSON.stringify(b.added.map(a => [a.id, a.src, a.dur])));
  assert.deepEqual(KEEP.map(f => fs.readFileSync(path.join(dir, 'plan', f), 'utf8')), kept, 'timeline and summary untouched');
  const withBackup = read(dir, 'prompts.json');
  assert.deepEqual(withBackup.filter(r => !r.backup), before, 'the real pictures are untouched');
  assert.deepEqual(withBackup.filter(r => r.backup).map(r => `${r.i}_${r.sub}`), b.added.map(a => a.id));
  const keys = withBackup.map(r => `${r.i}_${r.sub}`);
  assert.equal(new Set(keys).size, keys.length, 'ids unique: the images part makes img_<i>_<sub>.png for each');

  const snap = snapshot(dir);
  const again = await backupPrompts(dir, opts);
  assert.deepEqual(again.added, []);
  assert.deepEqual(again.skipped, STOCK.map(slot => ({ slot, why: 'backup ready' })));
  assert.deepEqual(snapshot(dir), snap, 'a second backup run changes nothing');

  const asked = w.asked;
  const lines = [];
  const r = await fillHoles(dir, { ...opts, slots: HOLES, onLog: l => lines.push(l) });
  assert.equal(w.asked, asked, 'the failed slots take their backup rows: no AI call');
  assert.deepEqual(r.added.map(a => a.id), ['2_0', '2_1', '3_0', '3_1', '10_0', '10_1']);
  assert.deepEqual(r.added.map(a => a.prompt), b.added.filter(a => HOLES.includes(a.slot)).map(a => a.prompt), 'the same prompts: the early pictures fit');
  assert.ok(lines.some(l => /3 slots from the backup, 0 asked; 2 backup pictures dropped/.test(l)), lines.join('\n'));
  const after = read(dir, 'prompts.json');
  assert.ok(after.every(r => !('backup' in r)), 'no backup rows left: flipped ones lost the flag, the others (slots 1 and 5 got a clip) are gone');
  assert.deepEqual(after.filter(r => HOLES.includes(r.i)).map(r => r.prompt), r.added.map(a => a.prompt));
  assert.deepEqual(after.filter(r => !HOLES.includes(r.i)), before);
  const tl = read(dir, 'timeline.json');
  assert.deepEqual(tl.filter(s => s.wasStock).map(s => s.i), HOLES, 'only the failed slots are flipped');
  assert.deepEqual(tl.filter(s => s.kind === 'stock').map(s => s.i), [1, 5]);
});

test('fillHoles with slots: [] after a backup (every clip found): only the backup rows go; timeline and summary stay', async () => {
  const { dir, seconds } = job();
  const before = read(dir, 'prompts.json');
  const KEEP = ['timeline.json', 'summary.json'];
  const kept = KEEP.map(f => fs.readFileSync(path.join(dir, 'plan', f), 'utf8'));
  const opts = { env: {}, webAsk: fakeWeb().webAsk, audioSeconds: seconds };
  await backupPrompts(dir, opts);
  assert.ok(read(dir, 'prompts.json').some(r => r.backup));
  const r = await fillHoles(dir, { ...opts, slots: [] });
  assert.deepEqual(r, { added: [], skipped: [] });
  assert.deepEqual(read(dir, 'prompts.json'), before);
  assert.deepEqual(KEEP.map(f => fs.readFileSync(path.join(dir, 'plan', f), 'utf8')), kept);
  const snap = snapshot(dir);
  await fillHoles(dir, { ...opts, slots: [] });
  assert.deepEqual(snapshot(dir), snap, 'nothing left to clean: no file changes');
});

test('backup rows that no longer fit (the picture pace changed) are not used: the AI writes them again', async () => {
  const { dir, seconds } = job();
  const w = fakeWeb();
  const opts = { env: {}, webAsk: w.webAsk, audioSeconds: seconds };
  await backupPrompts(dir, opts);
  const input = JSON.parse(fs.readFileSync(path.join(dir, 'input.json'), 'utf8'));
  input.plan.subSeconds = 2;
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify(input));
  const asked = w.asked;
  const r = await fillHoles(dir, { ...opts, slots: HOLES });
  assert.equal(w.asked, asked + 1, 'asked again');
  assert.equal(r.added.filter(a => a.slot === 2).length, 4, 'a picture every 2 s now');
  assert.ok(read(dir, 'prompts.json').every(x => !x.backup));
});

test('backupPrompts stopped (signal, every clip was found): nothing written', async () => {
  const { dir, seconds } = job();
  const snap = snapshot(dir);
  const stop = new AbortController();
  stop.abort(new Error('every clip found'));
  await assert.rejects(backupPrompts(dir, { env: {}, webAsk: fakeWeb().webAsk, audioSeconds: seconds, signal: stop.signal }), /every clip found/);
  assert.deepEqual(snapshot(dir), snap);
});
