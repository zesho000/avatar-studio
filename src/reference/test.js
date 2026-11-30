'use strict';
// Free offline tests: a fake yt-dlp (a small Node script) hands out tiny local sample videos made with ffmpeg;
// ffmpeg/ffprobe run for real on them. No network, no paid call (fetch is a mock; the real fetch throws).
//   node src/reference/test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const R = require('./index.js');
const L = require('./look.js');
const M = require('./media.js');
const GW = require('./gemini-web.js');
const S = require('./shots.js');

// any real network call fails the test run
globalThis.fetch = async () => { throw new Error('network is off in tests'); };
// the real Gemini web step never runs in tests: by default it answers "no account" (tests pass their own mock)
const realAnalyze = GW.analyzeWithGemini;
GW.analyzeWithGemini = async () => { throw new GW.GeminiWebError('no_account', 'no ready Gemini account (tests)'); };
GW.askJsonWithGemini = async () => { throw new GW.GeminiWebError('no_account', 'no ready Gemini account (tests)'); };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'reference-test-'));
const ROOT = path.join(TMP, 'references');
const FAKE = path.join(TMP, 'fake-ytdlp.js');
const COUNT = path.join(TMP, 'ytdlp-calls.txt');
const KEY = 'sk-or-test-SECRET-123456';
const BINS = { ytdlp: [process.execPath, FAKE] };
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

// ---------- fixtures ----------
function makeSample(file, colours, segSec, size) {
  const parts = colours.map((c, k) => `color=c=${c}:s=${size}:d=${segSec}:r=25[s${k}]`).join(';');
  const cat = colours.map((_, k) => `[s${k}]`).join('') + `concat=n=${colours.length}:v=1:a=0[v]`;
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-filter_complex', `${parts};${cat}`,
    '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
  if (r.status !== 0) throw new Error(`ffmpeg could not make the test sample: ${r.stderr}`);
}
// 16:9, 5 shots of 2 s (4 cuts) and 9:16, 3 shots of 3 s (2 cuts)
const WIDE = path.join(TMP, 'wide.mp4');
const TALL = path.join(TMP, 'tall.mp4');
makeSample(WIDE, ['red', 'blue', 'white', 'black', 'yellow'], 2, '320x180');
makeSample(TALL, ['white', 'black', 'red'], 3, '180x320');

// shot-type videos: P a "presenter" (a still picture with a moving mouth), S a split (another talking picture on the
// left half, moving footage on the right), Q a second talking angle (shown twice, less than P), M moving footage (a
// panning pattern), A a re-used still picture (not alive), R / B plain colour stills.
function makeShots(file, segs) {
  const talk = (base, w, i, x) => `${base}[a${i}];color=c=white:s=${w / 5}x30:r=25[m${i}];[a${i}][m${i}]overlay=x='${x}+${w / 16}*sin(t*9)':y=90:shortest=1`;
  // every footage segment pans from its own place (real b-roll does not repeat frame for frame)
  const pan = (w, d, i) => `testsrc=s=1280x180:d=${d}:r=25,crop=${w}:180:x='mod(t*200+${i * 137}\\,${1280 - w})'`;
  const seg = ([k, d], i) => ({
    P: () => `${talk(`smptebars=s=320x180:d=${d}:r=25`, 320, i, 130)}[s${i}]`,
    Q: () => `${talk(`pal75bars=s=320x180:d=${d}:r=25`, 320, i, 130)}[s${i}]`,
    S: () => `${talk(`rgbtestsrc=s=160x180:d=${d}:r=25`, 160, i, 60)}[l${i}];${pan(160, d, i)}[r${i}];[l${i}][r${i}]hstack[s${i}]`,
    M: () => `${pan(320, d, i)}[s${i}]`,
    A: () => `pal75bars=s=320x180:d=${d}:r=25[s${i}]`,
    R: () => `color=c=0x884422:s=320x180:d=${d}:r=25[s${i}]`,
    B: () => `color=c=0x224488:s=320x180:d=${d}:r=25[s${i}]`,
  })[k]();
  const fc = segs.map(seg).join(';') + ';' + segs.map((_, i) => `[s${i}]`).join('') + `concat=n=${segs.length}:v=1:a=0,format=yuv420p[v]`;
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-filter_complex', fc, '-map', '[v]', '-c:v', 'libx264', file]);
  if (r.status !== 0) throw new Error(`ffmpeg could not make the shot-type sample: ${r.stderr}`);
}
// 42 s: presenter full 9 s, split 9 s, stills 8 s, moving 12 s + the second angle 4 s
const MIXED = path.join(TMP, 'mixed.mp4');
makeShots(MIXED, [['P', 3], ['M', 4], ['S', 3], ['Q', 2], ['R', 4], ['P', 3], ['M', 4], ['S', 3], ['B', 4], ['Q', 2], ['P', 3], ['S', 3], ['M', 4]]);
const NONE = path.join(TMP, 'none.mp4');
makeShots(NONE, [['M', 4], ['A', 3], ['R', 3], ['M', 4], ['A', 3], ['B', 3], ['M', 4], ['A', 3]]);
// two short parts that show the presenter (full and split) only once each
const PART1 = path.join(TMP, 'part1.mp4');
const PART2 = path.join(TMP, 'part2.mp4');
makeShots(PART1, [['P', 3], ['M', 4], ['S', 3], ['R', 3]]);
makeShots(PART2, [['S', 3], ['R', 1], ['M', 4], ['P', 3], ['B', 3]]);

