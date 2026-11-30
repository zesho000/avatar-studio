'use strict';
// YouTube through yt-dlp (no key). OFF by default: most YouTube videos are NOT free to reuse.
// Rules carried over from heygen-studio/engine/stages/8-stock.js:
//   - every clip comes from a different video (the main loop makes sure of that)
//   - only a short part from the middle is downloaded, never the whole video
//   - titles that sound like vlogs, news, lessons, lists or talks are skipped (sources/ytdlp.js)
//   - the optional Gemini check (verify.js) is recommended with this source
// Added: the title must share at least one word with the query (YouTube's own ranking alone gave a
// "factory B-roll" video for "amish woman walking farm"), and proxies when YouTube refuses (../proxy.js).
const Y = require('./ytdlp.js');

async function ytSearch(q, n, ctx) {
  const { stdout } = await Y.ytdlpRun(['--flat-playlist', '--no-warnings', '--print',
    '%(id)s\t%(duration)s\t%(channel)s\t%(channel_url)s\t%(title)s', '--playlist-end', String(n),
    `ytsearch${n}:${q}`], ctx, { timeoutMs: 90000 });
  return stdout.split('\n').filter(Boolean).map(line => {
    const [id, dur, channel, channelUrl, ...title] = line.split('\t');
    const na = s => (s && s !== 'NA' ? s.trim() : '');
    return { id: na(id), duration: parseFloat(dur) || 0, channel: na(channel), channelUrl: na(channelUrl), title: na(title.join('\t')) };
  }).filter(v => v.id);
}

// ego lite (input.stock.engine 'ego'): the same rows from YouTube's results page read in ego lite; null → yt-dlp's search
const ytId = u => (String(u || '').match(/(?:[?&]v=|\/shorts\/|youtu\.be\/)([\w-]{11})/) || [])[1] || '';
async function rowsFor(qq, n, ctx) {
  const viaEgo = ctx.egoSearch ? await ctx.egoSearch('youtube', qq, n) : null;
  if (viaEgo) {
    // ego gives the channel name as `uploader` (30 Nov 2026), so news channels are dropped by name too; seconds null = unknown
    return viaEgo.map(v => ({ id: ytId(v.url), duration: Number(v.seconds) || 0, channel: String(v.uploader || ''), channelUrl: '', title: String(v.title || '') }))
      .filter(v => v.id);
  }
  return ytSearch(qq, n, ctx);
}

const toCandidates = (q, rows) => Y.toCandidates('youtube', q, rows, v => `https://www.youtube.com/watch?v=${v.id}`);

module.exports = {
  name: 'youtube',
  label: 'YouTube',
  version: 12,             // search logic version (cached results of older versions are not reused)
  tier: 2,                 // match rule of a video site; search order: ORDER in ../index.js (after Envato)
  usesYtdlp: true,
  // Without the Gemini check only short videos are used: footage uploads are short, while longer videos were
  // mostly vlogs, tutorials and explainers with someone talking (tests: good clips 25-68 s, bad ones 2-20 min).
  maxUncheckedSeconds: 180,
  // Nearly still parts are skipped: often an AI picture with small effects, not footage. Measured in tests:
  // AI "ambience" pictures 0.07-0.99, real footage 1.9-18.6 (movement that holds for 3/4 of the part).
  minMotion: 1.2,
  license: 'NOT royalty-free by default. Check the video license or get permission before publishing',
  licenseUrl: 'https://www.youtube.com/t/terms',
  overlap: Y.overlap,
  downloadArgs: Y.downloadArgs,
  toCandidates,
  check: Y.checkYtdlp,

  // Two searches at the same time (subject first, then "stock footage" wording), merged in that order.
  async search(q, ctx) {
    const seen = new Set();
    const list = [];
    let both;
    try { both = await Promise.all([`${q} footage`, `${q} b roll stock footage no copyright`].map(qq => rowsFor(qq, 15, ctx))); }
    catch (e) { throw new Error(`YouTube search: ${e.message}`); }
    for (const rows of both) for (const v of rows) if (!seen.has(v.id)) { seen.add(v.id); list.push(v); }
    return toCandidates(q, list);
  },

  // The free download; when YouTube refuses it on every route and apifyDownload is on, Apify downloads it (paid).
  fetch: (c, base, ctx) => require('./apify.js').fetchYouTube(c, base, ctx),
};
