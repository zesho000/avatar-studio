'use strict';
// ============================================================
//  Reference channel: study a YouTube channel ONCE and save its style as
//  data/references/<ref-id>/profile.json (format: docs/CONTRACT.md, "Reference channel").
//
//  Input: a channel link (its top 3 videos by views, or the newest), 1-3 video links, or a playlist (its first 3).
//  Free steps (yt-dlp + ffmpeg, no keys):
//    1. list the videos (a channel: no Shorts, no lives)
//    2. download about 75 s of each at 360p (fullVideo: the whole video at 360p)
//    3. measure the average shot length (scene detection), the shape, the light, the shot types (shots.js: presenter
//       full / side, still, moving → breakdown, mix, layout) and the words per minute (auto subtitles)
//    4. keep 8 evenly spaced small JPG frames, delete the downloads
//  Look step (look, pictureStyle, stockStyle, captions, layout, mix):
//    5a. FREE: the user's own logged-in Gemini web app looks at the 10 frames (uploaded) with the measured numbers;
//        if that fails it is asked to watch the YouTube links (gemini-web.js, headless)
//    5b. only if 5a fails and allowPaid: one vision call with the user's own key (under 1 cent)
//    5c. otherwise defaults from the free measures
//  The free results are kept in free.json, so a second call after "needs_ok" only does step 5.
// ============================================================
const fs = require('fs');
const path = require('path');
const M = require('./media.js');
const L = require('./look.js');
const GW = require('./gemini-web.js');
const S = require('./shots.js');

const ROOT = path.join(require('../chrome.js').dataDir(), 'references');   // moves with HG_DATA_DIR, like every other part
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,80}$/;
const DEFAULTS = { maxVideos: 15, samples: 3, sampleSeconds: 75, frames: 10, threshold: 0.3, subsPauseMs: 15000 };
const GEMINI_RETRY_MS = 30 * 60000;   // a Gemini web failure this recent is not retried by the follow-up call

const slug = x => String(x).toLowerCase().normalize('NFKD').replace(/[^a-z0-9._-]+/g, '-').replace(/^[-._]+|[-._]+$/g, '').slice(0, 60);

// "https://www.youtube.com/@NatGeo" → "natgeo"; ".../channel/UCabc" → "ucabc";
// videos → "videos-<id1>-<id2>"; a playlist → "playlist-<list id>" (worked out from the link alone, so a repeat is found)
// pick 'newest' on a channel → "<handle>-newest" (the top-videos study keeps the plain id).
function refIdOf(input, { pick } = {}) {
  const src = M.parseInput(input);
  if (src.kind === 'videos') return slug(`videos-${src.ids.join('-')}`);
  if (src.kind === 'playlist') return slug(`playlist-${src.listId}`);
  const last = src.channel.split('/').filter(Boolean).pop().replace(/^@/, '');
  const id = slug(last) || `ref-${Buffer.from(src.channel).toString('hex').slice(-12)}`;
  return pick === 'newest' ? `${id.slice(0, 52)}-newest` : id;
}

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// Write through a temp file, so a stopped run never leaves half a file.
function writeJson(file, data) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

function rootOf(opts) { return path.resolve(opts.root || process.env.REFERENCE_DIR || ROOT); }

// Studied references, newest first: [{ id, channel, title, studiedAt, shotSeconds, shape, layout, lookFrom, dir }].
// A channel stopped at "needs_ok" (free steps only) is listed with done: false.
function list(opts = {}) {
  const root = rootOf(opts);
  let names = [];
  try { names = fs.readdirSync(root); } catch { return []; }
  const out = [];
  for (const id of names) {
    if (!ID_RE.test(id)) continue;
    const dir = path.join(root, id);
    const p = readJson(path.join(dir, 'profile.json'));
    const f = p ? null : readJson(path.join(dir, 'free.json'));
    const x = p || f;
    if (!x) continue;
    out.push({
      id, done: !!p, channel: x.channel, title: x.title, studiedAt: x.studiedAt, videos: (x.videos || []).length,
      shotSeconds: x.shotSeconds, shape: x.shape, layout: p ? p.layout : null, lookFrom: p ? p.lookFrom : 'pending', dir,
    });
  }
  return out.sort((a, b) => String(b.studiedAt || '').localeCompare(String(a.studiedAt || '')));
}

