'use strict';
// Small HTTP helpers: JSON with retries, and file downloads.
// Error messages never contain the request URL or a key (Pixabay puts the key in the URL).
const fs = require('fs');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

const UA = 'heygen-tool-stock/1.0';
const sleep = ms => new Promise(r => setTimeout(r, ms));

class HttpError extends Error {
  constructor(message, status = 0, auth = false) {
    super(message);
    this.status = status;
    this.auth = auth;            // true: the key was refused, so the source should stop for this run
  }
}

function redact(text, secrets) {
  let t = String(text || '');
  for (const s of secrets || []) if (s && s.length >= 6) t = t.split(s).join('***');
  return t;
}

// How long to wait after a 429 (rate limit) or 5xx. Never more than 65 seconds.
function retryWait(res, attempt) {
  const ra = Number(res.headers.get('retry-after'));
  if (ra > 0) return Math.min(65, ra) * 1000;
  const reset = Number(res.headers.get('x-ratelimit-reset'));
  if (reset > 0) {
    const secs = reset > 1e9 ? reset - Date.now() / 1000 : reset;   // Pexels: a timestamp, Pixabay: seconds
    if (secs > 0) return Math.min(65, Math.ceil(secs)) * 1000;
  }
  return Math.min(65, 4 * attempt * attempt) * 1000;
}

async function getJson(url, { headers = {}, label = 'request', tries = 4, timeoutMs = 30000, secrets = [] } = {}) {
  let last;
  for (let attempt = 1; attempt <= tries; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'application/json', ...headers },
        signal: require('./stop.js').fetchSignal(timeoutMs),
      });
    } catch (e) {
      last = new HttpError(`${label}: network error (${e.name === 'TimeoutError' ? 'timeout' : redact(e.message, secrets)})`);
      if (attempt < tries) { await sleep(attempt * 3000); continue; }
      throw last;
    }
    if (res.ok) {
      try { return await res.json(); }
      catch { throw new HttpError(`${label}: the answer was not JSON`, res.status); }
    }
    const body = redact((await res.text().catch(() => '')).slice(0, 160).replace(/\s+/g, ' '), secrets);
    const auth = res.status === 401 || res.status === 403 || (res.status === 400 && /key/i.test(body));
    if (auth) throw new HttpError(`${label}: the API key was refused (HTTP ${res.status})`, res.status, true);
    last = new HttpError(`${label}: HTTP ${res.status} ${body}`.trim(), res.status);
    if ((res.status === 429 || res.status >= 500) && attempt < tries) {
      await sleep(retryWait(res, attempt));
      continue;
    }
    if (res.status === 429) last.message = `${label}: rate limit reached, try again later (HTTP 429)`;
    throw last;
  }
  throw last;
}

// POST a JSON body, answer as JSON (Apify runs). No retry on 429/5xx here: a repeated POST could start a paid run twice.
async function postJson(url, body, { headers = {}, label = 'request', timeoutMs = 90000, secrets = [] } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'User-Agent': UA, Accept: 'application/json', 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body || {}),
      signal: require('./stop.js').fetchSignal(timeoutMs),
    });
  } catch (e) {
    throw new HttpError(`${label}: network error (${e.name === 'TimeoutError' ? 'timeout' : redact(e.message, secrets)})`);
  }
  const text = await res.text().catch(() => '');
  if (res.ok) {
    try { return JSON.parse(text); } catch { throw new HttpError(`${label}: the answer was not JSON`, res.status); }
  }
  let msg = text;
  try { const j = JSON.parse(text); msg = (j.error && (j.error.message || j.error.type)) || text; } catch { /* plain text */ }
  msg = redact(String(msg).slice(0, 200).replace(/\s+/g, ' '), secrets);
  throw new HttpError(`${label}: HTTP ${res.status} ${msg}`.trim(), res.status, res.status === 401 || res.status === 403);
}

// Download url → dest. Writes "<dest>.part" first and renames it at the end, so a broken
// download never looks finished.
async function download(url, dest, { label = 'download', timeoutMs = 600000, maxBytes = 600 * 1024 * 1024, headers = {} } = {}) {
  const part = `${dest}.part`;
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, signal: require('./stop.js').fetchSignal(timeoutMs) });
  } catch (e) {
    throw new HttpError(`${label}: network error (${e.name === 'TimeoutError' ? 'timeout' : e.message})`);
  }
  if (!res.ok || !res.body) throw new HttpError(`${label}: HTTP ${res.status}`, res.status);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > maxBytes) {
    res.body.cancel().catch(() => {});
    throw new HttpError(`${label}: file too big (${Math.round(len / 1048576)} MB)`);
  }
  let seen = 0;
  const guard = new Transform({
    transform(chunk, _enc, cb) {
      seen += chunk.length;
      cb(seen > maxBytes ? new Error('file too big') : null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body), guard, fs.createWriteStream(part));
  } catch (e) {
    fs.rmSync(part, { force: true });
    throw new HttpError(`${label}: ${e.name === 'TimeoutError' || e.name === 'AbortError' ? 'timeout' : e.message}`);
  }
  fs.renameSync(part, dest);
  return { bytes: seen };
}

module.exports = { HttpError, getJson, postJson, download, sleep, redact };