const LIST = {
  channel: 'Test Channel', title: 'Test Channel - Videos',
  entries: [
    { id: 'vid_long1', title: 'Deep ocean mystery', duration: 900, url: 'https://www.youtube.com/watch?v=vid_long1' },
    { id: 'vid_short', title: 'A short', duration: 45, url: 'https://www.youtube.com/shorts/vid_short' },
    { id: 'vid_live', title: 'Live now', duration: null, live_status: 'is_live' },
    { id: 'vid_long2', title: 'Lost city found', duration: 1200 },
    { id: 'vid_trail', title: 'Trailer', duration: 95 },
    { id: 'vid_long3', title: 'The last volcano', duration: 600 },
    { id: 'vid_long4', title: 'Spare video', duration: 700 },
  ],
};
fs.writeFileSync(path.join(TMP, 'list.json'), JSON.stringify(LIST));
// the same channel with view counts (for pick: 'top')
const TOP_LIST = path.join(TMP, 'list-top.json');
fs.writeFileSync(TOP_LIST, JSON.stringify({ ...LIST, entries: LIST.entries.map(e => ({ ...e, view_count: { vid_long1: 10, vid_long2: 900, vid_short: 99999, vid_trail: 50, vid_long3: 300, vid_long4: 5000 }[e.id] })) }));
fs.writeFileSync(path.join(TMP, 'playlist.json'), JSON.stringify({ title: 'Best of the Sea', channel: 'Sea Channel', channel_url: 'https://www.youtube.com/@SeaChannel',
  entries: [{ id: 'pl_vid_001', title: 'One', duration: 400 }, { id: 'pl_vid_002', title: '[Private video]' }, { id: 'pl_vid_003', title: 'Three', duration: 500 }, { id: 'pl_vid_004', title: 'Four', duration: 600 }] }));
const SUBS = path.join(TMP, 'ytdlp-subs.txt');
fs.writeFileSync(FAKE, `'use strict';
const fs = require('fs');
const args = process.argv.slice(2);
if (args.includes('--write-auto-subs')) {   // subtitles: own call log; FAKE_SUBS_429=N answers 429 to the first N calls
  fs.appendFileSync(${JSON.stringify(SUBS)}, args.join(' ') + '\\n');
  // exactly the first N calls get the 429, also when two calls start at the same moment: each 429 takes one token file ("wx")
  let busy = false;
  for (let k = 1; k <= Number(process.env.FAKE_SUBS_429 || 0) && !busy; k++) { try { fs.closeSync(fs.openSync(${JSON.stringify(SUBS)} + '.429.' + k, 'wx')); busy = true; } catch {} }
  if (busy) { console.error('ERROR: Unable to download video subtitles for \\'en-orig\\': HTTP Error 429: Too Many Requests'); process.exit(1); }
  if (process.env.FAKE_SUBS_NONE) process.exit(0);
  const out = args[args.indexOf('-o') + 1].replace('%(ext)s', 'en-orig.json3').replace(/%%/g, '%');
  const words = Array.from({ length: 300 }, (_, k) => ({ utf8: k % 10 ? ' word' : 'word' }));
  fs.writeFileSync(out, JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 5000, segs: words.slice(0, 150) }, { tStartMs: 5000, aAppend: 1, segs: [{ utf8: '\\n' }] }, { tStartMs: 6000, dDurationMs: 4000, segs: words.slice(150) }] }));
  process.exit(0);
}
fs.appendFileSync(${JSON.stringify(COUNT)}, args.join(' ') + '\\n');
if (args.includes('-J') && /playlist\\?list=/.test(args[args.length - 1])) { process.stdout.write(fs.readFileSync(${JSON.stringify(path.join(TMP, 'playlist.json'))})); process.exit(0); }
if (args.includes('-J')) { process.stdout.write(fs.readFileSync(process.env.FAKE_LIST || ${JSON.stringify(path.join(TMP, 'list.json'))})); process.exit(0); }
if (args.includes('-j')) { const id = args[args.length - 1].split('v=')[1]; if (id === 'gone_vid_01') { console.error('ERROR: Video unavailable'); process.exit(1); }
  process.stdout.write(JSON.stringify({ id, title: 'Video ' + id, duration: 300, channel: 'Picked Channel', channel_url: 'https://www.youtube.com/channel/UCpicked' }) + '\\n'); process.exit(0); }
const url = args[args.length - 1];
const id = url.split('v=')[1];
if (process.env.FAKE_FAIL_ID && id === process.env.FAKE_FAIL_ID) { console.error('ERROR: [youtube] ' + id + ': Video unavailable'); process.exit(1); }
if (process.env.FAKE_BOT) { console.error('ERROR: Sign in to confirm you are not a bot'); process.exit(1); }
const out = args[args.indexOf('-o') + 1].replace('%(ext)s', 'mp4').replace(/%%/g, '%');
fs.copyFileSync(process.env.FAKE_SAMPLE, out);
`);

const calls = () => (fs.existsSync(COUNT) ? fs.readFileSync(COUNT, 'utf8').trim().split('\n').filter(Boolean).length : 0);
const resetCalls = () => fs.rmSync(COUNT, { force: true });

// mock OpenRouter / Gemini: records every request, answers with a fixed style JSON
function mockFetch(answer, { status = 200, gemini = false } = {}) {
  const seen = [];
  const fn = async (url, init) => {
    seen.push({ url, init, body: JSON.parse(init.body) });
    const content = typeof answer === 'string' ? answer : JSON.stringify(answer);
    const data = gemini
      ? { candidates: [{ content: { parts: [{ text: content }] } }], usageMetadata: { promptTokenCount: 3000, candidatesTokenCount: 200 } }
      : { choices: [{ message: { content } }], usage: { prompt_tokens: 3000, completion_tokens: 200, cost: 0.0011 } };
    const text = status === 200 ? JSON.stringify(data) : `{"error":{"message":"bad things, key ${KEY}"}}`;
    return { ok: status === 200, status, text: async () => text };
  };
  fn.seen = seen;
  return fn;
}
const ANSWER = {
  look: 'cinematic photo-real, deep blue underwater light, slow reveals',
  pictureStyle: 'photo-real, deep blue light, film grain',
  stockStyle: ['Underwater', 'slow motion', 'wide shot', 'dark ocean', 'divers', 'shipwreck', 'extra one'],
  captions: { on: 'yes', position: 'center', style: 'karaoke words', uppercase: true },
  presenter: false,
  layout: 'diagonal',
  mix: { avatar: 1, images: 1, stock: 1 },
};

