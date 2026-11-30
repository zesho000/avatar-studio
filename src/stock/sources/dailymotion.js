'use strict';
// Dailymotion: search with its public API (no key), download a short part with yt-dlp.
// OFF by default, like YouTube: these are user uploads (often TV clips), NOT free to reuse unless the owner says so.
// The same title rules, word overlap, short-part download and proxy switching as YouTube (sources/ytdlp.js).
const Y = require('./ytdlp.js');
const { getJson } = require('../net.js');
const { getJsonVia, ProxyPool } = require('../proxy.js');
const { fitInfo } = require('../media.js');

const API = 'https://api.dailymotion.com/videos';
const HD = /^(hd(720|1080|1440|2160)|uhd)/i;
const NO_PROXIES = new ProxyPool();

module.exports = {
  name: 'dailymotion',
  label: 'Dailymotion',
  version: 5,              // search logic version (cached results of older versions are not reused)
  tier: 2,                 // match rule like YouTube; searched together with YouTube (ORDER in ../index.js)
  usesYtdlp: true,
  maxUncheckedSeconds: 180,
  minMotion: 1.2,
  license: 'NOT royalty-free by default (user uploads, often TV clips). Check the video license or get permission before publishing',
  licenseUrl: 'https://legal.dailymotion.com/en/terms-of-use/',
  check: Y.checkYtdlp,

  async search(q, ctx) {
    // ego lite (input.stock.engine 'ego'): Dailymotion's public list read in ego lite. It has no size or tags, so the HD
    // filter is left to the check after the download (too small or wrong shape → the next clip); the owner comes as
    // `uploader` (30 Nov 2026), so news channels are dropped by name too.
    const viaEgo = ctx.egoSearch ? await ctx.egoSearch('dailymotion', q.slice(0, 150), 50) : null;
    if (viaEgo) {
      const rows = viaEgo.map(v => ({ id: (String(v.url || '').match(/\/video\/([a-z0-9]+)/i) || [])[1] || '',
        title: String(v.title || ''), duration: Number(v.seconds) || 0, channel: String(v.uploader || ''), channelUrl: '', url: v.url }));
      return Y.toCandidates('dailymotion', q, rows.filter(v => v.id), v => v.url);
    }
    const pool = ctx.proxies || NO_PROXIES;
    const api = (ctx.env && ctx.env.DAILYMOTION_API_URL) || API;            // only the offline test changes this
    const url = `${api}?search=${encodeURIComponent(q.slice(0, 150))}` +
      '&fields=id,title,duration,url,width,height,available_formats,owner.screenname,owner.url,tags,description' +
      '&limit=50&sort=relevance&flags=no_live';
    const label = 'Dailymotion search';
    let d;
    try {
      d = await pool.run(route => (route
        ? getJsonVia(url, route.proxy, { label })
        : getJson(url, { label, tries: pool.size ? 1 : 3 })));       // with proxies: switch at once instead of waiting
    } catch (e) { throw new Error(pool.mask(e.message)); }
    const rows = (d && Array.isArray(d.list) ? d.list : []).map(v => ({
      id: String(v.id || ''), title: String(v.title || ''), duration: Number(v.duration) || 0,
      channel: String(v['owner.screenname'] || '').trim(), channelUrl: v['owner.url'] || '', url: v.url,
      width: Number(v.width) || 0, height: Number(v.height) || 0,
      formats: Array.isArray(v.available_formats) ? v.available_formats : [],
      tags: Array.isArray(v.tags) ? v.tags.join(' ') : String(v.tags || ''),
      description: String(v.description || '').slice(0, 400),
    }));
    // HD only (720p or better), and a shape that fits the canvas (no portrait clip on a landscape video)
    const ok = rows.filter(v => {
      if (!v.formats.some(f => HD.test(f)) && Math.min(v.width, v.height) < 720) return false;
      if (v.width > 0 && v.height > 0 && fitInfo(v.width, v.height, ctx.canvas).visible < ctx.cfg.minVisible) return false;
      return true;
    });
    return Y.toCandidates('dailymotion', q, ok, v => v.url || `https://www.dailymotion.com/video/${v.id}`);
  },

  downloadArgs: Y.downloadArgs,
  fetch: Y.fetchSection,
};
