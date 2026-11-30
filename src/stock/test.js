#!/usr/bin/env node
'use strict';
// Free tests for the stock part. Nothing here costs money.
//
//   node src/stock/test.js                      offline tests: no network, no keys (uses ffmpeg only)
//   node src/stock/test.js --make-job [dir]     copy the sample job (fixtures/) to data/jobs/stock-test-amish
//   node src/stock/test.js --live [dir] [--sources youtube] [--limit 4]
//                                               make the sample job, then fill real slots with free sources
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { searchLadder, textQuery } = require('./queries.js');
const media = require('./media.js');
const { fillStock, resolveOptions, chooseFile, rankCandidates } = require('./index.js');
const { loadJob, loadDotEnv } = require('./job.js');

const ROOT = path.resolve(__dirname, '..', '..');                 // heygen-tool/
const FIXTURES = path.join(__dirname, 'fixtures');
const DEFAULT_JOB = path.join(ROOT, 'data', 'jobs', 'stock-test-amish');
const CANVAS = { width: 1920, height: 1080, fps: 30 };

let passed = 0;
async function check(name, fn) {
  try { await fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { console.log(`  FAIL ${name}\n       ${e.message}`); process.exitCode = 1; }
}

function makeJob(dir = DEFAULT_JOB) {
  fs.mkdirSync(path.join(dir, 'plan'), { recursive: true });
  for (const f of ['input.json', 'plan/timeline.json', 'plan/keywords.json']) {
    const to = path.join(dir, f);
    if (!fs.existsSync(to)) fs.copyFileSync(path.join(FIXTURES, f), to);
  }
  return dir;
}

async function offline() {
  console.log('Offline tests (no network, no keys)');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-test-'));
  // never the owner's data folder (his accounts, profiles), also not through the free Gemini web check (hard rule 3)
  if (!process.env.HG_DATA_DIR) process.env.HG_DATA_DIR = path.join(tmp, 'data');
  // a fake free AI check that calls every clip clean and fitting (video-site clips are always checked now)
  const cleanJudge = { state: { used: {}, costUsd: 0 }, async check(items) {
    return { results: Object.fromEntries(items.map(it => [it.id, { ok: true, reason: 'clean, fits' }])), provider: 'fake', costUsd: 0 };
  } };

  await check('query ladder: main, then alternatives, then shorter, no duplicates', () => {
    const l = searchLadder('amish farmhouse at night lantern', ['farmhouse at night', 'oil lantern light in the dark']);
    const qs = l.map(x => x.q);
    assert.strictEqual(qs[0], 'amish farmhouse at night lantern');
    assert.deepStrictEqual(qs.slice(1, 3), ['farmhouse at night', 'oil lantern light in the dark']);
    assert.ok(qs.includes('amish farmhouse night') && qs.includes('amish farmhouse'), qs.join(' | '));
    assert.strictEqual(new Set(qs.map(q => q.toLowerCase())).size, qs.length);
    assert.ok(qs.length <= 10);
    assert.deepStrictEqual(searchLadder('', []), []);
    assert.strictEqual(textQuery('The door closed with a sound I will never forget.'), 'door closed sound will');
  });

  await check('file choice: smallest HD file that fills 1920x1080, never too small or portrait', () => {
    const cfg = resolveOptions({}, {}, {});
    const files = [
      { url: 'a', width: 3840, height: 2160 }, { url: 'b', width: 1920, height: 1080 },
      { url: 'c', width: 1280, height: 720 }, { url: 'd', width: 640, height: 360 },
    ];
    assert.strictEqual(chooseFile(files, CANVAS, cfg).url, 'b');
    assert.strictEqual(chooseFile(files.slice(2), CANVAS, cfg).url, 'c');            // 720p is allowed (1.5x)
    assert.strictEqual(chooseFile([files[3]], CANVAS, cfg), null);                   // 360p is too small
    assert.strictEqual(chooseFile([{ url: 'p', width: 1080, height: 1920 }], CANVAS, cfg), null);
  });

  await check('ranking: drops clips that are too short, keeps search order', () => {
    const cfg = resolveOptions({}, {}, {});
    const f = [{ url: 'x', width: 1920, height: 1080 }];
    const list = [
      { uid: 'p:1', rank: 0, count: 3, duration: 2, files: f },     // too short for 5 s even slowed down
      { uid: 'p:2', rank: 1, count: 3, duration: 12, files: f },
      { uid: 'p:3', rank: 2, count: 3, duration: 15, files: f },
    ];
    const r = rankCandidates(list, { dur: 5 }, CANVAS, cfg).map(c => c.uid);
    assert.deepStrictEqual(r, ['p:2', 'p:3']);
  });

  await check('YouTube: only a short part is downloaded, titles must share a word with the query', () => {
    const yt = require('./sources/youtube.js');
    const long = yt.downloadArgs({ duration: 3630, pageUrl: 'u' }, '/tmp/x', { canvas: CANVAS, dur: 3.06 });
    assert.ok(long.args.includes('--download-sections'), long.args.join(' '));
    assert.strictEqual(long.args[long.args.indexOf('--download-sections') + 1], '*1089-1101');
    const noDur = yt.downloadArgs({ duration: 3630, pageUrl: 'u' }, '/tmp/x', { canvas: CANVAS });   // dur missing
    assert.ok(noDur.args.includes('--download-sections'));
    const unknown = yt.downloadArgs({ duration: 0, pageUrl: 'u' }, '/tmp/x', { canvas: CANVAS, dur: 4 });
    assert.ok(unknown.args.includes('--download-sections'));
    const shortVid = yt.downloadArgs({ duration: 15, pageUrl: 'u' }, '/tmp/x', { canvas: CANVAS, dur: 3 });
    assert.ok(!shortVid.args.includes('--download-sections'));                     // a 15 s video is taken whole
    assert.strictEqual(long.args[long.args.indexOf('-f') + 1],                      // 16:9: no vertical video is downloaded
      'bv*[height>=1080][aspect_ratio>?0.89][aspect_ratio<?3.56]/bv*[height>=720][aspect_ratio>?0.89][aspect_ratio<?3.56]');
    assert.strictEqual(yt.overlap('amish woman plain dress walking farm', 'CINEMATIC CORPORATE VIDEO | Factory B ROLL'), 0);
    assert.strictEqual(yt.overlap('amish farmer milking cows barn', 'Amish farmers milking a cow'), 4);   // not "barn"
  });

  await check('YouTube: skips software demos and screen recordings before any download (still pictures, 30 Nov 2026 logs)', () => {
    const yt = require('./sources/youtube.js');
    const row = (id, title) => ({ id, title, channel: 'x', duration: 60, channelUrl: '' });
    const kept = yt.toCandidates('man working on laptop screen', [
      row('a', 'Best Screen Recorder for PC & Laptop in 2024 | FREE'), row('b', 'Laptop ki screen record kaise kare | Laptop screen'),
      row('c', '100% Free Way to Record Your PC/Laptop Screen with OBS'), row('d', 'Samsung Studio! FREE Video Editor Included with One UI laptop'),
      row('e', 'Storyboard: Industry experts discuss laptop work'), row('f', 'Man working on laptop screen close up stock footage'),
    ]).map(c => c.id);
    assert.deepStrictEqual(kept, ['f']);
    // a word of the query itself is allowed: "video creation software" may show software
    assert.deepStrictEqual(yt.toCandidates('video creation software laptop', [row('g', 'Video creation software on a laptop')]).map(c => c.id), ['g']);
  });

  await check('YouTube: skips vlogs, news, watermarked stock previews and ambience loops (real titles from tests)', () => {
    const yt = require('./sources/youtube.js');
    const row = (id, title, channel, duration = 60) => ({ id, title, channel, duration, channelUrl: '' });
    const kept = yt.toCandidates('amish farm house woman clothes', [
      row('vlog', 'Touring The Amish Farm & House In Lancaster, PA With Me!', 'Giseli Rodas', 605),
      row('news', 'Sheriff: 2 Dead After Fire At Amish Farmhouse', 'WCCO - CBS Minnesota', 149),
      row('mark', 'Pretty Farm Girl Hanging Clothes on String Summer Sun Nature - Stock Footage', 'Clever Stock', 26),
      row('amb1', 'Cozy Fall Morning on the Farm Ambience | Rainy Day Apple Picking', 'The Cozy Community', 12626),
      row('amb2', '4K Window Cozy Farmhouse Storm at Sunset Wood Stove Ambience | Deep Relaxation & Sleep', '4K Ambient', 10138),
      row('fact', 'CINEMATIC CORPORATE VIDEO | Factory B ROLL', 'Francis Vinu', 106),
      row('ai1', 'Halloween Night in Amish Country, 1952 🎃 Cozy Vintage Rural', 'AmishJazz', 3601),
      row('ai2', 'A Peaceful Fall Morning above a Farmhouse Valley ☕ Cozy Jazz', 'Forest Dawn Jazz', 13291),
      row('diy', 'Installing an Amish-Style (Pulley) Clothesline', 'Our Maine Homestead', 437),
      row('tv', 'Caleb Makes Cow Fart Bombs | Amish Mafia', 'Discovery', 58),
      row('mont', 'Building the Amish Barn - Montage', 'Mervyn Mewis', 120),
      row('ad', 'Amish farm house night light projector for kids, buy now', 'HouseOfHousehold', 52),
      row('wfi', 'Amish farm house at night, lanterns', 'WildFilmsIndia', 114),
      row('nf', 'Amish farm house opens to public at night with lanterns', 'Newsflare', 105),
      row('lp', 'Amish boy injured after he fell from farm house window', 'Lancashire Post', 12),
      row('tomo', "Amish farm house gets traditional wooden train", 'TomoNews US', 56),
      row('noc', 'Lantern festival lights up an Amish farm house', 'NoComment', 60),
      row('good', 'Amish Farm in the middle of the 21st century Drone fly over', 'Keep on Trucking', 61),
    ]).map(c => c.id);
    assert.deepStrictEqual(kept, ['good']);
  });

  await check('YouTube: without the Gemini check only videos up to 3 minutes are used', () => {
    const row = (uid, duration) => ({ uid, source: 'youtube', rank: 0, count: 1, duration, files: null });
    const off = resolveOptions({}, {}, {}), on = resolveOptions({ verify: true }, {}, {});
    assert.deepStrictEqual(rankCandidates([row('a', 61), row('b', 1250)], { dur: 5 }, CANVAS, off).map(c => c.uid), ['a']);
    assert.strictEqual(rankCandidates([row('a', 61), row('b', 1250)], { dur: 5 }, CANVAS, on).length, 2);
  });

  await check('options: YouTube is off by default and can be turned on', () => {
    assert.deepStrictEqual(resolveOptions({}, {}, {}).sources, ['pexels', 'pixabay']);
    assert.deepStrictEqual(resolveOptions({ youtube: true }, {}, {}).sources, ['pexels', 'pixabay', 'youtube']);
    assert.deepStrictEqual(resolveOptions({ youtube: false }, { sources: ['youtube', 'pexels'] }, {}).sources, ['pexels']);
    assert.deepStrictEqual(resolveOptions({}, {}, { STOCK_SOURCES: 'pixabay' }).sources, ['pixabay']);
    assert.deepStrictEqual(resolveOptions({ only: '2, 4' }, {}, {}).only, [2, 4]);
  });

  await check('lively part: picks the moving part, avoids the hard cut', () => {
    const frames = [];
    for (let k = 0; k < 150; k++) {                 // 10 s at 15 fps
      const t = k / 15;
      frames.push({ t, yavg: 120, ydif: t < 3 ? 0.1 : t < 6 ? 5 : 2, scene: Math.abs(t - 6) < 0.034 ? 0.9 : 0.01 });
    }
    const w = media.pickWindow(frames, { clipDur: 10, dur: 2.5 });
    assert.ok(w.start >= 3 && w.start + w.len <= 6, JSON.stringify(w));
    assert.strictEqual(w.cuts, 0);
    assert.strictEqual(w.stretch, 1);
    const s = media.pickWindow(frames.filter(f => f.t < 4), { clipDur: 4, dur: 5 });
    assert.ok(s.stretch > 1.2 && s.stretch <= 1.5, JSON.stringify(s));            // slowed down a little
    assert.strictEqual(media.pickWindow(frames, { clipDur: 2, dur: 5 }), null);     // far too short
  });

  await check('lively part: finds a soft cut between two similar moving shots (real numbers from a test clip)', () => {
    // 25 s at 15 fps: a camera pan (scene 0.03-0.07, movement 13-20), a cut at 21.27 s (scene 0.346, movement 54.5),
    // then a calmer shot. Before the fix this cut was missed (it was below the old 0.4 limit).
    const frames = [];
    for (let k = 0; k < 375; k++) {
      const t = Math.round((k / 15) * 1000) / 1000;
      const cutHere = Math.abs(t - 21.267) < 0.03;
      frames.push({ t, yavg: 110, scene: cutHere ? 0.346 : 0.03 + (k % 5) * 0.01, ydif: cutHere ? 54.49 : t < 21.2 ? (k % 2 ? 13.5 : 18.5) : 5 });
    }
    const cuts = media.markCuts(frames).map((c, k) => (c ? frames[k].t : null)).filter(x => x !== null);
    assert.deepStrictEqual(cuts, [21.267]);
    const w = media.pickWindow(frames, { clipDur: 25, dur: 6.8 });
    assert.strictEqual(w.cuts, 0);
    assert.ok(w.start + w.len <= 21.267 - 0.15 || w.start >= 21.267 + 0.15, JSON.stringify(w));
  });

  await check('lively part: avoids a dip to black between two shots (real numbers from a test clip)', () => {
    // 10 s at 15 fps: brightness 114, a dip to 23 around 0.6 s (114 → 23 → 114 within a second), movement 2-8.
    const frames = [];
    for (let k = 0; k < 150; k++) {
      const t = k / 15;
      const yavg = t < 0.2 || t > 1.2 ? 114 : 114 - 91 * (1 - Math.abs(t - 0.6) / 0.6);
      frames.push({ t, yavg, ydif: t < 1.2 ? 13 : 5, scene: 0.03 });   // the dip itself has the most movement
    }
    const w = media.pickWindow(frames, { clipDur: 10, dur: 3 });
    assert.ok(!w.dip && w.start >= 1.2, JSON.stringify(w));
  });

  // A real clip: 2.5 s still grey, 4 s moving test picture, 2.5 s still colour bars, with a sound track.
  const src = path.join(tmp, 'synthetic.mp4');
  await media.run(media.FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=gray:size=1280x720:rate=25:duration=2.5',
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=25:duration=4',
    '-f', 'lavfi', '-i', 'rgbtestsrc=size=1280x720:rate=25:duration=2.5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=9',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]', '-map', '[v]', '-map', '3:a',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src]);

  await check('ffmpeg: motion profile finds the moving part of a real clip', async () => {
    const info = await media.probe(src);
    assert.ok(info.hasAudio && info.width === 1280 && Math.abs(info.duration - 9) < 0.2, JSON.stringify(info));
    const frames = await media.motionProfile(src);
    assert.ok(frames.length > 100, `only ${frames.length} frames`);
    const w = media.pickWindow(frames, { clipDur: info.duration, dur: 3 });
    assert.ok(w.start >= 2.5 && w.start + w.len <= 6.6 && w.cuts === 0, JSON.stringify(w));
  });

  await check('ffmpeg: cut is exactly round(dur*fps) frames, 1920x1080, no audio', async () => {
    const out = path.join(tmp, 'stk_test.mp4');
    const n = await media.cutClip(src, out, { start: 2.8, len: 3.06, stretch: 1, dur: 3.06, canvas: CANVAS });
    assert.strictEqual(n, 92);
    assert.ok(await media.isGoodOutput(out, CANVAS, 92));
    const p = await media.probe(out);
    assert.ok(!p.hasAudio && p.frames === 92 && p.width === 1920 && p.height === 1080, JSON.stringify(p));
    assert.ok(!(await media.isGoodOutput(out, CANVAS, 91)));
  });

  await check('ffmpeg: a short clip is slowed down to fill a longer slot', async () => {
    const out = path.join(tmp, 'stk_slow.mp4');
    const n = await media.cutClip(src, out, { start: 2.6, len: 3.6, stretch: 5 / 3.6, dur: 5, canvas: CANVAS });
    assert.strictEqual(n, 150);
    assert.ok(await media.isGoodOutput(out, CANVAS, 150));
  });

  await check('job files: reads the contract format (fixtures) and the old "q" format', () => {
    const job = loadJob(FIXTURES);
    assert.strictEqual(job.slots.length, 7);
    assert.deepStrictEqual(job.canvas, CANVAS);
    const s2 = job.slots.find(s => s.i === 2);
    assert.strictEqual(s2.query, 'amish farmhouse at night lantern');
    assert.strictEqual(s2.alt.length, 2);
    assert.strictEqual(s2.dur, 3.06);
    assert.strictEqual(s2.frames, 92);                                               // round(13.96*30) - round(10.9*30)
    assert.strictEqual(job.slots.find(s => s.i === 16).frames, 166);                // not round(5.55*30) = 167
    const old = path.join(tmp, 'oldjob');
    fs.mkdirSync(path.join(old, 'plan'), { recursive: true });
    fs.writeFileSync(path.join(old, 'plan', 'timeline.json'), JSON.stringify([
      { i: 0, kind: 'stock', start: 0, end: 2, text: 'cows grazing on a green hill' },
      { i: 1, kind: 'stock', start: 2, end: 4, dur: 2, text: 'a quiet river' },
    ]));
    fs.writeFileSync(path.join(old, 'plan', 'keywords.json'), JSON.stringify([{ i: 1, q: 'river sunrise' }]));
    const j2 = loadJob(old);                                                         // no input.json: defaults
    assert.deepStrictEqual(j2.canvas, CANVAS);
    assert.strictEqual(j2.slots[0].dur, 2);                                          // dur from end - start
    assert.strictEqual(j2.slots[0].query, 'cows grazing green hill');                // from the text
    assert.strictEqual(j2.slots[1].query, 'river sunrise');
  });

  await check('Pexels + Pixabay end to end against a fake local server: unique clips, credits, resume, no key in logs', async () => {
    const PIXABAY_KEY = 'pixabay-secret-123456';
    const auth = [];
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      const base = `http://127.0.0.1:${server.address().port}`;
      const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (u.pathname === '/pexels/videos/search') {
        auth.push(req.headers.authorization);
        if (req.headers.authorization !== 'pexels-test-key') return json(401, { error: 'bad key' });
        const q = u.searchParams.get('query') || '';
        const videos = !/farm/.test(q) ? [] : [1, 2, 3].map(n => ({
          id: 1000 + n, url: `https://www.pexels.com/video/farm-field-test-${n}-${1000 + n}/`, duration: 9,
          user: { name: 'Pexels Tester', url: 'https://www.pexels.com/@tester' },
          video_files: [{ link: `${base}/clip.mp4`, width: 1280, height: 720, file_type: 'video/mp4' },
            { link: `${base}/small.mp4`, width: 640, height: 360, file_type: 'video/mp4' }],
        }));
        return json(200, { videos });
      }
      if (u.pathname === '/pixabay/api/videos/') {
        if (u.searchParams.get('key') !== PIXABAY_KEY) return json(400, { error: '[ERROR 400] "key" is invalid' });
        return json(200, { hits: [{ id: 77, pageURL: 'https://pixabay.com/videos/id-77/', tags: 'river, water', duration: 9,
          user: 'PixTester', user_id: 5, videos: { medium: { url: `${base}/clip.mp4`, width: 1280, height: 720 } } }] });
      }
      if (u.pathname === '/clip.mp4') {
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(src).size });
        return fs.createReadStream(src).pipe(res);
      }
      res.writeHead(404); res.end();
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const env = { PEXELS_API_KEY: 'pexels-test-key', PIXABAY_API_KEY: PIXABAY_KEY,
      PEXELS_API_URL: `${base}/pexels/videos/search`, PIXABAY_API_URL: `${base}/pixabay/api/videos/` };
    const job = path.join(tmp, 'fakejob');
    fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
    fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS }));
    fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify([
      { i: 0, kind: 'avatar', start: 0, end: 2, dur: 2, text: 'hello' },
      { i: 1, kind: 'stock', start: 2, end: 5, dur: 3, text: 'the farm at dawn' },
      { i: 2, kind: 'stock', start: 5, end: 7.5, dur: 2.5, text: 'a farm road' },
      { i: 3, kind: 'stock', start: 7.5, end: 10.7, dur: 3.2, text: 'a quiet river' },
    ]));
    fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify([
      { i: 1, query: 'farm field dawn', alt: [] }, { i: 2, query: 'farm road', alt: [] }, { i: 3, query: 'quiet river', alt: [] },
    ]));
    try {
      const r1 = await fillStock(job, { env, quiet: true });
      assert.strictEqual(r1.made, 3, JSON.stringify(r1.failed));
      const m = JSON.parse(fs.readFileSync(path.join(job, 'stock', 'stock.json'), 'utf8'));
      assert.deepStrictEqual(Object.values(m.slots).map(e => e.source).sort(), ['pexels', 'pexels', 'pixabay']);
      assert.strictEqual(new Set(Object.values(m.slots).map(e => e.uid)).size, 3);                   // never twice
      for (const s of [[1, 3], [2, 2.5], [3, 3.2]]) {
        assert.ok(await media.isGoodOutput(path.join(job, 'stock', `stk_${s[0]}.mp4`), CANVAS, media.frameCount(s[1], 30)));
      }
      const credits = fs.readFileSync(path.join(job, 'stock', 'CREDITS.txt'), 'utf8');
      assert.ok(/Pexels Tester/.test(credits) && /PixTester/.test(credits) && /Pixabay Content License/.test(credits));
      assert.ok(auth.every(a => a === 'pexels-test-key'));
      assert.ok(!fs.existsSync(path.join(job, 'stock', '_tmp')));                                      // temp files cleaned

      const r2 = await fillStock(job, { env, quiet: true });                                          // resume
      assert.strictEqual(r2.made, 0, `resume made: ${JSON.stringify(r2)}`);
      assert.strictEqual(r2.skipped, 3, 'resume skipped');

      const r3 = await fillStock(job, { env, quiet: true, force: true, only: [1] });                  // remake one slot
      assert.strictEqual(r3.made, 1, `force one: ${JSON.stringify(r3.failed)}`);
      assert.strictEqual(fs.readdirSync(path.join(job, 'stock', '_old')).filter(f => f.startsWith('stk_1.')).length, 1);

      // Slot 2 gets a new keyword (so the search is not answered from the cache) and Pexels gets a wrong key:
      // Pexels is switched off, the only Pixabay clip is already in slot 3, so the remake fails and the old clip stays.
      fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify([
        { i: 1, query: 'farm field dawn', alt: [] }, { i: 2, query: 'farm barn', alt: [] }, { i: 3, query: 'quiet river', alt: [] },
      ]));
      const r4 = await fillStock(job, { env: { ...env, PEXELS_API_KEY: 'wrong-key-999' }, quiet: true, only: [2] });
      assert.strictEqual(r4.made, 0, `wrong key run: ${JSON.stringify(r4.clips.filter(c => c.i === 2))}`);
      assert.ok(r4.failed.length === 1 && r4.failed[0].keptOld === true, JSON.stringify(r4.failed));
      const m4 = JSON.parse(fs.readFileSync(path.join(job, 'stock', 'stock.json'), 'utf8'));
      assert.ok(!m4.failed['2'], 'a slot that still has a clip is not listed as failed');
      const log = fs.readFileSync(path.join(job, 'log.txt'), 'utf8');
      assert.ok(/Pexels is off for the rest of this run: Pexels search: the API key was refused \(HTTP 401\)/.test(log));
      assert.ok(/slot 2: FAILED - .*\(the earlier clip is kept\)/.test(log));
      assert.ok(!log.includes(PIXABAY_KEY) && !log.includes('wrong-key-999') && !log.includes('pexels-test-key'));
      assert.ok(fs.existsSync(path.join(job, 'stock', 'stk_2.mp4')));                                 // old clip kept
    } finally {
      server.close();
    }
  });

  // ---------- proxies (all local: a fake origin, a fake Evomi-style proxy, a fake SOCKS5 proxy) ----------
  const proxy = require('./proxy.js');
  const net = require('net');
  const origin = http.createServer((req, res) => {
    if (req.url === '/hello') { res.writeHead(200, { 'content-type': 'text/plain', 'content-length': 5 }); return res.end('hello'); }
    if (req.url.startsWith('/clip.mp4')) {
      const size = fs.statSync(src).size;
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
      if (m) {
        const start = +m[1], end = m[2] ? +m[2] : size - 1;
        res.writeHead(206, { 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1,
          'accept-ranges': 'bytes', 'content-type': 'video/mp4' });
        return fs.createReadStream(src, { start, end }).pipe(res);
      }
      res.writeHead(200, { 'content-length': size, 'accept-ranges': 'bytes', 'content-type': 'video/mp4' });
      return fs.createReadStream(src).pipe(res);
    }
    res.writeHead(404); res.end();
  });
  await new Promise(r => origin.listen(0, '127.0.0.1', r));
  const ORIGIN = `127.0.0.1:${origin.address().port}`;

  // An HTTP proxy that wants a password and answers 400 without one (what Evomi did to ffmpeg).
  const fakeHttpProxy = (user, pass) => new Promise(resolve => {
    const want = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
    const seen = { connect: 0, get: 0, noAuth: 0 };
    const server = net.createServer(client => {
      client.on('error', () => {});
      let buf = Buffer.alloc(0);
      const onData = d => {
        buf = Buffer.concat([buf, d]);
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        client.off('data', onData);
        const lines = buf.slice(0, end).toString('latin1').split('\r\n');
        const rest = buf.slice(end + 4);
        const auth = (lines.find(l => /^proxy-authorization:/i.test(l)) || '').replace(/^proxy-authorization:\s*/i, '');
        if (auth !== want) { seen.noAuth++; return client.end('HTTP/1.1 400 Bad Request\r\n\r\n'); }
        const c = lines[0].match(/^CONNECT ([^:\s]+):(\d+)/);
        const g = lines[0].match(/^(\w+) http:\/\/([^/:\s]+)(?::(\d+))?(\/\S*) (HTTP\/1\.\d)/);
        if (!c && !g) return client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        const up = net.connect(Number(c ? c[2] : g[3] || 80), c ? c[1] : g[2], () => {
          if (c) { seen.connect++; client.write('HTTP/1.1 200 Connection established\r\n\r\n'); }
          else {
            seen.get++;
            up.write(`${[`${g[1]} ${g[4]} ${g[5]}`, ...lines.slice(1).filter(l => !/^proxy-/i.test(l))].join('\r\n')}\r\n\r\n`);
          }
          if (rest.length) up.write(rest);
          up.pipe(client); client.pipe(up);
        });
        up.on('error', () => client.destroy());
      };
      client.on('data', onData);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port }));
  });

  // A SOCKS5 proxy with a user name and password.
  const fakeSocks5 = (user, pass) => new Promise(resolve => {
    const seen = { ok: 0, bad: 0 };
    const server = net.createServer(client => {
      client.on('error', () => {});
      let buf = Buffer.alloc(0), stage = 0;
      const onData = d => {
        buf = Buffer.concat([buf, d]);
        if (stage === 0 && buf.length >= 2 && buf.length >= 2 + buf[1]) {
          const methods = [...buf.slice(2, 2 + buf[1])];
          buf = buf.slice(2 + buf[1]);
          if (!methods.includes(2)) return client.end(Buffer.from([5, 0xff]));
          client.write(Buffer.from([5, 2])); stage = 1;
        }
        if (stage === 1 && buf.length >= 2 && buf.length >= 3 + buf[1] && buf.length >= 3 + buf[1] + buf[2 + buf[1]]) {
          const ul = buf[1], pl = buf[2 + ul];
          const ok = buf.slice(2, 2 + ul).toString() === user && buf.slice(3 + ul, 3 + ul + pl).toString() === pass;
          buf = buf.slice(3 + ul + pl);
          if (!ok) { seen.bad++; return client.end(Buffer.from([1, 1])); }
          client.write(Buffer.from([1, 0])); stage = 2;
        }
        if (stage === 2 && buf.length >= 5 && buf.length >= 7 + buf[4]) {
          const hl = buf[4];
          const host = buf.slice(5, 5 + hl).toString(), port = buf.readUInt16BE(5 + hl), rest = buf.slice(7 + hl);
          stage = 3; client.off('data', onData); seen.ok++;
          const up = net.connect(port, host, () => {
            client.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
            if (rest.length) up.write(rest);
            up.pipe(client); client.pipe(up);
          });
          up.on('error', () => client.destroy());
        }
      };
      client.on('data', onData);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port }));
  });

  // GET /hello through a proxy-style relay (CONNECT, then HTTP inside the tunnel).
  const helloVia = relayUrl => new Promise((resolve, reject) => {
    const r = new URL(relayUrl);
    const s = net.connect(Number(r.port), r.hostname, () => s.write(`CONNECT ${ORIGIN} HTTP/1.1\r\nHost: ${ORIGIN}\r\n\r\n`));
    let buf = '', sent = false;
    s.on('data', d => {
      buf += d.toString('latin1');
      if (!sent && buf.includes('\r\n\r\n')) {
        if (!/^HTTP\/1\.1 200/.test(buf)) { s.destroy(); return reject(new Error(buf.split('\r\n')[0])); }
        sent = true; buf = '';
        s.write(`GET /hello HTTP/1.1\r\nHost: ${ORIGIN}\r\nConnection: close\r\n\r\n`);
      }
    });
    s.on('end', () => resolve(buf.split('\r\n\r\n').slice(1).join('\r\n\r\n')));
    s.on('error', reject);
  });

  await check('proxy: every format is read, {session} gets a new id, passwords never show in messages', () => {
    const a = proxy.parseProxy('203.0.113.7:6540:webuser:webpass');                    // Webshare list line
    assert.ok(a && a.protocol === 'http' && a.host === '203.0.113.7' && a.port === 6540 && a.user === 'webuser' && a.pass === 'webpass');
    const b = proxy.parseProxy('socks5://su:sp@198.51.100.2:1080');
    assert.ok(b && b.protocol === 'socks5' && b.user === 'su' && b.port === 1080);
    assert.strictEqual(proxy.parseProxy('user:pw@proxy.example.com:8000').user, 'user');
    assert.strictEqual(proxy.parseProxy('proxy.example.com:8000').user, '');
    const e = proxy.parseProxy('http://customer-{session}:secretpw@core.example.com:1000');
    assert.ok(e.session && e.user === 'customer-{session}');
    const s1 = proxy.withSession(e, 'abc12345'), s2 = proxy.withSession(e, 'zz999999');
    assert.ok(s1.user === 'customer-abc12345' && s2.user === 'customer-zz999999');
    assert.strictEqual(proxy.parseProxy('ftp://x:1'), null);
    assert.strictEqual(proxy.parseProxy('not a proxy'), null);
    assert.strictEqual(proxy.listFrom('203.0.113.7:6540:u:p, socks5://a:b@198.51.100.2:1080\n bad').length, 2);
    const msg = proxy.mask('failed via http://webuser:webpass@203.0.113.7:6540 (webpass)', [a]);
    assert.ok(!/webuser|webpass|203\.0\.113\.7/.test(msg), msg);
  });

  await check('proxy: switches to the proxy after "not a bot", to the next one after a 429, no address in the log', async () => {
    const lines = [];
    const pool = new proxy.ProxyPool({
      fallback: proxy.listFrom('http://u1:pw-one@192.0.2.1:8001,http://u2:pw-two@192.0.2.2:8002'),
      log: l => lines.push(l),
    });
    assert.strictEqual(pool.mode, 'own address');
    const tried = [];
    const out = await pool.run(async route => {
      tried.push(route ? route.label : 'own');
      if (!route) throw new Error("ERROR: [youtube] abc: Sign in to confirm you're not a bot");
      if (route.label === 'proxy 1 of 2') throw new Error('ERROR: HTTP Error 429: Too Many Requests via u1:pw-one@192.0.2.1:8001');
      return 'got it';
    });
    assert.strictEqual(out, 'got it');
    assert.deepStrictEqual(tried, ['own', 'proxy 1 of 2', 'proxy 2 of 2']);
    assert.strictEqual(pool.mode, 'proxy');                                         // stays on the proxy (6 h)
    assert.strictEqual(pool.pick().label, 'proxy 2 of 2');                          // proxy 1 rests for 10 minutes
    const all = lines.join('\n');
    assert.ok(/switching to the 2 fallback proxies for 6 h/.test(all) && /proxy 1 of 2 was refused/.test(all), all);
    assert.ok(!/pw-one|pw-two|192\.0\.2\.|u1:|u2:/.test(all), all);
    let calls = 0;                                                                  // a problem with the video: no switch
    await assert.rejects(pool.run(async () => { calls++; throw new Error('ERROR: Video unavailable'); }), /Video unavailable/);
    assert.strictEqual(calls, 1);
    const none = new proxy.ProxyPool();                                             // no proxies: the refusal is the answer
    await assert.rejects(none.run(async () => { throw new Error('HTTP Error 429'); }), /429/);
  });

  await check('proxy: the relay adds the password for an Evomi-style proxy; yt-dlp + ffmpeg download a part through it', async () => {
    const up = await fakeHttpProxy('evouser', 'evopass');
    const relay = await proxy.startRelay(proxy.parseProxy(`http://evouser:evopass@127.0.0.1:${up.port}`));
    try {
      assert.strictEqual(await helloVia(relay.url), 'hello');
      assert.ok(up.seen.connect >= 1 && up.seen.noAuth === 0, JSON.stringify(up.seen));
      const ytdlpOk = await media.run('yt-dlp', ['--version']).then(() => true, () => false);
      if (ytdlpOk) {                                                                // the real path: yt-dlp runs ffmpeg
        const out = path.join(tmp, 'via-relay.mp4');
        await media.run('yt-dlp', ['--proxy', relay.url, '-f', 'best', '--download-sections', '*2-5',
          '--downloader-args', 'ffmpeg_i:-short_seek_size 65536', '--no-warnings', '--quiet', '--no-progress',
          '-o', out, `http://${ORIGIN}/clip.mp4`], { timeoutMs: 120000 });
        const p = await media.probe(out);
        assert.ok(p && p.duration > 2 && p.duration < 4.5, JSON.stringify(p));
        assert.ok(up.seen.get >= 1 && up.seen.noAuth === 0, JSON.stringify(up.seen));  // every request had the password
      }
    } finally { relay.close(); up.server.close(); }
  });

  await check('proxy: SOCKS5 with a password works through the relay; a wrong password is reported', async () => {
    const up = await fakeSocks5('sockuser', 'sockpass');
    const relay = await proxy.startRelay(proxy.parseProxy(`socks5://sockuser:sockpass@127.0.0.1:${up.port}`));
    try {
      assert.strictEqual(await helloVia(relay.url), 'hello');
      assert.strictEqual(up.seen.ok, 1);
      await assert.rejects(proxy.openTunnel(proxy.parseProxy(`socks5://sockuser:wrong@127.0.0.1:${up.port}`), '127.0.0.1', 1),
        /refused the user name or password/);
    } finally { relay.close(); up.server.close(); }
  });

  await check('proxy: the Webshare list is loaded (only valid proxies), with the key as a token', async () => {
    let auth = '';
    const api = http.createServer((req, res) => {
      auth = req.headers.authorization;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ next: null, results: [
        { proxy_address: '203.0.113.10', port: 6001, username: 'wsu', password: 'wsp', valid: true },
        { proxy_address: '203.0.113.11', port: 6002, username: 'wsu', password: 'wsp', valid: false },
        { proxy_address: '203.0.113.12', port: 6003, username: 'wsu', password: 'w:s@p', valid: true },
      ] }));
    });
    await new Promise(r => api.listen(0, '127.0.0.1', r));
    try {
      const lines = [];
      const pool = await proxy.getProxyPool({ WEBSHARE_API_KEY: 'ws-test-key-1', WEBSHARE_API_URL: `http://127.0.0.1:${api.address().port}/list/` },
        l => lines.push(l));
      assert.strictEqual(auth, 'Token ws-test-key-1');
      assert.strictEqual(pool.size, 2);
      assert.strictEqual(pool.fallback[1].pass, 'w:s@p');                            // special characters survive
      assert.ok(/Webshare: 2 proxies loaded/.test(lines.join('\n')) && !lines.join('\n').includes('ws-test-key-1'));
    } finally { api.close(); }
  });

  await check('proxy: a residential Webshare plan (direct mode refused) is read in backbone mode via p.webshare.io', async () => {
    const modes = [];
    const api = http.createServer((req, res) => {
      const mode = new URL(req.url, 'http://x').searchParams.get('mode');
      modes.push(mode);
      if (mode === 'direct') { res.writeHead(400, { 'content-type': 'application/json' }); return res.end('{"mode":["must be backbone"]}'); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ next: null, results: [{ proxy_address: null, port: 80, username: 'wsu-rotate', password: 'wsp', valid: true }] }));
    });
    await new Promise(r => api.listen(0, '127.0.0.1', r));
    try {
      const list = await proxy.webshareList('ws-test-key-2', { api: `http://127.0.0.1:${api.address().port}/list/` });
      assert.deepStrictEqual(modes, ['direct', 'backbone']);
      assert.deepStrictEqual(list, ['http://wsu-rotate:wsp@p.webshare.io:80']);
    } finally { api.close(); }
  });

  await check('checkKey (API keys page "Test"): free checks for Pexels, Pixabay, Webshare, Apify; Serper cannot; other names null', async () => {
    const { checkKey } = require('./index.js');
    const GOOD = 'good-key-123456';
    const seen = [];
    const api = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      seen.push(`${req.method} ${u.pathname}`);
      const key = u.searchParams.get('key') || String(req.headers.authorization || '').replace(/^(Bearer|Token) /, '');
      const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (key !== GOOD) return json(u.pathname.startsWith('/pixabay') ? 400 : 401, { error: 'Invalid or missing API key' });
      if (u.pathname === '/pexels/videos/search') return json(200, { total_results: 8000, videos: [] });
      if (u.pathname === '/pixabay/api/videos/') return json(200, { totalHits: 500, hits: [] });
      if (u.pathname === '/ws/list/') return json(200, { next: null, results: [{ proxy_address: '203.0.113.9', port: 6001, username: 'a', password: 'b', valid: true }] });
      if (u.pathname === '/apify/v2/users/me') return json(200, { data: { plan: { tier: 'FREE' }, email: 'private@example.com' } });
      json(404, {});
    });
    await new Promise(r => api.listen(0, '127.0.0.1', r));
    const b = `http://127.0.0.1:${api.address().port}`;
    const urls = { PEXELS_API_URL: `${b}/pexels/videos/search`, PIXABAY_API_URL: `${b}/pixabay/api/videos/`,
      WEBSHARE_API_URL: `${b}/ws/list/`, APIFY_API_URL: `${b}/apify/v2` };
    try {
      for (const name of ['PEXELS_API_KEY', 'PIXABAY_API_KEY', 'WEBSHARE_API_KEY', 'APIFY_API_TOKEN']) {
        const good = await checkKey(name, { env: { ...urls, [name]: GOOD } });
        assert.strictEqual(good.ok, true, `${name}: ${good.message}`);
        const bad = await checkKey(name, { env: { ...urls, [name]: 'wrong-key-999999' } });
        assert.strictEqual(bad.ok, false, `${name}: ${bad.message}`);
        assert.ok(/refused/.test(bad.message) && !bad.message.includes('wrong-key-999999'), bad.message);
        assert.deepStrictEqual(await checkKey(name, { env: urls }), { ok: false, message: `${name} is not set.` });
      }
      assert.ok(/1 proxy on your plan/.test((await checkKey('WEBSHARE_API_KEY', { env: { ...urls, WEBSHARE_API_KEY: GOOD } })).message));
      assert.ok(/Apify user ID.*apify_api_/.test((await checkKey('APIFY_API_TOKEN', { env: { ...urls, APIFY_API_TOKEN: 'AbCdEf12345678901' } })).message));
      assert.ok(/^The key was refused: Apify/.test((await checkKey('APIFY_API_TOKEN', { env: { ...urls, APIFY_API_TOKEN: 'apify_api_wrong123456' } })).message));
      const apifyMsg = (await checkKey('APIFY_API_TOKEN', { env: { ...urls, APIFY_API_TOKEN: GOOD } })).message;
      assert.ok(/plan: FREE/.test(apifyMsg) && !apifyMsg.includes('example.com'), apifyMsg);   // never the account email
      const n = seen.length;
      assert.deepStrictEqual(await checkKey('SERPER_API_KEY', { env: { SERPER_API_KEY: GOOD } }),
        { ok: null, message: 'This key cannot be checked for free.' });
      assert.strictEqual(seen.length, n);                                                  // Serper: no call at all
      assert.strictEqual(await checkKey('OPENROUTER_API_KEY', { env: { OPENROUTER_API_KEY: GOOD } }), null);
      assert.ok(seen.every(s => s.startsWith('GET ')));                                    // reads only, never a POST
    } finally { api.close(); }
  });

  await check('Dailymotion: only HD clips that fit the canvas, and the same title rules as YouTube', async () => {
    const dm = require('./sources/dailymotion.js');
    const api = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      const v = (id, title, w, h, f, d = 40) => ({ id, title, duration: d, width: w, height: h, available_formats: f,
        url: `https://www.dailymotion.com/video/${id}`, 'owner.screenname': 'Someone', 'owner.url': 'https://www.dailymotion.com/someone' });
      res.end(JSON.stringify({ list: [
        v('xsd', 'Amish farm at sunrise', 640, 480, ['sd', 'hq']),                   // too small
        v('xport', 'Amish farm at sunrise', 720, 1280, ['sd', 'hq', 'hd720']),       // portrait on a landscape canvas
        v('xnews', 'Amish farm news report', 1920, 1080, ['hd1080']),                // a news report
        v('xother', 'Factory B roll cinematic', 1920, 1080, ['hd1080']),             // no word of the query
        v('xgood', 'Amish farm drone footage', 1920, 1080, ['sd', 'hq', 'hd720', 'hd1080']),
      ] }));
    });
    await new Promise(r => api.listen(0, '127.0.0.1', r));
    try {
      const ctx = { canvas: CANVAS, cfg: resolveOptions({}, {}, {}), env: { DAILYMOTION_API_URL: `http://127.0.0.1:${api.address().port}/videos` } };
      const list = await dm.search('amish farm', ctx);
      assert.deepStrictEqual(list.map(c => c.uid), ['dailymotion:xgood']);
      assert.strictEqual(list[0].pageUrl, 'https://www.dailymotion.com/video/xgood');
      assert.deepStrictEqual(resolveOptions({ dailymotion: true }, {}, {}).sources, ['pexels', 'pixabay', 'dailymotion']);
    } finally { api.close(); }
  });

  origin.close();

  await check('Gemini check: follows the model a 404 names ("no longer available to new users"), key only in the header', async () => {
    const { checkClip, namedModels } = require('./verify.js');
    assert.deepStrictEqual(namedModels('Please use gemini-3.8-flash or gemini-3.5-flash-lite instead.'),
      ['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
    const asked = [];
    let keyHeader = '', keyInUrl = false;
    const api = http.createServer((req, res) => {
      const model = decodeURIComponent((req.url.match(/models\/([^:]+):/) || [])[1] || '');
      asked.push(model);
      keyHeader = req.headers['x-goog-api-key'];
      if (/key=/.test(req.url)) keyInUrl = true;
      req.resume();
      req.on('end', () => {
        res.writeHead(model === 'gemini-9.9-flash' ? 200 : 404, { 'content-type': 'application/json' });
        res.end(JSON.stringify(model === 'gemini-9.9-flash'
          ? { candidates: [{ content: { parts: [{ text: 'BAD burned-in caption at the top' }] } }] }
          : { error: { code: 404, message: `models/${model} is no longer available to new users. Please use gemini-9.9-flash instead.` } }));
      });
    });
    await new Promise(r => api.listen(0, '127.0.0.1', r));
    try {
      const v = await checkClip(src, { text: 'a farm', models: ['gemini-1.0-old'],
        env: { GEMINI_API_KEY: 'gm-test-key', GEMINI_API_URL: `http://127.0.0.1:${api.address().port}/v1beta/models` } });
      assert.deepStrictEqual(asked, ['gemini-1.0-old', 'gemini-9.9-flash']);
      assert.ok(v.ok === false && v.model === 'gemini-9.9-flash' && /burned-in caption/.test(v.reason), JSON.stringify(v));
      assert.ok(keyHeader === 'gm-test-key' && !keyInUrl);
    } finally { api.close(); }
  });

  await check('Gemini check is strict: story, setting and the wanted subject in the question; only GOOD passes; unchecked → dropped', async () => {
    const { checkClip } = require('./verify.js');
    let answer = 'GOOD a wooden barn door closing', lastPrompt = '';
    const api = http.createServer((req, res) => {
      let body = '';
      req.on('data', d => { body += d; });
      req.on('end', () => {
        lastPrompt = JSON.parse(body).contents[0].parts[1].text;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: answer }] } }] }));
      });
    });
    await new Promise(r => api.listen(0, '127.0.0.1', r));
    try {
      const env = { GEMINI_API_KEY: 'gm-test-key', GEMINI_API_URL: `http://127.0.0.1:${api.address().port}/v1beta/models` };
      const ask = () => checkClip(src, { text: 'She shut the door.', query: 'wooden door closing', models: ['gemini-x'], env,
        topic: 'An Amish wedding thirty years ago', setting: 'A small Amish dairy farm in Lancaster County' });
      assert.strictEqual((await ask()).ok, true);
      assert.ok(/Story: "An Amish wedding/.test(lastPrompt) && /Setting: "A small Amish dairy farm/.test(lastPrompt) &&
        /should show: "wooden door closing"/.test(lastPrompt) && /setting, place, era or culture/.test(lastPrompt), lastPrompt);
      answer = 'BAD subway train doors in a modern city';
      assert.strictEqual((await ask()).ok, false);
      answer = 'Probably fine, a door of some kind';                             // unclear: never counted as good
      assert.strictEqual((await ask()).ok, false);
    } finally { api.close(); }
    assert.strictEqual(resolveOptions({ verify: true }, {}, {}).requireVerify, true);          // check on → no unchecked clips
    assert.strictEqual(resolveOptions({ verify: true, requireVerify: false }, {}, {}).requireVerify, false);
  });

  // ---------- Apify (a fake Apify API: nothing is paid) ----------
  const apify = require('./sources/apify.js');
  const fakeApify = () => new Promise(resolve => {
    const seen = { runs: [], auth: [], fileAuth: [], otherHostAuth: [] };
    const server = http.createServer((req, res) => {
      const base = `http://127.0.0.1:${server.address().port}`;
      const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      let body = '';
      req.on('data', d => { body += d; });
      req.on('end', () => {
        const u = new URL(req.url, base);
        if (u.pathname.startsWith('/v2/')) seen.auth.push(req.headers.authorization || '');
        const run = u.pathname.match(/^\/v2\/actors\/([^/]+)\/runs$/);
        if (run && req.method === 'POST') {
          seen.runs.push({ actor: run[1], input: JSON.parse(body || '{}'), cap: u.searchParams.get('maxTotalChargeUsd'), maxItems: u.searchParams.get('maxItems') });
          if (req.headers.authorization !== 'Bearer apify-test-token') return json(401, { error: { type: 'user-or-token-not-found', message: 'bad token' } });
          if (seen.noCredit) return json(402, { error: { type: 'not-enough-usage-to-run-paid-actor', message: 'You have reached your monthly usage limit' } });
          if (run[1] === apify.SEARCH_ACTOR) return json(201, { data: { id: 'run1', status: 'SUCCEEDED', defaultDatasetId: 'ds1', chargedEventCounts: { result: 3 } } });
          return json(201, { data: { id: 'run2', status: 'RUNNING', defaultDatasetId: 'ds2' } });
        }
        if (u.pathname === '/v2/actor-runs/run2') {
          return json(200, { data: { id: 'run2', status: 'SUCCEEDED', defaultDatasetId: 'ds2', chargedEventCounts: { 'yt-download-1080p': 9 } } });
        }
        if (u.pathname === '/v2/datasets/ds1/items') {
          return json(200, [
            { id: 'cc1amish', type: 'video', title: 'Amish farm drone footage, Creative Commons', duration: '00:00:45', channelName: 'Open Films', channelUrl: 'https://www.youtube.com/@openfilms', url: 'https://www.youtube.com/watch?v=cc1amish' },
            { id: 'short1', type: 'shorts', title: 'Amish farm drone footage', duration: '0:30', channelName: 'X', url: 'https://www.youtube.com/shorts/short1' },
            { id: 'long1', type: 'video', title: 'Amish farm drone footage', duration: '1:12:00', channelName: 'Y', url: 'https://www.youtube.com/watch?v=long1' },
          ]);
        }
        if (u.pathname === '/v2/datasets/ds2/items') {
          return json(200, [{ inputSource: 'https://www.youtube.com/watch?v=cc1amish', output: { url: `${base}/v2/key-value-stores/kv1/records/cc1amish.mp4` } }]);
        }
        if (u.pathname === '/v2/key-value-stores/kv1/records/cc1amish.mp4') {
          seen.fileAuth.push(req.headers.authorization || '');
          res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(src).size });
          return fs.createReadStream(src).pipe(res);
        }
        res.writeHead(404); res.end();
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, seen, base: `http://127.0.0.1:${server.address().port}` }));
  });

  await check('Apify: YouTube search (Creative Commons, HD, under 4 min), shorts/long videos dropped, cost counted', async () => {
    const fake = await fakeApify();
    try {
      const lines = [];
      const cfg = resolveOptions({ apify: true }, {}, {});
      const st = apify.makeApify({ APIFY_API_TOKEN: 'apify-test-token', APIFY_API_URL: `${fake.base}/v2` }, cfg, l => lines.push(l));
      const list = await apify.search('amish farm drone', { canvas: CANVAS, cfg, env: {}, apify: st });
      assert.deepStrictEqual(list.map(c => c.uid), ['youtube:cc1amish', 'youtube:long1']);   // the Short is dropped
      assert.deepStrictEqual(rankCandidates(list, { dur: 5 }, CANVAS, cfg).map(c => c.uid), ['youtube:cc1amish']);  // 72 min: too long unchecked
      assert.strictEqual(list[0].duration, 45);
      assert.ok(/Creative Commons/.test(list[0].license));
      const r = fake.seen.runs[0];
      assert.strictEqual(r.actor, apify.SEARCH_ACTOR);
      assert.deepStrictEqual(r.input.searchQueries, ['amish farm drone']);
      assert.ok(r.input.hasCC === true && r.input.isHD === true && r.input.lengthFilter === 'under4' && r.input.maxResults === 10);
      assert.ok(Number(r.cap) > 0 && Number(r.cap) <= 0.06, `cost cap ${r.cap}`);       // 10 results x $0.004 (+30%)
      assert.ok(Math.abs(st.spent - 0.012) < 1e-9, String(st.spent));                   // 3 results x $0.004
      assert.ok(fake.seen.auth.every(a => a === 'Bearer apify-test-token'));
      assert.ok(!lines.join('\n').includes('apify-test-token'));
      assert.ok(apify.levels.includes('alt') && !apify.levels.includes('shorter'));    // no paid search for wide queries
      assert.ok(resolveOptions({ apify: true }, {}, {}).sources.includes('apify'));
      assert.ok(!resolveOptions({}, {}, {}).sources.includes('apify'));                // off by default
    } finally { fake.server.close(); }
  });

  await check('Apify: the download fallback runs only after a refusal, and the token goes to Apify only', async () => {
    const fake = await fakeApify();
    try {
      const lines = [];
      const cfg = resolveOptions({ apifyDownload: true }, {}, {});
      const st = apify.makeApify({ APIFY_API_TOKEN: 'apify-test-token', APIFY_API_URL: `${fake.base}/v2` }, cfg, l => lines.push(l));
      const ctx = { canvas: CANVAS, cfg, env: {}, apify: st };
      const c = { id: 'cc1amish', duration: 45, source: 'youtube', pageUrl: 'https://www.youtube.com/watch?v=cc1amish' };
      const base = path.join(tmp, 'apify_cc1amish');
      const refused = async () => { const e = new Error('the site asks for a sign-in (bot check)'); e.refused = true; throw e; };
      const other = async () => { throw new Error('Video unavailable'); };
      await assert.rejects(apify.fetchYouTube(c, base, ctx, other), /Video unavailable/);   // not a refusal: no paid call
      assert.strictEqual(fake.seen.runs.length, 0);
      const got = await apify.fetchYouTube(c, base, ctx, refused);
      const p = await media.probe(got.file);
      assert.ok(p && p.duration > 8, JSON.stringify(p));
      const run = fake.seen.runs[0];
      assert.strictEqual(run.actor, apify.DOWNLOAD_ACTOR);
      assert.deepStrictEqual(run.input, { videoIds: ['cc1amish'], quality: '1080', storageType: 'apify' });
      assert.deepStrictEqual(fake.seen.fileAuth, ['Bearer apify-test-token']);         // the file is on the Apify host
      assert.ok(Math.abs(st.spent - 9 * 0.00075) < 1e-9, String(st.spent));
      assert.ok(/downloading it through Apify \(1080p, about \$0\.034\)/.test(lines.join('\n')), lines.join('\n'));
      fs.rmSync(got.file, { force: true });
      const noDl = { ...ctx, cfg: resolveOptions({}, {}, {}) };                          // fallback not allowed: no paid call
      await assert.rejects(apify.fetchYouTube(c, base, noDl, refused), /bot check/);
      assert.strictEqual(fake.seen.runs.length, 1);
      const long = { ...c, duration: 3600 };                                             // too long: never downloaded there
      await assert.rejects(apify.fetchYouTube(long, base, ctx, refused), /too long for an Apify download/);
      assert.strictEqual(fake.seen.runs.length, 1);
    } finally { fake.server.close(); }
  });

  await check('Apify: the job budget stops paid calls; "no credit" (402) switches Apify off; token never logged', async () => {
    const fake = await fakeApify();
    try {
      const lines = [];
      const cfg = resolveOptions({ apify: true, apifyBudgetUsd: 0.03 }, {}, {});
      const st = apify.makeApify({ APIFY_API_TOKEN: 'apify-test-token', APIFY_API_URL: `${fake.base}/v2` }, cfg, l => lines.push(l));
      const ctx = { canvas: CANVAS, cfg, env: {}, apify: st };
      await assert.rejects(apify.search('amish farm', ctx), /budget reached/);          // 10 x $0.004 > $0.03
      assert.strictEqual(fake.seen.runs.length, 0);
      await assert.rejects(apify.search('amish farm', ctx), /off for this job/);        // stays off, no call
      assert.strictEqual(fake.seen.runs.length, 0);
      fake.seen.noCredit = true;
      const st2 = apify.makeApify({ APIFY_API_TOKEN: 'apify-test-token', APIFY_API_URL: `${fake.base}/v2` }, resolveOptions({ apify: true }, {}, {}), l => lines.push(l));
      await assert.rejects(apify.search('amish farm', { ...ctx, cfg: resolveOptions({ apify: true }, {}, {}), apify: st2 }), /402/);
      assert.ok(/Apify is off for this job: .*monthly usage limit/.test(lines.join('\n')), lines.join('\n'));
      assert.ok(!lines.join('\n').includes('apify-test-token'));
      assert.strictEqual(apify.parseDuration('1:02:03'), 3723);
      assert.strictEqual(apify.parseDuration(42), 42);
    } finally { fake.server.close(); }
  });

  await check('Apify end to end (CLI): Apify search → YouTube refuses the free download → Apify download → clip + credits', async () => {
    if (process.platform === 'win32') return;                                          // the fake yt-dlp is a shell script
    const fake = await fakeApify();
    try {
      const fakeYtdlp = path.join(tmp, 'fake-yt-dlp.sh');
      fs.writeFileSync(fakeYtdlp, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 2026.10.21; exit 0; fi\n' +
        'echo "ERROR: [youtube] cc1amish: Sign in to confirm you\'re not a bot" >&2\nexit 1\n');
      fs.chmodSync(fakeYtdlp, 0o755);
      const job = path.join(tmp, 'apifyjob');
      fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
      fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS }));
      fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify([{ i: 0, kind: 'stock', start: 0, end: 3, dur: 3, text: 'an amish farm' }]));
      fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify([{ i: 0, query: 'amish farm drone', alt: [] }]));
      // a video-site clip is always checked now: a fake Gemini API (free check) calls it clean
      const gem = http.createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        const results = Array.from({ length: 8 }, (x, k) => ({ n: k + 1, subject: 'farm', verdict: 'GOOD', reason: 'clean, fits' }));
        res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ results }) }] } }] }));
      });
      await new Promise(r => gem.listen(0, '127.0.0.1', r));
      const env = { ...process.env, APIFY_API_TOKEN: 'apify-test-token', APIFY_API_URL: `${fake.base}/v2`, YTDLP_PATH: fakeYtdlp,
        GEMINI_API_KEY: 'gemini-test-key', GEMINI_API_URL: `http://127.0.0.1:${gem.address().port}/models` };
      for (const k of ['YTDLP_PROXY', 'YTDLP_PROXY_FALLBACK', 'YTDLP_PROXY_FILE', 'WEBSHARE_API_KEY', 'STOCK_SOURCES']) delete env[k];
      const out = await new Promise((resolve, reject) => {
        const { spawn } = require('child_process');
        const ch = spawn(process.execPath, [path.join(__dirname, 'cli.js'), job, '--sources', 'apify', '--apify-download', '--json'], { env });
        let s = '';
        ch.stdout.on('data', d => { s += d; });
        ch.stderr.on('data', d => { s += d; });
        ch.on('close', code => (code === 0 ? resolve(s) : reject(new Error(`exit ${code}: ${s.slice(-600)}`))));
      });
      gem.close();
      const r = JSON.parse(out.trim().split('\n').pop());
      assert.strictEqual(r.made, 1, out.slice(-800));
      assert.ok(r.verify.checked >= 1 && r.bySource.apify === 1 && r.pictureSlots === 0, JSON.stringify(r));
      assert.ok(Math.abs(r.apifyUsd - (0.012 + 9 * 0.00075)) < 0.0005, String(r.apifyUsd));
      assert.ok(await media.isGoodOutput(path.join(job, 'stock', 'stk_0.mp4'), CANVAS, 90));
      const credits = fs.readFileSync(path.join(job, 'stock', 'CREDITS.txt'), 'utf8');
      assert.ok(/Apify \(YouTube\) cc1amish/.test(credits) && /Creative Commons/.test(credits), credits);
      const log = fs.readFileSync(path.join(job, 'log.txt'), 'utf8');
      assert.ok(/downloading it through Apify/.test(log) && /Apify: 2 run\(s\) in this job/.test(log), log);
      assert.ok(!log.includes('apify-test-token') && !out.includes('apify-test-token'));
    } finally { fake.server.close(); }
  });

  // ---------- match quality (owner, 15 Nov 2026: "zara bhi accuracy nahi") ----------
  await check('match: the 24 real picks of job 20261115-105424 → the 15 good ones kept, the 9 wrong ones dropped', () => {
    const { matchInfo } = require('./queries.js');
    const { goodMatch } = require('./index.js');
    const real = [   // [query + alternatives, title, keep?] (YouTube/Dailymotion picks, no Gemini check)
      [['old rotary phone dusty shelf', 'vintage typewriter abandoned attic'], "Dylan Dreyer's son Calvin learns to use a rotary phone", false],
      [['hands typing laptop home office'], "Close-Up of Woman's Hands Typing on Laptop in Office | Slow motion | Sony FX3 Ci", true],
      [['fingers typing laptop keyboard close up'], 'Free Stock Footage | Sliding Extreme Close Up Shot of Pair of Male Hands Typing', true],
      [['small seedling beside big tree'], 'Small Plant Growing Near Tree Time Lapse - 7 Days Growing Tiny Plant', true],
      [['fast train passing station'], "Train Passing by [FOOTAGE FULL-HD] PGP's Free Stock", true],
      [['3d printed head model desk'], '3D Print Timelapse: Yoshi Head Main Part', true],
      [['hands typing script paper desk'], 'MANUAL PAPER CUTTING MACHINE | A3 HAND CUTTING MACHINE | PAPER CUTTING MACHINE', false],
      [['identical mannequin heads in row', 'crowd in same uniform from behind'], '“I thrive off playing against these players I look up to”: Luke Littler aiming f', false],
      [['paintbrushes and coins on desk', 'artist workspace easel daylight'], 'Daylight™ Artist Studio Lamp', false],
      [['clothing rack in wardrobe'], 'Close-up of a Hand Picking Clothing off a Rack in a Store – Royalty-Free Footage', true],
      [['modern kitchen interior daytime'], 'Modern Outdoor living Design Daytime', false],
      [['casual clothes flat lay bed'], "UK woman's flat is so damp her clothes and handbags are covered in MOULD", false],
      [['window light on empty chair'], 'Empty Chairs Loop (Free Footage)', true],
      [['middle aged woman from behind window'], 'Middle aged woman sitting near the window in the train, looking and thinking abo', true],
      [['shuffling cards on table'], 'Royalty Free Stock Footage of Preparing cards to shuffle onto casino table', true],
      [['dice rolling on table'], 'High Roll Dice Casino Table Game', true],
      [['empty gray wall room'], "NYPL's Eerily Empty Rose Reading Room", false],
      [['sewing machine stitching fabric'], 'FREE FOOTAGE Sewing Machine', true],
      [['microphone and headphones on desk', 'recording studio microphone close up'], 'Large Condenser Microphone Close Up - Copyright Free Stock Footage Clip', true],
      [['script pages on wooden desk', 'typewriter paper close up'], 'Beachfront B-Roll: Typewriter Close Up - Regular Speed (Free to Use HD Stock Vid', true],
      [['two puzzle pieces fitting together'], '42,000 piece jigsaw puzzle timelapse', true],
      [['hands typing on laptop keyboard'], 'Close up typing on laptop  Woman hands professional using typing keyboard sit at', true],
      [['empty leather wallet on table', 'coins scattered on wooden table'], '3D Letters on wooden Table Sign', false],
      [['train cars coupling close up'], 'Steam Locomotive No.12 Coupling Up To The Train And The Speeder Passing By 5-4-1', false],
    ];
    const wrong = real.filter(([qs, title, keep]) => goodMatch(matchInfo(qs, { title }), { title }, 2, false) !== keep);
    assert.deepStrictEqual(wrong.map(r => r[1].slice(0, 40)), []);
    assert.ok(goodMatch(matchInfo(['modern kitchen interior daytime'], { title: 'Modern Outdoor living Design Daytime' }), { title: 'x' }, 2, true));  // Gemini will look
    assert.strictEqual(matchInfo(['shuffling cards on table'], { title: 'cards to shuffle onto casino table' }).hits, 3);       // shuffle ~ shuffling
    assert.strictEqual(matchInfo(['old barn'], { title: 'a field', tags: 'barn, farm' }).hits, 1);                              // tags count
    assert.strictEqual(matchInfo(['wooden barn door'], { title: 'barn', description: 'an old wooden door' }).hits, 2);          // description: +1 at most
  });

  await check('match: free stock sites need the subject word (real Pixabay picks of job 20261127-213313, lighthouse story)', () => {
    const { matchInfo, keyWord } = require('./queries.js');
    const { goodMatch } = require('./index.js');
    const ok = (qs, tags) => goodMatch(matchInfo(qs, { title: tags, tags }, { needKey: true }), { title: tags, tags }, 1, false);
    const slot0 = ['man climbing old lighthouse stairs', 'walking up narrow lighthouse steps', 'climbing spiral staircase inside lighthouse'];
    const slot3 = ['giant ocean waves winter storm', 'huge crashing waves rough sea', 'massive storm waves coastal ocean'];
    const slot5 = ['flashing lighthouse lamp shining light', 'town lamp', 'town light'];
    const slot7 = ['sailors walking up hill morning', 'fishermen climbing coastal hill morning', 'town morning'];
    assert.deepStrictEqual(slot0.concat(slot5[0], slot7[0]).map(keyWord), ['lighthouse', 'lighthouse', 'staircase', 'lighthouse', 'sailor']);
    assert.ok(!ok(slot0, 'walking, busy, people, pace, step, bike, way, street, legs, live wallpaper'));       // was picked
    assert.ok(!ok(slot5, 'plasma ball, plasma lamp, lamp, discharge, electricity, physical toy, flashes, light rays'));
    assert.ok(!ok(slot7, 'mountains, coastal, hills, aerial, hiking, climbing, landscape, mountain, steep, height'));
    assert.ok(ok(slot3, 'ocean, sea, waves, crash, coast, coastline, seashore, beach, water, storm, sky, foam'));  // was right
    assert.ok(ok(slot0, 'wave, lighthouse, ocean, coast, blue, landscape'));                                     // in the results
    assert.ok(ok(slot5, 'lighthouse, night view, starry sky, cloud, time lapse, old building'));
    assert.ok(ok(['empty chair'], ''));                                         // a clip with no words still ranks last
    // 1-hour Amish test job of 29 Nov 2026 (VidStudio): the off-tone Pixabay picks are dropped now ...
    const { badWord } = require('./queries.js');
    const pick = (qs, tags) => !badWord(tags, qs) && ok(qs, tags);
    assert.ok(!pick(['amish loud', 'loud', 'loud close up'], 'vu meter, volume, gauge, analog, audio, loud, sound'));     // one-word alt
    assert.ok(!pick(['amish night', 'night', 'night close up'], 'shanghai, tall buildings, the bund, night view, city, lights, night'));
    assert.ok(!pick(['amish child', 'child', 'child close up'], 'child, aeroplane, flight, game, fly, wings, nature'));
    assert.ok(!pick(['sewing blue fabric dress', 'blue dress fabric close up', 'woman sewing blue garment'],
      'lava, liquid, swirl, beautiful wallpaper, wave, texture, fabric, background'));                                  // graphics
    assert.ok(!pick(['wooden door closing', 'hand closing rustic door', 'door shutting indoors'],
      'statue, dragon, red, beijing, lion, tradition, china, gate, metal, temple, door'));                               // 1 short word
    assert.ok(!pick(['woman hands on butter churn', 'mother looking at floor', 'hands holding wooden butter churn'],
      'tornado, storm, field, twister, funnel, weather, extreme weather, mother nature'));
    // ... and fitting ones stay
    assert.ok(pick(['wooden door closing', 'hand closing rustic door'], 'door, wooden, wood, entrance, closing, old'));
    assert.ok(pick(['young bride and groom'], 'couple, love, wedding, marriage, bride, groom, woman, man'));
    assert.ok(pick(['woman cooking'], 'kitchen, cooking, woman, pot, food'));                    // an -ing subject when nothing else
    // without needKey (YouTube/Dailymotion keep their own rule) the plasma lamp is still a strong match
    assert.ok(matchInfo(slot5, { title: 'plasma lamp, lamp, flashes, light rays, shining' }).strong);
  });

  await check('talking/text filter: vlogs, interviews, lyrics, logos, green screen out; a word that is in the query is allowed', () => {
    const { badWord } = require('./queries.js');
    assert.strictEqual(badWord('Woman talking to camera, vlog style', ['hands typing laptop']), 'talking');
    assert.strictEqual(badWord('Song lyrics on screen', ['rain on window']), 'lyrics');
    assert.strictEqual(badWord('green screen businessman', ['office worker']), 'green screen');
    assert.strictEqual(badWord('Animated logo reveal intro', ['city at night']), 'Animated');
    assert.strictEqual(badWord('Podcast microphone on a desk', ['podcast microphone on desk']), '');      // asked for
    assert.strictEqual(badWord('Close up of hands typing', ['hands typing laptop']), '');
  });

  await check('ranking: the best match wins (not the first result), talking clips are left out, Pexels/Pixabay after the video sites', async () => {
    let dmAsked = 0;
    const server = http.createServer((req, res) => {
      const base = `http://127.0.0.1:${server.address().port}`;
      const u = new URL(req.url, base);
      const json = body => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (u.pathname === '/pexels/videos/search') {
        const v = (id, slug) => ({ id, url: `https://www.pexels.com/video/${slug}-${id}/`, duration: 9, user: { name: 'P', url: '' },
          video_files: [{ link: `${base}/clip.mp4`, width: 1280, height: 720, file_type: 'video/mp4' }] });
        return json({ videos: [v(2001, 'office-building-exterior'), v(2003, 'woman-talking-to-camera-vlog'),
          v(2004, 'cat-sleeping-on-sofa'), v(2002, 'close-up-of-hands-typing-on-a-laptop')] });
      }
      if (u.pathname === '/dm/videos') { dmAsked++; return json({ list: [] }); }
      if (u.pathname === '/clip.mp4') {
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(src).size });
        return fs.createReadStream(src).pipe(res);
      }
      res.writeHead(404); res.end();
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const port = server.address().port;
      const job = path.join(tmp, 'rankjob');
      fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
      fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS }));
      fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify([{ i: 5, kind: 'stock', start: 0, end: 3, dur: 3, text: 'typing' }]));
      fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify([{ i: 5, query: 'hands typing laptop home office', alt: [] }]));
      const env = { PEXELS_API_KEY: 'k', PEXELS_API_URL: `http://127.0.0.1:${port}/pexels/videos/search`, DAILYMOTION_API_URL: `http://127.0.0.1:${port}/dm/videos` };
      const r = await fillStock(job, { env, quiet: true, sources: ['pexels', 'dailymotion'], judge: cleanJudge });
      assert.strictEqual(r.made, 1, JSON.stringify(r.failed));
      const e = r.clips[0];
      assert.ok(e.source === 'pexels' && e.id === '2002', `${e.source} ${e.id}`);                  // result 4, the best match
      assert.ok(/^3\/5 words/.test(e.match), e.match);
      assert.ok(dmAsked > 0);                                // Dailymotion is searched before Pexels now (owner, 29 Nov 2026); it had nothing
      const log = fs.readFileSync(path.join(job, 'log.txt'), 'utf8');
      // 1 left: the talking-to-camera clip is out, the sleeping cat and the office building lack the subject (laptop)
      assert.ok(/1 matching clip\(s\); best Pexels "close up of hands typing on a laptop" \(3 of 5 words/.test(log), log);
    } finally { server.close(); }
  });

  await check('sentence parts (keywords.json "parts"): one clip per part, joined frame-exact; a part with nothing → one clip', async () => {
    const asked = [];
    const server = http.createServer((req, res) => {
      const base = `http://127.0.0.1:${server.address().port}`;
      const u = new URL(req.url, base);
      if (u.pathname === '/pexels/videos/search') {
        const q = u.searchParams.get('query');
        asked.push(q);
        const v = (id, slug) => ({ id, url: `https://www.pexels.com/video/${slug}-${id}/`, duration: 9, user: { name: 'P', url: '' },
          video_files: [{ link: `${base}/clip.mp4`, width: 1280, height: 720, file_type: 'video/mp4' }] });
        const videos = /farm/.test(q) ? [v(5001, 'farm-field-at-dawn'), v(5002, 'farm-field-at-dawn-aerial')]
          : /barn/.test(q) ? [v(5101, 'old-red-barn-door')] : [];
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ videos }));
      }
      if (u.pathname === '/clip.mp4') {
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(src).size });
        return fs.createReadStream(src).pipe(res);
      }
      res.writeHead(404); res.end();
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const env = { PEXELS_API_KEY: 'k', PEXELS_API_URL: `http://127.0.0.1:${server.address().port}/pexels/videos/search` };
      const mk = (name, secondQuery) => {
        const job = path.join(tmp, name);
        fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
        fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS }));
        fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify([{ i: 4, kind: 'stock', start: 1, end: 4.2, dur: 3.2, text: 'x' }]));
        fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify([{ i: 4, query: 'farm field dawn', alt: [], parts: [
          { sub: 0, start: 1, end: 2.55, dur: 1.55, query: 'farm field dawn', alt: [] },
          { sub: 1, start: 2.55, end: 4.2, dur: 1.65, query: secondQuery, alt: [] }] }]));
        return job;
      };
      const job = mk('partsjob', 'red barn door');
      // the check gets each part's own spoken words (voice/words.json), not the plan's words
      fs.mkdirSync(path.join(job, 'voice'), { recursive: true });
      fs.writeFileSync(path.join(job, 'voice', 'words.json'), JSON.stringify([['the', 1.1, 1.3], ['farm', 1.3, 1.8],
        ['at', 2.0, 2.3], ['dawn,', 2.3, 2.6], ['then', 2.7, 3], ['the', 3, 3.2], ['barn.', 3.2, 3.8]].map(([w, start, end]) => ({ w, start, end }))));
      assert.deepStrictEqual(loadJob(job).slots[0].parts.map(p => p.text), ['the farm at dawn,', 'then the barn.']);
      const r = await fillStock(job, { env, quiet: true, sources: ['pexels'] });
      assert.strictEqual(r.made, 1, JSON.stringify(r.failed));
      const e = r.clips[0];
      assert.deepStrictEqual(e.parts.map(p => [p.sub, p.id, p.frames]), [[0, '5001', 47], [1, '5101', 49]]);   // 30 fps: 30-77-126
      assert.strictEqual(e.frames, 96);
      assert.ok(await media.isGoodOutput(path.join(job, 'stock', 'stk_4.mp4'), CANVAS, 96));                  // joined, exact
      assert.ok(!fs.existsSync(path.join(job, 'stock', '_tmp')) || !fs.readdirSync(path.join(job, 'stock', '_tmp')).length);
      const credits = fs.readFileSync(path.join(job, 'stock', 'CREDITS.txt'), 'utf8');
      assert.ok(/slot 4\.0/.test(credits) && /slot 4\.1/.test(credits) && /5101/.test(credits), credits);
      const again = await fillStock(job, { env, quiet: true, sources: ['pexels'] });                         // resume
      assert.strictEqual(again.skipped, 1);

      const job2 = mk('partsjob2', 'zebra crossing night');                                                 // nothing for part 1
      const r2 = await fillStock(job2, { env, quiet: true, sources: ['pexels'] });
      assert.strictEqual(r2.made, 1, JSON.stringify(r2.failed));
      assert.ok(!r2.clips[0].parts && r2.clips[0].id === '5001' && r2.clips[0].frames === 96, JSON.stringify(r2.clips[0]));
      assert.ok(/part 1 \("zebra crossing night"\) found nothing usable, so one clip for the whole slot/.test(
        fs.readFileSync(path.join(job2, 'log.txt'), 'utf8')));
    } finally { server.close(); }
  });

  await check('ego lite (engine "ego"): YouTube/Dailymotion search through a fake ego pool, several at once, one line + usual search on not_installed/limit', async () => {
    const { egoForJob } = require('./ego.js');
    const { SOURCES } = require('./index.js');
    const calls = { pools: 0, searches: [], closed: 0 };
    let inFlight = 0, maxInFlight = 0;
    const fakeEgo = (answer) => ({
      egoPool() {
        calls.pools++;
        return {
          async search(site, query) {
            inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise(r => setTimeout(r, 20));
            inFlight--;
            calls.searches.push(`${site}:${query}`);
            return answer(site, query);
          },
          async close() { calls.closed++; },
        };
      },
    });
    const lines = [];
    const vids = {
      youtube: [{ url: 'https://www.youtube.com/watch?v=abcdefghijk', title: 'Amish farm drone footage', seconds: 40 },
        { url: 'https://www.youtube.com/shorts/ZYXWVUTSRQP', title: 'amish farm at sunrise b roll', seconds: 25 }],
      dailymotion: [{ url: 'https://www.dailymotion.com/video/x8abc12', title: 'Amish farm aerial footage', seconds: 30 }],
    };
    const e = egoForJob({ ego: fakeEgo(site => ({ ok: true, videos: vids[site] })), warn: l => lines.push(l) });
    const ctx = { egoSearch: e.search, env: { YTDLP_PATH: '/nonexistent/yt-dlp' }, canvas: CANVAS, cfg: resolveOptions({}, {}, {}) };
    const yt = await SOURCES.youtube.search('amish farm', ctx);                      // never reaches yt-dlp
    assert.deepStrictEqual(yt.map(c => c.id).sort(), ['ZYXWVUTSRQP', 'abcdefghijk']);
    const dm = await SOURCES.dailymotion.search('amish farm', ctx);
    assert.deepStrictEqual(dm.map(c => [c.id, c.pageUrl]), [['x8abc12', 'https://www.dailymotion.com/video/x8abc12']]);
    await Promise.all([e.search('youtube', 'a', 5), e.search('youtube', 'b', 5)]);
    await e.close();
    assert.strictEqual(calls.pools, 1);                          // one pool for the whole job ...
    assert.strictEqual(calls.closed, 1);                         // ... closed at the end
    assert.strictEqual(maxInFlight, 2);                          // several searches at once (the pool spreads them)
    assert.deepStrictEqual(lines, []);

    // the page limit: one line, then null (the usual search) without asking ego again
    const lim = egoForJob({ ego: fakeEgo(() => ({ ok: false, reason: 'limit', message: 'this job already read 60 pages' })), warn: l => lines.push(l) });
    assert.strictEqual(await lim.search('youtube', 'x', 5), null);
    const n = calls.searches.length;
    assert.strictEqual(await lim.search('youtube', 'y', 5), null);
    assert.strictEqual(calls.searches.length, n);
    await lim.close();
    assert.strictEqual(lines.length, 1);
    assert.ok(/ego lite is off for the rest of this job \(limit: this job already read 60 pages\)/.test(lines[0]), lines[0]);

    // not installed: through fillStock, one warning, then the usual search
    // (Dailymotion's public API on a fake server here: nothing goes to the network and yt-dlp is never run)
    const notInstalled = fakeEgo(() => ({ ok: false, reason: 'not_installed', message: 'ego lite is not installed' }));
    let dmAsked = 0;
    const api = http.createServer((req, res) => { dmAsked++; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"list":[]}'); });
    await new Promise(r => api.listen(0, '127.0.0.1', r));
    try {
      const job = path.join(tmp, 'egojob');
      fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
      fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS, stock: { engine: 'ego' } }));
      fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify([{ i: 0, kind: 'stock', start: 0, end: 3, dur: 3, text: 'farm' }]));
      fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify([{ i: 0, query: 'amish farm drone', alt: [] }]));
      const env = { DAILYMOTION_API_URL: `http://127.0.0.1:${api.address().port}/videos` };
      const r = await fillStock(job, { env, quiet: true, sources: ['dailymotion'], ego: notInstalled, judge: cleanJudge });
      assert.strictEqual(r.warnings.length, 1, JSON.stringify(r.warnings));
      assert.ok(/ego lite is off for the rest of this job \(not_installed/.test(r.warnings[0]));
      assert.ok(/ego lite is off/.test(fs.readFileSync(path.join(job, 'log.txt'), 'utf8')));
      assert.ok(dmAsked > 0);                                                            // the usual search ran
    } finally { api.close(); }
    const plain = resolveOptions({}, {}, {});
    assert.strictEqual(plain.engine, 'auto');                                                           // no field: as before
  });

  await check('AI check pass: BAD clip → slot made again without it; no checker → clips removed (requireVerify) or kept unchecked', async () => {
    const server = http.createServer((req, res) => {
      const base = `http://127.0.0.1:${server.address().port}`;
      const u = new URL(req.url, base);
      if (u.pathname === '/pexels/videos/search') {
        const q = u.searchParams.get('query');
        const v = (id, slug) => ({ id, url: `https://www.pexels.com/video/${slug}-${id}/`, duration: 9, user: { name: 'P', url: '' },
          video_files: [{ link: `${base}/clip.mp4`, width: 1280, height: 720, file_type: 'video/mp4' }] });
        const videos = /farm/.test(q) ? [v(6001, 'farm-field-at-dawn')]
          : /barn/.test(q) ? [v(6101, 'old-red-barn-door'), v(6102, 'red-barn-door-close-up')] : [];
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ videos }));
      }
      if (u.pathname === '/clip.mp4') {
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(src).size });
        return fs.createReadStream(src).pipe(res);
      }
      res.writeHead(404); res.end();
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const env = { PEXELS_API_KEY: 'k', PEXELS_API_URL: `http://127.0.0.1:${server.address().port}/pexels/videos/search` };
      const mk = name => {
        const job = path.join(tmp, name);
        fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
        fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS, stock: { verify: true } }));
        fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify([
          { i: 1, kind: 'stock', start: 0, end: 2, dur: 2, text: 'the farm' }, { i: 2, kind: 'stock', start: 2, end: 4, dur: 2, text: 'the barn' }]));
        fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify([
          { i: 1, query: 'farm field dawn', alt: [] }, { i: 2, query: 'red barn door', alt: [] }]));
        return job;
      };
      // a fake checker: the first barn clip is BAD, everything else GOOD; it sees one 3-frame picture per clip
      const seen = [];
      let barns = 0;
      const judge = { state: { used: { fake: 0 }, costUsd: 0 }, async check(items) {
        this.state.used.fake++;
        const results = {};
        for (const it of items) {
          seen.push(it.query);
          assert.ok(fs.statSync(it.image).size > 1000 && it.query);
          results[it.id] = it.query === 'red barn door' && barns++ === 0 ? { ok: false, reason: 'subway doors' } : { ok: true, reason: 'fits' };
        }
        return { results, provider: 'fake', costUsd: 0 };
      } };
      const job = mk('verifyjob');
      const r = await fillStock(job, { env, quiet: true, sources: ['pexels'], judge, concurrency: 1 });
      assert.strictEqual(r.made, 2, JSON.stringify(r.failed));
      const byI = Object.fromEntries(r.clips.map(c => [c.i, c]));
      assert.strictEqual(byI[2].id, '6102');                       // the BAD clip is never used: the next candidate at once
      assert.ok(byI[1].verified === 'good' && byI[2].verified === 'good');
      assert.strictEqual(seen.length, 3);                           // judged inside the search: farm, barn (BAD), barn 2
      assert.ok(r.verify.bad === 1 && r.verify.remade === 0 && r.verify.removed === 0, JSON.stringify(r.verify));
      assert.ok(/slot 2: the AI check \(fake\) said BAD for Pexels 6101: subway doors; looking further/.test(fs.readFileSync(path.join(job, 'log.txt'), 'utf8')));
      const again = await fillStock(job, { env, quiet: true, sources: ['pexels'], judge, concurrency: 1 });   // resume: no new checks
      assert.strictEqual(again.skipped, 2);
      assert.strictEqual(seen.length, 3);

      // no checker can run: the default drops unchecked clips (they show a picture); requireVerify false keeps them
      const none = { state: { used: {}, costUsd: 0 }, async check() { return { unavailable: 'no Gemini account, no key' }; } };
      const r2 = await fillStock(mk('verifyjob2'), { env, quiet: true, sources: ['pexels'], judge: none, concurrency: 1 });
      assert.ok(r2.made === 0 && r2.failed.length === 2 && /no AI check available/.test(r2.failed[0].reason), JSON.stringify(r2));
      assert.ok(/AI check not available \(no Gemini account, no key\): 2 clip\(s\) removed/.test(r2.warnings.join('\n')));
      const r3 = await fillStock(mk('verifyjob3'), { env, quiet: true, sources: ['pexels'], judge: none, concurrency: 1, requireVerify: false });
      assert.ok(r3.made === 2 && r3.clips.every(c => c.verified === 'unchecked'), JSON.stringify(r3.clips));
    } finally { server.close(); }
  });

  await check('relevance: the specific query only finds a BAD clip; the slot goes on with wider queries and uses a GOOD one', async () => {
    const asked = [];
    const server = http.createServer((req, res) => {
      const base = `http://127.0.0.1:${server.address().port}`;
      const u = new URL(req.url, base);
      if (u.pathname === '/pexels/videos/search') {
        const q = u.searchParams.get('query');
        asked.push(q);
        const v = (id, slug) => ({ id, url: `https://www.pexels.com/video/${slug}-${id}/`, duration: 9, user: { name: 'P', url: '' },
          video_files: [{ link: `${base}/clip.mp4`, width: 1280, height: 720, file_type: 'video/mp4' }] });
        // the specific query finds only a weak clip; the shorter ones find the real garage clips (job of 29 Nov 2026)
        const videos = q === 'stacking water jugs garage' ? [v(7001, 'water-jugs-in-a-swamp')]
          : [v(7002, 'water-jugs-stacked-in-a-garage'), v(7003, 'water-jugs-on-a-garage-shelf'), v(7004, 'blue-water-jugs-on-garage-floor')];
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ videos }));
      }
      if (u.pathname === '/clip.mp4') {
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(src).size });
        return fs.createReadStream(src).pipe(res);
      }
      res.writeHead(404); res.end();
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const env = { PEXELS_API_KEY: 'k', PEXELS_API_URL: `http://127.0.0.1:${server.address().port}/pexels/videos/search` };
      const job = path.join(tmp, 'sparejob');
      fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
      fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS, stock: { verify: true } }));
      fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify([{ i: 1, kind: 'stock', start: 0, end: 2, dur: 2, text: 'water jugs' }]));
      fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify([{ i: 1, query: 'stacking water jugs garage', alt: [] }]));
      // the swamp clip (the only one of the specific query) and the next one are BAD, the rest GOOD
      let n = 0;
      const judge = { state: { used: {}, costUsd: 0 }, async check(items) {
        const results = {};
        for (const it of items) { n++; results[it.id] = n <= 2 ? { ok: false, reason: 'wrong place' } : { ok: true, reason: 'fits' }; }
        return { results, provider: 'fake', costUsd: 0 };
      } };
      const r = await fillStock(job, { env, quiet: true, sources: ['pexels'], judge, concurrency: 1 });
      assert.strictEqual(r.made, 1, JSON.stringify(r.failed));
      assert.ok(['7002', '7003', '7004'].includes(String(r.clips[0].id)) && r.clips[0].verified === 'good', JSON.stringify(r.clips));
      assert.strictEqual(r.clips[0].file, 'stock/stk_1.mp4');
      assert.ok(r.verify.bad === 2 && r.verify.removed === 0, JSON.stringify(r.verify));
      assert.ok(asked.some(q => q !== 'stacking water jugs garage'), JSON.stringify(asked));   // it searched wider
      const tmpLeft = fs.existsSync(path.join(job, 'stock', '_tmp')) ? fs.readdirSync(path.join(job, 'stock', '_tmp')) : [];
      assert.ok(!tmpLeft.some(f => /^(spare|wave)_/.test(f)), JSON.stringify(tmpLeft));
    } finally { server.close(); }
  });

  // ---------- Serper (a fake Serper API: nothing is paid) ----------
  await check('Serper: video search with the key in a header, only YouTube/Vimeo/Dailymotion links, a query budget, off on 403', async () => {
    const serperSrc = require('./sources/serper.js');
    const seen = [];
    const api = http.createServer((req, res) => {
      let body = '';
      req.on('data', d => { body += d; });
      req.on('end', () => {
        seen.push({ key: req.headers['x-api-key'], body: JSON.parse(body || '{}'), path: req.url });
        if (req.headers['x-api-key'] !== 'serper-test-key') { res.writeHead(403); return res.end('{"message":"Unauthorized."}'); }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ videos: [
          { title: 'Hands typing on laptop keyboard close up - free stock footage', link: 'https://www.youtube.com/watch?v=yt1hands', duration: '0:45', channel: 'Free Clips', snippet: 'office' },
          { title: 'Typing on laptop in office, 4K stock footage', link: 'https://vimeo.com/123456789', duration: '1:02', channel: 'V' },
          { title: 'Office typing hands laptop news report', link: 'https://www.cnn.com/videos/x', duration: '2:00', channel: 'CNN' },
          { title: 'Hands typing laptop office b-roll', link: 'https://www.dailymotion.com/video/x9abc', duration: '30', channel: 'D' },
        ] }));
      });
    });
    await new Promise(r => api.listen(0, '127.0.0.1', r));
    try {
      const lines = [];
      const cfg = resolveOptions({ serper: true, serperMaxQueries: 2 }, {}, {});
      const st = serperSrc.makeSerper({ SERPER_API_KEY: 'serper-test-key', SERPER_API_URL: `http://127.0.0.1:${api.address().port}` }, cfg, l => lines.push(l));
      const ctx = { canvas: CANVAS, cfg, env: {}, serper: st };
      const list = await serperSrc.search('hands typing laptop office', ctx);
      assert.deepStrictEqual(list.map(c => c.uid).sort(), ['dailymotion:x9abc', 'vimeo:123456789', 'youtube:yt1hands']);
      assert.ok(seen[0].key === 'serper-test-key' && seen[0].path === '/videos' && seen[0].body.num === 10 && /footage$/.test(seen[0].body.q));
      await serperSrc.search('hands typing laptop office', ctx);
      await assert.rejects(serperSrc.search('another query', ctx), /query budget reached \(2 of 2\)/);  // no third call
      assert.strictEqual(seen.length, 2);
      const st2 = serperSrc.makeSerper({ SERPER_API_KEY: 'wrong-key-123', SERPER_API_URL: `http://127.0.0.1:${api.address().port}` }, cfg, l => lines.push(l));
      await assert.rejects(serperSrc.search('x y', { ...ctx, serper: st2 }), /403/);
      assert.ok(st2.off && !lines.join('\n').includes('serper-test-key') && !lines.join('\n').includes('wrong-key-123'));
      assert.deepStrictEqual(serperSrc.siteOf('https://youtu.be/abc123'), { site: 'youtube', id: 'abc123' });
      assert.strictEqual(serperSrc.seconds('1:02:03'), 3723);
      assert.ok(!resolveOptions({}, {}, {}).sources.includes('serper'));                           // off by default
      assert.ok(serperSrc.tier === 3 && require('./sources/apify.js').tier === 4);                 // Serper before Apify
    } finally { api.close(); }
  });

  // ---------- My clips (the user's own licensed files, e.g. Envato downloads) ----------
  await check('my clips: matched by file name, used first, the file is never moved or deleted', async () => {
    const lib = path.join(tmp, 'myclips');
    fs.mkdirSync(path.join(lib, 'office'), { recursive: true });
    const good = path.join(lib, 'office', 'businessman-typing-on-laptop-2023-11-27-05-12-34-utc.mp4');
    fs.copyFileSync(src, good);
    fs.copyFileSync(src, path.join(lib, 'cat-sleeping-on-sofa.mp4'));
    const size = fs.statSync(good).size;
    const libSrc = require('./sources/library.js');
    assert.strictEqual(libSrc.wordsOfFile('office/businessman-typing-on-laptop-2023-11-27-05-12-34-utc.mov'), 'office businessman typing on laptop');
    const job = path.join(tmp, 'libjob');
    fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
    fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS, stock: { libraryDir: lib } }));
    fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify([{ i: 1, kind: 'stock', start: 0, end: 3, dur: 3, text: 'typing' }]));
    fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify([{ i: 1, query: 'hands typing laptop office', alt: [] }]));
    const namesOnly = { state: {}, async check(items) { return { results: {}, provider: 'fake' }; } };   // no words: names only
    const r = await fillStock(job, { quiet: true, env: {}, indexJudge: namesOnly });   // no keys at all: the folder alone
    assert.strictEqual(r.made, 1, JSON.stringify(r.failed));
    assert.ok(r.clips[0].source === 'library' && /businessman-typing/.test(r.clips[0].id), JSON.stringify(r.clips[0]));
    assert.ok(fs.existsSync(good) && fs.statSync(good).size === size);              // still there, unchanged
    assert.ok(await media.isGoodOutput(path.join(job, 'stock', 'stk_1.mp4'), CANVAS, 90));
    assert.ok(/My clips/.test(fs.readFileSync(path.join(job, 'stock', 'CREDITS.txt'), 'utf8')));
    assert.ok(resolveOptions({}, { libraryDir: lib }, {}).sources[0] === 'library');            // always first
    assert.ok(/no clip folder set/.test(await libSrc.check({}, {})));
  });

  await check('My clips AI index: IMG_0001.mp4 found for "ambulance at night" by the words an AI wrote once; kept in the folder', async () => {
    const lib = path.join(tmp, 'library-ai');
    fs.mkdirSync(lib, { recursive: true });
    fs.copyFileSync(src, path.join(lib, 'IMG_0001.mp4'));
    fs.copyFileSync(src, path.join(lib, 'IMG_0002.mp4'));
    const calls = [];
    const judge = { state: {}, async check(items) {
      calls.push(items.map(i => i.id));
      for (const it of items) assert.ok(fs.statSync(it.image).size > 1000);
      const words = { 'IMG_0001.mp4': 'ambulance, night, city street, flashing lights, emergency', 'IMG_0002.mp4': 'cows, barn, morning' };
      return { results: Object.fromEntries(items.map(i => [i.id, { ok: true, words: words[i.id] }])), provider: 'fake' };
    } };
    const mk = name => {
      const job = path.join(tmp, name);
      fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
      fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS, stock: { libraryDir: lib } }));
      fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify([{ i: 1, kind: 'stock', start: 0, end: 3, dur: 3, text: 'an ambulance came' }]));
      fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify([{ i: 1, query: 'ambulance at night', alt: [] }]));
      return job;
    };
    const r = await fillStock(mk('aiindexjob'), { quiet: true, env: {}, indexJudge: judge });
    assert.strictEqual(r.made, 1, JSON.stringify(r.failed));
    assert.ok(r.clips[0].source === 'library' && r.clips[0].id === 'IMG_0001.mp4', JSON.stringify(r.clips[0]));
    const index = JSON.parse(fs.readFileSync(path.join(lib, '.heygen-clips-index.json'), 'utf8'));
    assert.ok(/ambulance/.test(index.clips['IMG_0001.mp4'].words) && index.clips['IMG_0002.mp4']);
    assert.deepStrictEqual(calls, [['IMG_0001.mp4', 'IMG_0002.mp4']]);                   // one call for both
    await fillStock(mk('aiindexjob2'), { quiet: true, env: {}, indexJudge: judge });       // once only: no new call
    assert.strictEqual(calls.length, 1);
    fs.appendFileSync(path.join(lib, 'IMG_0002.mp4'), Buffer.alloc(10));                  // a changed clip is looked at again
    const { indexFolder } = require('./library-index.js');
    const r2 = await indexFolder(lib, { judge });
    assert.deepStrictEqual(calls[1], ['IMG_0002.mp4']);
    assert.ok(r2.total === 2 && r2.indexed === 2 && r2.newNow === 1);
    assert.ok(fs.statSync(path.join(lib, 'IMG_0001.mp4')).size === fs.statSync(src).size);   // clips never touched
    fs.appendFileSync(path.join(lib, 'IMG_0001.mp4'), Buffer.alloc(10));                  // Stop before the next call
    const ac = new AbortController();
    ac.abort();
    const r3 = await indexFolder(lib, { judge, signal: ac.signal });
    assert.ok(r3.stopped && r3.newNow === 0 && calls.length === 2, JSON.stringify(r3));
  });

  // ---------- Envato (a fake Envato site + the real headless Chrome; no account, nothing on screen) ----------
  await check('Envato: headless search → details → Download → license (project) → file → clip; human check stops it', async () => {
    let chromeOk = true;
    try { require('../chrome.js').findChrome(); } catch { chromeOk = false; }
    if (!chromeOk) return;                                                     // no Chrome on this computer: skip
    const seen = { projects: [], downloads: 0, details: [] };
    const page = (title, body, script = '') => `<!doctype html><html><head><title>${title}</title></head><body>` +
      `<header><input data-testid="search-form-input"></header>${body}<script>${script}</script></body></html>`;
    const site = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      const html = h => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(h); };
      if (u.pathname === '/') return html(page('Envato', '<main>home</main>'));
      if (u.pathname === '/search/stock-video/u-barn1') {                // the item's own page: a size menu, no single size
        return html(page('Barn', '<main>Barn Doors Opening Close Up Download 4K Barn 9 seconds 3840 x 2160 px 25 fps H.264</main>'));
      }
      if (u.pathname.startsWith('/stock-video/')) {
        if (/blocked/.test(u.pathname)) return html('<!doctype html><title>Just a moment...</title><body>Verify you are human</body>');
        if (/barn/.test(u.pathname)) {                                   // the new app's cards + the size menu (+ signed out)
          const out = /signedout/.test(u.pathname) ? '<button>Sign in</button>' : '';
          const card = '<div data-item-uuid="u-barn1" style="--ar:1.7778"><div data-cy="item-card">' +
            '<a data-analytics-item_id="u-barn1" data-analytics-item_title="Barn Doors Opening Close Up" data-analytics-item_author="Farmer" href="/search/stock-video/u-barn1">x</a>' +
            '<span>0:09 • Barn Doors Opening Close Up</span><button data-cy="item-action-download" aria-label="Download"></button></div></div>';
          return html(page('App search', `${out}<div id="grid"></div><div id="menu" role="dialog" style="display:none">` +
            '<button id="q4k">4K (3840 x 2160 / 1.22 GB)</button><button id="q1440">1440P (2560 x 1440 / 2.0 MB)</button>' +
            '<button id="q1080">1080P (1920 x 1080 / 3.10 MB)</button></div>',
          `setTimeout(() => { document.getElementById('grid').innerHTML = ${JSON.stringify(card)};
             document.querySelector('[data-cy=item-action-download]').onclick = () => { document.getElementById('menu').style.display = 'block'; }; }, 300);
           document.getElementById('q4k').onclick = () => { location.href = '/download/u-barn1?quality=4k&project=app'; };
           document.getElementById('q1440').onclick = () => { location.href = '/download/u-barn1?quality=1440&project=app'; };
           document.getElementById('q1080').onclick = () => { location.href = '/download/u-barn1?quality=1080&project=app'; };`));
        }
        const cards = [['amish-farm-drone-footage-ABC1234', 'Amish Farm Drone Footage', 'FarmFilms'],
          ['amish-farm-at-sunset-BIG9999', 'Amish Farm At Sunset Aerial', 'BigFiles'],
          ['woman-talking-to-camera-TALK777', 'Woman Talking To Camera About Farm', 'Vlogs']];
        const items = cards.map(([slug, t, a]) => `<div data-testid="video-card"><a data-testid="title-link" href="/${slug}">${t}</a>` +
          `<a data-testid="author-link" href="/user/${a}">${a}</a></div>`).join('');
        return html(page('Search', '<div id="grid"></div>', `setTimeout(() => { document.getElementById('grid').innerHTML = ${JSON.stringify(items)}; }, 400)`));
      }
      const item = u.pathname.match(/^\/[a-z0-9-]+-([A-Z0-9]{6,})$/);
      if (item) {
        seen.details.push(item[1]);
        const big = item[1] === 'BIG9999';
        return html(page('Item', `<h1>Item ${item[1]}</h1><aside data-testid="sidebar-container">Attributes Length 0:09 Resolution 1280 x 720 ` +
          `File Size ${big ? '1.2 GB' : '3.1 MB'} Frame Rate 25 fps Video Encoding H.264 Orientation Horizontal ` +
          '<button data-testid="button-download-preview">Download preview</button><button data-testid="button-download">Download</button></aside>' +
          '<div id="box" role="dialog" style="display:none"><input id="proj" type="text" placeholder="Project name"><button id="go">License &amp; download</button></div>',
        `document.querySelector('[data-testid=button-download]').onclick = () => { document.getElementById('box').style.display = 'block'; };
         document.getElementById('go').onclick = () => { const p = document.getElementById('proj').value; if (!p) return; location.href = '/download/${item[1]}?project=' + encodeURIComponent(p); };`));
      }
      if (u.pathname.startsWith('/download/')) {
        seen.downloads++;
        seen.projects.push(u.searchParams.get('project'));
        if (u.searchParams.get('quality')) seen.quality = u.searchParams.get('quality');
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-disposition': 'attachment; filename="amish-farm-drone.mp4"', 'content-length': fs.statSync(src).size });
        return fs.createReadStream(src).pipe(res);
      }
      res.writeHead(404); res.end();
    });
    await new Promise(r => site.listen(0, '127.0.0.1', r));
    const oldData = process.env.HG_DATA_DIR;
    process.env.HG_DATA_DIR = path.join(tmp, 'envato-data');
    try {
      const accounts = require('./envato/accounts.js');
      accounts.update('tester', m => { m.name = 'tester'; m.addedAt = new Date().toISOString(); });
      const base = `http://127.0.0.1:${site.address().port}`;
      const env = { ENVATO_BASE_URL: base };
      const job = path.join(tmp, 'envjob');
      fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
      fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS }));
      fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify([
        { i: 1, kind: 'stock', start: 0, end: 3, dur: 3, text: 'farm' }, { i: 2, kind: 'stock', start: 3, end: 6, dur: 3, text: 'x' },
        { i: 3, kind: 'stock', start: 6, end: 9, dur: 3, text: 'barn' }]));
      fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify([
        { i: 1, query: 'amish farm drone', alt: [] }, { i: 2, query: 'barn doors opening', alt: [] }, { i: 3, query: 'blocked page test', alt: [] }]));
      // one slot at a time: the human check of slot 3 must come after slots 1-2 (at once, it stops Envato for all, as it should)
      const r = await fillStock(job, { env, quiet: true, sources: ['envato'], envatoGapSec: 0, concurrency: 1, lanes: 1 });
      const e = r.clips.find(c => c.i === 1);
      assert.ok(e && e.source === 'envato' && e.id === 'ABC1234', `${JSON.stringify(r.failed)}\n${fs.readFileSync(path.join(job, 'log.txt'), 'utf8')}`);
      assert.ok(await media.isGoodOutput(path.join(job, 'stock', 'stk_1.mp4'), CANVAS, 90));
      assert.deepStrictEqual([...seen.projects].sort(), ['HeyGen tool videos', 'app']);  // old page: license box; new app: card
      assert.strictEqual(seen.downloads, 2);                                              // one download per clip, no more
      const e2 = r.clips.find(c => c.i === 2);
      assert.ok(e2 && e2.id === 'u-barn1', JSON.stringify(r.clips));                       // the new app's card
      assert.strictEqual(seen.quality, '1080');           // not the 1.22 GB 4K, and not the smaller 1440P (never above 1080p)
      assert.ok(!seen.details.includes('TALK777'));                                       // talking clip never opened
      assert.strictEqual(accounts.usedToday(accounts.readMeta('tester')), 2);
      const log = fs.readFileSync(path.join(job, 'log.txt'), 'utf8');
      assert.ok(/Envato Elements is off for the rest of this run: Envato asked for a human check/.test(log), log);
      assert.ok(r.failed.some(f => f.i === 3));
      assert.ok(!fs.existsSync(path.join(process.env.HG_DATA_DIR, 'profiles', 'envato-tester', 'stock-envato.lock')));   // lock released

      // Envato ended the session (the page shows "Sign in"): no click, the account is marked, the profile is kept
      const job2 = path.join(tmp, 'envjob2');
      fs.mkdirSync(path.join(job2, 'plan'), { recursive: true });
      fs.writeFileSync(path.join(job2, 'input.json'), JSON.stringify({ canvas: CANVAS }));
      fs.writeFileSync(path.join(job2, 'plan', 'timeline.json'), JSON.stringify([{ i: 1, kind: 'stock', start: 0, end: 3, dur: 3, text: 'barn' }]));
      fs.writeFileSync(path.join(job2, 'plan', 'keywords.json'), JSON.stringify([{ i: 1, query: 'barn doors opening signedout', alt: [] }]));
      const before = seen.downloads;
      const r2 = await fillStock(job2, { env, quiet: true, sources: ['envato'], envatoGapSec: 0, concurrency: 1 });
      assert.strictEqual(r2.made, 0);
      assert.strictEqual(seen.downloads, before);                                         // nothing clicked
      const log2 = fs.readFileSync(path.join(job2, 'log.txt'), 'utf8');
      assert.ok(/Envato signed out the account "tester"\. Log in again/.test(log2), log2);
      assert.strictEqual(accounts.readMeta('tester').loggedIn, false);
      assert.ok(fs.existsSync(path.join(process.env.HG_DATA_DIR, 'profiles', 'envato-tester', 'Default')));   // login data kept
    } finally {
      await require('./envato/browser.js').close('tester').catch(() => {});
      if (oldData === undefined) delete process.env.HG_DATA_DIR; else process.env.HG_DATA_DIR = oldData;
      site.close();
    }
  });

  await check('Envato Remove: the login folder moves to profiles/_removed/ (never deleted), refused while in use; temp data only', async () => {
    const oldData = process.env.HG_DATA_DIR;
    process.env.HG_DATA_DIR = path.join(tmp, 'envato-remove-data');                // never the owner's data folder
    try {
      const envato = require('./envato/index.js');
      const accounts = require('./envato/accounts.js');
      const browser = require('./envato/browser.js');
      accounts.update('tester2', m => { m.name = 'tester2'; m.loggedIn = true; });
      const dir = browser.profileDir('tester2');
      fs.mkdirSync(path.join(dir, 'Default'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'Default', 'Cookies'), 'the saved login');
      fs.writeFileSync(path.join(dir, accounts.LOCK), String(process.ppid));      // another live program is downloading
      await assert.rejects(envato.removeAccount('tester2'), /downloading a clip right now/);
      assert.ok(fs.existsSync(path.join(dir, 'Default', 'Cookies')));
      fs.rmSync(path.join(dir, accounts.LOCK));
      const r = await envato.removeAccount('tester2');
      assert.ok(r.removed && !fs.existsSync(dir) && !envato.listAccounts().some(a => a.name === 'tester2'));
      assert.ok(r.keptAt.startsWith(path.join(process.env.HG_DATA_DIR, 'profiles', '_removed', 'envato-tester2-')), r.keptAt);
      assert.strictEqual(fs.readFileSync(path.join(r.keptAt, 'Default', 'Cookies'), 'utf8'), 'the saved login');
      assert.ok(!fs.existsSync(path.join(r.keptAt, accounts.LOCK)));
      assert.deepStrictEqual(envato.keptCopies('tester2'), [r.keptAt]);            // what "add tester2" will name in its note
      assert.deepStrictEqual(envato.keptCopies('tester3'), []);
    } finally {
      if (oldData === undefined) delete process.env.HG_DATA_DIR; else process.env.HG_DATA_DIR = oldData;
    }
  });

  await check('Envato limits: 16:9 only, too long for 20 MB left out before any click, defaults 20 MB / 1080p', () => {
    const env = require('./sources/envato.js');
    const cfg = resolveOptions({ envato: true }, {}, {});
    assert.ok(cfg.envatoMaxMB === 20 && cfg.envatoMaxHeight === 1080 && cfg.envatoAspect === '16:9');
    const card = (ar, duration) => ({ ar, duration, app: true });
    assert.doesNotThrow(() => env.precheck(card(1.7778, 12), cfg, CANVAS, 3));
    assert.throws(() => env.precheck(card(1.8963, 12), cfg, CANVAS, 3), /not 16:9/);              // 2K DCI / 21:9 crops
    assert.throws(() => env.precheck(card(1.7778, 40), cfg, CANVAS, 3), /probably above 20 MB/);  // 40 s x 0.7 MB/s
    assert.throws(() => env.precheck(card(1.7778, 4), cfg, CANVAS, 8), /too short/);
    assert.doesNotThrow(() => env.precheck(card(1.8963, 12), resolveOptions({ envatoAspect: 'any' }, {}, {}), CANVAS, 3));
  });

  await check('Envato accounts: every account at once, the free one first, signed-out / limit hands over, captcha stops', async () => {
    const oldData = process.env.HG_DATA_DIR;
    process.env.HG_DATA_DIR = path.join(tmp, 'envato-bulk-data');                  // never the owner's data folder
    const envato = require('./envato/index.js');
    const accounts = require('./envato/accounts.js');
    const site = require('./envato/site.js');
    const env = require('./sources/envato.js');
    const realWith = envato.withAccount, realSearch = site.search;
    try {
      for (const n of ['a1', 'a2', 'a3']) accounts.update(n, m => { m.name = n; m.loggedIn = true; });
      const cfg = resolveOptions({ envato: true, envatoGapSec: 45 }, {}, {});
      assert.strictEqual(env.lanes(cfg), 3);
      assert.strictEqual(cfg.envatoDailyCap, 500);                                   // the tool's own cap (Envato: 500 a day)
      assert.deepStrictEqual(envato.listAccounts().map(a => a.dailyCap), [500, 500, 500]);
      assert.strictEqual(envato.listAccounts({ cap: 40 })[0].dailyCap, 40);
      accounts.recordDownload('a1');                                                 // a1 must pause 45 s: another goes first
      assert.notStrictEqual(accounts.pick(null, 25, { gapMs: 45000 }).account.name, 'a1');
      let now = 0, most = 0, used = [], fail = {};
      envato.withAccount = async (name, fn) => {
        used.push(name);
        if (fail[name]) throw fail[name];
        now++; most = Math.max(most, now);
        try { await new Promise(r => setTimeout(r, 30)); return await fn(null, null, 'http://x'); } finally { now--; }
      };
      site.search = async () => Object.assign([{ id: 'X1', title: 'barn', url: 'u', author: '' }], { notice: '' });
      const lines = [];
      const ctx = { cfg, env: {}, log: l => lines.push(l), envatoOff: new Map() };
      await Promise.all([1, 2, 3].map(() => env.search('barn', ctx)));
      assert.deepStrictEqual([...used].sort(), ['a1', 'a2', 'a3']);                  // one each ...
      assert.strictEqual(most, 3);                                                   // ... all at the same time
      // 7 slots at once on 3 accounts: every search runs (each in its own tab of the account's Chrome), none waits
      const seven = await Promise.allSettled(Array.from({ length: 7 }, () => env.search('barn', ctx)));
      assert.ok(seven.every(x => x.status === 'fulfilled'), JSON.stringify(seven.map(x => x.reason && x.reason.message)));
      used = [];
      fail = { a1: Object.assign(new Error('signed out'), { loggedOut: true, sourceOff: true }),
        a2: Object.assign(new Error('Envato says this account reached its download limit'), { accountOff: 'download limit', limit: true }) };
      const sorted = accounts.pick(null, 25, { gapMs: 45000 }).ok.map(a => a.name);
      const r = await env.search('barn', ctx);
      assert.ok(r.length === 1 && used[used.length - 1] === 'a3', JSON.stringify(used));
      for (const n of sorted.slice(0, sorted.indexOf('a3'))) assert.ok(ctx.envatoOff.has(n));   // the ones before a3 handed over
      if (used.includes('a1')) {
        assert.ok(lines.some(l => /Envato signed out the account "a1"\. Log in again/.test(l)), lines.join('\n'));
        assert.strictEqual(accounts.readMeta('a1').loggedIn, false);
        assert.ok(fs.existsSync(path.join(process.env.HG_DATA_DIR, 'profiles', 'envato-a1')));   // the login is kept
      }
      if (used.includes('a2')) assert.ok(accounts.limitedToday(accounts.readMeta('a2')));       // rests until tomorrow
      // a human check is never got around by another account: it stops at once
      used = [];
      fail.a1 = fail.a2 = fail.a3 = Object.assign(new Error('Envato asked for a human check'), { sourceOff: true });
      await assert.rejects(env.search('barn', ctx), /human check/);
      assert.strictEqual(used.length, 1);
      // nobody left: Envato is off for the run, with every reason
      fail = { a1: fail.a1, a2: fail.a1, a3: Object.assign(new Error('signed out'), { loggedOut: true, sourceOff: true }) };
      ctx.envatoOff.set('a1', 'signed out by Envato').set('a2', 'download limit');
      await assert.rejects(env.search('barn', ctx), e => e.sourceOff && /no usable Envato account left \(.*a3: signed out by Envato/.test(e.message));
      assert.ok(lines.some(l => /Envato signed out the account "a3"\. Log in again/.test(l)) && accounts.readMeta('a3').loggedIn === false);
      assert.ok(fs.existsSync(path.join(process.env.HG_DATA_DIR, 'profiles', 'envato-a3')));                 // the login is kept
    } finally {
      envato.withAccount = realWith; site.search = realSearch;
      if (oldData === undefined) delete process.env.HG_DATA_DIR; else process.env.HG_DATA_DIR = oldData;
    }
  });

  await check('Envato size menu: the 1080p file first (not a smaller 720p, never 4K); lower only when no 1080p fits 20 MB', () => {
    const { chooseQuality } = require('./envato/site.js');
    const menu = labels => {
      let clicked = '';
      const els = labels.map(t => ({ innerText: t, getAttribute: () => null, getBoundingClientRect: () => ({ width: 1, height: 1 }), click() { clicked = t; } }));
      const box = { getBoundingClientRect: () => ({ width: 1, height: 1 }),
        querySelectorAll: q => (q === 'button[data-analytics-format_label]' ? [] : /^button/.test(q) ? els : []) };
      global.document = { querySelectorAll: () => [box] };
      return () => clicked;
    };
    const opts = { maxMB: 20, maxH: 1080, aspect: 16 / 9 };
    try {
      let got = menu(['4K (3840 x 2160 / 1.22 GB)', '1080P (1920 x 1080 / 9.5 MB)', '720P (1280 x 720 / 4.1 MB)']);
      assert.ok(/^1080P/.test(chooseQuality(opts)) && /^1080P/.test(got()));
      got = menu(['4K (3840 x 2160 / 1.22 GB)', '1080P (1920 x 1080 / 31 MB)', '720P (1280 x 720 / 12 MB)', '540P (960 x 540 / 5 MB)']);
      assert.ok(/^720P/.test(chooseQuality(opts)) && /^720P/.test(got()));         // the sharpest one under 20 MB
      menu(['4K (3840 x 2160 / 12 MB)']);
      assert.ok(/^none: /.test(chooseQuality(opts)));                                // 4K only: not taken
    } finally { delete global.document; }
  });

  await check('Envato: one Chrome per account; searches at once in their own tabs, downloads one at a time; quit at the end', async () => {
    const browser = require('./envato/browser.js');
    const { Connection } = require('./envato/cdp.js');
    const site = require('./envato/site.js');
    const envato = require('./envato/index.js');
    const oldData = process.env.HG_DATA_DIR;
    process.env.HG_DATA_DIR = path.join(tmp, 'envato-session-data');                // never the owner's data folder
    const real = { launch: browser.launch, close: browser.close, connect: Connection.connect, openPage: site.openPage };
    let launches = 0, closes = 0, now = 0, most = 0;
    try {
      require('./envato/accounts.js').update('t1', m => { m.name = 't1'; m.loggedIn = true; });
      browser.launch = async () => { launches++; await new Promise(r => setTimeout(r, 20)); return { port: 1, fresh: true }; };
      browser.close = async () => { closes++; };
      Connection.connect = async () => ({ close() {} });
      site.openPage = async () => ({ close: async () => {} });
      const work = async () => { now++; most = Math.max(most, now); await new Promise(r => setTimeout(r, 40)); now--; return 1; };
      await Promise.all(Array.from({ length: 5 }, () => envato.withAccount('t1', work, { shared: true })));
      assert.ok(launches === 1 && most === 5, `${launches} ${most}`);              // one Chrome, 5 tabs at once
      most = 0;
      await Promise.all(Array.from({ length: 3 }, () => envato.withAccount('t1', work)));
      assert.ok(launches === 1 && most === 1, `${launches} ${most}`);              // downloads: one at a time, same Chrome
      assert.strictEqual(closes, 0);                                               // it rests a little for the next search
      await envato.closeSessions();
      assert.strictEqual(closes, 1);
      assert.ok(!fs.existsSync(path.join(process.env.HG_DATA_DIR, 'profiles', 'envato-t1', 'stock-envato.lock')));   // lock released
    } finally {
      Object.assign(browser, { launch: real.launch, close: real.close });
      Connection.connect = real.connect; site.openPage = real.openPage;
      if (oldData === undefined) delete process.env.HG_DATA_DIR; else process.env.HG_DATA_DIR = oldData;
    }
  });

  await check('slot time: a hopeless slot gives up after slotSeconds (1 s here), the others are not held', async () => {
    let served = 0;
    const server = http.createServer((req, res) => {
      const base = `http://127.0.0.1:${server.address().port}`;
      const u = new URL(req.url, base);
      if (u.pathname === '/pexels/videos/search') {
        const v = id => ({ id, url: `https://www.pexels.com/video/old-red-barn-door-${id}/`, duration: 9, user: { name: 'P', url: '' },
          video_files: [{ link: `${base}/broken.mp4`, width: 1280, height: 720, file_type: 'video/mp4' }] });
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ videos: [8001, 8002, 8003, 8004, 8005, 8006].map(v) }));
      }
      if (u.pathname === '/broken.mp4') {                                         // every clip is broken, each takes 400 ms
        served++;
        return setTimeout(() => { res.writeHead(200, { 'content-type': 'video/mp4' }); res.end('not a video'); }, 400);
      }
      res.writeHead(404); res.end();
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const env = { PEXELS_API_KEY: 'k', PEXELS_API_URL: `http://127.0.0.1:${server.address().port}/pexels/videos/search` };
      const job = path.join(tmp, 'slottimejob');
      fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
      fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS }));
      fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify([{ i: 1, kind: 'stock', start: 0, end: 2, dur: 2, text: 'barn' }]));
      fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify([{ i: 1, query: 'old red barn door', alt: [] }]));
      const t0 = Date.now();
      const r = await fillStock(job, { env, quiet: true, sources: ['pexels'], slotSeconds: 1, tryAtOnce: 1 });
      assert.ok(r.failed.length === 1 && /gave up after 1 s/.test(r.failed[0].reason), JSON.stringify(r.failed));
      assert.ok(served >= 1 && served < 6, String(served));                       // stopped before trying them all
      assert.ok(Date.now() - t0 < 6000, String(Date.now() - t0));
    } finally { server.close(); }
  });

  await check('Envato downloads: 1 account one at a time, 2 accounts two at once, 3 accounts three (each keeps its pause)', async () => {
    const browser = require('./envato/browser.js');
    const { Connection } = require('./envato/cdp.js');
    const site = require('./envato/site.js');
    const envato = require('./envato/index.js');
    const src = require('./sources/envato.js');
    const oldData = process.env.HG_DATA_DIR;
    const real = { launch: browser.launch, close: browser.close, connect: Connection.connect, openPage: site.openPage,
      itemSize: site.itemSize, card: site.downloadFromCard };
    try {
      browser.launch = async () => ({ port: 1, fresh: true });
      browser.close = async () => {};
      Connection.connect = async () => ({ close() {} });
      site.openPage = async () => ({ close: async () => {} });
      site.itemSize = async () => null;
      const cfg = resolveOptions({ envato: true, envatoGapSec: 0 }, {}, {});
      for (const n of [1, 2, 3]) {
        process.env.HG_DATA_DIR = path.join(tmp, `envato-lanes-${n}`);              // never the owner's data folder
        const accounts = require('./envato/accounts.js');
        for (let a = 1; a <= n; a++) accounts.update(`L${a}`, m => { m.name = `L${a}`; m.loggedIn = true; });
        let now = 0, most = 0;
        site.downloadFromCard = async () => { now++; most = Math.max(most, now); await new Promise(r => setTimeout(r, 50)); now--; return '/nonexistent.mp4'; };
        const ctx = { cfg, env: {}, log: () => {}, envatoOff: new Map(), canvas: CANVAS, dur: 3 };
        const card = k => ({ app: true, id: `I${k}`, title: 't', duration: 5, ar: 16 / 9, pageUrl: 'http://x/p', searchUrl: 'http://x/s' });
        await Promise.all(Array.from({ length: 6 }, (x, k) => src.fetch(card(k), path.join(tmp, `lane${n}_${k}`), ctx)));
        assert.strictEqual(most, n, `${n} account(s): ${most} downloads at once`);
        assert.strictEqual([1, 2, 3].slice(0, n).reduce((a, k) => a + accounts.usedToday(accounts.readMeta(`L${k}`)), 0), 6);
        await envato.closeSessions();
      }
    } finally {
      Object.assign(browser, { launch: real.launch, close: real.close });
      Connection.connect = real.connect;
      Object.assign(site, { openPage: real.openPage, itemSize: real.itemSize, downloadFromCard: real.card });
      if (oldData === undefined) delete process.env.HG_DATA_DIR; else process.env.HG_DATA_DIR = oldData;
    }
  });

  await check('5 slots on 1, 2 or 3 Envato accounts (with a pause): all from Envato, no slot lost to the line, Pexels never wins it', async () => {
    const browser = require('./envato/browser.js');
    const { Connection } = require('./envato/cdp.js');
    const site = require('./envato/site.js');
    const envato = require('./envato/index.js');
    const oldData = process.env.HG_DATA_DIR;
    const real = { launch: browser.launch, close: browser.close, connect: Connection.connect, openPage: site.openPage,
      itemSize: site.itemSize, card: site.downloadFromCard, search: site.search };
    const server = http.createServer((req, res) => {
      const base = `http://127.0.0.1:${server.address().port}`;
      const u = new URL(req.url, base);
      if (u.pathname === '/pexels/videos/search') {
        const q = u.searchParams.get('query'), slug = q.toLowerCase().replace(/[^a-z]+/g, '-');
        const videos = [1, 2, 3].map(k => ({ id: `${slug}${k}`.length + k * 1000 + q.length * 10, url: `https://www.pexels.com/video/${slug}-${k}/`,
          duration: 9, user: { name: 'P', url: '' }, video_files: [{ link: `${base}/clip.mp4`, width: 1280, height: 720, file_type: 'video/mp4' }] }));
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ videos }));
      }
      if (u.pathname === '/clip.mp4') {
        return setTimeout(() => {
          res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(src).size });
          fs.createReadStream(src).pipe(res);
        }, 200);
      }
      res.writeHead(404); res.end();
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const report = [];
    try {
      browser.launch = async () => ({ port: 1, fresh: true });
      browser.close = async () => {};
      Connection.connect = async () => ({ close() {} });
      site.openPage = async () => ({ close: async () => {} });
      site.itemSize = async () => null;
      // the fake Envato: 3 matching 16:9 cards per query; a download (= a licence) takes 300 ms
      site.search = async (page, q) => Object.assign([1, 2, 3].map(k => ({ id: `${q.replace(/\W+/g, '-')}-E${k}`, title: `${q} close up`,
        url: 'http://x/p', author: 'A', length: '0:09', ar: 1.7778, app: true, searchUrl: 'http://x/s' })), { notice: '' });
      let clicks = 0;
      site.downloadFromCard = async (conn, page, { id, dir }) => {
        clicks++;
        await new Promise(r => setTimeout(r, 300));
        const f = path.join(dir, `${id}.mp4`);
        fs.copyFileSync(src, f);
        return f;
      };
      const env = { PEXELS_API_KEY: 'k', PEXELS_API_URL: `http://127.0.0.1:${server.address().port}/pexels/videos/search` };
      const queries = ['old red barn door', 'green tractor field', 'white farm house', 'brown horse stable', 'wooden fence row'];
      for (const n of [1, 2, 3]) {
        process.env.HG_DATA_DIR = path.join(tmp, `envato-five-${n}`);                 // never the owner's data folder
        const accounts = require('./envato/accounts.js');
        for (let a = 1; a <= n; a++) accounts.update(`F${a}`, m => { m.name = `F${a}`; m.loggedIn = true; });
        const job = path.join(tmp, `fivejob${n}`);
        fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
        fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS }));
        fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify(queries.map((q, k) =>
          ({ i: k + 1, kind: 'stock', start: k * 2, end: k * 2 + 2, dur: 2, text: q }))));
        fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify(queries.map((q, k) => ({ i: k + 1, query: q, alt: [] }))));
        clicks = 0;
        const t0 = Date.now();
        // a 1.5 s pause per account and only 4 s per slot: waiting in line must not cost a slot its clip
        const r = await fillStock(job, { env, quiet: true, sources: ['envato', 'pexels'], envatoGapSec: 1.5, slotSeconds: 4 });
        const fromEnvato = r.clips.filter(c => c.source === 'envato').length;
        report.push(`${n} account(s): ${r.made}/5 clips, ${fromEnvato} from Envato, ${clicks} licence(s), ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        assert.strictEqual(r.made, 5, `${n} account(s): ${JSON.stringify(r.failed)}`);
        assert.strictEqual(fromEnvato, 5, report.join('; '));          // Envato first; Pexels only when Envato has nothing relevant
        assert.strictEqual(clicks, 5, report.join('; '));                // one licence per clip
        await envato.closeSessions();
      }
      console.log(`       ${report.join(' | ')}`);
    } finally {
      server.close();
      Object.assign(browser, { launch: real.launch, close: real.close });
      Connection.connect = real.connect;
      Object.assign(site, { openPage: real.openPage, itemSize: real.itemSize, downloadFromCard: real.card, search: real.search });
      if (oldData === undefined) delete process.env.HG_DATA_DIR; else process.env.HG_DATA_DIR = oldData;
    }
  });

  await check('slot time does not run while a slot stands in the Envato line: after the wait it still gets its second try', async () => {
    const browser = require('./envato/browser.js');
    const { Connection } = require('./envato/cdp.js');
    const site = require('./envato/site.js');
    const envato = require('./envato/index.js');
    const oldData = process.env.HG_DATA_DIR;
    const real = { launch: browser.launch, close: browser.close, connect: Connection.connect, openPage: site.openPage,
      itemSize: site.itemSize, card: site.downloadFromCard, search: site.search };
    process.env.HG_DATA_DIR = path.join(tmp, 'envato-line-data');                    // never the owner's data folder
    try {
      browser.launch = async () => ({ port: 1, fresh: true });
      browser.close = async () => {};
      Connection.connect = async () => ({ close() {} });
      site.openPage = async () => ({ close: async () => {} });
      site.itemSize = async () => null;
      site.search = async (page, q) => Object.assign([1, 2].map(k => ({ id: `${q.replace(/\W+/g, '-')}-E${k}`, title: `${q} close up`,
        url: 'http://x/p', author: 'A', length: '0:09', ar: 1.7778, app: true, searchUrl: 'http://x/s' })), { notice: '' });
      // every first item is downloaded (a turn in the line and a pause) but too dark to use, so each slot needs a second try
      const dark = path.join(tmp, 'dark.mp4');
      await media.run(media.FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
        'color=c=black:size=1280x720:rate=25:duration=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', dark]);
      site.downloadFromCard = async (conn, page, { id, dir }) => {
        await new Promise(r => setTimeout(r, 100));
        const f = path.join(dir, `${id}.mp4`);
        fs.copyFileSync(/-E1$/.test(id) ? dark : src, f);
        return f;
      };
      require('./envato/accounts.js').update('Q1', m => { m.name = 'Q1'; m.loggedIn = true; });
      const queries = ['old red barn door', 'green tractor field', 'white farm house'];
      const job = path.join(tmp, 'linejob');
      fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
      fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS }));
      fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify(queries.map((q, k) =>
        ({ i: k + 1, kind: 'stock', start: k * 2, end: k * 2 + 2, dur: 2, text: q }))));
      fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify(queries.map((q, k) => ({ i: k + 1, query: q, alt: [] }))));
      // one account, a 0.8 s pause, 6 downloads in a row: the last slot stands ~4 s in line, far over its 1.5 s
      const r = await fillStock(job, { env: {}, quiet: true, sources: ['envato'], envatoGapSec: 0.8, slotSeconds: 1.5 });
      assert.strictEqual(r.made, 3, JSON.stringify(r.failed));
      assert.ok(r.clips.every(c => /-E2$/.test(c.id)), JSON.stringify(r.clips.map(c => c.id)));
      await envato.closeSessions();
    } finally {
      Object.assign(browser, { launch: real.launch, close: real.close });
      Connection.connect = real.connect;
      Object.assign(site, { openPage: real.openPage, itemSize: real.itemSize, downloadFromCard: real.card, search: real.search });
      if (oldData === undefined) delete process.env.HG_DATA_DIR; else process.env.HG_DATA_DIR = oldData;
    }
  });

  await check('order + relevance: after BAD Envato clips the next Envato one; Pexels only when Envato has nothing relevant, never in a race', async () => {
    const browser = require('./envato/browser.js');
    const { Connection } = require('./envato/cdp.js');
    const site = require('./envato/site.js');
    const envato = require('./envato/index.js');
    const oldData = process.env.HG_DATA_DIR;
    const real = { launch: browser.launch, close: browser.close, connect: Connection.connect, openPage: site.openPage,
      itemSize: site.itemSize, card: site.downloadFromCard, search: site.search };
    const pexAsked = [];
    const server = http.createServer((req, res) => {
      const base = `http://127.0.0.1:${server.address().port}`;
      const u = new URL(req.url, base);
      if (u.pathname === '/pexels/videos/search') {
        const q = u.searchParams.get('query'), slug = q.toLowerCase().replace(/[^a-z]+/g, '-');
        pexAsked.push(q);
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ videos: [{ id: 5500 + q.length, url: `https://www.pexels.com/video/${slug}-1/`, duration: 9,
          user: { name: 'P', url: '' }, video_files: [{ link: `${base}/clip.mp4`, width: 1280, height: 720, file_type: 'video/mp4' }] }] }));
      }
      if (u.pathname === '/clip.mp4') {
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(src).size });
        return fs.createReadStream(src).pipe(res);
      }
      res.writeHead(404); res.end();
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      browser.launch = async () => ({ port: 1, fresh: true });
      browser.close = async () => {};
      Connection.connect = async () => ({ close() {} });
      site.openPage = async () => ({ close: async () => {} });
      site.itemSize = async () => null;
      site.search = async (page, q) => Object.assign([1, 2, 3].map(k => ({ id: `${q.replace(/\W+/g, '-')}-E${k}`, title: `${q} close up`,
        url: 'http://x/p', author: 'A', length: '0:09', ar: 1.7778, app: true, searchUrl: 'http://x/s' })), { notice: '' });
      site.downloadFromCard = async (conn, page, { id, dir }) => { const f = path.join(dir, `${id}.mp4`); fs.copyFileSync(src, f); return f; };
      // the barn: the first Envato clip BAD, the second GOOD; the tractor: the 4 Envato clips a slot may license (its
      // specific query, then the wider "green tractor") all BAD, then the Pexels one GOOD
      const seenBy = {};
      const judge = { state: { used: {}, costUsd: 0 }, async check(items) {
        const results = {};
        for (const it of items) {
          const k = (seenBy[it.query] = (seenBy[it.query] || 0) + 1);
          results[it.id] = it.query === 'old red barn door' ? { ok: k >= 2, reason: k >= 2 ? 'fits' : 'wrong barn' }
            : { ok: k >= 5, reason: k >= 5 ? 'fits' : 'not a tractor' };
        }
        return { results, provider: 'fake', costUsd: 0 };
      } };
      const env = { PEXELS_API_KEY: 'k', PEXELS_API_URL: `http://127.0.0.1:${server.address().port}/pexels/videos/search` };
      const mkJob = (name, queries) => {
        const job = path.join(tmp, name);
        fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
        fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS, stock: { verify: true } }));
        fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify(queries.map((q, k) =>
          ({ i: k + 1, kind: 'stock', start: k * 2, end: k * 2 + 2, dur: 2, text: q }))));
        fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify(queries.map((q, k) => ({ i: k + 1, query: q, alt: [] }))));
        return job;
      };
      process.env.HG_DATA_DIR = path.join(tmp, 'envato-order-data');                 // never the owner's data folder
      require('./envato/accounts.js').update('O1', m => { m.name = 'O1'; m.loggedIn = true; });
      const r = await fillStock(mkJob('orderjob', ['old red barn door', 'green tractor field']),
        { env, quiet: true, sources: ['envato', 'pexels'], envatoGapSec: 0, judge });
      const byI = Object.fromEntries(r.clips.map(c => [c.i, c]));
      assert.ok(byI[1] && byI[1].source === 'envato' && /-E2$/.test(byI[1].id), JSON.stringify(r.clips));   // the next Envato clip
      assert.ok(byI[2] && byI[2].source === 'pexels', JSON.stringify(r.clips));         // Envato had nothing relevant
      assert.ok(!pexAsked.some(q => /barn/.test(q)), JSON.stringify(pexAsked));        // never asked while Envato answered
      // a long Envato line (fair wait 0 s): with no YouTube/Dailymotion there is no race; Pexels/Pixabay never win one
      for (const k of Object.keys(seenBy)) delete seenBy[k];
      pexAsked.length = 0;
      const judgeAll = { state: { used: {}, costUsd: 0 }, async check(items) {
        return { results: Object.fromEntries(items.map(it => [it.id, { ok: true, reason: 'fits' }])), provider: 'fake', costUsd: 0 };
      } };
      const r2 = await fillStock(mkJob('orderjob2', ['white farm house', 'brown horse stable', 'wooden fence row']),
        { env, quiet: true, sources: ['envato', 'pexels'], envatoGapSec: 0.5, envatoFairWaitSec: 0, judge: judgeAll });
      assert.ok(r2.made === 3 && r2.clips.every(c => c.source === 'envato'), JSON.stringify(r2.clips.map(c => c.source)));
      assert.strictEqual(pexAsked.length, 0);
      await envato.closeSessions();
    } finally {
      server.close();
      Object.assign(browser, { launch: real.launch, close: real.close });
      Connection.connect = real.connect;
      Object.assign(site, { openPage: real.openPage, itemSize: real.itemSize, downloadFromCard: real.card, search: real.search });
      if (oldData === undefined) delete process.env.HG_DATA_DIR; else process.env.HG_DATA_DIR = oldData;
    }
  });

  await check('Stop: ends within 2 s in the Envato line, a download, the AI check and between slots; no child left; Continue keeps the clips', async () => {
    const { withSignal } = require('./stop.js');
    // a child process (ffmpeg / yt-dlp) is killed at once
    const ac0 = new AbortController();
    const t00 = Date.now();
    const p0 = withSignal(ac0.signal, () => media.run('sleep', ['29.4321']));
    setTimeout(() => ac0.abort(), 200);
    await assert.rejects(p0, e => e.code === 'STOPPED');
    assert.ok(Date.now() - t00 < 1500);
    const { execFileSync } = require('child_process');
    const left = execFileSync('ps', ['-axo', 'command']).toString().split('\n').filter(l => l.trim() === 'sleep 29.4321');
    assert.strictEqual(left.length, 0, 'the child process is gone');

    let hang = '', served = 0;
    const server = http.createServer((req, res) => {
      const base = `http://127.0.0.1:${server.address().port}`;
      const u = new URL(req.url, base);
      if (u.pathname === '/pexels/videos/search') {
        const q = u.searchParams.get('query'), slug = q.toLowerCase().replace(/[^a-z]+/g, '-');
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ videos: [{ id: 4400 + q.length, url: `https://www.pexels.com/video/${slug}-1/`, duration: 9,
          user: { name: 'P', url: '' }, video_files: [{ link: `${base}/clip.mp4`, width: 1280, height: 720, file_type: 'video/mp4' }] }] }));
      }
      if (u.pathname === '/clip.mp4') {
        served++;
        if (hang === 'download') return;                                     // the download never ends
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(src).size });
        return fs.createReadStream(src).pipe(res);
      }
      res.writeHead(404); res.end();
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const env = { PEXELS_API_KEY: 'k', PEXELS_API_URL: `http://127.0.0.1:${server.address().port}/pexels/videos/search` };
    const mkJob = (name, queries, verify = false) => {
      const job = path.join(tmp, name);
      fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
      fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS, stock: { verify } }));
      fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify(queries.map((q, k) =>
        ({ i: k + 1, kind: 'stock', start: k * 2, end: k * 2 + 2, dur: 2, text: q }))));
      fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify(queries.map((q, k) => ({ i: k + 1, query: q, alt: [] }))));
      return job;
    };
    const stopAfter = async (ms, job, opts, until) => {
      const ac = new AbortController();
      const t0 = Date.now();
      let at = 0;                                                            // the moment Stop is pressed
      const stop = () => { at = Date.now(); ac.abort(); };
      if (until) (async () => { while (!until() && Date.now() - t0 < 20000) await new Promise(r => setTimeout(r, 50)); stop(); })();
      else setTimeout(stop, ms);
      const r = await fillStock(job, { env, quiet: true, ...opts, signal: ac.signal });
      return { r, after: Date.now() - (at || t0) };
    };
    const browser = require('./envato/browser.js');
    const { Connection } = require('./envato/cdp.js');
    const site = require('./envato/site.js');
    const envato = require('./envato/index.js');
    const oldData = process.env.HG_DATA_DIR;
    const real = { launch: browser.launch, close: browser.close, connect: Connection.connect, openPage: site.openPage,
      itemSize: site.itemSize, card: site.downloadFromCard, search: site.search };
    try {
      // 1. between slots: one slot at a time, Stop after the first is done; Continue makes only the other two
      const j1 = mkJob('stopjob1', ['old red barn door', 'green tractor field', 'white farm house']);
      const a = await stopAfter(0, j1, { sources: ['pexels'], lanes: 1, concurrency: 1 },
        () => fs.existsSync(path.join(j1, 'stock', 'stk_1.mp4')));
      assert.ok(a.r.stopped && a.r.reason === 'stopped' && a.r.made >= 1 && a.r.made < 3 && !a.r.failed.length, JSON.stringify(a.r));
      assert.ok(a.after < 2000, `${a.after} ms`);
      const made = a.r.made;
      const c1 = await fillStock(j1, { env, quiet: true, sources: ['pexels'] });
      assert.ok(c1.skipped === made && c1.made === 3 - made && !c1.stopped, JSON.stringify(c1));   // Continue keeps the clips

      // 2. during a download that never ends: the fetch is cancelled
      hang = 'download';
      const j2 = mkJob('stopjob2', ['brown horse stable']);
      const b = await stopAfter(0, j2, { sources: ['pexels'] }, () => served > 0 && hang === 'download');
      assert.ok(b.r.stopped && b.after < 2000, `${b.after} ms`);
      hang = '';

      // 3. during the AI check (it never answers): the clip made stays; Continue checks it, downloads nothing new
      const never = { state: { used: {}, costUsd: 0 }, check: () => new Promise(() => {}) };
      const j3 = mkJob('stopjob3', ['wooden fence row'], true);
      const before = served;
      const c = await stopAfter(1500, j3, { sources: ['pexels'], judge: never });
      assert.ok(c.r.stopped && c.after < 2000, `${c.after} ms`);
      const good = { state: { used: {}, costUsd: 0 }, async check(items) {
        return { results: Object.fromEntries(items.map(it => [it.id, { ok: true, reason: 'fits' }])), provider: 'fake', costUsd: 0 };
      } };
      const c3 = await fillStock(j3, { env, quiet: true, sources: ['pexels'], judge: good });
      assert.ok(c3.skipped === 1 && c3.clips[0].verified === 'good' && served === before + 1, JSON.stringify(c3));

      // 4. in the Envato line (a 30 s pause): the waiting download is called off (no licence), the Chrome closed
      process.env.HG_DATA_DIR = path.join(tmp, 'envato-stop-data');                  // never the owner's data folder
      let launched = 0, closed = 0, clicks = 0;
      browser.launch = async () => { launched++; return { port: 1, fresh: true }; };
      browser.close = async () => { closed++; };
      Connection.connect = async () => ({ close() {} });
      site.openPage = async () => ({ close: async () => {} });
      site.itemSize = async () => null;
      site.search = async (page, q) => Object.assign([1, 2].map(k => ({ id: `${q.replace(/\W+/g, '-')}-S${k}`, title: `${q} close up`,
        url: 'http://x/p', author: 'A', length: '0:09', ar: 1.7778, app: true, searchUrl: 'http://x/s' })), { notice: '' });
      site.downloadFromCard = async (conn, page, { id, dir }) => { clicks++; const f = path.join(dir, `${id}.mp4`); fs.copyFileSync(src, f); return f; };
      require('./envato/accounts.js').update('S1', m => { m.name = 'S1'; m.loggedIn = true; });
      const j4 = mkJob('stopjob4', ['old red barn door', 'green tractor field']);
      const d = await stopAfter(0, j4, { sources: ['envato'], envatoGapSec: 30 }, () => clicks >= 1 && fs.existsSync(path.join(j4, 'stock', 'stk_1.mp4')));
      assert.ok(d.r.stopped && d.after < 2000, `${d.after} ms`);
      await new Promise(r => setTimeout(r, 300));
      assert.strictEqual(clicks, 1);                                                   // the waiting one was never clicked
      assert.ok(launched >= 1 && closed >= 1, `${launched} ${closed}`);                // its Chrome was closed
    } finally {
      server.close();
      Object.assign(browser, { launch: real.launch, close: real.close });
      Connection.connect = real.connect;
      Object.assign(site, { openPage: real.openPage, itemSize: real.itemSize, downloadFromCard: real.card, search: real.search });
      if (oldData === undefined) delete process.env.HG_DATA_DIR; else process.env.HG_DATA_DIR = oldData;
    }
  });

  await check('clean only: a watermarked clip is refused although its subject fits; all dirty → a picture with the reason; counts by source', async () => {
    const server = http.createServer((req, res) => {
      const base = `http://127.0.0.1:${server.address().port}`;
      const u = new URL(req.url, base);
      if (u.pathname === '/pexels/videos/search') {
        const q = u.searchParams.get('query'), slug = q.toLowerCase().replace(/[^a-z]+/g, '-');
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ videos: [1, 2, 3].map(k => ({ id: 3000 + q.length * 10 + k, url: `https://www.pexels.com/video/${slug}-${k}/`,
          duration: 9, user: { name: 'P', url: '' }, video_files: [{ link: `${base}/clip.mp4`, width: 1280, height: 720, file_type: 'video/mp4' }] })) }));
      }
      if (u.pathname === '/clip.mp4') {
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(src).size });
        return fs.createReadStream(src).pipe(res);
      }
      res.writeHead(404); res.end();
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const env = { PEXELS_API_KEY: 'k', PEXELS_API_URL: `http://127.0.0.1:${server.address().port}/pexels/videos/search` };
      const job = path.join(tmp, 'cleanjob');
      fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
      fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS, stock: { verify: true } }));
      const queries = ['old red barn door', 'green tractor field'];
      fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify(queries.map((q, k) =>
        ({ i: k + 1, kind: 'stock', start: k * 2, end: k * 2 + 2, dur: 2, text: q }))));
      fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify(queries.map((q, k) => ({ i: k + 1, query: q, alt: [] }))));
      // the barn: the first clip shows the barn but has a channel logo (BAD), the next one is clean; the tractor: every
      // clip has a watermark, a news banner or a caption
      const seenBy = {};
      const dirt = ['watermark in the corner', 'news banner at the bottom', 'burned-in caption'];
      const judge = { state: { used: {}, costUsd: 0 }, async check(items) {
        const results = {};
        for (const it of items) {
          const k = (seenBy[it.query] = (seenBy[it.query] || 0) + 1);
          results[it.id] = it.query === 'old red barn door' ? (k === 1 ? { ok: false, reason: 'barn fits, but a channel logo bottom right' } : { ok: true, reason: 'clean barn' })
            : { ok: false, reason: dirt[(k - 1) % 3] };
        }
        return { results, provider: 'fake', costUsd: 0 };
      } };
      const r = await fillStock(job, { env, quiet: true, sources: ['pexels'], judge });
      assert.strictEqual(r.made, 1, JSON.stringify(r.failed));
      assert.ok(r.clips[0].i === 1 && r.clips[0].verified === 'good', JSON.stringify(r.clips));
      const log = fs.readFileSync(path.join(job, 'log.txt'), 'utf8');
      assert.ok(/said BAD for Pexels \d+: barn fits, but a channel logo bottom right; looking further/.test(log), log.slice(-2000));
      const f = r.failed.find(x => x.i === 2);
      assert.ok(f && /^no clean, relevant clip: all (\d+) checked had a watermark\/caption\/logo\/banner \(\1\) or were off-topic \(0\)/.test(f.reason), JSON.stringify(r.failed));
      assert.deepStrictEqual([r.bySource.pexels, r.bySource.youtube, r.bySource.envato, r.pictureSlots], [1, 0, 0, 1]);
      assert.ok(/clips by source: Envato 0, YouTube 0, Dailymotion 0, Apify 0, Pexels 1, Pixabay 0; pictures used for 1 slot\(s\)/.test(log));
    } finally { server.close(); }
  });

  await check('YouTube/Dailymotion: news channels, politics and watermarked preview sites are dropped before any download', () => {
    const yt = require('./sources/youtube.js');
    const row = (id, title, channel) => ({ id, title, channel, duration: 60, channelUrl: '' });
    const kept = yt.toCandidates('storm crowd city street water farm', [
      row('a', 'Storm over the city street', 'euronews'), row('b', 'Crowd at Trump rally in the city', 'x'),
      row('c', 'Water drops on a farm', 'Videezy'), row('d', 'Old farm water pump 1940s', 'CriticalPast'),
      row('e', 'City street crowd at night', 'RT'), row('f', 'Storm over farm', 'ABC 23'),
      row('g', 'Farm water storm footage', 'Creative Stock Videos'), row('h', 'Storm clouds over a farm field', 'Free Footage Hub'),
    ]).map(c => c.id);
    assert.deepStrictEqual(kept, ['h']);
    // a word of the query itself is allowed: a slot about a rally may show a rally
    assert.deepStrictEqual(yt.toCandidates('presidential rally crowd', [row('i', 'Presidential rally crowd cheering', 'Free Footage Hub')]).map(c => c.id), ['i']);
  });

  await check('ego lite results: the uploader is the channel (news channels dropped by name); an unknown length is kept', async () => {
    const yt = require('./sources/youtube.js');
    const dm = require('./sources/dailymotion.js');
    const rows = site => [
      { url: site === 'youtube' ? 'https://www.youtube.com/watch?v=AAAAAAAAAAA' : 'https://www.dailymotion.com/video/xaaaa1',
        title: 'Storm clouds over a farm field', seconds: 40, uploader: 'euronews' },
      { url: site === 'youtube' ? 'https://www.youtube.com/watch?v=BBBBBBBBBBB' : 'https://www.dailymotion.com/video/xbbbb2',
        title: 'Storm clouds over the farm field', seconds: null, uploader: 'Free Footage Hub' },
    ];
    const ctx = { egoSearch: async site => rows(site) };
    const y = await yt.search('storm clouds farm field', ctx);
    assert.deepStrictEqual(y.map(c => [c.id, c.author, c.duration]), [['BBBBBBBBBBB', 'Free Footage Hub', 0]]);
    const d = await dm.search('storm clouds farm field', ctx);
    assert.deepStrictEqual(d.map(c => [c.id, c.author]), [['xbbbb2', 'Free Footage Hub']]);
  });

  await check('waves: the best candidate alone, then 3 at once; the best-ranked usable one of a wave wins', async () => {
    let now = 0, most = 0;
    const starts = [];
    const server = http.createServer((req, res) => {
      const base = `http://127.0.0.1:${server.address().port}`;
      const u = new URL(req.url, base);
      if (u.pathname === '/pexels/videos/search') {
        // the same match, ranked by length: 9001 (4 s) first ... 9005 (30 s) last
        const v = (id, d) => ({ id, url: `https://www.pexels.com/video/old-red-barn-door-${id}/`, duration: d, user: { name: 'P', url: '' },
          video_files: [{ link: `${base}/f/${id}.mp4`, width: 1280, height: 720, file_type: 'video/mp4' }] });
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ videos: [[9001, 4], [9002, 6], [9003, 9], [9004, 14], [9005, 30]].map(([id, d]) => v(id, d)) }));
      }
      const f = u.pathname.match(/^\/f\/(\d+)\.mp4$/);
      if (f) {
        starts.push([f[1], now]);
        now++; most = Math.max(most, now);
        return setTimeout(() => {
          now--;
          if (f[1] === '9001' || f[1] === '9002') { res.writeHead(200, { 'content-type': 'video/mp4' }); return res.end('broken'); }
          res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(src).size });
          fs.createReadStream(src).pipe(res);
        }, 300);
      }
      res.writeHead(404); res.end();
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const env = { PEXELS_API_KEY: 'k', PEXELS_API_URL: `http://127.0.0.1:${server.address().port}/pexels/videos/search` };
      const job = path.join(tmp, 'wavejob');
      fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
      fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS }));
      fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify([{ i: 1, kind: 'stock', start: 0, end: 2, dur: 2, text: 'barn' }]));
      fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify([{ i: 1, query: 'old red barn door', alt: [] }]));
      const r = await fillStock(job, { env, quiet: true, sources: ['pexels'] });
      assert.strictEqual(r.made, 1, JSON.stringify(r.failed));
      assert.strictEqual(String(r.clips[0].id), '9003', JSON.stringify(r.clips[0]));          // 9002 broken, 9003 beats 9004
      assert.strictEqual(r.clips[0].file, 'stock/stk_1.mp4');
      assert.deepStrictEqual(starts.map(x => x[0]), ['9001', '9002', '9003', '9004']);       // 9005 never downloaded
      assert.ok(starts[0][1] === 0 && most === 3, JSON.stringify(starts));                    // the best alone, then 3 at once
      assert.ok(await media.isGoodOutput(path.join(job, 'stock', 'stk_1.mp4'), CANVAS, 60));
      const left = fs.existsSync(path.join(job, 'stock', '_tmp')) ? fs.readdirSync(path.join(job, 'stock', '_tmp')) : [];
      assert.ok(!left.some(x => /^(wave|spare)_/.test(x)), JSON.stringify(left));
      assert.ok(/Pexels 9004 fits too, not needed/.test(fs.readFileSync(path.join(job, 'log.txt'), 'utf8')));
    } finally { server.close(); }
  });

  await check('Envato item page: a one-file item above 20 MB is left out before any click (no licence); a size menu goes on', async () => {
    const site = require('./envato/site.js');
    const envato = require('./envato/index.js');
    const src = require('./sources/envato.js');
    const read = text => { global.document = { body: { innerText: text } }; try { return site.readItemSize(); } finally { delete global.document; } };
    // the real pages' words (29 Nov 2026)
    assert.deepStrictEqual(read('Add as video reference Download 211MB Container Plastic Water 11 seconds 1920 x 1080 px 29.97 fps ProRes'),
      { size: '211MB', w: 1920, h: 1080 });
    assert.deepStrictEqual(read('reference Download 4K Water Bottle Blue 6 seconds 3840 x 2160 px 24 fps'), { size: '', w: 3840, h: 2160 });
    assert.strictEqual(read('Loading...'), null);
    const oldData = process.env.HG_DATA_DIR;
    process.env.HG_DATA_DIR = path.join(tmp, 'envato-size-data');                   // never the owner's data folder
    const realWith = envato.withAccount, realSize = site.itemSize, realCard = site.downloadFromCard;
    try {
      const accounts = require('./envato/accounts.js');
      accounts.update('s1', m => { m.name = 's1'; m.loggedIn = true; });
      let clicked = 0, size = { mb: 211, w: 1920, h: 1080 };
      envato.withAccount = async (name, fn) => fn(null, null, 'http://x');
      site.itemSize = async () => size;
      site.downloadFromCard = async () => { clicked++; throw Object.assign(new Error('stop here'), { scope: 'clip' }); };
      const cfg = resolveOptions({ envato: true, envatoGapSec: 0 }, {}, {});
      const ctx = { cfg, env: {}, log: () => {}, envatoOff: new Map(), canvas: CANVAS, dur: 3 };
      const c = { app: true, id: 'X', title: 't', duration: 11, ar: 16 / 9, pageUrl: 'http://x/search/stock-video/X', searchUrl: 'http://x/s' };
      await assert.rejects(src.fetch(c, path.join(tmp, 'sz'), ctx), e => e.scope === 'clip' && /211 MB \(1920x1080, one file.*before any click/.test(e.message));
      assert.strictEqual(clicked, 0);                                                // never clicked: no licence
      assert.strictEqual(accounts.usedToday(accounts.readMeta('s1')), 0);
      size = { mb: 0, w: 3840, h: 2160 };                                          // a size menu: the click goes on as before
      await assert.rejects(src.fetch(c, path.join(tmp, 'sz'), ctx), /stop here/);
      assert.strictEqual(clicked, 1);
    } finally {
      envato.withAccount = realWith; site.itemSize = realSize; site.downloadFromCard = realCard;
      if (oldData === undefined) delete process.env.HG_DATA_DIR; else process.env.HG_DATA_DIR = oldData;
    }
  });

  await check('clip length: closest to what the slot needs first, after the match (never instead of it)', () => {
    const { lengthMiss, byPool } = require('./index.js');
    assert.ok(lengthMiss(8, 5) === 0 && lengthMiss(10, 5) === 0);                   // a few seconds more than the slot
    assert.ok(lengthMiss(30, 5) > lengthMiss(14, 5) && lengthMiss(14, 5) > lengthMiss(10, 5));   // long for a short slot: later
    assert.ok(lengthMiss(4, 5) > lengthMiss(8, 5));                                 // too short (slowed down): later
    const e = (id, score, d, prio = 0) => ({ c: { id, score: 0 }, score, prio, fit: lengthMiss(d, 5) });
    const order = [e('long', 2, 60), e('right', 2, 9, 1), e('better-match', 2.5, 60)].sort(byPool).map(x => x.c.id);
    assert.deepStrictEqual(order, ['better-match', 'right', 'long']);
  });

  await check('style (reference channel): phrases kept, extra query only without a strong match, style breaks ties', async () => {
    assert.deepStrictEqual(resolveOptions({}, { style: ['Drone', 'close up', 'warm light'] }, {}).style, ['drone', 'close up', 'warm light']);
    assert.deepStrictEqual(resolveOptions({}, { style: 'drone, close up' }, {}).style, ['drone', 'close up']);
    const asked = [];
    const server = http.createServer((req, res) => {
      const base = `http://127.0.0.1:${server.address().port}`;
      const u = new URL(req.url, base);
      if (u.pathname === '/pexels/videos/search') {
        const q = u.searchParams.get('query');
        asked.push(q);
        const v = (id, slug) => ({ id, url: `https://www.pexels.com/video/${slug}-${id}/`, duration: 9, user: { name: 'P', url: '' },
          video_files: [{ link: `${base}/clip.mp4`, width: 1280, height: 720, file_type: 'video/mp4' }] });
        const videos = /barn/.test(q) ? [v(4001, 'old-wooden-shed'), v(4002, 'old-barn-in-the-hills')]      // weak: 2 of 4 words
          : [v(3001, 'farm-field-in-the-morning'), v(3002, 'farm-field-drone-aerial')];                     // both 2 of 2
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ videos }));
      }
      if (u.pathname === '/clip.mp4') {
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(src).size });
        return fs.createReadStream(src).pipe(res);
      }
      res.writeHead(404); res.end();
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const env = { PEXELS_API_KEY: 'k', PEXELS_API_URL: `http://127.0.0.1:${server.address().port}/pexels/videos/search` };
      const mk = (name, style) => {
        const job = path.join(tmp, name);
        fs.mkdirSync(path.join(job, 'plan'), { recursive: true });
        fs.writeFileSync(path.join(job, 'input.json'), JSON.stringify({ canvas: CANVAS, stock: style ? { style } : {} }));
        fs.writeFileSync(path.join(job, 'plan', 'timeline.json'), JSON.stringify([
          { i: 1, kind: 'stock', start: 0, end: 3, dur: 3, text: 'x' }, { i: 2, kind: 'stock', start: 3, end: 6, dur: 3, text: 'y' }]));
        fs.writeFileSync(path.join(job, 'plan', 'keywords.json'), JSON.stringify([
          { i: 1, query: 'farm field', alt: [] }, { i: 2, query: 'old red barn door', alt: [] }]));
        return job;
      };
      const plain = await fillStock(mk('stylejob0'), { env, quiet: true, sources: ['pexels'], concurrency: 1 });
      assert.strictEqual(plain.clips.find(c => c.i === 1).id, '3001');                     // no style: the search order
      asked.length = 0;
      const styled = await fillStock(mk('stylejob1', ['drone', 'warm light']), { env, quiet: true, sources: ['pexels'], concurrency: 1 });
      assert.strictEqual(styled.clips.find(c => c.i === 1).id, '3002');                    // style breaks the tie: the drone shot
      assert.ok(!asked.includes('farm field drone warm light'), asked.join(' | '));          // main was strong: no extra query
      assert.ok(asked.includes('old red barn door drone warm light'), asked.join(' | '));         // main was weak: the style query ran
      assert.strictEqual(styled.clips.find(c => c.i === 2).source, 'pexels');                // spoken words still decide the match
    } finally { server.close(); }
  });

  await check('no source: a clear error and a log line, nothing else', async () => {
    const job = path.join(tmp, 'nosource');
    fs.mkdirSync(job, { recursive: true });
    fs.cpSync(FIXTURES, job, { recursive: true });
    await assert.rejects(fillStock(job, { quiet: true, env: {} }), /PEXELS_API_KEY or PIXABAY_API_KEY/);
    assert.ok(/\[stock\] stopped: no stock source/.test(fs.readFileSync(path.join(job, 'log.txt'), 'utf8')));
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(process.exitCode ? `\nSome tests FAILED (${passed} passed).` : `\nAll ${passed} offline tests passed.`);
  // A run once stayed alive for 50 minutes after this line. Normally the last sockets and an ffprobe close within a
  // second; if anything is still open after 5 s, name it (for next time) and exit anyway.
  setTimeout(() => {
    process.stdout.write(`(exited by the test itself; still open: ${process.getActiveResourcesInfo().join(', ')})\n`,
      () => process.exit(process.exitCode || 0));
  }, 5000).unref();
}

async function live(dir, args) {
  loadDotEnv(path.join(ROOT, '.env'));
  makeJob(dir);
  console.log(`Live test on ${dir}`);
  const sources = args.sources || (process.env.PEXELS_API_KEY || process.env.PIXABAY_API_KEY ? 'pexels,pixabay' : 'youtube');
  const r = await fillStock(dir, { sources, limit: Number(args.limit || 4) });
  for (const c of r.clips) {
    const ok = await media.isGoodOutput(path.join(dir, c.file), CANVAS, media.frameCount(c.dur, CANVAS.fps));
    console.log(`  ${ok ? 'ok  ' : 'BAD '} ${c.file}  ${c.source} ${c.id || ''}  ${c.title || ''}`);
    if (!ok) process.exitCode = 1;
  }
  if (r.failed.length) console.log(`  failed: ${r.failed.map(f => `slot ${f.i} (${f.reason})`).join('; ')}`);
}

(async () => {
  const argv = process.argv.slice(2);
  const args = {};
  for (let k = 0; k < argv.length; k++) {
    if (argv[k].startsWith('--') && argv[k + 1] && !argv[k + 1].startsWith('--')) args[argv[k].slice(2)] = argv[++k];
    else if (argv[k].startsWith('--')) args[argv[k].slice(2)] = true;
  }
  const dirArg = v => (typeof v === 'string' ? path.resolve(v) : DEFAULT_JOB);
  if (args['make-job']) console.log(`job ready: ${makeJob(dirArg(args['make-job']))}`);
  else if (args.live) await live(dirArg(args.live), args);
  else await offline();
})().catch(e => { console.error(e); process.exit(1); });
