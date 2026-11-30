'use strict';
// Pixabay video API (free key: https://pixabay.com/api/docs/, shown there after you log in). Second source.
// Limits: 100 requests per 60 seconds; Pixabay asks that search results are cached for 24 hours (we do).
// The key goes in the URL, so the URL is never logged.
const { getJson, download } = require('../net.js');

const API = 'https://pixabay.com/api/videos/';

module.exports = {
  name: 'pixabay',
  label: 'Pixabay',
  tier: 1,
  version: 2,              // search result format version (cached results of older versions are not reused)
  license: 'Pixabay Content License: free to use, attribution not required',
  licenseUrl: 'https://pixabay.com/service/license-summary/',

  async check(env) {
    return env.PIXABAY_API_KEY ? null : 'PIXABAY_API_KEY is not set (free key: https://pixabay.com/api/docs/)';
  },

  async search(q, { env }) {
    const key = env.PIXABAY_API_KEY;
    const api = env.PIXABAY_API_URL || API;             // only the offline test changes this
    const url = `${api}?key=${encodeURIComponent(key)}&q=${encodeURIComponent(q.slice(0, 100))}` +
      '&video_type=film&safesearch=true&per_page=30&page=1';
    const d = await getJson(url, { label: 'Pixabay search', secrets: [key, encodeURIComponent(key)] });
    const hits = Array.isArray(d && d.hits) ? d.hits : [];
    return hits.map((v, rank) => ({
      source: 'pixabay',
      id: String(v.id),
      uid: `pixabay:${v.id}`,
      title: String(v.tags || ''),
      tags: String(v.tags || ''),
      duration: Number(v.duration) || 0,
      pageUrl: v.pageURL || `https://pixabay.com/videos/id-${v.id}/`,
      author: v.user || '',
      authorUrl: v.user && v.user_id ? `https://pixabay.com/users/${v.user}-${v.user_id}/` : '',
      rank,
      count: hits.length,
      files: ['large', 'medium', 'small', 'tiny']
        .map(k => v.videos && v.videos[k])
        .filter(f => f && f.url && f.width > 0 && f.height > 0)
        .map(f => ({ url: f.url, width: f.width, height: f.height })),
    }));
  },

  async fetch(c, base) {
    const file = `${base}.mp4`;
    await download(c.file.url, file, { label: `Pixabay video ${c.id}` });
    return { file, sectionStart: 0 };
  },
};