function logger() { const lines = []; const f = l => lines.push(String(l)); f.lines = lines; return f; }
const CH = 'https://www.youtube.com/@TestChannel';

// ---------- pure helpers ----------
test('channel links and reference ids', () => {
  assert.strictEqual(R.refIdOf('https://www.youtube.com/@NatGeo'), 'natgeo');
  assert.strictEqual(R.refIdOf('@NatGeo'), 'natgeo');
  assert.strictEqual(R.refIdOf('youtube.com/@Nat.Geo/videos?x=1'), 'nat.geo');
  assert.strictEqual(R.refIdOf('https://m.youtube.com/channel/UCpVm7bg6pXKo1Pr6k5kxG9A/shorts'), 'ucpvm7bg6pxko1pr6k5kxg9a');
  assert.deepStrictEqual(M.channelUrls('https://www.youtube.com/@NatGeo/shorts'),
    { channel: 'https://www.youtube.com/@NatGeo', videosUrl: 'https://www.youtube.com/@NatGeo/videos' });
  assert.throws(() => M.channelUrls('https://vimeo.com/someone'), /only YouTube/);
  assert.throws(() => M.channelUrls('https://www.youtube.com/watch?v=abc'), /not a channel link/);
  assert.throws(() => M.channelUrls(''), /no channel link/);
});

test('sample section stays inside the video', () => {
  assert.deepStrictEqual(M.sectionOf(900, 75), { start: 225, end: 300 });
  const s = M.sectionOf(95, 75);
  assert.ok(s.start >= 0 && s.end <= 95, JSON.stringify(s));
  const t = M.sectionOf(0, 75);
  assert.strictEqual(t.end - t.start, 75);
  assert.strictEqual(M.shapeOf(640, 360), '16:9');
  assert.strictEqual(M.shapeOf(360, 640), '9:16');
});

test('mix always sums to 100, answers are cleaned', () => {
  for (const m of [{ avatar: 1, images: 1, stock: 1 }, { avatar: 33.3, images: 33.3, stock: 33.3 }, { avatar: 0, images: 7, stock: 0 }]) {
    const x = L.mix100(m, {});
    assert.strictEqual(x.avatar + x.images + x.stock, 100, JSON.stringify(x));
  }
  assert.deepStrictEqual(L.mix100({}, { avatar: 30, images: 40, stock: 30 }), { avatar: 30, images: 40, stock: 30 });
  const free = { shotSeconds: 4, shape: '16:9', light: { brightness: 0.2, colour: 0.1 } };
  const n = L.normalize(ANSWER, free);
  assert.strictEqual(n.layout, 'full');                          // "diagonal" is not a layout
  assert.deepStrictEqual(n.captions, { on: true, position: 'middle', style: 'word', uppercase: true });
  assert.ok(n.stockStyle.length >= 3 && n.stockStyle.length <= 6);
  assert.strictEqual(n.stockStyle[0], 'underwater');
  const junk = L.normalize('not an object', free);
  assert.strictEqual(junk.mix.avatar + junk.mix.images + junk.mix.stock, 100);
  assert.match(junk.look, /dark moody light/);
  assert.deepStrictEqual(L.parseJson('```json\n{"a":1,}\n```'), { a: 1 });
});

test('paid estimate is under 1 cent and names the exact amount', () => {
  const free = { channel: CH, title: 'x'.repeat(80), shape: '16:9', shotSeconds: 3, light: {},
    videos: Array.from({ length: 15 }, (_, k) => ({ title: `A long video title number ${k} `.repeat(4) })),
    frames: Array.from({ length: 8 }, (_, k) => `frames/frame_0${k + 1}.jpg`), samples: [1, 2, 3] };
  for (const env of [{ OPENROUTER_API_KEY: KEY }, { GEMINI_API_KEY: KEY }]) {
    const p = L.pickProvider(env);
    const e = L.estimate(free, p);
    assert.ok(e.amount > 0 && e.amount < 0.01, `${p.id}: ${e.amount}`);
    assert.ok(e.note.includes(`$${e.amount.toFixed(5)}`), e.note);
    assert.ok(!e.note.includes(KEY));
  }
  assert.strictEqual(L.pickProvider({}), null);
  assert.strictEqual(L.pickProvider({ OPENROUTER_API_KEY: 'a', GEMINI_API_KEY: 'b' }).id, 'openrouter');
});

