'use strict';
// Serper (serper.dev): Google video search with the user's own SERPER_API_KEY. OFF by default.
// Cost: 2,500 free queries when the account is made, then paid: $1.00 per 1,000 queries (Starter, $50 for 50k),
// down to $0.30 per 1,000 on bigger plans; credits last 6 months (serper.dev, Nov 2026). One search = 1 query.
// It is used after YouTube/Dailymotion and before Apify and Pexels/Pixabay (ORDER in ../index.js), only for the main and alternative
// queries, with a query budget per job (serperMaxQueries, default 20 = $0.02 after the free queries).
// The results point to YouTube, Vimeo and Dailymotion videos; they are downloaded the free way (yt-dlp, a short
// part, proxies; a refused YouTube download may go to Apify if that is switched on). Google results are NOT
// free to use like Pexels/Pixabay: every clip is listed in stock/CREDITS.txt.
// Images: not used. The pictures of the video are made by the tool (Gemini); Google images are mostly copyrighted.
const Y = require('./ytdlp.js');
const { postJson } = require('../net.js');

const API = 'https://google.serper.dev';

// "1:05", "00:01:05" or "65" → seconds
function seconds(v) {
  const s = String(v || '').trim();
  if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
  const p = s.split(':').map(Number);
  return s && p.every(Number.isFinite) ? p.reduce((a, n) => a * 60 + n, 0) : 0;
}

// The site and its video id, for the sites yt-dlp downloads well. Others are left out.
function siteOf(link) {
  let u;
  try { u = new URL(link); } catch { return null; }
  const h = u.hostname.replace(/^www\.|^m\./, '');
  if (h === 'youtube.com' && u.searchParams.get('v')) return { site: 'youtube', id: u.searchParams.get('v') };
  if (h === 'youtu.be' && u.pathname.length > 1) return { site: 'youtube', id: u.pathname.slice(1).split('/')[0] };
  if (h === 'vimeo.com' && /^\/\d+/.test(u.pathname)) return { site: 'vimeo', id: u.pathname.split('/')[1] };
  if (h === 'dailymotion.com' && /^\/video\//.test(u.pathname)) return { site: 'dailymotion', id: u.pathname.split('/')[2] };
  return null;
}

function makeSerper(env = {}, cfg = {}, log = () => {}) {
  if (!env.SERPER_API_KEY) return null;
  return { key: env.SERPER_API_KEY, api: env.SERPER_API_URL || API, max: Number(cfg.serperMaxQueries) || 20, used: 0, off: '', log };
}

module.exports = {
  name: 'serper',
  label: 'Serper (Google videos)',
  version: 1,
  tier: 3,                 // match rule; search order: ORDER in ../index.js (after YouTube, before Apify)
  levels: ['main', 'alt'], // no paid searches for the shorter, wider queries
  usesYtdlp: true,
  maxUncheckedSeconds: 180,
  minMotion: 1.2,
  license: 'Found through a Google search: NOT royalty-free. Check the video license or get permission before publishing',
  licenseUrl: 'https://serper.dev/terms',

  async check(env) {
    if (!env.SERPER_API_KEY) return 'SERPER_API_KEY is not set (https://serper.dev: 2,500 free queries, then paid)';
    return Y.checkYtdlp();
  },

  async search(q, ctx) {
    const st = ctx.serper;
    if (!st) throw new Error('SERPER_API_KEY is not set');
    if (st.off) throw new Error(`Serper is off for this job: ${st.off}`);
    if (st.used >= st.max) {
      st.off = `query budget reached (${st.used} of ${st.max})`;
      st.log(`Serper ${st.off}: no more Serper searches in this job`);
      throw new Error(`Serper ${st.off}`);
    }
    st.used++;
    let d;
    try {
      d = await postJson(`${st.api}/videos`, { q: `${q} footage`, num: 10 },
        { headers: { 'X-API-KEY': st.key }, label: 'Serper video search', secrets: [st.key] });
    } catch (e) {
      if (e.auth || e.status === 402 || e.status === 429) { st.off = e.message; st.log(`Serper is off for this job: ${e.message}`); }
      throw e;
    }
    const rows = (Array.isArray(d && d.videos) ? d.videos : []).map(v => {
      const s = siteOf(v.link);
      return s && { id: s.id, site: s.site, link: v.link, title: String(v.title || ''), duration: seconds(v.duration),
        channel: String(v.channel || '').trim(), channelUrl: '', description: String(v.snippet || '').slice(0, 400) };
    }).filter(Boolean);
    return Y.toCandidates('serper', q, rows, v => v.link).map(c => {
      const row = rows.find(r => r.id === c.id);
      return { ...c, uid: `${row.site}:${c.id}`, site: row.site };   // same identity as the free YouTube/Dailymotion sources
    });
  },

  // YouTube links: the free download, then Apify if switched on; other sites: the free download.
  fetch: (c, base, ctx) => (c.site === 'youtube' ? require('./apify.js').fetchYouTube(c, base, ctx) : Y.fetchSection(c, base, ctx)),

  makeSerper, siteOf, seconds,
};
