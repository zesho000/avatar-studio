'use strict';
// Pexels Videos API (free key: https://www.pexels.com/api/). Default source.
// Limits on a free key: 200 requests per hour, 20,000 per month. Search results are cached for a day.
const { getJson, download } = require('../net.js');

const API = 'https://api.pexels.com/v1/videos/search';   // the old /videos/ path will be deprecated (Pexels docs, Nov 2026)

function orientation(canvas) {
  if (canvas.width > canvas.height * 1.1) return 'landscape';
  if (canvas.height > canvas.width * 1.1) return 'portrait';
  return '';
}

// https://www.pexels.com/video/aerial-view-of-a-farm-3571264/  →  "aerial view of a farm"
function titleFromUrl(u) {
  const m = String(u || '').match(/\/video\/([^/?#]+?)(?:-\d+)?\/?$/);
  return m ? m[1].replace(/-/g, ' ') : '';
}

module.exports = {
  name: 'pexels',
  label: 'Pexels',
  tier: 1,
  version: 2,              // search result format version (cached results of older versions are not reused)
  license: 'Pexels License: free to use, attribution not required',
  licenseUrl: 'https://www.pexels.com/license/',

  async check(env) {
    return env.PEXELS_API_KEY ? null : 'PEXELS_API_KEY is not set (free key: https://www.pexels.com/api/)';
  },

  async search(q, { canvas, env }) {
    const key = env.PEXELS_API_KEY;
    const o = orientation(canvas);
    const api = env.PEXELS_API_URL || API;              // only the offline test changes this
    const url = `${api}?query=${encodeURIComponent(q)}&per_page=30&page=1${o ? `&orientation=${o}` : ''}`;
    const d = await getJson(url, { headers: { Authorization: key }, label: 'Pexels search', secrets: [key] });
    const vids = Array.isArray(d && d.videos) ? d.videos : [];
    return vids.map((v, rank) => ({
      source: 'pexels',
      id: String(v.id),
      uid: `pexels:${v.id}`,
      title: titleFromUrl(v.url),
      tags: (Array.isArray(v.tags) ? v.tags : []).map(t => (typeof t === 'string' ? t : (t && (t.name || t.title)) || '')).join(' '),
      duration: Number(v.duration) || 0,
      pageUrl: v.url || `https://www.pexels.com/video/${v.id}/`,
      author: (v.user && v.user.name) || '',
      authorUrl: (v.user && v.user.url) || '',
      rank,
      count: vids.length,
      files: (Array.isArray(v.video_files) ? v.video_files : [])
        .filter(f => f && f.link && f.width > 0 && f.height > 0 && (!f.file_type || /mp4/i.test(f.file_type)))
        .map(f => ({ url: f.link, width: f.width, height: f.height, fps: f.fps || 0 })),
    }));
  },

  async fetch(c, base) {
    const file = `${base}.mp4`;
    await download(c.file.url, file, { label: `Pexels video ${c.id}` });
    return { file, sectionStart: 0 };
  },
};