// ---------- the whole study, with the fake yt-dlp ----------
test('free steps, then needs_ok; the second call only does the paid step', async () => {
  process.env.FAKE_SAMPLE = WIDE;
  resetCalls();
  const env = { OPENROUTER_API_KEY: KEY };
  const log = logger();
  const fetchImpl = mockFetch(ANSWER);
  const r1 = await R.study(CH, { root: ROOT, env, bins: BINS, log, fetchImpl });
  assert.strictEqual(r1.ok, false);
  assert.strictEqual(r1.reason, 'needs_ok');
  assert.ok(r1.estimate.amount > 0 && r1.estimate.amount < 0.01);
  assert.match(r1.estimate.note, /cent/);
  assert.strictEqual(fetchImpl.seen.length, 0, 'no paid call without allowPaid');
  assert.strictEqual(calls(), 4, 'one list call + 3 sample downloads');
  const dir = path.join(ROOT, 'testchannel');
  assert.strictEqual(r1.dir, dir);
  assert.ok(!fs.existsSync(path.join(dir, 'profile.json')));
  assert.ok(!fs.existsSync(path.join(dir, 'work')), 'sample videos are deleted');
  const free = JSON.parse(fs.readFileSync(path.join(dir, 'free.json'), 'utf8'));
  assert.deepStrictEqual(free.videos.map(v => v.id), ['vid_long1', 'vid_long2', 'vid_trail', 'vid_long3', 'vid_long4']);
  assert.strictEqual(free.title, 'Test Channel');
  assert.ok(Math.abs(free.shotSeconds - 2) < 0.15, `shotSeconds ${free.shotSeconds}`);
  assert.ok(free.samples.every(s => s.cuts === 4), JSON.stringify(free.samples));
  assert.deepStrictEqual(free.samples.map(s => s.id), ['vid_long1', 'vid_long2', 'vid_long3'], '3+ minute videos first');
  assert.strictEqual(free.shape, '16:9');
  assert.strictEqual(free.frames.length, 10);
  for (const f of free.frames) assert.ok(fs.statSync(path.join(dir, f)).size > 100, f);
  assert.ok(free.light.brightness > 0 && free.light.brightness < 1);

  const r2 = await R.study(CH, { root: ROOT, env, bins: BINS, log, fetchImpl, allowPaid: true });
  assert.strictEqual(r2.ok, true, JSON.stringify(r2));
  assert.strictEqual(calls(), 4, 'no yt-dlp call on the second run');
  assert.strictEqual(fetchImpl.seen.length, 1, 'exactly one paid call');
  const req = fetchImpl.seen[0];
  assert.match(req.url, /openrouter\.ai\/api\/v1\/chat\/completions$/);
  assert.strictEqual(req.body.model, 'google/gemini-3.1-flash-lite');
  assert.ok(!req.url.includes(KEY), 'key never in the URL');
  assert.strictEqual(req.init.headers.Authorization, `Bearer ${KEY}`);
  const content = req.body.messages[1].content;
  assert.strictEqual(content.filter(c => c.type === 'image_url').length, 10);
  assert.match(content[0].text, /Deep ocean mystery/);
  const p = r2.profile;
  for (const k of ['channel', 'title', 'studiedAt', 'videos', 'shotSeconds', 'shape', 'look', 'pictureStyle', 'stockStyle', 'captions', 'layout', 'mix']) {
    assert.ok(p[k] !== undefined, `profile.${k}`);
  }
  assert.strictEqual(p.channel, 'https://www.youtube.com/@TestChannel');
  assert.strictEqual(p.look, ANSWER.look);
  assert.strictEqual(p.mix.avatar + p.mix.images + p.mix.stock, 100);
  assert.strictEqual(p.lookFrom, 'model');
  assert.strictEqual(p.costUsd, 0.0011);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'profile.json'), 'utf8')), p);
  assert.ok(!log.lines.join('\n').includes(KEY), 'key never logged');

  const r3 = await R.study(CH, { root: ROOT, env, bins: BINS, fetchImpl, allowPaid: true });
  assert.strictEqual(r3.cached, true);
  assert.strictEqual(fetchImpl.seen.length, 1, 'a studied channel is not studied again');

  const rows = R.list({ root: ROOT });
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].id, 'testchannel');
  assert.strictEqual(rows[0].done, true);
  assert.deepStrictEqual(R.load('testchannel', { root: ROOT }), p);
  assert.strictEqual(R.load('../references', { root: ROOT }), null);
  const inp = R.inputFields(p, 'testchannel');
  assert.deepStrictEqual(inp.reference, { id: 'testchannel', channel: p.channel, look: p.look });
  assert.deepStrictEqual(inp.stock.style, p.stockStyle);
  assert.strictEqual(inp.plan.styleLine, p.look);
});

