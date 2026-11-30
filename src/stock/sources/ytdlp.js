'use strict';
// Shared by the yt-dlp sources (YouTube, Dailymotion): title filters, word overlap, the download of a short part,
// and the route of every yt-dlp call (own address, or a proxy through the local relay: see ../proxy.js).
const fs = require('fs');
const path = require('path');
const { run } = require('../media.js');
const { contentWords, overlap, badWord, TALK_OR_TEXT } = require('../queries.js');
const { ProxyPool, REFUSED } = require('../proxy.js');

const YTDLP = process.env.YTDLP_PATH || 'yt-dlp';

// Skipped: videos that are rarely clean B-roll. Found in tests: a vlogger touring a house ("... With Me!"),
// a TV news report, AI "ambience" stills for sleeping, stock-site previews with a big watermark, tutorials.
const BAD_TITLE = new RegExp('\\b(how|why|what|tutorial|guide|vlog|interview|podcast|review|reaction|explained|episode|' +
  'ep\\.? ?\\d+|top \\d+|\\d+ (things|ways|rules|reasons|tips)|q&a|tips|mistakes|secrets?|rules|my|our|with me|story|' +
  'news|report|update|live|webinar|lecture|sermon|talk|discussion|part \\d+|day \\d+|day in the life|routine|challenge|' +
  'shorts?|documentary|full movie|trailer|music video|lyrics?|official video|parody|prank|unboxing|haul|asmr|' +
  'tour|tours|touring|walk ?through|visit|visiting|vs|dead|killed|police|sheriff|arrested|breaking|murder|court|trial|' +
  'ambien(ce|t)|sleep|sleeping|lo-?fi|screensaver|meditation|white noise|\\d+ hours?|hours of|cozy|cosy|' +
  'jazz|music|playlist|piano|songs?|beats|radio|instrumental|install|installing|diy|setting up|repair|fixing|' +
  'montage|compilation|highlights|recap|teaser|promo|slideshow|' +
  // product ads (a Dailymotion test found a "night light for kids" ad with "BUY NOW" on screen)
  'buy|buy now|sale|discount|coupon|price|amazon|aliexpress|gadget|for kids|projector|advert|commercial|' +
  // news stories ("Four-year-old boy seriously injured after he fell ...")
  'injured|injury|dies|died|death|killed|crash|accident|arrest|jailed|attack|protest|rescued?|missing|opens to public|' +
  'year-old|years? old|first time|' +
  // software demos and screen recordings: still pictures after the download (30 Nov 2026 logs: "Best Screen Recorder
  // for PC", "Clip Studio Paint - Fill your LINEART", "FREE Video Editor Included with One UI", "screen record kaise
  // kare", about 9 s each before "still picture"), and expert panels
  'screen ?record(?:er|ers|ing)?|record (?:your|my|the) (?:pc|laptop|screen|computer)|software|plugins?|included with|' +
  'line ?art|kaise|kare|karen|experts?|discuss(?:es|ed)?|panel|' +
  // politics and news (owner, 30 Nov 2026: a 20-min video had Trump rallies, the White House, "Zuckerberg denies";
  // allowed only when the query itself says it)
  'trump|biden|obama|white house|president|presidential|senate|congress|doj|election|rally|campaign|minister|' +
  'parliament|denies|denied|lawsuit|scandal|press conference|briefing|exclusive|caught on camera|explodes|' +
  // watermarked preview and archive sites in a title
  'videezy|videvo|criticalpast|critical past|motion array|creative stock videos|storyblocks|pond5|' +
  // TV shows
  'boot camp|reality show|season \\d+|full episode)\\b', 'i');
// News and TV channels, newspapers and news agencies (most Dailymotion results in tests: Newsflare, Lancashire Post),
// and music / ambience channels (their videos are mostly AI still pictures with a timer or text).
const BAD_CHANNEL = new RegExp('\\b(news|cbs|nbc|abc|fox|cnn|bbc|msnbc|reuters|associated press|al jazeera|wcco|ktla|wsj|' +
  'dw|tv|discovery|nat ?geo|national geographic|history|tlc|a&e|hbo|netflix|pbs|smithsonian|vice|post|times|daily|' +
  'gazette|herald|tribune|journal|telegraph|independent|express|mirror|chronicle|observer|press|reporter|newsflare|' +
  'storyful|viralhog|jukin|caters|ruptly|euronews|france ?24|afp|ndtv|aaj tak|india today|ary|dunya|samaa|' +
  // owner's 30 Nov 2026 video: RT, ABC 23, ACM, C-SPAN, the White House
  'rt|russia today|abc ?\\d+|acm|c-?span|white house|ap|associated press|sky news|al arabiya|trt|cgtn|wion)\\b|' +
  // also inside a name: "TomoNews" (3D news animation), "NoComment" (news footage with a place/date caption)
  'news|no ?comment|jazz|music|piano|lo-?fi|beats|radio|songs|ambien|relax|sleep|meditat|asmr|cozy|cosy', 'i');
