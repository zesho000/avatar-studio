'use strict';
// Stock part of heygen-tool: fills every "stock" slot of a job with a matching clip.
//
//   const { fillStock } = require('./src/stock');
//   const result = await fillStock('/path/to/data/jobs/<job-id>', { onProgress: ev => {} });
//
// Reads : input.json (canvas, optional "stock" settings), plan/timeline.json, plan/keywords.json
// Writes: stock/stk_<i>.mp4   exactly round(dur * fps) frames, canvas size, H.264, no audio
//         stock/stock.json    which clip went where (also used to resume)
//         stock/CREDITS.txt   source, author and license of every clip
//         log.txt             plain progress lines
const fs = require('fs');
const path = require('path');
const { loadJob, makeLogger, readJson, writeJson, writeCredits, stamp } = require('./job.js');
const { searchLadder, matchInfo, badWord, FOOTAGE, overlap, words: wordsOf, clean, textQuery } = require('./queries.js');
const media = require('./media.js');
const { DEFAULT_MODELS: GEMINI_MODELS } = require('./verify.js');
const { makeJudge, queueJudge } = require('./verify-batch.js');
const { indexFolder } = require('./library-index.js');
const { egoForJob } = require('./ego.js');
const { getProxyPool } = require('./proxy.js');

const SOURCES = {
  pexels: require('./sources/pexels.js'),
  pixabay: require('./sources/pixabay.js'),
  youtube: require('./sources/youtube.js'),
  dailymotion: require('./sources/dailymotion.js'),
  apify: require('./sources/apify.js'),
  serper: require('./sources/serper.js'),
  library: require('./sources/library.js'),
  envato: require('./sources/envato.js'),
};
const { fitInfo } = media;

// The order the sources are searched in, fixed here (owner, 29 Nov 2026: "pehli priority Envato ... YouTube ...
// Dailymotion ... Pixabay / Pexels" last, their clips are weaker): My clips, Envato, YouTube + Dailymotion together,
// the paid helpers when ticked (Serper, then Apify, each with its own budget), Pexels + Pixabay last. A later group is
// searched only when the earlier ones found nothing usable. A source's own `tier` stays its match rule (goodMatch).
const ORDER = { library: 0, envato: 1, youtube: 2, dailymotion: 2, serper: 3, apify: 4, pexels: 5, pixabay: 5 };
const PAID = new Set(['serper', 'apify']);
const LAST = new Set(['pexels', 'pixabay']);   // only for a slot no earlier source could fill with a relevant clip
// Video-site sources: their clips often carry watermarks, channel logos, news banners or captions (owner, 30 Nov 2026:
// strike risk). Every clip of theirs is checked by the free AI check, whatever the screen's check switch says; with
// no free checker available they are not used at all (a clean source or a still picture instead).
const RISKY = new Set(['youtube', 'dailymotion', 'serper', 'apify']);
const OVERLAY = /watermark|logo|channel bug|caption|subtitle|text|banner|ticker|chyron|lower.?third|station|stamp|preview|screen recording|interface|overlay|news/i;

const DEFAULTS = {
  sources: ['pexels', 'pixabay'],   // order = priority. YouTube and Dailymotion are off unless added here
  youtube: false,                   // true: add YouTube (copyright risk)
  dailymotion: false,               // true: add Dailymotion (copyright risk)
  apify: false,                     // true: add Apify YouTube search after YouTube/Serper, before Pexels/Pixabay (PAID, APIFY_API_TOKEN)
  apifyDownload: false,             // true: Apify downloads a YouTube video when YouTube refuses every route (PAID)
  apifyBudgetUsd: 0.5,              // the most Apify may cost in one job (US dollars)
  apifyCreativeCommons: true,       // Apify search: Creative Commons videos only
  apifyResults: 10,                 // videos per Apify search ($0.004 each on the free plan)
  apifyMaxDownloadSeconds: 300,     // longer videos are never downloaded through Apify
  serper: false,                    // true: add Serper (Google videos) search after YouTube, before Apify (PAID after 2,500 free)
  serperMaxQueries: 20,             // the most Serper searches in one job
  libraryDir: '',                   // a folder of the user's own licensed clips (e.g. Envato downloads), used first
  libraryIndex: true,               // an AI looks once at each new clip in that folder (library-index.js), free first
  libraryIndexMax: 120,             // new clips indexed at most per job (15 AI calls); the rest on the next runs
  style: [],                        // style words from the reference channel, e.g. ["drone", "close up", "warm light"]
  engine: 'auto',                   // 'ego': YouTube/Dailymotion searches read through ego lite (see ego.js), 'auto': as before
  envato: false,                    // true: Envato Elements search + download in the background (own accounts; RISK)
  envatoAccounts: [],               // which Envato accounts (empty = every added one)
  envatoDailyCap: require('./envato/accounts.js').DAILY_CAP,   // downloads per Envato account per day (500)
  envatoGapSec: 15,                 // pause between two downloads of one account (plus up to half again at random; 45 until
                                    // 29 Nov 2026: the owner wants speed, 15-22 s is still a person's pace)
  envatoMaxMB: 20,                  // Envato files bigger than this are skipped (owner, 15 Nov 2026: 10-20 MB)
  envatoMaxHeight: 1080,            // never download above 1080p (the short side of the picture)
  envatoAspect: '16:9',             // only clips of this shape ('any' = every shape that fits the canvas)
  envatoTriesPerSlot: 4,            // Envato items tried per slot: the new app licenses an item on the first click
  envatoFairWaitSec: 60,            // a slot waits up to this long for its Envato item (Envato first); longer: YouTube/Dailymotion meanwhile
  envatoProject: 'HeyGen tool videos', // the project the Envato license is registered for
  verify: false,                    // AI check of every clip after the slots are filled (see verifyPass): free first
  verifyPaid: false,                // after the free checkers are off: OpenLux, then OpenRouter (the user's own keys, paid)
  verifyRounds: 2,                  // check → remake the BAD slots (with spares) → check again, at most this many times
  verifyBatch: 8,                   // clips judged in one AI call
  verifyCandidates: 3,              // a slot made again after a BAD verdict brings this many clips to the next check
  requireVerify: true,              // with the check on, a clip that could not be checked is dropped (no unchecked clips)
  geminiModels: GEMINI_MODELS,      // newest Flash-Lite first; a 404 that names a newer model is followed
  concurrency: 2,                   // ffmpeg work (motion check, cut) at the same time: light on weak PCs
  lanes: 8,                         // slots searched and downloaded at the same time (more with more Envato accounts, max 10)
  maxTriesPerSlot: 30,              // clips downloaded at most for one slot (each usable one is judged by the AI check)
  tryAtOnce: 3,                     // after the best candidate missed, this many are tried at the same time (a wave)
  slotSeconds: 180,                 // real looking time of one slot (waits in the Envato line not counted); then a picture
  stepSecondsPerSlot: 30,           // the whole stock step: 120 s + this per slot, then no new search (slots run at once)
  triesPerQuery: 3,                 // clips tried at most per source and query
  maxStretch: 1.5,                  // a clip that is a bit short may be slowed down to 1/1.5 speed
  maxUpscale: 1.6,                  // skip clips that need more zoom than this to fill the canvas
  minVisible: 0.5,                  // at least half of the picture must stay after the crop
  maxClipSeconds: 120,              // skip very long stock files (big downloads)
  crf: 20,
  preset: 'veryfast',
  keepDownloads: false,
  force: false,                     // make finished slots again (old files go to stock/_old)
  only: null,                       // [slot numbers] to work on
  limit: 0,                         // make at most this many clips in this run (0 = all)
  quiet: false,                     // true: do not print the log lines (log.txt still gets them)
};

const truthy = v => v === true || /^(1|true|yes|on)$/i.test(String(v === undefined || v === null ? '' : v));

function listOf(v) {
  if (Array.isArray(v)) return v.map(s => String(s).trim().toLowerCase()).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return v.split(/[\s,]+/).map(s => s.trim().toLowerCase()).filter(Boolean);
  return null;
}