test('no key: profile from the free measures with a note; 9:16 shape', async () => {
  process.env.FAKE_SAMPLE = TALL;
  resetCalls();
  const fetchImpl = mockFetch(ANSWER);
  const r = await R.study('https://www.youtube.com/@TallOne', { root: ROOT, env: {}, bins: BINS, fetchImpl, allowPaid: true, samples: 2, frames: 6 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(fetchImpl.seen.length, 0);
  assert.strictEqual(r.profile.shape, '9:16');
  assert.ok(Math.abs(r.profile.shotSeconds - 3) < 0.2, `shotSeconds ${r.profile.shotSeconds}`);
  assert.strictEqual(r.profile.frames.length, 6);
  assert.strictEqual(r.profile.lookFrom, 'defaults');
  assert.match(r.profile.note, /No vision key/);
  assert.strictEqual(r.profile.captions.style, 'word');
  assert.ok(r.profile.look.length > 10);
});

test('freeOnly with a key: no paid call', async () => {
  process.env.FAKE_SAMPLE = WIDE;
  const fetchImpl = mockFetch(ANSWER);
  const r = await R.study('@FreeOnly', { root: ROOT, env: { OPENROUTER_API_KEY: KEY }, bins: BINS, fetchImpl, freeOnly: true, samples: 1 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(fetchImpl.seen.length, 0);
  assert.match(r.profile.note, /skipped/);
});

test('a failed sample is replaced by a spare video', async () => {
  process.env.FAKE_SAMPLE = WIDE;
  process.env.FAKE_FAIL_ID = 'vid_long2';
  try {
    const log = logger();
    const r = await R.study('@Spare', { root: ROOT, env: {}, bins: BINS, log });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.deepStrictEqual(r.profile.samples.map(s => s.id).sort(), ['vid_long1', 'vid_long3', 'vid_long4']);
    assert.ok(log.lines.some(l => /sample of vid_long2 failed/.test(l)));
  } finally { delete process.env.FAKE_FAIL_ID; }
});

test('bot check gives a clear message', async () => {
  process.env.FAKE_BOT = '1';
  try {
    const r = await R.study('@BotCheck', { root: ROOT, env: {}, bins: BINS, samples: 1 });
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /no sample video could be downloaded/);
  } finally { delete process.env.FAKE_BOT; }
});

test('a failed paid call keeps the free results; the key is masked', async () => {
  process.env.FAKE_SAMPLE = WIDE;
  const env = { OPENROUTER_API_KEY: KEY };
  const bad = mockFetch(ANSWER, { status: 500 });
  const log = logger();
  const r = await R.study('@LookFail', { root: ROOT, env, bins: BINS, fetchImpl: bad, allowPaid: true, samples: 1, log });
  assert.strictEqual(r.reason, 'look_failed');
  assert.ok(!r.error.includes(KEY) && r.error.includes('***'), r.error);
  assert.ok(!log.lines.join('\n').includes(KEY));
  assert.ok(fs.existsSync(path.join(ROOT, 'lookfail', 'free.json')));
  const refused = await R.study('@LookFail', { root: ROOT, env, bins: BINS, fetchImpl: mockFetch(ANSWER, { status: 401 }), allowPaid: true });
  assert.match(refused.error, /OPENROUTER_API_KEY was refused/);
  resetCalls();
  const ok = await R.study('@LookFail', { root: ROOT, env, bins: BINS, fetchImpl: mockFetch(ANSWER), allowPaid: true });
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(calls(), 0);
});

test('Gemini key: one call to Google with the frames inline', async () => {
  const fetchImpl = mockFetch(ANSWER, { gemini: true });
  const r = await R.study('@LookFail', { root: ROOT, env: { GEMINI_API_KEY: KEY }, bins: BINS, fetchImpl, allowPaid: true, force: true, samples: 1 });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(fetchImpl.seen.length, 1);
  const req = fetchImpl.seen[0];
  assert.match(req.url, /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-3\.5-flash-lite:generateContent$/);
  assert.strictEqual(req.init.headers['x-goog-api-key'], KEY);
  assert.strictEqual(req.body.contents[0].parts.filter(x => x.inlineData).length, 10);
  assert.strictEqual(r.profile.model, 'gemini-3.5-flash-lite');
  assert.ok(r.profile.costUsd > 0 && r.profile.costUsd < 0.01);
});

test('Stop: an aborted study answers "stopped"', async () => {
  const ctl = new AbortController();
  ctl.abort();
  const r = await R.study('@Stopped', { root: ROOT, env: {}, bins: BINS, signal: ctl.signal });
  assert.strictEqual(r.reason, 'stopped');
});

test('bad link answers an error, never throws', async () => {
  const r = await R.study('https://example.com/x', { root: ROOT, env: {}, bins: BINS });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /only YouTube/);
});

// ---------- video / playlist links, the pick rule ----------
test('links: channel, 1-3 videos, playlist; reference ids', () => {
  assert.strictEqual(M.parseInput('@NatGeo').kind, 'channel');
  const v = M.parseInput('https://youtu.be/AAAAAAAAAAA, https://www.youtube.com/watch?v=BBBBBBBBBBB&list=PLx\nhttps://www.youtube.com/shorts/CCCCCCCCCCC https://youtu.be/AAAAAAAAAAA');
  assert.deepStrictEqual(v, { kind: 'videos', ids: ['AAAAAAAAAAA', 'BBBBBBBBBBB', 'CCCCCCCCCCC'], dropped: 0 });
  const four = M.parseInput('youtu.be/AAAAAAAAAAA,youtu.be/BBBBBBBBBBB,youtu.be/CCCCCCCCCCC,youtu.be/DDDDDDDDDDD');
  assert.deepStrictEqual([four.ids.length, four.dropped], [3, 1]);
  assert.deepStrictEqual(M.parseInput('https://www.youtube.com/playlist?list=PLabc_123-x'),
    { kind: 'playlist', listId: 'PLabc_123-x', url: 'https://www.youtube.com/playlist?list=PLabc_123-x' });
  assert.throws(() => M.parseInput('@NatGeo, https://youtu.be/AAAAAAAAAAA'), /ONE channel or playlist/);
  assert.throws(() => M.parseInput('https://vimeo.com/123'), /only YouTube/);
  assert.strictEqual(R.refIdOf('https://youtu.be/AbCdEfGhIjK,https://youtu.be/ZZZZZZZZZZZ'), 'videos-abcdefghijk-zzzzzzzzzzz');
  assert.strictEqual(R.refIdOf('https://www.youtube.com/playlist?list=PLabc'), 'playlist-plabc');
  assert.strictEqual(R.refIdOf('@NatGeo', { pick: 'newest' }), 'natgeo-newest');
  assert.strictEqual(R.refIdOf('@NatGeo', { pick: 'top' }), 'natgeo');
});

test('pick rule: top = most viewed long videos, newest = list order; Shorts skipped', () => {
  const entries = JSON.parse(fs.readFileSync(TOP_LIST, 'utf8')).entries;
  assert.deepStrictEqual(M.pickVideos(entries, { pick: 'top' }).map(x => x.id), ['vid_long4', 'vid_long2', 'vid_long3', 'vid_trail', 'vid_long1']);
  assert.deepStrictEqual(M.pickVideos(entries, { pick: 'newest' }).map(x => x.id), ['vid_long1', 'vid_long2', 'vid_trail', 'vid_long3', 'vid_long4']);
  assert.deepStrictEqual(M.pickVideos(entries, { pick: 'top', max: 2 }).map(x => x.id), ['vid_long4', 'vid_long2']);
});

// a mock analyzeWithGemini: records the links, answers like Gemini web would
function mockGemini(answer, { fail } = {}) {
  const calls = [];
  const fn = async (urls, o) => {
    calls.push(urls);
    if (fail) throw new GW.GeminiWebError(fail, `mock ${fail}`);
    return { answer, raw: JSON.stringify(answer), account: 'acc9', seconds: 12.3 };
  };
  fn.calls = calls;
  return fn;
}

test('channel, pick top: the 3 most viewed long videos; Gemini web (free) gives the look', async () => {
  process.env.FAKE_SAMPLE = WIDE;
  process.env.FAKE_LIST = TOP_LIST;
  try {
    const gw = mockGemini({ ...ANSWER, watched: true, shotSeconds: 3.456 });
    const fetchImpl = mockFetch(ANSWER);
    const r = await R.study('@TopChannel', { root: ROOT, env: { OPENROUTER_API_KEY: KEY }, bins: BINS, fetchImpl, geminiWeb: gw });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(r.id, 'topchannel');
    const p = r.profile;
    assert.deepStrictEqual(p.samples.map(s => s.id), ['vid_long4', 'vid_long2', 'vid_long3']);
    assert.deepStrictEqual(p.source, { kind: 'channel', input: '@TopChannel', pick: 'top' });
    assert.deepStrictEqual(gw.calls, [['vid_long4', 'vid_long2', 'vid_long3'].map(M.watchUrl)]);
    assert.strictEqual(fetchImpl.seen.length, 0, 'no paid call when Gemini web works');
    assert.strictEqual(p.lookFrom, 'gemini-web');
    assert.strictEqual(p.account, 'acc9');
    assert.strictEqual(p.costUsd, 0);
    assert.strictEqual(p.look, ANSWER.look);
    assert.ok(Math.abs(p.shotSeconds - 2) < 0.15, 'ffmpeg measure stays the main value');
    assert.strictEqual(p.shotSecondsGemini, 3.46);
    assert.strictEqual(p.mix.avatar + p.mix.images + p.mix.stock, 100);

    const n = await R.study('@TopChannel', { root: ROOT, env: {}, bins: BINS, pick: 'newest', count: 4, geminiWeb: gw });
    assert.strictEqual(n.id, 'topchannel-newest');
    assert.deepStrictEqual(n.profile.samples.map(s => s.id), ['vid_long1', 'vid_long2', 'vid_long3', 'vid_long4']);
    assert.strictEqual(n.profile.source.pick, 'newest');
    const capped = await R.study('@CapChannel', { root: ROOT, env: {}, bins: BINS, count: 9, geminiWeb: false });
    assert.strictEqual(capped.profile.samples.length, 4, 'count is at most 4');
  } finally { delete process.env.FAKE_LIST; }
});

test('video links + fullVideo: exactly those videos, whole downloads, deleted after', async () => {
  process.env.FAKE_SAMPLE = WIDE;
  resetCalls();
  const gw = mockGemini({ ...ANSWER, watched: true });
  const log = logger();
  const input = 'https://youtu.be/pick_vid_01,\nhttps://www.youtube.com/watch?v=gone_vid_01, https://www.youtube.com/watch?v=pick_vid_02';
  const r = await R.study(input, { root: ROOT, env: {}, bins: BINS, fullVideo: true, geminiWeb: gw, log });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.id, 'videos-pick_vid_01-gone_vid_01-pick_vid_02');
  const p = r.profile;
  assert.strictEqual(p.title, 'Picked Channel selected videos');
  assert.strictEqual(p.channel, 'https://www.youtube.com/channel/UCpicked');
  assert.deepStrictEqual(p.videos.map(x => x.id), ['pick_vid_01', 'pick_vid_02']);
  assert.deepStrictEqual(p.samples.map(x => x.id), ['pick_vid_01', 'pick_vid_02']);
  assert.ok(log.lines.some(l => /gone_vid_01 left out/.test(l)));
  assert.strictEqual(p.fullVideo, true);
  assert.strictEqual(p.source.kind, 'videos');
  assert.deepStrictEqual(gw.calls[0], ['pick_vid_01', 'pick_vid_02'].map(M.watchUrl));
  const downloads = fs.readFileSync(COUNT, 'utf8').split('\n').filter(l => / -f /.test(` ${l}`));
  assert.strictEqual(downloads.length, 2);
  assert.ok(downloads.every(l => !l.includes('--download-sections')), 'whole videos, no sections');
  assert.ok(!fs.existsSync(path.join(r.dir, 'work')), 'downloads deleted');
  assert.strictEqual(p.frames.length, 10);
});

test('playlist link: its first 3 public videos and its title', async () => {
  process.env.FAKE_SAMPLE = WIDE;
  const r = await R.study('https://www.youtube.com/playlist?list=PLsea', { root: ROOT, env: {}, bins: BINS, geminiWeb: mockGemini(ANSWER) });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.id, 'playlist-plsea');
  assert.strictEqual(r.profile.title, 'Best of the Sea');
  assert.strictEqual(r.profile.channel, 'https://www.youtube.com/@SeaChannel');
  assert.deepStrictEqual(r.profile.videos.map(x => x.id), ['pl_vid_001', 'pl_vid_003', 'pl_vid_004']);
  assert.strictEqual(r.profile.lookFrom, 'gemini-web');
});