// Paid stock sites and footage archives put a big watermark on their previews (a Dailymotion test found
// "www.wildfilmsindia.com" across a clip).
const VENDOR = /(pond5|shutterstock|storyblocks|videoblocks|artgrid|istock|getty|adobe stock|envato|motion ?array|videezy|videvo|creative ?stock ?videos|framepool|clever stock|filmsupply|dissolve|wild ?films ?india|critical ?past|british ?path[eé]|ap archive|footage ?farm|nimia|framestock|alamy|footage ?search|t3 ?media|huntley film|kinolibrary|global ?image ?works)/i;
const FREE = /(no copyright|copyright free|free footage|free stock|free to use|royalty[- ]free|creative commons|b[- ]?roll)/i;
const GOOD = /(cinematic|drone|aerial|timelapse|time lapse|footage|\b4k\b)/i;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// Search rows { id, title, duration, channel, channelUrl } → candidates: drop unsuitable videos, keep only titles
// that share words with the query (2 words when the query has 3 or more: one common word like "light" matched a
// night-light ad), and rank footage-like uploads first.
function toCandidates(source, q, rows, urlOf) {
  const need = contentWords(q).length >= 3 ? 2 : 1;
  const good = rows
    // a bad word that is part of the query itself is allowed ("music studio" may show a music studio)
    .filter(v => v && v.id && !badWord(v.title, [q], BAD_TITLE) && !badWord(v.title, [q], TALK_OR_TEXT))
    .filter(v => !BAD_CHANNEL.test(v.channel || ''))
    .filter(v => !VENDOR.test(`${v.title} ${v.channel} ${v.channelUrl || ''}`))
    .filter(v => !(v.duration > 0) || (v.duration >= 5 && v.duration <= 4 * 3600))   // 0 = unknown (ego: lower results)
    .map(v => ({ ...v, hits: overlap(q, v.title) }))
    .filter(v => v.hits >= need);
  return good.map((v, rank) => {
    const text = `${v.title} ${v.channel}`;
    return {
      source,
      id: v.id,
      uid: `${source}:${v.id}`,
      title: v.title,
      duration: v.duration,
      pageUrl: urlOf(v),
      author: v.channel || '',
      authorUrl: v.channelUrl || '',
      rank,
      count: good.length,
      // matching words count most; free-footage wording helps; a "stock" channel that does not say free is
      // probably a watermarked preview; footage uploads are short, long videos are often explainers, talks or
      // loops (in tests the good clips came from 25-68 s videos); "relaxing" films are often stills
      bonus: 3 * v.hits + (FREE.test(text) ? 3 : 0) + (GOOD.test(v.title) ? 1 : 0) -
        (/stock/i.test(v.channel || '') && !FREE.test(text) ? 3 : 0) +
        (!(v.duration > 0) ? 0 : v.duration <= 180 ? 2 : v.duration > 600 ? -3 : 0) - (/relax|calm|peaceful/i.test(v.title) ? 2 : 0),
      tags: v.tags || '',
      description: v.description || '',
      files: null,         // the size is only known after the download
    };
  });
}

