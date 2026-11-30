'use strict';
// Apify (apify.com): PAID, with the user's own APIFY_API_TOKEN. OFF by default.
// The free plan gives a small monthly credit (about $5); after that Apify bills the account. Prices (free plan,
// public store pricing, Nov 2026):
//   YouTube Scraper (streamers/youtube-scraper): $0.004 per video in the results (10 results = $0.04 per search)
//   Youtube Video Downloader (epctex/youtube-video-downloader): $0.00045 per second of video at 720p,
//   $0.00075 at 1080p (a 60 s video at 1080p = $0.045)
// Two jobs:
//   1. search (this source): YouTube search that runs on Apify's computers, so it still works when YouTube blocks
//      this one. Results are filtered like the free YouTube source; the clip is then downloaded the free way (yt-dlp,
//      a short part, through the proxies). Only the main and alternative queries are searched here (no shorter ones).
//      Creative Commons videos only by default (CC BY: free to reuse with credit to the channel).
//   2. download fallback (apifyDownload: true): when YouTube refuses the free download on every route (own address
//      and every proxy), the downloader actor fetches the whole video on Apify's side (short videos only).
// Every run has a cost cap (Apify's maxTotalChargeUsd) and the whole job a budget (apifyBudgetUsd, default $0.50).
// The token is sent only to the Apify API, never logged.
const Y = require('./ytdlp.js');
const { getJson, postJson, download } = require('../net.js');

const API = 'https://api.apify.com/v2';
const SEARCH_ACTOR = 'streamers~youtube-scraper';
const DOWNLOAD_ACTOR = 'epctex~youtube-video-downloader';
// US dollars per event, free plan (the highest tier), from the public store pricing (Nov 2026)
const PRICES = {
  [SEARCH_ACTOR]: { result: 0.004 },
  [DOWNLOAD_ACTOR]: {
    'yt-download-360p': 0.00015, 'yt-download-480p': 0.00025, 'yt-download-720p': 0.00045,
    'yt-download-1080p': 0.00075, 'yt-download-1440p': 0.001, 'yt-download-2160p': 0.0012,
  },
};

// The per-job Apify state: token, budget, money spent. null when there is no token.
function makeApify(env = {}, cfg = {}, log = () => {}) {
  if (!env.APIFY_API_TOKEN) return null;
  return { token: env.APIFY_API_TOKEN, api: env.APIFY_API_URL || API, budget: Number(cfg.apifyBudgetUsd) || 0.5,
    spent: 0, runs: 0, off: '', log };
}

function costOf(actor, run) {
  const prices = PRICES[actor] || {};
  const counts = (run && run.chargedEventCounts) || null;
  if (counts && typeof counts === 'object') {
    return Object.entries(counts).reduce((a, [ev, n]) => a + (Number(n) || 0) * (prices[ev] || 0), 0);
  }
  return Number(run && run.usageTotalUsd) || 0;
}