test('Gemini web fails: needs_ok with a key (not retried on the follow-up, one paid call); defaults without a key', async () => {
  process.env.FAKE_SAMPLE = WIDE;
  const env = { OPENROUTER_API_KEY: KEY };
  const gw = mockGemini(null, { fail: 'gemini_refused' });
  const fetchImpl = mockFetch(ANSWER);
  const r1 = await R.study('@WebFails', { root: ROOT, env, bins: BINS, fetchImpl, geminiWeb: gw, samples: 1 });
  assert.strictEqual(r1.reason, 'needs_ok');
  assert.strictEqual(r1.geminiWebError.code, 'gemini_refused');
  assert.strictEqual(fetchImpl.seen.length, 0);
  const r2 = await R.study('@WebFails', { root: ROOT, env, bins: BINS, fetchImpl, geminiWeb: gw, allowPaid: true });
  assert.strictEqual(r2.ok, true, JSON.stringify(r2));
  assert.strictEqual(gw.calls.length, 1, 'a fresh Gemini web failure is not retried');
  assert.strictEqual(fetchImpl.seen.length, 1);
  assert.strictEqual(r2.profile.lookFrom, 'model');

  const r3 = await R.study('@WebFailsNoKey', { root: ROOT, env: {}, bins: BINS, geminiWeb: mockGemini(null, { fail: 'no_account' }), samples: 1 });
  assert.strictEqual(r3.profile.lookFrom, 'defaults');
  assert.match(r3.profile.note, /Gemini web failed \(no_account/);
  const r4 = await R.study('@WebStop', { root: ROOT, env: {}, bins: BINS, geminiWeb: mockGemini(null, { fail: 'stopped' }), samples: 1 });
  assert.strictEqual(r4.reason, 'stopped');
});

// ---------- the Gemini page itself (a fake page: no Chrome, no network) ----------
function fakePage(states, { send = true, focus = true } = {}) {
  let k = 0, typed = '';
  return {
    typed: () => typed,
    async evaluate(fn) {
      if (fn === GW.IN_PAGE.focus) return focus;
      if (fn === GW.IN_PAGE.send) return send;
      const st = states[Math.min(k++, states.length - 1)];
      return { editor: true, signedIn: true, signedOut: false, answers: 0, last: '', busy: false, editorText: typed, ...st };
    },
    async send(method, params) { if (method === 'Input.insertText') typed = params.text; },
  };
}

test('Gemini page: waits for the finished answer and parses fenced JSON; refusals and timeouts are clear', async () => {
  const fenced = 'JSON\n```json\n{"watched": true, "look": "bright studio talk show", "layout": "side", "mix": {"avatar": 60, "images": 20, "stock": 20},}\n```';
  const page = fakePage([{}, {}, { answers: 1, last: '{"wat', busy: true }, { answers: 1, last: fenced, busy: true },
    { answers: 1, last: fenced }, { answers: 1, last: fenced }, { answers: 1, last: fenced }]);
  const prompt = GW.promptFor(['https://www.youtube.com/watch?v=AAAAAAAAAAA']);
  const r = await GW.askOnPage(page, prompt, { pollMs: 1 });
  assert.strictEqual(r.answer.look, 'bright studio talk show');
  assert.strictEqual(page.typed(), prompt);
  assert.match(prompt, /watch\?v=AAAAAAAAAAA/);
  assert.match(prompt, /shotSeconds/);

  const said = (last, o) => GW.askOnPage(fakePage([{}, {}, { answers: 1, last }]), prompt, { pollMs: 1, ...o });
  await assert.rejects(said("I'm sorry, I can't watch YouTube videos."), e => e.code === 'gemini_refused');
  await assert.rejects(said('{"watched": false, "look": ""}'), e => e.code === 'gemini_refused');
  await assert.rejects(GW.askOnPage(fakePage([{}, {}, { answers: 1, last: 'thinking', busy: true }]), prompt, { pollMs: 1, timeoutMs: 30 }), e => e.code === 'timeout');
  await assert.rejects(GW.askOnPage(fakePage([{ signedOut: true, signedIn: false, editor: false }]), prompt, { pollMs: 1 }), e => e.code === 'not_logged_in');
  await assert.rejects(GW.askOnPage(fakePage([{}], { send: false }), prompt, { pollMs: 1 }), e => e.code === 'ui_changed');
  await assert.rejects(GW.askOnPage(fakePage([{ editor: false }]), prompt, { pollMs: 1, readyMs: 20 }), e => e.code === 'ui_changed');
  const ctl = new AbortController(); ctl.abort();
  await assert.rejects(GW.askOnPage(fakePage([{}]), prompt, { pollMs: 1, signal: ctl.signal }), e => e.code === 'stopped' && e.stopped);
});

test('Gemini page: two answers side by side ("Choice A" / "Choice B") → Choice A is read', async () => {
  const a = 'Choice A\nJSON\n{"look": "flat vector explainer", "layout": "full"}';
  const r = await GW.askOnPage(fakePage([{}, {}, { choice: true, alt: a }, { choice: true, alt: a }, { choice: true, alt: a }]), 'x', { pollMs: 1, video: false });
  assert.strictEqual(r.answer.look, 'flat vector explainer');
});

test('study: Gemini looks at our own frames first (uploaded, with the measured numbers), free', async () => {
  process.env.FAKE_SAMPLE = WIDE;
  let got = null;
  GW.askJsonWithGemini = async (prompt, o) => { got = { prompt, o }; return { answer: ANSWER, account: 'acc1', seconds: 9 }; };
  try {
    const r = await R.study('@FramesFirst', { root: ROOT, env: {}, bins: BINS, samples: 1 });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(r.profile.lookFrom, 'gemini-web-frames');
    assert.strictEqual(r.profile.costUsd, 0);
    assert.strictEqual(got.o.files.length, 10);
    assert.ok(got.o.files.every(f => fs.existsSync(f)), 'real frame files');
    assert.match(got.prompt, /10 attached pictures/);
    assert.match(got.prompt, /per shot/);
  } finally {
    GW.askJsonWithGemini = async () => { throw new GW.GeminiWebError('no_account', 'no ready Gemini account (tests)'); };
  }
});

test('Gemini account choice: ready first, busy / limit / logged out / Chrome open skipped', async () => {
  const S = { acc1: { status: 'limit_today' }, acc2: { status: 'ready', imagesToday: 500 }, acc3: { status: 'logged_out' },
    acc4: { status: 'ready', imagesToday: 3 }, acc5: { status: 'busy' }, acc6: { status: 'unknown' }, acc7: { status: 'ready' } };
  const accounts = {
    accountNames: () => Object.keys(S), readMeta: () => ({}), isBusy: n => n === 'acc5',
    summary: n => S[n], profileName: n => `gemini-${n}`, lockAccount: () => true, unlockAccount: () => {},
  };
  const browser = { profileChromePid: p => (p === 'gemini-acc7' ? 123 : null) };
  const c = GW.candidates(undefined, { accounts, browser });
  assert.deepStrictEqual(c.list, ['acc4', 'acc2', 'acc6']);
  assert.match(c.why, /acc1: limit_today.*acc3: logged_out.*acc5: busy.*acc7: chrome_open/);
  assert.throws(() => GW.candidates('nope', { accounts, browser }), e => e.code === 'no_account');
  const none = { ...accounts, accountNames: () => ['acc1', 'acc3'] };
  await assert.rejects(realAnalyze(['https://www.youtube.com/watch?v=AAAAAAAAAAA'], { deps: { accounts: none, browser } }),
    e => e.code === 'no_account' && /acc1: limit_today/.test(e.message));
  await assert.rejects(realAnalyze(['https://example.com/x'], { deps: { accounts, browser } }), e => e.code === 'gemini_refused');
});

// ---------- shot types (shots.js) ----------
const near = (got, want, tol, what) => assert.ok(Math.abs(got - want) <= tol, `${what}: ${got}, wanted about ${want}`);

test('shot types: presenter full, split screen, still and moving on a made-up video', async () => {
  const r = await S.shotTypes(MIXED);
  near(r.presenterFullPct, 100 * 9 / 42, 3, 'full');
  near(r.presenterSidePct, 100 * 9 / 42, 3, 'side (the second talking angle is not a split)');
  near(r.stillPct, 100 * 8 / 42, 4, 'still');
  near(r.movingPct, 100 * 16 / 42, 4, 'moving');
  assert.strictEqual(r.presenterVisits, 5, 'P, S, P, S, then P+S in one go');
  near(r.presenterSecondsEach, 3.6, 0.3, 'seconds each');
  assert.strictEqual(r.parts.length, 1);
  assert.ok(r.parts[0].cuts.length >= 10 && r.shotSeconds > 2 && r.shotSeconds < 4.5, JSON.stringify(r.parts[0]));
  assert.ok(r.seconds >= 41 && r.seconds <= 43);
});

test('shot types: no presenter → 0 (a re-used still picture and plain colours are not a presenter)', async () => {
  const r = await S.shotTypes(NONE);
  assert.strictEqual(r.presenterFullPct, 0);
  assert.strictEqual(r.presenterSidePct, 0);
  assert.strictEqual(r.presenterVisits, 0);
  assert.ok(r.stillPct > 55 && r.movingPct > 20, JSON.stringify(r));
  const blank = S.classify(Buffer.alloc(S.W * S.H * 40, 0));
  assert.strictEqual(blank.presenterFullPct + blank.presenterSidePct, 0, 'black frames are never a template');
});

test('shot types: short samples are pooled, so a presenter seen once per sample is still found', async () => {
  const alone = await S.shotTypes(PART1);
  assert.strictEqual(alone.presenterFullPct + alone.presenterSidePct, 0, 'one visit alone is not enough');
  const r = await S.shotTypes([PART1, PART2]);
  near(r.presenterFullPct, 100 * 6 / 27, 3, 'pooled full');
  near(r.presenterSidePct, 100 * 6 / 27, 3, 'pooled side');
  assert.deepStrictEqual(r.parts.map(p => p.visits), [2, 2]);
});

test('mix and layout from the measures', () => {
  const b = (full, side, broll, stills) => ({ presenter_full_pct: full, presenter_side_pct: side, broll_pct: broll, stills_pct_of_broll: stills, moving_pct_of_broll: 100 - stills });
  const look = { layout: 'corner', mix: { avatar: 30, images: 40, stock: 30 }, presenter: null };
  const m = R._internal.measuredLook;
  assert.deepStrictEqual(m(b(10, 11, 79, 25), look), { mix: { avatar: 21, images: 20, stock: 59 }, layout: 'mixed', presenter: true });
  assert.strictEqual(m(b(10, 2, 88, 50), look).layout, 'full');
  assert.strictEqual(m(b(1, 8, 91, 50), look).layout, 'side');
  const none = m(b(0, 0, 100, 40), look);
  assert.strictEqual(none.layout, 'corner', 'no presenter measured: the look keeps its layout');
  assert.deepStrictEqual(none.mix, { avatar: 0, images: 40, stock: 60 });
  assert.deepStrictEqual(m(undefined, look), {});
});

test('study: breakdown, mix, layout and words per minute fill the profile with no look source; 429 is retried', async () => {
  process.env.FAKE_SAMPLE = MIXED;
  process.env.FAKE_SUBS_429 = '1';
  const SUBS_LOG = path.join(TMP, 'ytdlp-subs.txt');
  fs.rmSync(SUBS_LOG, { force: true });
  for (const f of fs.readdirSync(TMP)) if (f.startsWith('ytdlp-subs.txt.429.')) fs.rmSync(path.join(TMP, f), { force: true });   // the fake's 429 tokens
  const log = logger();
  try {
    const r = await R.study('https://www.youtube.com/@ShotTypes', { root: ROOT, env: {}, bins: BINS, log, subsPauseMs: 10 });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    const p = r.profile;
    assert.strictEqual(p.lookFrom, 'defaults');
    const b = p.breakdown;
    for (const k of ['presenter_full_pct', 'presenter_side_pct', 'broll_pct', 'stills_pct_of_broll', 'moving_pct_of_broll',
      'presenter_visits_per_video', 'presenter_seconds_each', 'words_per_minute', 'cuts_per_video']) assert.ok(b[k] !== undefined, k);
    near(b.presenter_full_pct, 21.4, 3, 'full');
    near(b.presenter_side_pct, 21.4, 3, 'side');
    assert.strictEqual(b.presenter_visits_per_video, 5);
    assert.strictEqual(p.layout, 'mixed');
    assert.strictEqual(p.presenter, true);
    near(p.mix.avatar, 43, 4, 'mix.avatar');
    assert.strictEqual(p.mix.avatar + p.mix.images + p.mix.stock, 100);
    // 300 subtitle words over 900 s, 1200 s and 600 s → 20, 15 and 30 a minute
    assert.deepStrictEqual(p.samples.map(s => s.wordsPerMinute), [20, 15, 30]);
    assert.strictEqual(p.wordsPerMinute, 22);
    assert.strictEqual(b.words_per_minute, 22);
    assert.strictEqual(fs.readFileSync(SUBS_LOG, 'utf8').trim().split('\n').length, 4, '3 videos + 1 retry after the 429');
    assert.match(p.note, /shot types/);

    // subtitles that never come (429 every time) never fail the study
    process.env.FAKE_SUBS_429 = '99';
    const r2 = await R.study('https://www.youtube.com/@ShotTypesNoSubs', { root: ROOT, env: {}, bins: BINS, log, subsPauseMs: 1 });
    assert.strictEqual(r2.ok, true, JSON.stringify(r2));
    assert.strictEqual(r2.profile.wordsPerMinute, null);
    assert.strictEqual(r2.profile.layout, 'mixed');
    assert.ok(log.lines.some(l => /no subtitles for vid_long1: .*too many requests/i.test(l)), log.lines.join('\n'));
  } finally {
    delete process.env.FAKE_SUBS_429;
  }
});