// yt-dlp arguments: only a part from the middle (12-30 s, never the whole video), in HD but not bigger than needed.
function downloadArgs(c, base, { canvas, dur, cfg } = {}) {
  const d = Number(dur) > 0 ? Number(dur) : 6;
  const short = Math.min(canvas.width, canvas.height);
  const side = canvas.width >= canvas.height ? 'height' : 'width';
  const secLen = Math.round(clamp(d * 2.5 + 4, 12, 30));
  // only a shape that keeps minVisible of the picture after the crop (29 Nov 2026: vertical Dailymotion videos were
  // downloaded, 9 s each, before "wrong shape"): yt-dlp refuses them at once as "format not available"
  const ar = canvas.width / canvas.height, mv = (cfg && cfg.minVisible) || 0.5;
  const shape = `[aspect_ratio>?${(ar * mv).toFixed(2)}][aspect_ratio<?${(ar / mv).toFixed(2)}]`;
  const args = ['-f', `bv*[${side}>=${short}]${shape}/bv*[${side}>=720]${shape}`, '-S', `res:${short}`,
    '--no-playlist', '--no-warnings', '--quiet', '--no-progress', '-o', `${base.replace(/%/g, '%%')}.%(ext)s`,
    // ffmpeg 8 behind a proxy reads the whole file up to the part instead of seeking (Frontier, 13 Oct 2026:
    // 133 MB for a 6 s shot); its own seek size makes it ask for the part only. Harmless without a proxy.
    '--downloader-args', 'ffmpeg_i:-short_seek_size 65536'];
  let sectionStart = 0;
  if (!(c.duration > 0) || c.duration > secLen + 6) {
    // a part from about 30% in (an unknown length is treated as a long video)
    const total = c.duration > 0 ? c.duration : 120;
    sectionStart = Math.round(clamp(total * 0.3, 3, Math.max(3, total - secLen - 3)));
    args.push('--download-sections', `*${sectionStart}-${sectionStart + secLen}`);
  }
  args.push(c.pageUrl);
  return { args, sectionStart, secLen };
}

function friendly(msg, pool) {
  if (/confirm you.?re not a bot|sign in to confirm/i.test(msg)) {
    return `the site asks for a sign-in (bot check)${pool && pool.size ? ' on every route tried' : ''}. ` +
      'Add proxies (YTDLP_PROXY_FALLBACK or WEBSHARE_API_KEY) or set YTDLP_COOKIES_FROM_BROWSER=chrome';
  }
  return msg;
}

const NO_PROXIES = new ProxyPool();

// Run yt-dlp on the current route. The own address may use the browser cookies; a proxy never does (an account seen
// from many addresses gets locked). before(): called before every try (cleans a failed try's files).
async function ytdlpRun(args, ctx = {}, { timeoutMs = 300000, before } = {}) {
  const pool = ctx.proxies || NO_PROXIES;
  try {
    return await pool.runRelayed(async proxyUrl => {
      if (before) before();
      const extra = proxyUrl ? ['--proxy', proxyUrl, '--socket-timeout', '20']
        : ctx.env && ctx.env.YTDLP_COOKIES_FROM_BROWSER ? ['--cookies-from-browser', ctx.env.YTDLP_COOKIES_FROM_BROWSER] : [];
      return run(YTDLP, [...extra, ...args], { timeoutMs });
    });
  } catch (e) {
    const msg = pool.mask(e.message);
    const err = new Error(friendly(msg, pool));
    err.refused = REFUSED.test(msg);          // the site refused every route: a paid fallback (Apify) may take over
    throw err;
  }
}

async function checkYtdlp() {
  try { await run(YTDLP, ['--version'], { timeoutMs: 30000 }); return null; }
  catch { return 'yt-dlp is not installed (https://github.com/yt-dlp/yt-dlp)'; }
}

// Download the short part chosen by downloadArgs(); returns { file, sectionStart }.
async function fetchSection(c, base, ctx) {
  const { args, sectionStart } = downloadArgs(c, base, ctx);
  const dir = path.dirname(base), stem = path.basename(base);
  const clean = () => {
    for (const f of fs.readdirSync(dir)) if (f.startsWith(`${stem}.`)) fs.rmSync(path.join(dir, f), { force: true });
  };
  await ytdlpRun(args, ctx, { timeoutMs: 300000, before: clean });
  const made = fs.readdirSync(dir).filter(f => f.startsWith(`${stem}.`) && /\.(mp4|webm|mkv|mov)$/i.test(f) && !/\.f\d+\./.test(f));
  if (!made.length) throw new Error('yt-dlp made no file');
  return { file: path.join(dir, made[0]), sectionStart };
}

module.exports = {
  YTDLP, BAD_TITLE, BAD_CHANNEL, VENDOR, FREE, GOOD,
  overlap, toCandidates, downloadArgs, friendly, ytdlpRun, checkYtdlp, fetchSection,
};
