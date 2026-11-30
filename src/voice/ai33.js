'use strict';
// ai33.pro text-to-speech (also sold as OpenSpeaker). PAID: uses the user's ai33 credits, key AI33_API_KEY.
//
// Learned from the older pipeline (heygen-studio/engine/stages/2-voice.js):
//  - with_transcript=true is required, otherwise only the mp3 comes back. With it every task also returns
//    srt_url (ai33's own subtitle lines) and json_url (every word with start/end, ElevenLabs speech-to-text format).
//  - Long scripts go in chunks of 200-380 words; each chunk is one task; the chunks are joined afterwards.
//  - Requests and downloads need a browser User-Agent, otherwise Cloudflare answers 403.
//
// Chunks are saved as voice/chunks/ai33-<hash>.* (hash of voice + speed + text). A chunk that is already paid for is
// never made again, and a task that was started but not downloaded is picked up again instead of paying twice.
const fs = require('fs');
const path = require('path');
const { eachLimit, VoiceError, sleep, sha1, readJson, writeJson, writeAtomic } = require('./util.js');
const { splitScript, countWords } = require('./text.js');
const { mergePieces } = require('./words.js');

const NAME = 'ai33';
const KEY_NAME = 'AI33_API_KEY';
const BASE = () => (process.env.AI33_BASE_URL || 'https://api.ai33.pro').replace(/\/+$/, '');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const DEFAULT_VOICE = 'elevenlabs_EXAVITQu4vr4xnSDxMaL';   // "Sarah", US female storyteller
const CHUNK = { minWords: 200, maxWords: 380, maxChars: 3500 };
const pollMs = () => Number(process.env.AI33_POLL_MS) || 4000;
const TASK_TIMEOUT_MS = 15 * 60 * 1000;

// Price with word times (with_transcript=true): measured 12 Nov 2026, 180 characters cost 231 credits (1.28 each);
// rounded up to 1.3 so the estimate is never too low.
const creditsPerChar = () => 1.3;

// ai33 voice ids carry the provider in front ("elevenlabs_..."). A bare 20-character ElevenLabs id gets the prefix.
function voiceIdOf(id) {
  id = String(id || '').trim();
  if (!id) return DEFAULT_VOICE;
  if (/^[A-Za-z0-9]{20}$/.test(id)) return `elevenlabs_${id}`;
  return id;
}

const short = x => String(typeof x === 'string' ? x : JSON.stringify(x)).replace(/\s+/g, ' ').slice(0, 180);

async function api(pathname, key, form) {
  let r, txt;
  try {
    r = await fetch(BASE() + pathname, {
      method: form ? 'POST' : 'GET',
      headers: { 'xi-api-key': key, 'User-Agent': UA, Accept: 'application/json' },
      body: form || undefined,
      signal: AbortSignal.timeout(120000),
    });
    txt = await r.text();
  } catch (e) {
    const cause = String(e.cause?.code || e.name || '');
    // retryable = the request surely never reached ai33, so sending it again cannot charge twice
    throw new VoiceError('AI33_NETWORK', `could not reach ai33: ${cause || e.message}`,
      { retryable: /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT/.test(cause) });
  }
  let j = null;
  try { j = JSON.parse(txt); } catch {}
  const msg = j ? (j.error_message || j.message || j.error || j.detail || j.msg || '') : txt;
  if (r.status === 401 || r.status === 403) {
    // ai33 says "Unauthorized or not enough credits" for a wrong key AND for an empty account: the free balance call tells which
    if (pathname !== '/v1/credits' && /credit/i.test(short(msg))) {
      const credits = await api('/v1/credits', key).then(c => c.credits, () => null);
      if (credits != null) throw new VoiceError('AI33_NO_CREDITS', `ai33: the key works, but the account has only ${credits} credits left`);
    }
    throw new VoiceError('AI33_KEY_BAD', `ai33 refused the request (HTTP ${r.status}): check AI33_API_KEY. ${short(msg)}`);
  }
  if (/credit|balance|insufficient|quota/i.test(short(msg)) && (!r.ok || j?.success === false)) {
    throw new VoiceError('AI33_NO_CREDITS', `ai33: not enough credits (${short(msg)})`);
  }
  if (!r.ok || !j) {
    throw new VoiceError(r.status >= 500 || !j ? 'AI33_NETWORK' : 'AI33_ERROR', `ai33 HTTP ${r.status}: ${short(msg)}`,
      { retryable: r.status === 429 || r.status === 503, status: r.status, retryAfter: Number(r.headers.get('retry-after')) || 0 });
  }
  if (j.success === false) throw new VoiceError('AI33_ERROR', `ai33: ${short(msg || j)}`);
  return j;
}

async function submit(key, { text, voiceId, speed }) {
  const fd = new FormData();
  fd.append('text', text);
  fd.append('voice_id', voiceId);
  fd.append('speed', String(speed));
  fd.append('with_transcript', 'true');
  const res = await api('/v3/text-to-speech', key, fd);
  const id = res.task_id || res?.data?.task_id;
  if (!id) throw new VoiceError('AI33_ERROR', `ai33 did not start the voice: ${short(res)}`);
  return String(id);
}