// The saved profile.json of one reference, or null.
function load(id, opts = {}) {
  if (!ID_RE.test(String(id || ''))) return null;
  return readJson(path.join(rootOf(opts), String(id), 'profile.json'));
}

function freeDone(free, dir, o = {}) {
  return free && free.version === 2 && Array.isArray(free.frames) && free.frames.length > 0 &&
    (!o.fullVideo || free.fullVideo) && free.frames.every(f => fs.existsSync(path.join(dir, f)));
}

// The videos to study: { channel, title, videos, tries, spare }
async function videosOf(src, ctx, o) {
  const log = ctx.log;
  if (src.kind === 'channel') {
    log(`listing the ${o.pick === 'top' ? 'most viewed' : 'newest'} long videos of ${src.channel}`);
    const { title, videos } = await M.listVideos(src.videosUrl, ctx, { max: o.maxVideos, pick: o.pick });
    if (!videos.length) throw new Error('no long videos found on this channel (Shorts and live streams are skipped)');
    log(`${videos.length} long video(s) found: "${title}"`);
    // prefer videos of 3+ minutes (short ones are often trailers), in the pick order
    const pick = [...videos.filter(v => v.seconds >= 180), ...videos.filter(v => v.seconds < 180)].slice(0, o.samples + 2);
    return { channel: src.channel, title, videos, tries: pick.slice(0, o.samples), spare: pick.slice(o.samples) };
  }
  if (src.kind === 'playlist') {
    log(`listing the first videos of the playlist ${src.url}`);
    const pl = await M.listPlaylist(src.url, ctx, { max: 3 });
    if (!pl.videos.length) throw new Error('no public videos found in this playlist');
    log(`${pl.videos.length} video(s) from the playlist "${pl.title}"`);
    return { channel: pl.channelUrl || src.url, title: pl.title || `${pl.channelName || 'Playlist'} selected videos`, videos: pl.videos, tries: pl.videos, spare: [] };
  }
  if (src.dropped) log(`only the first 3 videos are used (${src.dropped} more were given)`);
  log(`reading ${src.ids.length} video link(s)`);
  const { videos, failed } = await M.videoInfo(src.ids, ctx);
  for (const f of failed) log(`video ${f.id} left out: ${f.error}`);
  const first = videos[0];
  return {
    channel: first.channelUrl || M.watchUrl(first.id), title: `${first.channelName || 'YouTube'} selected videos`,
    videos: videos.map(({ id, title, seconds }) => ({ id, title, seconds })), tries: videos, spare: [],
  };
}