// Run an actor and return its dataset items. estimate: the most this run should cost (checked against the budget).
async function apifyRun(st, actor, input, { estimate = 0.05, maxItems, label = 'run' } = {}) {
  if (st.off) throw new Error(`Apify is off for this job: ${st.off}`);
  const left = st.budget - st.spent;
  if (estimate > left + 1e-9) {
    st.off = `budget reached ($${st.spent.toFixed(3)} of $${st.budget.toFixed(2)})`;
    st.log(`Apify ${st.off}: no more Apify calls in this job`);
    throw new Error(`Apify ${st.off}`);
  }
  const headers = { Authorization: `Bearer ${st.token}` };
  const secrets = [st.token];
  const cap = Math.min(left, Math.max(0.01, estimate * 1.3));
  const q = new URLSearchParams({ waitForFinish: '60', maxTotalChargeUsd: cap.toFixed(4) });
  if (maxItems) q.set('maxItems', String(maxItems));
  let run;
  try {
    run = (await postJson(`${st.api}/actors/${actor}/runs?${q}`, input, { headers, label: `Apify ${label}`, secrets })).data;
  } catch (e) {
    if (e.auth || e.status === 402) {                     // bad token, or no credit left
      st.off = e.message;
      st.log(`Apify is off for this job: ${e.message}`);
    }
    throw e;
  }
  st.runs++;
  const t0 = Date.now();
  while (run && ['READY', 'RUNNING'].includes(run.status) && Date.now() - t0 < 300000) {
    run = (await getJson(`${st.api}/actor-runs/${run.id}?waitForFinish=60`,
      { headers, label: `Apify ${label}`, secrets, timeoutMs: 90000, tries: 3 })).data;
  }
  const cost = costOf(actor, run);
  st.spent += cost;
  if (!run || run.status !== 'SUCCEEDED') {
    if (run && ['READY', 'RUNNING'].includes(run.status)) {
      try { await postJson(`${st.api}/actor-runs/${run.id}/abort`, {}, { headers, label: 'Apify abort', secrets }); } catch { /* best effort */ }
    }
    throw new Error(`Apify ${label}: the run ended ${run ? run.status : 'without an answer'}`);
  }
  const items = await getJson(`${st.api}/datasets/${run.defaultDatasetId}/items?clean=true&format=json${maxItems ? `&limit=${maxItems}` : ''}`,
    { headers, label: `Apify ${label} results`, secrets, tries: 3 });
  const list = Array.isArray(items) ? items : [];
  st.log(`Apify ${label}: ${list.length} item(s), about $${cost.toFixed(3)} (this job: $${st.spent.toFixed(3)} of $${st.budget.toFixed(2)})`);
  return list;
}

// "00:01:05", "1:05" or 65 → seconds
function parseDuration(v) {
  if (typeof v === 'number') return v;
  const s = String(v || '').trim();
  if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
  const parts = s.split(':').map(Number);
  if (!s || parts.some(n => !Number.isFinite(n))) return 0;
  return parts.reduce((a, n) => a * 60 + n, 0);
}