async function waitTask(key, taskId, log) {
  const t0 = Date.now();
  let misses = 0, lastLog = 0;
  while (Date.now() - t0 < TASK_TIMEOUT_MS) {
    await sleep(pollMs());
    let s;
    try { s = await api(`/v3/task/${encodeURIComponent(taskId)}`, key); misses = 0; }
    catch (e) {
      // polling is a free GET, so a network hiccup or a 429 "too many requests" just waits and asks again
      if ((e.code === 'AI33_NETWORK' || e.status === 429) && ++misses <= 10) { await sleep(Math.min(60, e.retryAfter || 0) * 1000); continue; }
      throw e;
    }
    const d = s.data || s;
    const status = String(d.status || '').toLowerCase();
    if (status === 'done' || status === 'completed' || status === 'success') {
      const m = d.metadata || d;
      if (!m.audio_url) throw new VoiceError('AI33_ERROR', 'ai33 finished but sent no audio_url');
      return { audio: m.audio_url, srt: m.srt_url || '', json: m.json_url || '' };
    }
    if (['failed', 'error', 'cancelled', 'canceled'].includes(status)) {
      throw new VoiceError('AI33_TASK_FAILED', `ai33 task failed: ${short(d.error_message || d.error || d.message || d)}`);
    }
    if (Date.now() - lastLog > 60000) { lastLog = Date.now(); log(`ai33 is still making the voice (${Math.round((Date.now() - t0) / 1000)}s)`); }
  }
  throw new VoiceError('AI33_TIMEOUT', `ai33 task ${taskId} took longer than 15 minutes; run again to keep waiting for it`);
}

async function download(url, dest) {
  let last;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(300000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      writeAtomic(dest, Buffer.from(await r.arrayBuffer()));
      return;
    } catch (e) { last = e; if (attempt < 4) await sleep(5000 * attempt); }
  }
  throw new VoiceError('AI33_DOWNLOAD', `could not download ${path.basename(dest)} from ai33: ${last.message}`);
}

// The chunk list for this script (nothing is called or paid here).
function planChunks({ script, voiceId, speed, voiceDir }) {
  const dir = path.join(voiceDir, 'chunks');
  const texts = splitScript(script, CHUNK);
  return texts.map((text, i) => {
    const id = `ai33-${sha1(['ai33', voiceId, speed, text].join('|')).slice(0, 12)}`;
    const f = ext => path.join(dir, `${id}${ext}`);
    return { i, n: texts.length, text, id, dir, mp3: f('.mp3'), json: f('.json'), srt: f('.srt'), txt: f('.txt'), state: f('.task.json') };
  });
}

const isDone = c => !!readJson(c.state, {})?.done && fs.existsSync(c.mp3);

async function makeChunks({ chunks, key, voiceId, speed, log }) {
  if (!chunks.length) return chunks;
  fs.mkdirSync(chunks[0].dir, { recursive: true });
  writeJson(path.join(chunks[0].dir, 'plan-ai33.json'), {
    voiceId, speed, chunks: chunks.map(c => ({ id: c.id, words: countWords(c.text), chars: c.text.length })),
  });
  // several chunks at once (each is its own ai33 task, saved on its own, so nothing is paid twice)
  await eachLimit(chunks, Number(process.env.AI33_PARALLEL) || 4, async c => {
    const tag = `chunk ${c.i + 1}/${c.n}`;
    if (isDone(c)) { log(`ai33 ${tag}: already made`); return; }
    writeAtomic(c.txt, c.text);
    const st = readJson(c.state, {}) || {};
    let got = null;
    for (let attempt = 1; attempt <= 2 && !got; attempt++) {
      if (!st.taskId) {
        // Send again only when ai33 surely did not get it (no double charge); otherwise stop and let the user decide.
        for (let s = 1; !st.taskId; s++) {
          try { st.taskId = await submit(key, { text: c.text, voiceId, speed }); }
          catch (e) { if (!e.retryable || s === 3) throw e; await sleep(Math.max(8000 * s, Math.min(60, e.retryAfter || 0) * 1000)); }
        }
        st.started = new Date().toISOString();
        writeJson(c.state, st);
        log(`ai33 ${tag}: started (${countWords(c.text)} words, ${c.text.length} characters)`);
      } else log(`ai33 ${tag}: waiting for the task started earlier`);
      try { got = await waitTask(key, st.taskId, log); }
      catch (e) {
        if (e.code !== 'AI33_TASK_FAILED' || attempt === 2) throw e;
        log(`ai33 ${tag}: the task failed, trying once more`);
        delete st.taskId;
        writeJson(c.state, st);
      }
    }
    await Promise.all([download(got.audio, c.mp3), got.json && download(got.json, c.json), got.srt && download(got.srt, c.srt)]);
    st.done = true;
    st.hasWords = !!got.json;
    writeJson(c.state, st);
    log(`ai33 ${tag}: downloaded`);
  });
  return chunks;
}

// Word times of one chunk from ai33's json_url file: [{ words: [{ text, start, end, type: "word"|"spacing" }] }]
function readWords(c) {
  const j = readJson(c.json);
  if (!j) return null;
  const list = [];
  for (const seg of Array.isArray(j) ? j : [j]) {
    for (const w of seg?.words || []) if (!w.type || w.type === 'word') list.push({ w: w.text, start: w.start, end: w.end });
  }
  return list.length ? mergePieces(list) : null;
}

// Free, read-only: the account's credits. Returns { credits } (null if the answer has no number we recognise).
async function check(key) {
  const j = await api('/v1/credits', key);
  let credits = null;
  (function find(o) {
    if (!o || typeof o !== 'object' || credits !== null) return;
    for (const [k, v] of Object.entries(o)) {
      if (credits !== null) return;
      if (typeof v === 'number' && /credit|balance|remain/i.test(k)) credits = v;
      else if (typeof v === 'object') find(v);
    }
  })(j);
  return { credits };
}

module.exports = { NAME, KEY_NAME, DEFAULT_VOICE, voiceIdOf, creditsPerChar, planChunks, isDone, makeChunks, readWords, check };