// ---------- the free steps ----------
async function freeSteps(src, dir, ctx, o) {
  const t0 = Date.now();
  const log = ctx.log;
  const list = await videosOf(src, ctx, o);
  const { title, videos } = list;
  const need = list.tries.length;
  const secs = o.fullVideo ? 0 : o.sampleSeconds;
  const long = { timeoutMs: o.fullVideo ? 1800000 : 300000 };
  const work = path.join(dir, 'work');
  fs.mkdirSync(work, { recursive: true });
  const samples = [];
  try {
    // the samples download at the same time (one yt-dlp each); a failed one is replaced by a spare video
    let tries = list.tries, spare = list.spare;
    while (tries.length && samples.length < need) {
      const res = await M.eachLimited(tries, need, async v => {
        log(`downloading ${secs ? `${secs} s of` : 'the whole of'} "${v.title.slice(0, 60)}" (360p)`);
        const file = await M.downloadSample(v, work, ctx, { seconds: secs });
        const info = await M.probe(file, ctx);
        if (!(info.duration > 3)) throw new Error('the sample is too short');
        const [fr, light] = await Promise.all([
          S.framesOf(file, { ffmpeg: ctx.bins.ffmpeg, signal: ctx.signal, threshold: o.threshold, ...long }), M.lightOf(file, ctx, long)]);
        return { video: v, file, ...info, cuts: fr.cuts, grey: fr.buf, light };
      });
      for (let k = 0; k < res.length; k++) {
        if (res[k].ok) samples.push(res[k].value);
        else if (res[k].error.stopped) throw res[k].error;
        else log(`sample of ${tries[k].id} failed: ${res[k].error.message}`);
      }
      tries = spare.splice(0, need - samples.length);
    }
    if (!samples.length) throw new Error('no sample video could be downloaded (see the log)');

    // shot length: all sampled seconds / all shots (a sample with N cuts has N + 1 shots)
    const allSecs = samples.reduce((s, x) => s + x.duration, 0);
    const shots = samples.reduce((s, x) => s + x.cuts.length + 1, 0);
    const shotSeconds = M.round2(allSecs / shots);
    const big = samples.slice().sort((a, b) => b.duration - a.duration)[0];
    const shape = M.shapeOf(big.width, big.height);
    const wavg = k => {
      const xs = samples.filter(x => x.light[k] != null);
      const d = xs.reduce((s, x) => s + x.duration, 0);
      return d > 0 ? M.round2(xs.reduce((s, x) => s + x.light[k] * x.duration, 0) / d) : null;
    };

    // frames: spread over the samples (8 over 3 samples = 3 + 3 + 2), each at the middle of its share
    const want = Math.max(1, o.frames);
    const plan = [];
    samples.forEach((s, k) => {
      const n = Math.floor(want / samples.length) + (k < want % samples.length ? 1 : 0);
      for (let j = 0; j < n; j++) plan.push({ s, t: Math.min(s.duration - 0.2, ((j + 0.5) / n) * s.duration) });
    });
    const framesDir = path.join(dir, 'frames');
    fs.rmSync(framesDir, { recursive: true, force: true });
    fs.mkdirSync(framesDir, { recursive: true });
    // the frames and the subtitles (words per minute; never fails the study) at the same time
    const [got, subs] = await Promise.all([
      M.eachLimited(plan, 4, async (x, k) => {
        const name = `frame_${String(k + 1).padStart(2, '0')}.jpg`;
        await M.frameAt(x.s.file, Math.max(0, x.t), path.join(framesDir, name), ctx);
        return `frames/${name}`;
      }),
      M.eachLimited(samples, 2, s => M.wordsPerMinute(s.video, work, ctx, { pauseMs: o.subsPauseMs })),
    ]);
    if (ctx.signal && ctx.signal.aborted) throw M.stopped();
    const wpm = subs.map((r, k) => {
      if (!r.ok) log(`no subtitles for ${samples[k].video.id}: ${r.error.message}`);
      return r.ok ? r.value : null;
    });
    const frames = got.filter(g => g.ok).map(g => g.value);
    if (!frames.length) throw new Error(`no frame could be saved (${(got.find(g => !g.ok) || {}).error?.message || 'unknown'})`);

    // shot types: whole videos one by one; 75 s samples pooled (one presenter template over all of them)
    const groups = o.fullVideo ? samples.map(s => [s]) : [samples];
    const types = groups.map(g => {
      const r = S.classify(Buffer.concat(g.map(s => s.grey)));
      return { ...r, visits: S.visitsPerPart(r.kind, g.map(s => s.grey.length / (S.W * S.H))) };
    });
    const breakdown = breakdownOf(types, samples, wpm);
    log(`shot types: presenter full ${breakdown.presenter_full_pct}%, side ${breakdown.presenter_side_pct}%, ` +
      `b-roll ${breakdown.broll_pct}% (${breakdown.stills_pct_of_broll}% stills); ` +
      `${breakdown.words_per_minute ? `${breakdown.words_per_minute} words a minute` : 'no subtitles'}`);

    return {
      version: 2,
      channel: list.channel,
      title,
      source: { kind: src.kind, input: o.input, pick: src.kind === 'channel' ? o.pick : null },
      fullVideo: !!o.fullVideo,
      studiedAt: new Date().toISOString(),
      videos,
      shotSeconds,
      shape,
      light: { brightness: wavg('brightness'), colour: wavg('colour') },
      breakdown,
      wordsPerMinute: breakdown.words_per_minute,
      samples: samples.map((s, k) => ({
        id: s.video.id, seconds: M.round2(s.duration), cuts: s.cuts.length,
        shotSeconds: M.round2(s.duration / (s.cuts.length + 1)), width: s.width, height: s.height, wordsPerMinute: wpm[k],
      })),
      frames,
      freeSeconds: Math.round((Date.now() - t0) / 100) / 10,
    };
  } finally {
    // only the frames and the profile are kept (the downloads, whole videos too, are deleted)
    fs.rmSync(work, { recursive: true, force: true });
  }
}