// The file link in a downloader item ("output.url"), else any link that looks like a stored file.
function findFileUrl(item) {
  if (!item || typeof item !== 'object') return '';
  if (item.output && typeof item.output.url === 'string') return item.output.url;
  for (const k of ['downloadUrl', 'fileUrl']) if (typeof item[k] === 'string') return item[k];
  const stack = [item];
  while (stack.length) {
    const o = stack.pop();
    for (const v of Object.values(o)) {
      if (typeof v === 'string' && /^https?:\/\//.test(v) && /key-value-stores\/[^/]+\/records\/|\.mp4(\?|$)/.test(v)) return v;
      if (v && typeof v === 'object') stack.push(v);
    }
  }
  return '';
}

const sameHost = (a, b) => {
  try {
    const x = new URL(a).hostname, y = new URL(b).hostname;
    return x === y || x.endsWith('.apify.com');
  } catch { return false; }
};

const canDownload = ctx => !!(ctx && ctx.apify && ctx.cfg && ctx.cfg.apifyDownload && !ctx.apify.off);

// Download a whole YouTube video on Apify's side → { file, sectionStart: 0 }.
async function apifyDownload(c, base, ctx) {
  const st = ctx.apify;
  if (!st) throw new Error('APIFY_API_TOKEN is not set');
  const max = Number(ctx.cfg.apifyMaxDownloadSeconds) || 300;
  const dur = c.duration > 0 ? c.duration : max;
  if (dur > max) throw new Error(`too long for an Apify download (${Math.round(dur)} s, limit ${max} s)`);
  const quality = Math.min(ctx.canvas.width, ctx.canvas.height) > 720 ? '1080' : '720';
  const price = PRICES[DOWNLOAD_ACTOR][`yt-download-${quality}p`];
  st.log(`YouTube refused the free download of ${c.id} on every route: downloading it through Apify ` +
    `(${quality}p, about $${(dur * price).toFixed(3)})`);
  const items = await apifyRun(st, DOWNLOAD_ACTOR, { videoIds: [String(c.id)], quality, storageType: 'apify' },
    { estimate: dur * price + 0.002, maxItems: 1, label: 'YouTube download' });
  const url = findFileUrl(items[0]);
  if (!url) throw new Error('the Apify download gave no file link');
  const file = `${base}.mp4`;
  await download(url, file, {
    label: `Apify file for ${c.id}`,
    headers: sameHost(url, st.api) ? { Authorization: `Bearer ${st.token}` } : {},   // the token goes to Apify only
  });
  return { file, sectionStart: 0 };
}

// The free download first; when YouTube refused it on every route, Apify (if allowed). Used by youtube.js too.
async function fetchYouTube(c, base, ctx, primary = Y.fetchSection) {
  try { return await primary(c, base, ctx); }
  catch (e) {
    if (e.refused && canDownload(ctx)) return apifyDownload(c, base, ctx);
    throw e;
  }
}

module.exports = {
  name: 'apify',
  label: 'Apify (YouTube)',
  version: 2,
  tier: 4,                 // match rule; search order: ORDER in ../index.js (after Serper, before Pexels/Pixabay)
  levels: ['main', 'alt'], // no paid searches for the shorter, wider queries
  usesYtdlp: true,
  maxUncheckedSeconds: 180,
  minMotion: 1.2,
  license: 'YouTube video found through Apify: NOT royalty-free unless it is Creative Commons. Check the video page',
  licenseUrl: 'https://www.youtube.com/t/terms',

  async check(env) {
    if (!env.APIFY_API_TOKEN) return 'APIFY_API_TOKEN is not set (paid service: https://apify.com)';
    return Y.checkYtdlp();
  },

  async search(q, ctx) {
    const st = ctx.apify;
    if (!st) throw new Error('APIFY_API_TOKEN is not set');
    const n = Math.max(3, Math.min(30, Number(ctx.cfg.apifyResults) || 10));
    const input = { searchQueries: [q], maxResults: n, maxResultsShorts: 0, maxResultStreams: 0,
      isHD: true, videoType: 'video', sortingOrder: 'relevance' };
    if (!ctx.cfg.verify) input.lengthFilter = 'under4';                 // footage uploads are short
    if (ctx.cfg.apifyCreativeCommons) input.hasCC = true;
    const items = await apifyRun(st, SEARCH_ACTOR, input,
      { estimate: n * PRICES[SEARCH_ACTOR].result + 0.002, maxItems: n, label: 'YouTube search' });
    const rows = items
      .filter(it => it && it.id && (!it.type || /^video$/i.test(it.type)))
      .map(it => ({ id: String(it.id), title: String(it.title || ''), duration: parseDuration(it.duration),
        channel: String(it.channelName || '').trim(), channelUrl: it.channelUrl || '', url: it.url,
        tags: Array.isArray(it.hashtags) ? it.hashtags.join(' ') : '', description: String(it.text || '').slice(0, 400) }));
    const license = ctx.cfg.apifyCreativeCommons
      ? 'YouTube Creative Commons (CC BY): free to reuse with credit to the channel (check the license on the video page)'
      : module.exports.license;
    return Y.toCandidates('apify', q, rows, v => v.url || `https://www.youtube.com/watch?v=${v.id}`)
      .map(c => ({ ...c, uid: `youtube:${c.id}`, license }));       // same video identity as the free YouTube source
  },

  fetch: (c, base, ctx) => fetchYouTube(c, base, ctx),

  // for index.js and the tests
  makeApify, apifyRun, apifyDownload, fetchYouTube, canDownload, parseDuration, findFileUrl, costOf, PRICES,
  SEARCH_ACTOR, DOWNLOAD_ACTOR,
};
