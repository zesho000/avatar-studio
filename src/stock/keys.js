'use strict';
// "Test" button of the API keys page: is this stock key working? Every check is a call that costs nothing
// (a search or account read; Pexels and Pixabay count it as 1 request of the free hourly limit).
//   checkKey(name, { env }) → Promise<{ ok: true|false|null, message }>, or null for a key that is not stock's.
// Messages never contain the key.
const { getJson } = require('./net.js');
const { webshareList } = require('./proxy.js');

const CHECKS = {
  async PEXELS_API_KEY(key, env) {
    const api = env.PEXELS_API_URL || 'https://api.pexels.com/v1/videos/search';
    const d = await getJson(`${api}?query=nature&per_page=1`, { headers: { Authorization: key }, label: 'Pexels', secrets: [key], tries: 1, timeoutMs: 15000 });
    return `Pexels key works (${Number(d && d.total_results) || 0} videos for "nature").`;
  },
  async PIXABAY_API_KEY(key, env) {
    const api = env.PIXABAY_API_URL || 'https://pixabay.com/api/videos/';
    const d = await getJson(`${api}?key=${encodeURIComponent(key)}&q=nature&per_page=3`,
      { label: 'Pixabay', secrets: [key, encodeURIComponent(key)], tries: 1, timeoutMs: 15000 });
    return `Pixabay key works (${Number(d && d.totalHits) || 0} videos for "nature").`;
  },
  async WEBSHARE_API_KEY(key, env) {
    const list = await webshareList(key, env.WEBSHARE_API_URL ? { api: env.WEBSHARE_API_URL } : {});
    return list.length ? `Webshare key works: ${list.length} prox${list.length === 1 ? 'y' : 'ies'} on your plan.`
      : 'The Webshare key works, but your plan lists no proxies.';
  },
  async APIFY_API_TOKEN(key, env) {
    const api = env.APIFY_API_URL || 'https://api.apify.com/v2';
    const d = await getJson(`${api}/users/me`, { headers: { Authorization: `Bearer ${key}` }, label: 'Apify', secrets: [key], tries: 1, timeoutMs: 15000 });
    const tier = d && d.data && d.data.plan && (d.data.plan.tier || d.data.plan.id);
    return `Apify key works${tier ? ` (plan: ${tier})` : ''}.`;
  },
  SERPER_API_KEY: null,      // Serper has no free key or credit check: every call is a paid search
};

async function checkKey(name, { env = process.env } = {}) {
  if (!Object.prototype.hasOwnProperty.call(CHECKS, name)) return null;
  const key = String(env[name] || '').trim();
  if (!key) return { ok: false, message: `${name} is not set.` };
  if (!CHECKS[name]) return { ok: null, message: 'This key cannot be checked for free.' };
  try {
    return { ok: true, message: await CHECKS[name](key, env) };
  } catch (e) {
    const msg = String(e.message || e).split(key).join('***');
    // 29 Nov 2026: the owner saved his Apify user ID (17 letters/digits) instead of the token
    if (e.auth && name === 'APIFY_API_TOKEN' && !/^apify_api_/.test(key)) {
      return { ok: false, message: 'The key was refused. This looks like your Apify user ID, not an API token: copy the ' +
        'Personal API token (it starts with apify_api_) from Apify Console → Settings → API & Integrations.' };
    }
    return { ok: false, message: e.auth ? `The key was refused: ${msg}` : `Could not check the key: ${msg}` };
  }
}

module.exports = { checkKey, KEY_NAMES: Object.keys(CHECKS) };