// The free shot-type measures, averaged (weighted by seconds), in the field names of the owner's hand-made profile.
// Visits and cuts are per sample (per whole video with fullVideo); words_per_minute is over the whole videos.
function breakdownOf(types, samples, wpm) {
  const secs = types.reduce((a, t) => a + t.seconds, 0);
  const avg = k => Math.round((10 * types.reduce((a, t) => a + t[k] * t.seconds, 0)) / secs) / 10;
  const range = xs => (Math.min(...xs) === Math.max(...xs) ? xs[0] : `${Math.min(...xs)}-${Math.max(...xs)}`);
  const still = avg('stillPct'), moving = avg('movingPct');
  const runs = types.reduce((a, t) => a + t.presenterVisits, 0);
  const words = wpm.filter(x => x > 0);
  const stills = still + moving > 0 ? Math.round((100 * still) / (still + moving)) : 0;
  return {
    presenter_full_pct: avg('presenterFullPct'),
    presenter_side_pct: avg('presenterSidePct'),
    broll_pct: Math.round((still + moving) * 10) / 10,
    stills_pct_of_broll: stills,
    moving_pct_of_broll: still + moving > 0 ? 100 - stills : 0,
    presenter_visits_per_video: range(types.flatMap(t => t.visits)),
    presenter_seconds_each: runs ? M.round2(types.reduce((a, t) => a + t.presenterSecondsEach * t.presenterVisits, 0) / runs) : 0,
    words_per_minute: words.length ? Math.round(words.reduce((a, b) => a + b, 0) / words.length) : null,
    cuts_per_video: range(samples.map(s => s.cuts.length)),
  };
}

// mix, layout and presenter from the measured breakdown (they win over a model's guess; without one: the look's)
function measuredLook(b, look) {
  if (!b) return {};
  const full = b.presenter_full_pct, side = b.presenter_side_pct;
  const seen = full > 3 || side > 3;
  return {
    mix: L.mix100({ avatar: full + side, images: (b.broll_pct * b.stills_pct_of_broll) / 100, stock: (b.broll_pct * b.moving_pct_of_broll) / 100 }, look.mix),
    layout: full > 3 && side > 3 ? 'mixed' : full > 3 ? 'full' : side > 3 ? 'side' : look.layout,
    presenter: seen ? true : look.presenter,
  };
}

function profileOf(free, look, extra) {
  look = { ...look, ...measuredLook(free.breakdown, look) };
  return {
    channel: free.channel,
    title: free.title,
    studiedAt: free.studiedAt,
    videos: free.videos,
    shotSeconds: free.shotSeconds,
    shape: free.shape,
    look: look.look,
    pictureStyle: look.pictureStyle,
    stockStyle: look.stockStyle,
    captions: look.captions,
    layout: look.layout,
    mix: look.mix,
    // extra fields (not in the contract's list; safe to ignore)
    presenter: look.presenter,
    source: free.source,
    fullVideo: !!free.fullVideo,
    light: free.light,
    breakdown: free.breakdown,
    wordsPerMinute: free.wordsPerMinute,
    samples: free.samples,
    frames: free.frames,
    ...extra,
  };
}

