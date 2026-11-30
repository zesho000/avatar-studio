'use strict';
// ego lite for one stock job (input.stock.engine 'ego', 29 Nov 2026): the YouTube and Dailymotion searches read their
// pages through the user's ego lite browser (src/ego egoPool): several searches at the same time, spread over every
// ego lite profile in turn, each in its own minimized window; src/ego keeps a pause between the pages of one window and
// a page cap. Downloads stay with yt-dlp.
// When ego lite is not installed, not running, too old, has no profile, is at its page limit or timed out, one line
// says so and the rest of the job uses the tool's own search.
//   const e = egoForJob({ ego, log, warn });  await e.search('youtube', q, 15) → videos | null (null: use today's search)
//   await e.close()                           closes the job's ego lite windows at the end
const FALLBACK = new Set(['not_installed', 'not_running', 'old_version', 'no_profile', 'limit', 'timeout']);

function egoForJob({ ego, log = () => {}, warn = () => {}, signal } = {}) {
  let off = '';
  let pool = null;                // opened on the first search

  const turnOff = (reason, message) => {
    if (!off) {
      off = reason;
      warn(`ego lite is off for the rest of this job (${reason}: ${String(message || '').slice(0, 160)}); ` +
        'YouTube and Dailymotion are searched the usual way instead');
    }
    return null;
  };

  async function search(site, query, limit) {
    if (off) return null;
    if (!ego || !ego.egoPool) return turnOff('not_installed', 'the ego part in this copy of the tool has no egoPool');
    const r = await (pool || (pool = ego.egoPool({ signal, log }))).search(site, query, limit);
    if (off) return null;
    if (r && r.ok) return Array.isArray(r.videos) ? r.videos : [];
    if (r && FALLBACK.has(r.reason)) return turnOff(r.reason, r.message);
    throw new Error(`ego lite: ${(r && (r.message || r.reason)) || 'no answer'}`);   // this one search failed
  }

  async function close() {
    if (pool) await pool.close();
  }

  return { search, close, get off() { return off; } };
}

module.exports = { egoForJob, FALLBACK };