const numIn = (v, d, lo, hi) => {
  const n = Number(v);
  return v !== undefined && v !== null && v !== '' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

// Function options win over input.json "stock" settings, which win over env (STOCK_*), then defaults.
function resolveOptions(opts = {}, fromInput, env = {}) {
  const inp = fromInput && typeof fromInput === 'object' ? fromInput : {};
  const get = k => (opts[k] !== undefined ? opts[k] : inp[k]);
  let sources = listOf(opts.sources) || listOf(inp.sources) || listOf(env.STOCK_SOURCES) || [...DEFAULTS.sources];
  for (const [name, envName] of [['youtube', 'STOCK_YOUTUBE'], ['dailymotion', 'STOCK_DAILYMOTION'], ['serper', 'STOCK_SERPER'], ['apify', 'STOCK_APIFY'], ['envato', 'STOCK_ENVATO']]) {
    const set = get(name);
    const on = set !== undefined ? truthy(set) : truthy(env[envName]);
    if (on && !sources.includes(name)) sources.push(name);
    if (set !== undefined && !on) sources = sources.filter(s => s !== name);
  }
  // a clip folder of the user's own (e.g. Envato downloads) is always searched first
  if (String(get('libraryDir') || env.STOCK_LIBRARY_DIR || '') && !sources.includes('library')) sources.unshift('library');
  const only = listOf(get('only') === undefined || get('only') === null ? null : String(get('only')));
  return {
    sources: [...new Set(sources)],
    verify: get('verify') !== undefined ? truthy(get('verify')) : truthy(env.STOCK_VERIFY),
    verifyPaid: get('verifyPaid') !== undefined ? truthy(get('verifyPaid')) : truthy(env.STOCK_VERIFY_PAID),
    verifyRounds: Number(get('verifyRounds')) > 0 ? Math.round(Number(get('verifyRounds'))) : DEFAULTS.verifyRounds,
    verifyBatch: Number(get('verifyBatch')) > 0 ? Math.min(8, Math.round(Number(get('verifyBatch')))) : DEFAULTS.verifyBatch,
    verifyCandidates: Math.round(numIn(get('verifyCandidates'), DEFAULTS.verifyCandidates, 1, 5)),
    engine: String(get('engine') || env.STOCK_ENGINE || DEFAULTS.engine).toLowerCase() === 'ego' ? 'ego' : 'auto',
    requireVerify: get('requireVerify') !== undefined ? truthy(get('requireVerify')) : DEFAULTS.requireVerify,
    geminiModels: listOf(get('geminiModels') || get('geminiModel') || env.STOCK_GEMINI_MODEL) || DEFAULTS.geminiModels,
    concurrency: Math.round(numIn(get('concurrency') ?? env.STOCK_CONCURRENCY, DEFAULTS.concurrency, 1, 6)),
    lanes: Math.round(numIn(get('lanes') ?? env.STOCK_LANES, DEFAULTS.lanes, 1, 10)),
    maxTriesPerSlot: Math.round(numIn(get('maxTriesPerSlot'), DEFAULTS.maxTriesPerSlot, 1, 60)),
    stepSecondsPerSlot: numIn(get('stepSecondsPerSlot'), DEFAULTS.stepSecondsPerSlot, 1, 3600),
    envatoFairWaitSec: numIn(get('envatoFairWaitSec'), DEFAULTS.envatoFairWaitSec, 0, 3600),
    tryAtOnce: Math.round(numIn(get('tryAtOnce'), DEFAULTS.tryAtOnce, 1, 6)),
    slotSeconds: numIn(get('slotSeconds') ?? env.STOCK_SLOT_SECONDS, DEFAULTS.slotSeconds, 1, 3600),
    triesPerQuery: Math.round(numIn(get('triesPerQuery'), DEFAULTS.triesPerQuery, 1, 10)),
    maxStretch: numIn(get('maxStretch'), DEFAULTS.maxStretch, 1, 2),
    maxUpscale: numIn(get('maxUpscale'), DEFAULTS.maxUpscale, 1, 3),
    minVisible: numIn(get('minVisible'), DEFAULTS.minVisible, 0.2, 1),
    maxClipSeconds: numIn(get('maxClipSeconds'), DEFAULTS.maxClipSeconds, 10, 3600),
    crf: Math.round(numIn(get('crf'), DEFAULTS.crf, 10, 35)),
    preset: String(get('preset') || DEFAULTS.preset),
    keepDownloads: truthy(get('keepDownloads')),
    force: truthy(get('force')),
    only: only ? only.map(Number).filter(Number.isFinite) : null,
    limit: Math.round(numIn(get('limit'), 0, 0, 100000)),
    quiet: truthy(get('quiet')),
    apifyDownload: get('apifyDownload') !== undefined ? truthy(get('apifyDownload')) : truthy(env.STOCK_APIFY_DOWNLOAD),
    apifyBudgetUsd: numIn(get('apifyBudgetUsd') ?? env.STOCK_APIFY_BUDGET, DEFAULTS.apifyBudgetUsd, 0, 1000),
    apifyCreativeCommons: get('apifyCreativeCommons') !== undefined ? truthy(get('apifyCreativeCommons'))
      : env.STOCK_APIFY_CC !== undefined ? truthy(env.STOCK_APIFY_CC) : DEFAULTS.apifyCreativeCommons,
    apifyResults: Math.round(numIn(get('apifyResults'), DEFAULTS.apifyResults, 3, 30)),
    apifyMaxDownloadSeconds: numIn(get('apifyMaxDownloadSeconds'), DEFAULTS.apifyMaxDownloadSeconds, 10, 3600),
    serperMaxQueries: Math.round(numIn(get('serperMaxQueries') ?? env.STOCK_SERPER_MAX, DEFAULTS.serperMaxQueries, 1, 1000)),
    libraryDir: String(get('libraryDir') || env.STOCK_LIBRARY_DIR || ''),
    libraryIndex: get('libraryIndex') !== undefined ? truthy(get('libraryIndex')) : DEFAULTS.libraryIndex,
    libraryIndexMax: Number(get('libraryIndexMax')) > 0 ? Math.round(Number(get('libraryIndexMax'))) : DEFAULTS.libraryIndexMax,
    // phrases are kept whole ("close up"); a string is split on commas only
    style: (Array.isArray(get('style')) ? get('style') : String(get('style') || env.STOCK_STYLE || '').split(','))
      .map(x => String(x || '').trim().toLowerCase()).filter(Boolean).slice(0, 6),
    envatoAccounts: listOf(get('envatoAccounts') || env.STOCK_ENVATO_ACCOUNTS) || [],
    envatoDailyCap: Math.round(numIn(get('envatoDailyCap') ?? env.STOCK_ENVATO_DAILY_CAP, DEFAULTS.envatoDailyCap, 1, 500)),
    envatoGapSec: numIn(get('envatoGapSec') ?? env.STOCK_ENVATO_GAP_SEC, DEFAULTS.envatoGapSec, 0, 3600),
    envatoMaxMB: numIn(get('envatoMaxMB') ?? env.STOCK_ENVATO_MAX_MB, DEFAULTS.envatoMaxMB, 1, 100000),
    envatoMaxHeight: Math.round(numIn(get('envatoMaxHeight'), DEFAULTS.envatoMaxHeight, 240, 4320)),
    envatoAspect: String(get('envatoAspect') || env.STOCK_ENVATO_ASPECT || DEFAULTS.envatoAspect),
    envatoTriesPerSlot: Math.round(numIn(get('envatoTriesPerSlot'), DEFAULTS.envatoTriesPerSlot, 1, 10)),
    envatoProject: String(get('envatoProject') || DEFAULTS.envatoProject).slice(0, 80),
  };
}

// Smallest file that fills the canvas (scale <= 1.1), else the sharpest one that is still good enough.
function chooseFile(files, canvas, cfg) {
  const ok = (files || [])
    .map(f => ({ ...f, ...fitInfo(f.width, f.height, canvas) }))
    .filter(f => f.visible >= cfg.minVisible && f.scale <= cfg.maxUpscale);
  if (!ok.length) return null;
  const covering = ok.filter(f => f.scale <= 1.1).sort((a, b) => a.width * a.height - b.width * b.height);
  return covering[0] || ok.sort((a, b) => a.scale - b.scale)[0];
}

// Usable candidates for a slot, best first: search rank, then HD, then enough length.
function rankCandidates(list, slot, canvas, cfg) {
  const out = [];
  for (const c of list || []) {
    if (!c || !c.uid) continue;
    if (c.duration > 0 && c.duration * cfg.maxStretch < slot.dur + 0.3) continue;   // too short even slowed down
    const limit = SOURCES[c.source] && SOURCES[c.source].maxUncheckedSeconds;
    if (limit && !cfg.verify && c.duration > limit) continue;                       // see sources/youtube.js
    let file = null;
    if (c.files) {
      if (c.duration > cfg.maxClipSeconds) continue;
      file = chooseFile(c.files, canvas, cfg);
      if (!file) continue;                                                          // too small or wrong shape
    }
    let score = 10 * (1 - (c.rank || 0) / Math.max(1, c.count || 1));
    score += file ? (file.scale <= 1.1 ? 3 : 1) : 2;
    score += c.duration >= slot.dur + 1.5 ? 1 : -1.5;
    if (c.duration > 60) score -= 1;
    score += c.bonus || 0;
    out.push({ ...c, file, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

// How far a clip's length is from what its slot needs, in steps (0 = right, a few seconds more than the slot): a long
// clip for a short slot and a too-short one rank later (owner, 29 Nov 2026: "jitna to the point"). Too short is worse
// (it is slowed down). Unknown length (0) ranks like "a bit off". Steps, so the source order still decides near-equals.
function lengthMiss(d, need) {
  const t = (need || 0) + 2;
  if (!(d > 0)) return 2;
  return Math.min(6, Math.floor(d < t ? 4 * (t - d) / t : (d - t) / t * 2));
}

// The order clips are tried in: the match first (accuracy above all), then the length, the source order, the search rank.
const byPool = (a, b) => b.score - a.score || a.fit - b.fit || a.prio - b.prio || (b.c.score || 0) - (a.c.score || 0);

// Is this match good enough to try?
//   free stock sites (tier 0-1): the query's subject word and at least one query word in the title/tags (matchInfo
//   with needKey; a clip with no words at all ranks last). Their tags are rich, so a missing subject means another
//   subject (27 Nov 2026: a plasma lamp for "lighthouse lamp", city legs for "lighthouse steps").
//   YouTube/Dailymotion/Apify: most of the query (strong), or enough of it in a footage-like title ("free stock
//   footage", "close up", "b-roll"...), or enough of it when the Gemini check will look at the clip.
// Measured on the real job of 15 Nov 2026: this keeps the 15 good picks and drops the 9 wrong ones.
function goodMatch(m, c, tier, verify) {
  const known = `${c.title || ''} ${c.tags || ''}`.trim().length > 0;
  // 2 words of a 3+ word query, or the subject alone when it is a long, specific word ("lighthouse", "typewriter").
  // One short word was not enough on the 1-hour test: "fabric" → a purple lava swirl, "door" → a dragon temple.
  if (tier <= 1) return !known || (m.hits >= 1 && (m.hits >= m.need || (m.key || '').length >= 8));
  return m.strong || (m.hits >= m.need && (verify || FOOTAGE.test(c.title || '')));
}

// Search results are kept for a day in stock/_cache/search.json (Pixabay asks for this, and it saves requests).
function makeSearchCache(file) {
  const DAY = 24 * 3600 * 1000;
  const data = readJson(file, {}) || {};
  for (const k of Object.keys(data)) if (!data[k] || !(Date.now() - data[k].at < DAY)) delete data[k];
  const inflight = new Map();
  return {
    async get(src, q, ctx) {
      const key = `${src.name}@${src.version || 1}|${ctx.orient}|${q.toLowerCase()}`;   // new search logic = new version
      const hit = data[key];
      if (hit && Date.now() - hit.at < DAY && Array.isArray(hit.results)) return hit.results;
      if (inflight.has(key)) return inflight.get(key);
      const p = (async () => {
        try {
          const results = await src.search(q, ctx);
          data[key] = { at: Date.now(), results };
          try { writeJson(file, data); } catch { /* the cache is optional */ }
          return results;
        } finally { inflight.delete(key); }
      })();
      inflight.set(key, p);
      return p;
    },
  };
}

// Never overwrite an older clip: move it to stock/_old/ with a time stamp.
function keepOld(file) {
  const dir = path.join(path.dirname(file), '_old');
  fs.mkdirSync(dir, { recursive: true });
  const t = stamp().replace(/[-:]/g, '').replace(' ', '-');                // local time, e.g. 20261112-094844
  fs.renameSync(file, path.join(dir, `${path.basename(file, '.mp4')}.${t}.mp4`));
}

const short = (s, n = 60) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const r3 = x => Math.round(x * 1000) / 1000;

// options.signal (the job's Stop, 30 Nov 2026): fillStock returns within about 2 s with { stopped: true, reason:
// 'stopped' }. Its ffmpeg/yt-dlp children are killed, its fetches and AI calls cancelled (stop.js), an Envato download
// not clicked yet is called off (no licence) and its Envato Chrome is closed. Finished slots stay in stock.json, so a
// later run (Continue) keeps them and makes only the rest.
function fillStock(jobDir, options = {}) {
  return options.signal ? require('./stop.js').withSignal(options.signal, () => fillStockNow(jobDir, options))
    : fillStockNow(jobDir, options);
}

async function fillStockNow(jobDir, options = {}) {
  const stopSig = options.signal || null;
  const stopped = () => !!(stopSig && stopSig.aborted);
  const t0 = Date.now();
  jobDir = path.resolve(String(jobDir || '.'));
  if (!fs.existsSync(jobDir)) throw new Error(`job folder not found: ${jobDir}`);
  const env = options.env || process.env;
  let job;
  try { job = loadJob(jobDir); }
  catch (e) {
    makeLogger(jobDir, { quiet: truthy(options.quiet), onLog: options.onLog })(`stopped: ${e.message}`);
    throw e;
  }
  const cfg = resolveOptions(options, job.input.stock, env);
  const log = makeLogger(jobDir, { quiet: cfg.quiet, onLog: options.onLog });
  const emit = ev => {
    if (typeof options.onProgress === 'function') { try { options.onProgress(ev); } catch { /* ignore */ } }
  };
  const { canvas, slots } = job;
  const stockDir = path.join(jobDir, 'stock');
  const tmpDir = path.join(stockDir, '_tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  const result = { jobDir, total: slots.length, made: 0, skipped: 0, failed: [], clips: [], seconds: 0, warnings: [] };

  log(`start: ${slots.length} stock slot(s), canvas ${canvas.width}x${canvas.height} at ${canvas.fps} fps`);
  for (const w of job.warnings) log(`note: ${w}`);
  if (!slots.length) {
    log('nothing to do: plan/timeline.json has no "stock" slots');
    emit({ stage: 'end', ...result });
    return result;
  }

  // ---- sources, in the ORDER groups ----
  const active = [];
  for (const name of cfg.sources) {
    const src = SOURCES[name];
    if (!src) { log(`unknown source "${name}" ignored (choose from: ${Object.keys(SOURCES).join(', ')})`); continue; }
    const why = await src.check(env, cfg);
    if (why) { log(`${src.label} is off: ${why}`); continue; }
    active.push(src);
  }
  const offRisky = ['youtube', 'dailymotion'].filter(n => !cfg.sources.includes(n)).map(n => SOURCES[n].label);
  if (offRisky.length) log(`${offRisky.join(' and ')} ${offRisky.length > 1 ? 'are' : 'is'} off (the default, because of copyright risk)`);
  if (!active.length) {
    const msg = 'no stock source can run: set PEXELS_API_KEY or PIXABAY_API_KEY (both free), or turn on YouTube';
    log(`stopped: ${msg}`);
    throw new Error(msg);
  }
  const group = s => ORDER[s.name] ?? s.tier;
  const tiers = [...new Set(active.map(group))].sort((a, b) => a - b).map(g => active.filter(s => group(s) === g));
  log(`sources: ${tiers.map(t => t.map(s => s.label).join(' + ')).join(', then ')}` +
    `${cfg.verify ? ` | AI check of every clip on (free first${cfg.verifyPaid ? ', then OpenLux, then OpenRouter' : ''})` : ''}`);
  const risky = active.filter(s => s.tier > 1).map(s => s.label);
  if (risky.length) log(`warning: ${risky.join(' and ')} clips may be copyrighted. Check stock/CREDITS.txt before you publish`);

  // ---- proxies for the yt-dlp sources (own address first, proxies after a refusal: see proxy.js) ----
  let proxies = null;
  if (active.some(s => s.usesYtdlp)) {
    proxies = await getProxyPool(env, log);
    log(proxies.size
      ? `proxies: ${proxies.size} (${proxies.mode === 'always' ? 'every call goes through them' : proxies.mode === 'proxy'
        ? 'in use now' : 'used when a site refuses this computer'})`
      : 'proxies: none set (YTDLP_PROXY_FALLBACK, YTDLP_PROXY_FILE or WEBSHARE_API_KEY switch to proxies on a refusal)');
  }

  // ---- Apify (paid, the user's own token): last-resort YouTube search and/or the download fallback ----
  const apifySearch = active.some(s => s.name === 'apify');
  const apifyDl = cfg.apifyDownload && active.some(s => s.name === 'youtube' || s.name === 'apify');
  const apify = apifySearch || apifyDl ? SOURCES.apify.makeApify(env, cfg, log) : null;
  if (cfg.apifyDownload && !env.APIFY_API_TOKEN) log('Apify download fallback is off: APIFY_API_TOKEN is not set');
  if (apify) {
    log(`Apify (paid): ${[apifySearch ? `YouTube search after YouTube and Serper, before Pexels/Pixabay${cfg.apifyCreativeCommons ? ' (Creative Commons only)' : ''}` : '',
      apifyDl ? 'download when YouTube refuses every route' : ''].filter(Boolean).join(' + ')}, ` +
      `budget $${cfg.apifyBudgetUsd.toFixed(2)} for this job`);
  }

  // ---- Serper (Google video search, the user's own key; paid after the free queries) ----
  const serper = active.some(s => s.name === 'serper') ? SOURCES.serper.makeSerper(env, cfg, log) : null;
  if (serper) log(`Serper: after YouTube/Dailymotion, before Apify and Pexels/Pixabay, main and alternative queries only, at most ${cfg.serperMaxQueries} searches in this job`);
  if (active.some(s => s.name === 'library')) {
    log(`my clips: searching the folder ${cfg.libraryDir} first`);
    // the one-time AI index of new clips (library-index.js), capped per job so a big folder never holds up one video;
    // the rest is indexed on the next runs, or at once with: node src/stock/cli.js --index-folder <folder>
    if (cfg.libraryIndex) {
      try {
        const r = await indexFolder(cfg.libraryDir, { env, log, verifyPaid: cfg.verifyPaid, max: cfg.libraryIndexMax,
          judge: options.indexJudge, deps: options.judgeDeps, tmpDir: path.join(tmpDir, 'index') });
        if (r.unavailable) result.warnings.push(`my clips: the AI index could not run (${r.unavailable}); only file names are matched`);
      } catch (e) { log(`my clips: index skipped (${short(e.message, 120)})`); }
    }
  }
  if (cfg.style.length) log(`style from the reference: ${cfg.style.join(', ')} (an extra query and a small ranking bonus)`);

  // ---- resume: keep finished slots, remember which source clips they use ----
  const manifestFile = path.join(stockDir, 'stock.json');
  const manifest = readJson(manifestFile, null) || {};
  const entries = manifest.slots && typeof manifest.slots === 'object' ? manifest.slots : {};
  const rejected = new Set(Array.isArray(manifest.rejected) ? manifest.rejected : []);  // clips that are bad for any slot
  const failedMap = manifest.failed && typeof manifest.failed === 'object' ? manifest.failed : {};
  const used = new Map();          // source clip uid → slot number: never the same clip twice in one video
  const save = () => writeJson(manifestFile, {
    version: 1, canvas, updated: new Date().toISOString(), slots: entries, failed: failedMap, rejected: [...rejected],
  });

  const wanted = cfg.only ? new Set(cfg.only) : null;
  const todo = [];
  const avoidOld = new Map();      // slot → its previous clip(s): a forced remake looks for different ones
  const uidsOf = e => (!e ? [] : Array.isArray(e.parts) && e.parts.length ? e.parts.map(p => p.uid) : [e.uid]).filter(Boolean);
  for (const s of slots) {
    const out = path.join(stockDir, `stk_${s.i}.mp4`);
    const e = entries[s.i];
    const exists = fs.existsSync(out);
    const sameQuery = !e || !e.query || e.query === s.query;
    const inRun = !wanted || wanted.has(s.i);
    if ((!cfg.force || !inRun) && sameQuery && exists &&
      await media.isGoodOutput(out, canvas, s.frames, 1)) {
      result.skipped++;
      delete failedMap[s.i];                            // it has a good clip now (an older run may have failed)
      for (const u of uidsOf(e)) used.set(u, s.i);
      result.clips.push(e || { i: s.i, file: `stock/stk_${s.i}.mp4`, source: 'unknown' });
      continue;
    }
    if (!inRun) {
      if (exists) for (const u of uidsOf(e)) used.set(u, s.i);   // still in the video: keep its source clips reserved
      continue;
    }
    if (cfg.force && exists && uidsOf(e).length) avoidOld.set(s.i, uidsOf(e));
    todo.push(s);
  }
  if (cfg.limit > 0 && todo.length > cfg.limit) todo.splice(cfg.limit);
  const todoCount = todo.length;
  log(`${result.skipped} slot(s) already done, ${todoCount} to make now${cfg.limit ? ` (limit ${cfg.limit})` : ''}`);
  emit({ stage: 'start', total: slots.length, skipped: result.skipped, todo: todoCount });

  // ---- ego lite: the YouTube/Dailymotion searches through the user's ego lite browser (input.stock.engine 'ego') ----
  let egoJob = null;
  if (cfg.engine === 'ego' && active.some(s => s.name === 'youtube' || s.name === 'dailymotion')) {
    let egoPart = options.ego || null;                       // the offline test passes a fake one
    if (!egoPart) { try { egoPart = require('../ego'); } catch { egoPart = null; } }
    egoJob = egoForJob({ ego: egoPart, log, warn: line => { log(line); result.warnings.push(line); } });
    log('ego lite: YouTube and Dailymotion are searched through ego lite (several searches at once over its profiles)');
  }

  const ctx = {
    canvas, env, cfg, proxies, apify, serper, log, egoSearch: egoJob ? egoJob.search : null,
    envatoOff: new Map(),          // Envato accounts out for this run (signed out, refused, limit): shared by every copy of ctx
    orient: canvas.width > canvas.height * 1.1 ? 'landscape' : canvas.height > canvas.width * 1.1 ? 'portrait' : 'square',
  };
  const cache = makeSearchCache(path.join(stockDir, '_cache', 'search.json'));
  const runSkip = new Set();       // clips that failed for a passing reason (network...) in this run
  // ffmpeg work at most cfg.concurrency at a time, also when more slots run because of Envato accounts (weak PCs)
  let heavyNow = 0;
  const heavyWait = [];
  if (stopSig) stopSig.addEventListener('abort', () => { while (heavyWait.length) heavyWait.shift()(); }, { once: true });
  const heavy = async fn => {
    while (heavyNow >= cfg.concurrency && !stopped()) await new Promise(r => heavyWait.push(r));
    if (stopped()) throw require('./stop.js').stopErr();
    heavyNow++;
    try { return await fn(); } finally { heavyNow--; (heavyWait.shift() || (() => {}))(); }
  };
  const disabled = new Set();      // sources switched off for this run (key refused, limit reached)

  // The AI check (cfg.verify) judges every clip as soon as it is usable, inside the search (owner, 30 Nov 2026: hit rate
  // with relevance): a BAD clip makes the slot go on at once with the next candidates, queries and sources. Up to 8
  // clips of all slots share one call (queueJudge). With no checker at all, the check after the pass decides.
  const anyRisky = active.some(x => RISKY.has(x.name));
  if (!cfg.verify && anyRisky) log(`the free AI check looks at every ${active.filter(x => RISKY.has(x.name)).map(x => x.label).join('/')} clip ` +
    '(watermark, logo, news banner, caption: never used); the paid check only with your yes');
  const judge = cfg.verify || anyRisky ? (options.judge || makeJudge({ env, story: job.story, verifyPaid: cfg.verifyPaid,
    geminiModels: cfg.geminiModels, log, deps: options.judgeDeps })) : null;
  const jq = judge ? queueJudge(judge, { batch: cfg.verifyBatch }) : null;
  const vstats = { checked: 0, bad: 0, remade: 0, removed: 0, unchecked: 0, spareUsed: 0 };
  let liveN = 0;
  async function judgeClip(s, e) {
    const risky = RISKY.has(e.source);
    if (!cfg.verify && !risky) return null;                    // the check switch is off and the source is clean stock
    const none = { ok: false, provider: 'none', reason: 'no free AI check available, and a video-site clip is never used unchecked' };
    if (!jq || jq.off) return risky ? none : null;
    const dir = path.join(tmpDir, 'live');
    fs.mkdirSync(dir, { recursive: true });
    const id = `c${++liveN}`, image = path.join(dir, `${id}.jpg`);
    try {
      await media.makeSheet(path.join(jobDir, e.file), image, { from: 0, len: s.frames / canvas.fps });
      const ask = jq.ask({ id, image, query: s.query, text: s.text || s.query });
      const v = stopSig ? await Promise.race([ask, require('./stop.js').whenStopped(stopSig)]) : await ask;
      if (v.unavailable) return risky ? none : null;
      vstats.checked++;
      if (!v.ok) vstats.bad++;
      return v;
    } catch { return null; } finally { fs.rmSync(image, { force: true }); }
  }
  // the whole step stops starting new searches after 120 s + stepSecondsPerSlot per slot (slots run at the same time)
  const stepEnd = Date.now() + (120 + cfg.stepSecondsPerSlot * todoCount) * 1000;

  const waited = new Map();        // slot → ms its Envato downloads stood in the account's line and pause
  async function tryCandidate(s, c, step, src, extra = {}) {
    const tag = s.tag || `slot ${s.i}`;
    const base = path.join(tmpDir, `${src.name}_${String(c.id).replace(/[^\w-]/g, '_')}`);
    const out = s.out || path.join(stockDir, `stk_${s.i}.mp4`);   // a sentence part: stock/_tmp/stk_<i>_<sub>.mp4
    const part = `${out}.part`;
    const preview = path.join(tmpDir, `check_${path.basename(out, '.mp4')}.mp4`);
    const want = s.frames / canvas.fps;                          // the exact length in whole frames
    let file = null, keepFile = false;
    const size = c.file ? `${c.file.width}x${c.file.height}` : 'HD';
    log(`${tag}: trying ${src.label} ${c.id} "${short(c.title, 50)}"${c.author ? ` by ${short(c.author, 30)}` : ''} (${size}, ${Math.round(c.duration)}s)`);
    emit({ stage: 'slot', i: s.i, status: 'downloading', source: src.name, id: c.id });
    try {
      let got;
      try {
        const ready = c.files && fs.existsSync(`${base}.mp4`);       // a finished download left by a stopped run
        got = ready ? { file: `${base}.mp4`, sectionStart: 0 } : await src.fetch(c, base, {
          ...ctx, dur: want, onWait: ms => waited.set(s.i, (waited.get(s.i) || 0) + ms), ...extra,
          signal: extra.signal && stopSig ? AbortSignal.any([extra.signal, stopSig]) : extra.signal || stopSig || undefined });
      } catch (e) {
        if (e.sourceOff) {                                            // the account or site needs a person (login, human check)
          if (!disabled.has(src.name)) log(`${src.label} is off for the rest of this run: ${e.message}`);
          disabled.add(src.name);
          return { reason: short(e.message, 140), scope: 'run' };
        }
        if (e.scope) return { reason: short(e.message, 140), scope: e.scope };
        // no HD version, private or removed video: never worth trying again; anything else may pass later
        const lasting = /format is not available|video unavailable|private video|members|removed|copyright claim/i.test(e.message);
        const why = /format is not available/i.test(e.message) ? 'no HD version of the right shape' : `download failed: ${short(e.message, 140)}`;
        return { reason: why, scope: lasting ? 'clip' : 'run' };
      }
      file = got.file;
      keepFile = !!got.keep;                                      // the user's own clip: never deleted
      const info = await media.probe(file).catch(() => null);
      if (!info || !(info.duration > 0.3) || !info.width) return { reason: 'broken or empty file', scope: 'clip' };
      const fit = fitInfo(info.width, info.height, canvas);
      if (fit.visible < cfg.minVisible) return { reason: `wrong shape for the canvas (${info.width}x${info.height})`, scope: 'clip' };
      if (fit.scale > cfg.maxUpscale) return { reason: `too small (${info.width}x${info.height})`, scope: 'clip' };

      emit({ stage: 'slot', i: s.i, status: 'cutting', source: src.name, id: c.id });
      const frames = await heavy(() => media.motionProfile(file));
      const win = media.pickWindow(frames, { clipDur: info.duration, dur: want, maxStretch: cfg.maxStretch });
      if (!win) return { reason: `too short (${info.duration.toFixed(1)}s for ${r3(want)}s)`, scope: 'slot' };
      if (win.cuts > 0) return { reason: 'every usable part has a hard cut', scope: 'slot' };
      if (win.darkAvg < 22) return { reason: 'too dark', scope: 'clip' };
      if (win.motion < (src.minMotion || 0.02)) return { reason: `still picture (movement ${win.motion})`, scope: 'clip' };

      fs.rmSync(part, { force: true });
      const n = await heavy(() => media.cutClip(file, part, { ...win, dur: want, canvas, crf: cfg.crf, preset: cfg.preset }));
      if (!(await media.isGoodOutput(part, canvas, n))) return { reason: 'the cut clip failed the size/length check', scope: 'run' };

      const verified = cfg.verify || RISKY.has(src.name) ? 'pending' : 'off';   // judged right away in the search (judgeClip)

      if (fs.existsSync(out) && !s.out) keepOld(out);
      fs.renameSync(part, out);
      const from = r3((got.sectionStart || 0) + win.start);
      log(`${tag}: using ${src.label} ${c.id} from ${from}s for ${win.len}s` +
        `${win.stretch > 1.001 ? ` (slowed to ${Math.round(100 / win.stretch)}% speed)` : ''}` +
        `${step.level !== 'main' ? `, found with "${step.q}"` : ''}${verified === 'good' ? ', Gemini: good' : ''}`);
      return {
        entry: {
          i: s.i, file: path.relative(jobDir, out).split(path.sep).join('/'), dur: s.dur, frames: n, fps: canvas.fps,
          width: canvas.width, height: canvas.height,
          query: s.query, usedQuery: step.q, queryLevel: step.level,
          source: src.name, sourceLabel: src.label, id: c.id, uid: c.uid,
          title: String(c.title || '').trim(), url: c.pageUrl,
          author: String(c.author || '').trim(), authorUrl: c.authorUrl || '',
          license: c.license || src.license,
          match: c.match ? `${c.match.hits}/${c.match.n} words of "${c.match.query}"` : '',
          sourceSize: `${info.width}x${info.height}`, sourceDuration: r3(info.duration),
          sourceFrom: from, sourceLen: win.len, speed: r3(1 / win.stretch), motion: win.motion,
          verified, made: new Date().toISOString(),
        },
      };
    } catch (e) {
      return { reason: short(e.message, 160), scope: 'run' };
    } finally {
      fs.rmSync(part, { force: true });
      fs.rmSync(preview, { force: true });
      if (!cfg.keepDownloads) {
        // the download and anything a broken download left behind (yt-dlp pieces, .part files)
        const stem = `${path.basename(base)}.`;
        try {
          for (const f of fs.readdirSync(tmpDir)) if (f.startsWith(stem)) fs.rmSync(path.join(tmpDir, f), { force: true });
        } catch { /* nothing to clean */ }
        if (file && !keepFile) fs.rmSync(file, { force: true });
      }
    }
  }

  // wide (a remake after the AI check said BAD, 29 Nov 2026): every query of the ladder at once, the specific ones and
  // the shorter ones ("water jugs", "lawn mower"), over every free source at once (ties go by the source ORDER), so
  // the next best matches get their turn instead of the same weak ones; the order stays match first. many: the clips
  // to bring (the first one is stk_<i>.mp4, the others are spares in the temp folder, judged in the same AI call).
  // Every slot has cfg.slotSeconds (45 s) for all its looking, the first try and the remakes together (owner, 29 Nov
  // 2026: "speed barhane jitna ho sake"; a hopeless slot took 2 minutes): no new search or clip after that, a download
  // already running finishes. The render shows a picture there instead.
  const spent = new Map();         // slot → ms spent looking for its clip
  // Time a slot only stands in an Envato account's line or pause is not counted (30 Nov 2026: with one account, 4 of 5
  // slots ran out of their 45 s while waiting in line, so the video had 1 clip of 5).
  async function makeSlot(s, pos, opts = {}) {
    const t0 = Date.now(), w0 = waited.get(s.i) || 0;
    try { return await findClip(s, pos, opts, t0 + cfg.slotSeconds * 1000 - (spent.get(s.i) || 0)); }
    finally { spent.set(s.i, (spent.get(s.i) || 0) + Date.now() - t0 - ((waited.get(s.i) || 0) - w0)); }
  }

  // onlyTier/signal: the "meanwhile" search of a race (below): only YouTube + Dailymotion, stopped by the signal.
  async function findClip(s, pos, { wide = false, many = 1, onlyTier = -1, signal = null } = {}, deadline = Infinity) {
    const tag = s.tag || `slot ${s.i}`;
    const w0 = waited.get(s.i) || 0;
    const late = () => stopped() || (signal && signal.aborted) || Date.now() > stepEnd || Date.now() - ((waited.get(s.i) || 0) - w0) > deadline;
    const covered = new Set();       // groups a lost race already searched (its "meanwhile" part)
    let judgedBad = 0, lastBad = '', dirty = 0, unchecked = 0;
    const gaveUp = () => (got.length ? done() : { reason: `${Date.now() > stepEnd ? 'the stock step ran out of time' :
      `gave up after ${cfg.slotSeconds} s of looking`} (${tries} clip(s) tried${judgedBad ? `, ${judgedBad} judged BAD` : ''})` });
    if (late()) return { reason: Date.now() > stepEnd ? 'the stock step ran out of time' : `no time left (${cfg.slotSeconds} s per slot)` };
    // the plan's query and alternatives, the spoken sentence's own words, and shorter forms of all (broader subject)
    const ladder = searchLadder(s.query, [...s.alt, textQuery(s.text || '')].filter(Boolean), 16);
    if (!ladder.length) return { reason: 'no keyword and no text for this slot' };
    log(`${tag} (${pos}/${todoCount}, ${s.dur}s): looking for "${s.query}"${s.alt.length ? ` (+${s.alt.length} alternatives)` : ''}`);
    const slotSkip = new Set(avoidOld.get(s.i) || []);
    const queries = [s.query, ...s.alt].filter(Boolean);       // what the clip must show (not the shorter forms)
    // the reference channel's style (light touch): one more query, the spoken words + two style words, used only
    // when the main query found no strong match (never on paid sources), and a small bonus in the ranking
    if (cfg.style.length) {
      const q = clean(`${s.query} ${cfg.style.slice(0, 2).join(' ')}`);
      if (!ladder.some(st => st.q.toLowerCase() === q.toLowerCase())) ladder.splice(1, 0, { q, level: 'style' });
    }
    const styleHits = c => cfg.style.filter(p => { const n = wordsOf(p).length; return n && overlap(p, `${c.title || ''} ${c.tags || ''}`) >= n; }).length;
    let tries = 0, weak = 0, talky = 0, envatoTries = 0;
    const got = [];
    const done = () => ({ entry: got[0], spares: got.slice(1) });
    // the owner's order, strictly (30 Nov 2026): every group on its own, also in a remake (which only searches wider)
    const runTiers = tiers;
    const refuse = (c, src, e, v) => {                 // the AI check said BAD: never used, the slot goes on
      used.delete(c.uid);
      fs.rmSync(path.join(jobDir, e.file), { force: true });
      slotSkip.add(c.uid);
      avoidOld.set(s.i, [...(avoidOld.get(s.i) || []), c.uid]);
      if (v.provider === 'none') unchecked++;                   // no free checker: not judged, simply not used
      else { judgedBad++; if (OVERLAY.test(v.reason || '')) dirty++; }
      lastBad = v.reason;
      log(v.provider === 'none' ? `${tag}: ${src.label} ${c.id} not used: ${v.reason}; looking further`
        : `${tag}: the AI check (${v.provider}) said BAD for ${src.label} ${c.id}: ${short(v.reason, 100)}; looking further`);
    };
    // Tiers: the free stock sites first (Pexels, Pixabay), then YouTube/Dailymotion if ticked, then Apify (paid).
    // In each tier: gather the results of the main + alternative queries from every source, score them on how many
    // query words their title/tags/description hold, drop weak matches, and try the best first. The shorter queries
    // come only when that found nothing usable.
    for (const [tierNo, tier] of runTiers.entries()) {
      if (onlyTier >= 0 && tierNo !== onlyTier) continue;
      if (covered.has(tierNo)) continue;
      if (got.length) return done();                                     // spares never come from a paid source
      if (late()) return gaveUp();
      if (tierNo > 0 && onlyTier < 0) log(`${tag}: nothing relevant on ${runTiers.slice(0, tierNo).flat().map(x => x.label).join('/')}, trying ${tier.map(x => x.label).join('/')}`);
      for (const phase of wide ? [['main', 'style', 'alt', 'shorter']] : [['main', 'style', 'alt'], ['shorter']]) {
        const pool = new Map();
        for (const step of ladder.filter(st => phase.includes(st.level))) {
          if (late()) break;
          // a source with "levels" (Apify: paid) is only asked for those query levels
          const live = tier.filter(src => !disabled.has(src.name) && (!src.levels || src.levels.includes(step.level)));
          if (!live.length) continue;
          if (step.level !== 'main') log(`${tag}: widening the search to "${step.q}" (${step.level} query)`);
          // every source of the group at once (YouTube + Dailymotion, Pexels + Pixabay): one wait instead of two
          const lists = await Promise.all(live.map(async src => {
            try { return await cache.get(src, step.q, ctx); }
            catch (e) {
              if ((src.name === 'apify' && apify && apify.off) || (src.name === 'serper' && serper && serper.off)) {
                disabled.add(src.name); return null;                      // budget or credit: logged once
              }
              if (e.auth || e.sourceOff || /rate limit/i.test(e.message)) {
                if (!disabled.has(src.name)) log(`${src.label} is off for the rest of this run: ${e.message}`);
                disabled.add(src.name);
              } else log(`${tag}: ${src.label} search failed: ${short(e.message, 160)}`);
              return null;
            }
          }));
          for (const [k, src] of live.entries()) {
            const list = lists[k];
            if (!list) continue;
            for (const c of rankCandidates(list, s, canvas, cfg)) {
              if (rejected.has(c.uid) || slotSkip.has(c.uid) || runSkip.has(c.uid) || used.has(c.uid)) continue;
              const text = `${c.title || ''} ${c.tags || ''}`;
              if (badWord(text, queries)) { talky++; continue; }          // a person talking, or text/graphics
              const m = matchInfo(queries, c, { needKey: src.tier <= 1 });
              if (!goodMatch(m, c, src.tier, cfg.verify)) { weak++; continue; }
              // a clip with the main query's subject comes before any alternative-only match (27 Nov 2026: "town lamp"
              // city lights beat a lighthouse at night for "flashing lighthouse lamp shining light")
              const onMain = m.query === s.query || matchInfo([s.query], c, { needKey: true }).hits > 0;
              const score = (onMain ? 1 : 0) + m.ratio + 0.05 * m.hits + 0.03 * Math.min(3, styleHits(c));   // style only breaks near-ties
              const prev = pool.get(c.uid);
              if (!prev || score > prev.score) {
                pool.set(c.uid, { c: { ...c, match: m }, src, step, score, prio: cfg.sources.indexOf(src.name), fit: lengthMiss(c.duration, s.dur) });
              }
            }
          }
          // a strong match is already there: no more searches in this phase (saves API calls)
          if ([...pool.values()].some(p => p.c.match.strong)) break;
        }
        const ordered = [...pool.values()].sort(byPool);
        if (ordered.length) {
          const b = ordered[0];
          log(`${tag}: ${ordered.length} matching clip(s); best ${b.src.label} "${short(b.c.title, 50)}" ` +
            `(${b.c.match.hits} of ${b.c.match.n} words of "${b.c.match.query}")`);
        }
        // Waves (owner, 30 Nov 2026: speed): the best candidate alone first, so a good slot pays for nothing more; after
        // a miss the next cfg.tryAtOnce (3) at the same time, each in its own file, and the best-ranked usable one of the
        // wave wins (the order stays match first). A hopeless slot used to try 8 videos one after another, ~9 s each.
        // Envato always goes alone: each try licenses an item and keeps its account's pause.
        const place = (e, idx) => {                // a wave's winner → the slot's own file (or a spare's)
          const to = idx ? path.join(tmpDir, `spare_${s.i}_${idx}.mp4`) : (s.out || path.join(stockDir, `stk_${s.i}.mp4`));
          if (!idx && !s.out && fs.existsSync(to)) keepOld(to);
          fs.renameSync(path.join(jobDir, e.file), to);
          return { ...e, file: path.relative(jobDir, to).split(path.sep).join('/') };
        };
        let k = 0, wave = 1;
        const deferred = new Set();
        for (;;) {
          if (tries >= cfg.maxTriesPerSlot) return got.length ? done() : { reason: `${tries} clips tried, none was usable${judgedBad ? ` (${judgedBad} judged BAD)` : ''}` };
          if (late()) return gaveUp();
          const batch = [];
          while (k < ordered.length && batch.length < wave && tries + batch.length < cfg.maxTriesPerSlot) {
            const { c, src, step } = ordered[k];
            if (src.name === 'envato' && batch.length) break;           // Envato alone: in the next wave
            k++;
            if (used.has(c.uid) || disabled.has(src.name)) continue;   // in this video already, or its source stopped
            if (got.length && src.name === 'envato') continue;         // no Envato spares: each try licenses an item and waits
            if (src.name === 'envato' && envatoTries >= cfg.envatoTriesPerSlot) continue;   // every try licenses an item
            // a remake's mixed pool: an Envato item that would stand in a long line goes after the others of the pool
            if (src.name === 'envato' && wide && !deferred.has(c.uid) && src.waitAhead(cfg) > cfg.envatoFairWaitSec * 1000 &&
              ordered.slice(k).some(o => o.src.name !== 'envato')) { deferred.add(c.uid); ordered.push({ c, src, step }); continue; }
            if (src.precheck && c.app) {                       // Envato: checks on the card, before a click licenses it
              try { src.precheck(c, cfg, canvas, s.frames / canvas.fps); }
              catch (e) {
                (e.scope === 'slot' ? slotSkip : rejected).add(c.uid);
                log(`${tag}: left out ${src.label} ${c.id} before any click: ${e.message}`);
                continue;
              }
            }
            used.set(c.uid, s.i);
            batch.push({ c, src, step });
            if (src.name === 'envato') { envatoTries++; break; }
          }
          if (!batch.length) break;                                    // no candidate left in this pool
          tries += batch.length;
          // A race (30 Nov 2026): Envato first, a slot waits up to envatoFairWaitSec (60 s) in its account's line. Only when
          // the line is longer is the next group searched meanwhile, and only YouTube + Dailymotion (never Pexels/Pixabay,
          // never a paid source); the first clip the AI check calls GOOD wins. An Envato download not yet clicked is called
          // off (no licence); the line and the pause themselves are never shortened.
          const { c: c0, src: src0, step: step0 } = batch[0];
          const next = runTiers[tierNo + 1];
          if (batch.length === 1 && src0.name === 'envato' && !signal && !got.length && !covered.size && next &&
            next.some(x => !disabled.has(x.name)) && next.every(x => !PAID.has(x.name) && !LAST.has(x.name)) &&
            src0.waitAhead(cfg) > cfg.envatoFairWaitSec * 1000) {
            log(`${tag}: Envato's line is about ${Math.round(src0.waitAhead(cfg) / 1000)} s (over ${cfg.envatoFairWaitSec} s), ` +
              `${next.map(x => x.label).join(' + ')} searched meanwhile`);
            const ac = new AbortController();
            const envP = tryCandidate({ ...s, out: path.join(tmpDir, `env_${s.i}_${s.sub ?? 'x'}.mp4`) }, c0, step0, src0, { signal: ac.signal })
              .then(async r => {
                if (!r.entry) return r;
                const v = await judgeClip(s, r.entry);
                if (v && !v.ok) { refuse(c0, src0, r.entry, v); return { reason: 'the AI check said BAD', scope: 'judged' }; }
                if (v) r.entry.verified = 'good';
                return r;
              });
            const altP = findClip({ ...s, out: path.join(tmpDir, `alt_${s.i}_${s.sub ?? 'x'}.mp4`), tag: `${tag} (meanwhile)` }, pos,
              { onlyTier: tierNo + 1, signal: ac.signal }, deadline).catch(e => ({ reason: short(e.message, 160) }));
            let first = '';
            await new Promise(resolve => {
              let left = 2;
              const one = who => r => { if (r && r.entry && !first) { first = who; resolve(); } if (--left === 0) resolve(); };
              envP.then(one('envato')); altP.then(one('alt'));
            });
            ac.abort();
            const [envR, altR] = await Promise.all([envP, altP]);
            const letGo = (e, why) => { used.delete(e.uid); fs.rmSync(path.join(jobDir, e.file), { force: true }); log(`${tag}: ${why}`); };
            if (!envR.entry && envR.scope !== 'judged') {
              used.delete(c0.uid);
              if (!/not needed any more/.test(envR.reason)) {
                (envR.scope === 'clip' ? rejected : envR.scope === 'slot' ? slotSkip : runSkip).add(c0.uid);
                log(`${tag}: skipped ${src0.label} ${c0.id}: ${envR.reason}`);
              }
            }
            const order = first === 'alt' ? [altR, envR] : [envR, altR];
            for (const r of order) {
              if (!r.entry) continue;
              if (got.length < many) got.push(place(r.entry, got.length));
              else letGo(r.entry, `${r === envR ? `${src0.label} ${c0.id}` : 'the meanwhile clip'} is not needed (the other came first)`);
            }
            if (first === 'alt') log(`${tag}: the next sources were quicker than Envato's line`);
            if (got.length >= many) return done();
            covered.add(tierNo + 1);                                   // YouTube + Dailymotion were searched meanwhile
            wave = cfg.tryAtOnce;
            continue;
          }
          const multi = batch.length > 1;
          const results = await Promise.all(batch.map(({ c, src, step }, n) => tryCandidate(
            multi ? { ...s, out: path.join(tmpDir, `wave_${s.i}_${s.sub ?? 'x'}_${n}.mp4`) }
              : got.length ? { ...s, out: path.join(tmpDir, `spare_${s.i}_${got.length}.mp4`) } : s, c, step, src)));
          const usable = [];
          for (const [n, r] of results.entries()) {                    // in rank order
            const { c, src } = batch[n];
            if (!r.entry) {
              used.delete(c.uid);
              (r.scope === 'clip' ? rejected : r.scope === 'slot' ? slotSkip : runSkip).add(c.uid);
              log(`${tag}: skipped ${src.label} ${c.id}: ${r.reason}`);
              continue;
            }
            usable.push({ c, src, e: r.entry });
          }
          const verdicts = await Promise.all(usable.map(u => judgeClip(s, u.e)));   // one shared AI call
          for (const [m, { c, src, e }] of usable.entries()) {
            if (verdicts[m] && !verdicts[m].ok) { refuse(c, src, e, verdicts[m]); continue; }
            if (got.length >= many) {                                  // the wave found more than needed: let it go
              used.delete(c.uid);
              fs.rmSync(path.join(jobDir, e.file), { force: true });
              log(`${tag}: ${src.label} ${c.id} fits too, not needed (a better-ranked one is used)`);
              continue;
            }
            if (verdicts[m]) e.verified = 'good';
            got.push(multi ? place(e, got.length) : e);
          }
          if (got.length >= many) return done();
          wave = cfg.tryAtOnce;
        }
      }
    }
    if (got.length) return done();
    if (weak || talky) log(`${tag}: left out ${weak} weak match(es) and ${talky} talking/text clip(s)`);
    // every source of the order and every query was tried: say it plainly (the page shows this note)
    const on = runTiers.filter((g, k) => (onlyTier < 0 || k === onlyTier)).flat().filter(x => !disabled.has(x.name)).map(x => x.label);
    // a clean still picture beats a dirty or off-topic clip (owner, 30 Nov 2026)
    return {
      reason: (judgedBad ? `no clean, relevant clip: all ${judgedBad} checked had a watermark/caption/logo/banner (${dirty}) ` +
        `or were off-topic (${judgedBad - dirty}); ` : 'nothing relevant: ') +
        `${on.join(', ') || 'no source'}, ${ladder.length} queries, ${tries} clip(s) tried` +
        `${judgedBad ? ` (last: ${short(lastBad, 60)})` : ''}${weak ? `, ${weak} weak title matches left out` : ''}` +
        `${unchecked ? `, ${unchecked} video-site clip(s) not used because no free AI check was available` : ''}`,
    };
  }

  // A slot with sentence parts (plan/keywords.json "parts"): one clip per part, each exactly its frames, searched with
  // that part's own words, then joined into stock/stk_<i>.mp4 (render reads that one file as before). When a part finds
  // nothing, the slot falls back to one clip for its whole length (the slot's own query, as before parts existed).
  // shortcut: a run stopped in the middle of a slot remakes all its parts next time; fine while a slot has 2-4 parts.
  async function makeParts(s, pos, opts = {}) {
    const made = [];
    const drop = () => {
      for (const e of made) { used.delete(e.uid); fs.rmSync(path.join(jobDir, e.file), { force: true }); }
    };
    for (const p of s.parts) {
      const r = await makeSlot({ ...s, ...p, parts: null, text: p.text || p.query, tag: `slot ${s.i} part ${p.sub}`,
        out: path.join(tmpDir, `stk_${s.i}_${p.sub}.mp4`) }, pos, { wide: opts.wide });       // shortcut: no spares for parts
      if (!r.entry) {
        drop();
        log(`slot ${s.i}: part ${p.sub} ("${p.query}") found nothing usable, so one clip for the whole slot instead`);
        return makeSlot({ ...s, parts: null }, pos, opts);
      }
      made.push(r.entry);
    }
    const out = path.join(stockDir, `stk_${s.i}.mp4`);
    const joined = path.join(tmpDir, `stk_${s.i}.joined.mp4`);
    try {
      await media.joinClips(made.map(e => path.join(jobDir, e.file)), joined);
      if (!(await media.isGoodOutput(joined, canvas, s.frames))) throw new Error('the joined parts failed the size/length check');
    } catch (e) {
      fs.rmSync(joined, { force: true });
      drop();
      return { reason: short(e.message, 160) };
    }
    if (fs.existsSync(out)) keepOld(out);
    fs.renameSync(joined, out);
    for (const e of made) fs.rmSync(path.join(jobDir, e.file), { force: true });
    log(`slot ${s.i}: ${made.length} clips joined, one per sentence part`);
    const keep = ['sub', 'dur', 'frames', 'query', 'usedQuery', 'queryLevel', 'source', 'sourceLabel', 'id', 'uid', 'title', 'url',
      'author', 'authorUrl', 'license', 'match', 'sourceSize', 'sourceFrom', 'sourceLen', 'speed', 'motion', 'verified'];
    const parts = made.map((e, n) => Object.fromEntries(keep.map(k => [k, k === 'sub' ? s.parts[n].sub : e[k]])));
    return { entry: { ...made[0], i: s.i, file: `stock/stk_${s.i}.mp4`, dur: s.dur, frames: s.frames, query: s.query, parts,
      verified: made.every(e => e.verified === 'good') ? 'good' : made[0].verified } };
  }

  let started = 0, finished = 0;
  const worker = async () => {
    while (todo.length && !stopped()) {
      const s = todo.shift();
      const pos = ++started;
      emit({ stage: 'slot', i: s.i, status: 'searching', pos, total: todoCount });
      let r;
      try { r = await (s.parts ? makeParts(s, pos) : makeSlot(s, pos)); }
      catch (e) { r = { reason: short(e.message, 200) }; }
      if (!r.entry && stopped()) { log(`slot ${s.i}: stopped (made again on Continue)`); continue; }   // not a failure
      finished++;
      if (r.entry) {
        entries[s.i] = r.entry;
        delete failedMap[s.i];
        result.made++;
        result.clips.push(r.entry);
        log(`slot ${s.i}: done → ${r.entry.file} (${finished}/${todoCount})`);
        emit({ stage: 'slot', i: s.i, status: 'done', file: r.entry.file, done: finished, total: todoCount });
      } else {
        // a failed remake leaves the earlier clip in place; only a slot without any clip counts as "failed" in stock.json
        const keptOld = fs.existsSync(path.join(stockDir, `stk_${s.i}.mp4`));
        if (!keptOld) failedMap[s.i] = r.reason;
        result.failed.push({ i: s.i, query: s.query, reason: r.reason, keptOld });
        log(`slot ${s.i}: FAILED - ${r.reason}${keptOld ? ' (the earlier clip is kept)' : ''} (${finished}/${todoCount})`);
        emit({ stage: 'slot', i: s.i, status: 'failed', reason: r.reason, keptOld, done: finished, total: todoCount });
      }
      save();
    }
  };
  // many slots at once (owner, 29 Nov 2026: speed): cfg.lanes (8), or one per usable Envato account, at most 10; the
  // ffmpeg work inside stays at cfg.concurrency (heavy)
  const lanes = disabled.has('envato') || !active.some(x => x.name === 'envato') ? 0 : Math.min(10, SOURCES.envato.lanes(cfg));
  const workers = Math.min(todoCount, Math.max(cfg.concurrency, cfg.lanes, lanes));
  if (workers > 1) log(`${workers} slots are worked on at the same time${lanes > cfg.lanes ? ` (${lanes} Envato accounts can download)` : ''}`);
  // Stop: the slots get about 1.5 s to end (their children are killed, their fetches cancelled), then the step ends
  const all = Promise.all(Array.from({ length: workers }, worker));
  await (stopSig ? Promise.race([all, require('./stop.js').whenStopped(stopSig).catch(() => new Promise(r => setTimeout(r, 1500)))]) : all);

  // ---- the AI check (cfg.verify): every clip is looked at, 8 per call, free checkers first (owner, 29 Nov 2026: no
  // wrong clip at all). A BAD clip is moved to stock/_old and its slot is made again without it; after the last round a
  // slot still BAD keeps no clip (the render shows a nearby picture). With no checker at all, requireVerify drops the
  // unchecked clips. A slot with sentence parts is judged part by part; one BAD part remakes the slot. ----
  if ((cfg.verify || anyRisky) && !stopped()) await verifyPass();

  async function verifyPass() {
    const sheetDir = path.join(tmpDir, 'check');
    fs.mkdirSync(sheetDir, { recursive: true });
    const stats = vstats;                    // the checks made inside the search count too
    const spares = new Map();               // slot → spare clips a remake brought (judged with its main clip)
    const spareId = (i, k) => `${i}~${k + 1}`;
    const freeSpares = (list, keep) => {
      for (const e of list) if (e !== keep) { used.delete(e.uid); fs.rmSync(path.join(jobDir, e.file), { force: true }); }
    };
    const drop = (s, why) => {
      const out = path.join(stockDir, `stk_${s.i}.mp4`);
      for (const u of uidsOf(entries[s.i])) used.delete(u);
      if (fs.existsSync(out)) keepOld(out);
      delete entries[s.i];
      failedMap[s.i] = why;
      result.clips = result.clips.filter(c => c.i !== s.i);
      result.failed = result.failed.filter(f => f.i !== s.i);
      result.failed.push({ i: s.i, query: s.query, reason: why, keptOld: false });
    };
    for (let round = 1; round <= cfg.verifyRounds && !stopped(); round++) {
      const todoCheck = slots.filter(s => (!wanted || wanted.has(s.i)) && entries[s.i] && !['good', 'off'].includes(entries[s.i].verified) &&
        fs.existsSync(path.join(stockDir, `stk_${s.i}.mp4`)));
      if (!todoCheck.length) break;
      // one picture per clip, or per sentence part (frames from that part's time range in the joined file)
      const items = [];
      for (const s of todoCheck) {
        const e = entries[s.i], file = path.join(stockDir, `stk_${s.i}.mp4`);
        const parts = Array.isArray(e.parts) && e.parts.length ? e.parts : [null];
        let from = 0;
        for (const p of parts) {
          const len = (p ? p.frames : s.frames) / canvas.fps;
          const id = p ? `${s.i}.${p.sub}` : `${s.i}`;
          const image = path.join(sheetDir, `slot_${id}.jpg`);
          try { await media.makeSheet(file, image, { from, len }); }
          catch (err) { log(`slot ${id}: no picture for the AI check (${short(err.message, 80)})`); }
          if (fs.existsSync(image)) {
            const own = p && (s.parts || []).find(x => x.sub === p.sub);          // the part's own spoken words
            items.push({ id, slot: s, uid: p ? p.uid : e.uid, image, query: p ? p.query : s.query,
              text: p ? (own && own.text) || p.query : (s.text || s.query) });
          }
          from += len;
        }
        for (const [k, e] of (spares.get(s.i) || []).entries()) {   // a remake's spare clips, in the same AI call
          const image = path.join(sheetDir, `slot_${s.i}_spare${k + 1}.jpg`);
          try { await media.makeSheet(path.join(jobDir, e.file), image, { from: 0, len: s.frames / canvas.fps }); }
          catch (err) { log(`slot ${s.i}: no picture of spare ${k + 1} for the AI check (${short(err.message, 80)})`); continue; }
          items.push({ id: spareId(s.i, k), slot: s, uid: e.uid, image, query: s.query, text: s.text || s.query, spare: true });
        }
      }
      log(`AI check, round ${round}: ${items.length} clip(s) in ${todoCheck.length} slot(s), ${cfg.verifyBatch} per call`);
      emit({ stage: 'verify', round, clips: items.length });
      const bad = new Map();                 // slot → the clip uids judged BAD
      const judged = new Set();              // item ids with a verdict
      const verdict = new Map();             // item id → true GOOD / false BAD
      let unavailable = '';
      for (let k = 0; k < items.length; k += cfg.verifyBatch) {
        const batch = items.slice(k, k + cfg.verifyBatch);
        if (stopped()) { unavailable = 'stopped'; break; }
        const call = judge.check(batch.map(({ id, image, query, text }) => ({ id, image, query, text })));
        const r = stopSig ? await Promise.race([call, require('./stop.js').whenStopped(stopSig).catch(() => ({ unavailable: 'stopped' }))]) : await call;
        if (r.unavailable) { unavailable = r.unavailable; break; }
        for (const it of batch) {
          stats.checked++;
          judged.add(it.id);
          const v = (r.results && r.results[it.id]) || { ok: false, reason: 'no clear answer' };
          verdict.set(it.id, !!v.ok);
          if (v.ok) continue;
          stats.bad++;
          if (!it.spare) bad.set(it.slot.i, [...(bad.get(it.slot.i) || []), it.uid].filter(Boolean));
          log(`slot ${it.spare ? `${it.slot.i} (spare ${it.id.split('~')[1]})` : it.id}: the AI check (${r.provider}) said BAD: ${short(v.reason, 100)}`);
        }
      }
      for (const fileName of fs.readdirSync(sheetDir)) fs.rmSync(path.join(sheetDir, fileName), { force: true });
      if (stopped()) { save(); return; }       // Stop: the clips stay as they are (unchecked ones are checked on Continue)
      // a remake's spares: when its main clip is BAD, the first GOOD spare takes its place; the others are let go
      for (const [i, list] of spares) {
        spares.delete(i);
        const win = bad.has(i) ? list.find((e, k) => verdict.get(spareId(i, k)) === true) : null;
        const badSpares = list.filter((e, k) => verdict.get(spareId(i, k)) === false).map(e => e.uid);
        freeSpares(list, win);
        if (!win) { if (bad.has(i)) bad.set(i, [...bad.get(i), ...badSpares]); continue; }
        const out = path.join(stockDir, `stk_${i}.mp4`);
        for (const u of bad.get(i)) used.delete(u);
        avoidOld.set(i, [...(avoidOld.get(i) || []), ...bad.get(i), ...badSpares]);
        bad.delete(i);
        if (fs.existsSync(out)) keepOld(out);
        fs.renameSync(path.join(jobDir, win.file), out);
        entries[i] = { ...win, file: `stock/stk_${i}.mp4`, verified: 'good' };
        result.clips = result.clips.map(c => (c.i === i ? entries[i] : c));
        stats.spareUsed++;
        log(`slot ${i}: its main clip was BAD, a spare (${win.sourceLabel} ${win.id}) passed the AI check and is used`);
      }
      // a slot is good only when every part of it was judged GOOD (a batch may stop half way)
      const allJudged = i => items.some(x => x.slot.i === i && !x.spare) &&
        items.filter(x => x.slot.i === i && !x.spare).every(x => judged.has(x.id));
      for (const s of todoCheck) if (!bad.has(s.i) && allJudged(s.i)) entries[s.i].verified = 'good';
      if (unavailable) {
        const left = todoCheck.filter(s => entries[s.i] && entries[s.i].verified !== 'good' && !bad.has(s.i));
        const line = `AI check not available (${unavailable}): ${left.length} clip(s) ` +
          `${cfg.requireVerify ? 'removed (they show a picture instead)' : 'kept unchecked'}`;
        log(line);
        result.warnings.push(line);
        for (const s of left) {
          if (cfg.requireVerify) { drop(s, 'not checked (no AI check available)'); stats.removed++; }
          else { entries[s.i].verified = 'unchecked'; stats.unchecked++; }
        }
        for (const i of bad.keys()) { drop(slots.find(x => x.i === i), 'the AI check said BAD'); stats.removed++; }
        save();
        break;
      }
      save();
      if (!bad.size) break;
      // remake the BAD slots without the clips the check refused; in the last round they keep no clip
      const queue = [...bad].filter(([i, uids]) => {
        drop(slots.find(x => x.i === i), 'the AI check said BAD');
        if (round === cfg.verifyRounds) { stats.removed++; return false; }
        avoidOld.set(i, [...(avoidOld.get(i) || []), ...uids]);
        return true;
      });
      // all at the same time, like the first pass (owner, 29 Nov 2026: speed), each with the wide search and spares
      const remake = async () => {
        while (queue.length) {
          const [i] = queue.shift();
          const s = slots.find(x => x.i === i);
          const opts = { wide: true, many: cfg.verifyCandidates };
          let r;
          try { r = await (s.parts ? makeParts(s, `check ${round}`, opts) : makeSlot(s, `check ${round}`, opts)); }
          catch (err) { r = { reason: short(err.message, 200) }; }
          if (r.entry) {
            entries[i] = r.entry;
            delete failedMap[i];
            result.failed = result.failed.filter(f => f.i !== i);
            result.clips.push(r.entry);
            stats.remade++;
            if (r.spares && r.spares.length) spares.set(i, r.spares);
            log(`slot ${i}: made again after the AI check → ${r.entry.file}` +
              `${r.spares && r.spares.length ? ` (+${r.spares.length} spare clip(s) for the same check)` : ''}`);
          } else {
            stats.removed++;
            failedMap[i] = `the AI check said BAD, no other clip: ${r.reason}`;
            result.failed = result.failed.map(f => (f.i === i ? { ...f, reason: failedMap[i] } : f));
            log(`slot ${i}: no other clip after the AI check (${r.reason}): it shows a picture`);
          }
          save();
        }
      };
      await Promise.all(Array.from({ length: Math.min(queue.length, Math.max(cfg.concurrency, workers)) }, remake));
    }
    for (const [, list] of spares) freeSpares(list);
    // still not judged after the last round (no picture could be made of it): treated like an unchecked clip
    for (const s of slots) {
      if ((wanted && !wanted.has(s.i)) || !entries[s.i] || entries[s.i].verified !== 'pending') continue;
      if (cfg.requireVerify) { drop(s, 'not checked (no picture for the AI check)'); stats.removed++; }
      else { entries[s.i].verified = 'unchecked'; stats.unchecked++; }
    }
    save();
    try { fs.rmdirSync(sheetDir); } catch { /* not empty or gone */ }
    result.made = result.clips.length - result.skipped;
    result.verify = { ...stats, used: (judge.state && judge.state.used) || {}, costUsd: r3((judge.state && judge.state.costUsd) || 0) };
    log(`AI check: ${stats.checked} looked at, ${stats.bad} BAD, ${stats.remade} slot(s) made again` +
      `${stats.spareUsed ? ` (${stats.spareUsed} saved by a spare clip)` : ''}, ${stats.removed} without a clip, ` +
      `${result.verify.costUsd ? `about $${result.verify.costUsd}` : '$0'}`);
  }

  // ---- wrap up: manifest, credits, clean temp folder ----
  if (egoJob) await Promise.race([egoJob.close().catch(() => {}), new Promise(r => setTimeout(r, stopped() ? 300 : 30000))]);
  if (active.some(x => x.name === 'envato')) {                   // its Chromes (Stop: also the ones still in use)
    await require('./envato/index.js').closeSessions({ force: stopped() }).catch(() => {});
  }
  if (stopped()) { result.stopped = true; result.reason = 'stopped'; }
  save();
  const current = new Set(slots.map(s => s.i));
  const licenses = {};
  for (const [name, src] of Object.entries(SOURCES)) licenses[name] = { label: src.label, license: src.license };
  writeCredits(stockDir, Object.fromEntries(Object.entries(entries).filter(([k]) => current.has(Number(k)))), licenses);
  try { if (!fs.readdirSync(tmpDir).length) fs.rmdirSync(tmpDir); } catch { /* not empty: keep */ }

  result.clips.sort((a, b) => a.i - b.i);
  result.failed.sort((a, b) => a.i - b.i);
  result.seconds = Math.round((Date.now() - t0) / 1000);
  // analytics (owner, 30 Nov 2026): clips by source in the finished video, and the slots that show a picture instead
  const bySource = { library: 0, envato: 0, youtube: 0, dailymotion: 0, serper: 0, apify: 0, pexels: 0, pixabay: 0 };
  for (const s of slots) {
    const e = entries[s.i];
    if (!e) continue;
    for (const p of Array.isArray(e.parts) && e.parts.length ? e.parts : [e]) if (p.source) bySource[p.source] = (bySource[p.source] || 0) + 1;
  }
  result.bySource = bySource;
  result.pictureSlots = slots.filter(s => !entries[s.i]).length;
  log(`clips by source: Envato ${bySource.envato}, YouTube ${bySource.youtube}, Dailymotion ${bySource.dailymotion}, ` +
    `Apify ${bySource.apify}${bySource.serper ? `, Serper ${bySource.serper}` : ''}, Pexels ${bySource.pexels}, Pixabay ${bySource.pixabay}` +
    `${bySource.library ? `, My clips ${bySource.library}` : ''}; pictures used for ${result.pictureSlots} slot(s)`);
  result.apifyUsd = apify ? r3(apify.spent) : 0;                 // estimate from Apify's charged events
  result.serperQueries = serper ? serper.used : 0;
  if (serper && serper.used) log(`Serper: ${serper.used} search(es) in this job (free for the first 2,500, then about $0.001 each)`);
  if (apify && apify.runs) log(`Apify: ${apify.runs} run(s) in this job, about $${apify.spent.toFixed(3)}`);
  log(`end${result.stopped ? ' (STOPPED: Continue makes the rest)' : ''}: ${result.made} made, ${result.skipped} already done, ${result.failed.length} failed` +
    `${result.failed.length ? ` (slot ${result.failed.map(f => f.i).join(', ')})` : ''}, ${result.seconds}s. ` +
    'Sources and licenses: stock/CREDITS.txt');
  emit({ stage: 'end', ...result });
  return result;
}

const { checkKey } = require('./keys.js');

module.exports = { fillStock, checkKey, resolveOptions, rankCandidates, chooseFile, fitInfo, goodMatch, lengthMiss, byPool, SOURCES, DEFAULTS };