// ---------- the main function ----------
// study(input, opts) →
//   { ok: true, id, profile, dir, cached? }
//   { ok: false, reason: 'needs_ok', estimate: { amount, note, ... }, id, dir, free, geminiWebError }   Gemini web failed, the paid step is not allowed yet
//   { ok: false, reason: 'error' | 'stopped' | 'look_failed', error, id?, dir? }
// input: a channel link, 1-3 video links (comma or newline between them), or a playlist link.
// opts:
//   pick       'top'   a channel's most viewed long videos ('newest': its newest)
//   count      3       how many videos of a channel are studied (1-4; same as samples)
//   fullVideo  false   measure the cuts over each whole video (360p) instead of 75 s
//   allowPaid  false   the paid look step may run when the free Gemini web step fails (the user said yes)
//   freeOnly   false   never the paid step: Gemini web, else defaults (the user said no)
//   force      false   study again from the start (otherwise a finished profile is returned as it is)
//   geminiWeb  true    false = skip the free Gemini web step; a function = used instead of analyzeWithGemini (tests)
//   geminiAccount      a gemini account name (acc2) to use; default: the best ready one
//   log        fn(line)  progress lines;  signal  AbortSignal (Stop)
//   root, env, model, fetchImpl, bins { ytdlp, ffmpeg, ffprobe }, maxVideos, samples, sampleSeconds, frames
async function study(input, { allowPaid = false, log, signal, ...opts } = {}) {
  const say = typeof log === 'function' ? log : () => {};
  let id, dir;
  try {
    const src = M.parseInput(input);
    const o = { ...DEFAULTS };
    for (const k of Object.keys(DEFAULTS)) if (Number(opts[k]) > 0) o[k] = Number(opts[k]);
    if (Number(opts.count) > 0) o.samples = Number(opts.count);
    o.samples = Math.min(4, Math.max(1, Math.round(o.samples)));
    o.pick = opts.pick === 'newest' ? 'newest' : 'top';
    o.fullVideo = !!opts.fullVideo;
    o.input = String(input).trim();
    id = refIdOf(input, { pick: o.pick });
    dir = path.join(rootOf(opts), id);
    const env = opts.env || L.loadEnv();
    const pickOf = x => (x && x.source ? x.source.pick : 'newest');   // files made before the pick rule were 'newest'
    const sameRule = x => src.kind !== 'channel' || pickOf(x) === o.pick;

    const old = !opts.force && readJson(path.join(dir, 'profile.json'));
    if (old && old.channel && sameRule(old) && (!o.fullVideo || old.fullVideo)) {
      say(`already studied: ${dir}`);
      return { ok: true, id, profile: old, dir, cached: true };
    }

    fs.mkdirSync(dir, { recursive: true });
    const ctx = {
      env, signal, log: say,
      bins: {
        ytdlp: (opts.bins && opts.bins.ytdlp) || env.YTDLP_PATH || 'yt-dlp',
        ffmpeg: (opts.bins && opts.bins.ffmpeg) || env.FFMPEG || 'ffmpeg',
        ffprobe: (opts.bins && opts.bins.ffprobe) || env.FFPROBE || 'ffprobe',
      },
    };

    let free = !opts.force && readJson(path.join(dir, 'free.json'));
    if (freeDone(free, dir, o) && sameRule(free)) {
      say(`free steps already done (${free.videos.length} videos, ${free.shotSeconds} s per shot, ${free.frames.length} frames)`);
    } else {
      ctx.proxies = await M.proxyPool(env, say);
      free = await freeSteps(src, dir, ctx, o);
      writeJson(path.join(dir, 'free.json'), free);
      say(`free steps done in ${free.freeSeconds} s: ${free.shotSeconds} s per shot, ${free.shape}, ${free.frames.length} frames`);
    }

    const save = (look, extra) => {
      const profile = profileOf(free, look, extra);
      writeJson(path.join(dir, 'profile.json'), profile);
      say(`saved ${path.join(dir, 'profile.json')}`);
      return { ok: true, id, profile, dir };
    };

    // 5a. free: the user's own Gemini web app watches the videos (given videos / playlist: those; channel: the sampled ones)
    let gwError = null;
    if (opts.geminiWeb !== false) {
      const pool = free.source && free.source.kind !== 'channel' ? free.videos : free.samples;
      const urls = pool.slice(0, 3).map(v => M.watchUrl(v.id));
      const recent = free.geminiWeb && Date.now() - Date.parse(free.geminiWeb.at) < GEMINI_RETRY_MS;
      if (recent) {
        gwError = free.geminiWeb;
        say(`Gemini web failed ${Math.round((Date.now() - Date.parse(gwError.at)) / 60000)} min ago (${gwError.error}); not tried again yet`);
      } else {
        // first: Gemini looks at our own frames of the video (it often cannot open long YouTube videos and then guesses)
        if (typeof opts.geminiWeb !== 'function' && free.frames.length) {
          try {
            const files = free.frames.map(f => path.join(dir, f));
            const r = await GW.askJsonWithGemini(GW.promptForFrames(files.length, free), { files, log: say, signal, account: opts.geminiAccount, timeoutMs: 300000 });
            say(`Gemini web looked at ${files.length} frames in ${r.seconds} s (account ${r.account}, free)`);
            return save(L.normalize(r.answer, free), { lookFrom: 'gemini-web-frames', account: r.account, geminiSeconds: r.seconds, costUsd: 0 });
          } catch (e) {
            if (e.stopped || (signal && signal.aborted)) throw e;
            say(`Gemini web could not read the frames (${e.code || 'error'}: ${e.message}); asking it to watch the videos instead`);
          }
        }
        const ask = typeof opts.geminiWeb === 'function' ? opts.geminiWeb : GW.analyzeWithGemini;
        try {
          const r = await ask(urls, { log: say, signal, account: opts.geminiAccount });
          const look = L.normalize(r.answer, free);
          const g = Number(r.answer && r.answer.shotSeconds);
          say(`Gemini web answered in ${r.seconds} s (account ${r.account}, free)`);
          return save(look, {
            lookFrom: 'gemini-web', account: r.account, geminiSeconds: r.seconds, watched: urls,
            shotSecondsGemini: g > 0 && g < 600 ? M.round2(g) : null, costUsd: 0,
          });
        } catch (e) {
          if (e.stopped || (signal && signal.aborted)) throw e;
          gwError = { at: new Date().toISOString(), code: e.code || 'error', error: e.message };
          free.geminiWeb = gwError;
          writeJson(path.join(dir, 'free.json'), free);
          say(`Gemini web failed (${gwError.code}): ${e.message}`);
        }
      }
    }

    // 5b. paid, only with allowPaid  /  5c. defaults
    const provider = L.pickProvider(env, opts.model);
    const why = gwError ? ` Gemini web failed (${gwError.code}: ${gwError.error}).` : '';
    if (!provider || opts.freeOnly) {
      const note = (!provider
        ? 'No vision key (OPENROUTER_API_KEY or GEMINI_API_KEY): the videos, shotSeconds, shape, light, shot types ' +
          '(breakdown, mix, layout) and words per minute were measured; look, pictureStyle, stockStyle and captions are ' +
          'defaults made from those measures.'
        : 'The paid look step was skipped: the videos, shotSeconds, shape, light, shot types (breakdown, mix, layout) ' +
          'and words per minute were measured; look, pictureStyle, stockStyle and captions are defaults made from ' +
          'those measures.') + why;
      say(note);
      return save(L.defaults(free), { lookFrom: 'defaults', note, costUsd: 0 });
    }

    const estimate = L.estimate(free, provider);
    if (!allowPaid) {
      say(`the paid look step needs your OK: ${estimate.note}`);
      return {
        ok: false, reason: 'needs_ok', estimate, id, dir, geminiWebError: gwError,
        free: { title: free.title, videos: free.videos.length, shotSeconds: free.shotSeconds, shape: free.shape, frames: free.frames.length },
      };
    }

    say(`look step: ${estimate.note}`);
    let r;
    try {
      r = await L.askLook(free, free.frames.map(f => path.join(dir, f)), { env, model: opts.model, fetchImpl: opts.fetchImpl, signal });
    } catch (e) {
      if (e.stopped) throw e;
      say(`look step failed: ${e.message} (the free results are kept; try again, or use freeOnly)`);
      return { ok: false, reason: 'look_failed', error: e.message, id, dir };
    }
    const cost = r.usage.costUsd;
    say(`look step done with ${r.model}: ${r.usage.inTokens} tokens in, ${r.usage.outTokens} out` +
      `${cost != null ? `, $${cost.toFixed(5)}` : ''}`);
    return save(L.normalize(r.answer, free), { lookFrom: 'model', model: r.model, provider: r.provider, costUsd: cost });
  } catch (e) {
    if (e.stopped || (signal && signal.aborted)) { say('stopped'); return { ok: false, reason: 'stopped', error: 'stopped', id, dir }; }
    say(`error: ${e.message}`);
    return { ok: false, reason: 'error', error: e.message, id, dir };
  }
}

// What input.json gets from a profile (docs/CONTRACT.md): the screen may use this instead of building it itself.
function inputFields(profile, id) {
  if (!profile) return {};
  return {
    reference: { id, channel: profile.channel, look: profile.look },
    stock: { style: profile.stockStyle || [] },
    plan: { styleLine: profile.look },
    ratio: profile.mix,
    images: { style: profile.pictureStyle },
    layout: { avatar: profile.layout },
    captions: profile.captions,
  };
}

module.exports = { study, list, load, refIdOf, inputFields, ROOT, DEFAULTS, _internal: { freeSteps, profileOf, freeDone, videosOf, breakdownOf, measuredLook } };
