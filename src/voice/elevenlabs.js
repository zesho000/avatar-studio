'use strict';
// ElevenLabs text-to-speech with timestamps. PAID: uses the user's ElevenLabs credits, key ELEVENLABS_API_KEY.
//
// POST /v1/text-to-speech/{voice_id}/with-timestamps returns the audio (base64) and the start and end time of every
// character of the text we sent. Characters are grouped into words (split at spaces), so the words are exactly the
// script's words. Long scripts go in chunks of up to 2,400 characters; previous_text/next_text keep the voice
// flowing across chunk joins.
//
// Chunks are saved as voice/chunks/el-<hash>.mp3 + .json (hash of voice + model + speed + text); a chunk that is
// already made is never paid for again.
const fs = require('fs');
const path = require('path');
const { eachLimit, VoiceError, sleep, sha1, readJson, writeJson, writeAtomic } = require('./util.js');
const { splitScript, countWords } = require('./text.js');
const { mergePieces } = require('./words.js');

const NAME = 'ElevenLabs';
const KEY_NAME = 'ELEVENLABS_API_KEY';
const BASE = () => (process.env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io').replace(/\/+$/, '');
const DEFAULT_VOICE = 'EXAVITQu4vr4xnSDxMaL';             // "Sarah", a premade voice every account has
// eleven_v4: the current flagship (docs/overview/models, Nov 2026); same price as multilingual v2, 90+ languages
// (Urdu too), request stitching supported. Set voice.model or ELEVENLABS_MODEL for another one.
const DEFAULT_MODEL = 'eleven_v4';
const CHUNK = { minWords: 150, maxWords: 420, maxChars: 2400 };

// ElevenLabs bills characters: 1 credit each on v4 / v3 / multilingual v2, 0.5 on flash and turbo models.
const creditsPerChar = model => (/flash|turbo/.test(String(model || modelOf())) ? 0.5 : 1);
const modelOf = m => String(m || process.env.ELEVENLABS_MODEL || DEFAULT_MODEL);
const voiceIdOf = id => String(id || '').trim().replace(/^elevenlabs_/, '') || DEFAULT_VOICE;

const short = x => String(typeof x === 'string' ? x : JSON.stringify(x)).replace(/\s+/g, ' ').slice(0, 180);

function explain(status, txt) {
  let j = null;
  try { j = JSON.parse(txt); } catch {}
  const d = j?.detail || j || {};
  const kind = String(d.status || d.code || '');
  const msg = short(d.message || d.msg || txt);
  if (kind === 'quota_exceeded' || /quota|credits/i.test(msg)) return new VoiceError('ELEVENLABS_NO_CREDITS', `ElevenLabs: not enough credits (${msg})`);
  if (status === 401 || kind === 'invalid_api_key') return new VoiceError('ELEVENLABS_KEY_BAD', `ElevenLabs refused the key (${msg}): check ELEVENLABS_API_KEY and that it may use Text to Speech`);
  if (kind === 'voice_not_found' || status === 404) return new VoiceError('ELEVENLABS_VOICE', `ElevenLabs could not find this voice id (${msg})`);
  return new VoiceError(status === 429 || status >= 500 ? 'ELEVENLABS_BUSY' : 'ELEVENLABS_ERROR', `ElevenLabs HTTP ${status}: ${msg}`);
}

async function get(pathname, key) {
  const r = await fetch(BASE() + pathname, { headers: { 'xi-api-key': key, Accept: 'application/json' }, signal: AbortSignal.timeout(60000) });
  const txt = await r.text();
  if (!r.ok) throw explain(r.status, txt);
  return JSON.parse(txt);
}

// Speed (0.7-1.2) is a voice setting; the voice's own saved settings are kept and only speed is changed.
async function settingsFor(key, voiceId, speed) {
  if (!speed || Math.abs(speed - 1) < 0.001) return null;
  const s = Math.min(1.2, Math.max(0.7, speed));
  try { return { ...(await get(`/v1/voices/${encodeURIComponent(voiceId)}/settings`, key)), speed: s }; }
  catch { return { stability: 0.5, similarity_boost: 0.75, speed: s }; }
}

async function ttsChunk(key, { voiceId, model, text, previousText, nextText, settings }) {
  const url = `${BASE()}/v1/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps?output_format=mp3_44100_128`;
  const body = { text, model_id: model };
  if (settings) body.voice_settings = settings;
  if (!/^eleven_v3/.test(model)) {
    if (previousText) body.previous_text = previousText;
    if (nextText) body.next_text = nextText;
  }
  // Sent again only when ElevenLabs surely did not make it (no connection, or "busy" / "too many requests"),
  // so a chunk is never charged twice.
  for (let attempt = 1; ; attempt++) {
    let r, txt;
    try {
      r = await fetch(url, {
        method: 'POST',
        headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(300000),
      });
      txt = await r.text();
    } catch (e) {
      const cause = String(e.cause?.code || e.name || '');
      if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT/.test(cause) && attempt < 4) { await sleep(5000 * attempt); continue; }
      throw new VoiceError('ELEVENLABS_NETWORK', `could not reach ElevenLabs (${cause || e.message}); run again to retry this chunk`);
    }
    if (r.ok) {
      let j;
      try { j = JSON.parse(txt); } catch { throw new VoiceError('ELEVENLABS_ERROR', 'ElevenLabs sent an answer that is not JSON'); }
      if (!j.audio_base64) throw new VoiceError('ELEVENLABS_ERROR', 'ElevenLabs sent no audio');
      return { audio: Buffer.from(j.audio_base64, 'base64'), alignment: j.alignment || j.normalized_alignment || null, requestId: r.headers.get('request-id') || '' };
    }
    const err = explain(r.status, txt);
    if ((r.status === 429 || r.status === 503) && attempt < 4) { await sleep(5000 * attempt); continue; }
    throw err;
  }
}

// Characters with times -> words with times.
function alignmentToWords(al) {
  const ch = al?.characters || [], st = al?.character_start_times_seconds || [], en = al?.character_end_times_seconds || [];
  const words = [];
  let cur = null;
  for (let i = 0; i < ch.length; i++) {
    const c = String(ch[i] ?? '');
    if (!c.trim()) { if (cur) { words.push(cur); cur = null; } continue; }
    if (!cur) cur = { w: '', start: Number(st[i]) || 0, end: Number(en[i]) || 0 };
    cur.w += c;
    cur.end = Math.max(cur.end, Number(en[i]) || 0);
  }
  if (cur) words.push(cur);
  return mergePieces(words);
}

function planChunks({ script, voiceId, speed, model, voiceDir }) {
  const dir = path.join(voiceDir, 'chunks');
  const m = modelOf(model);
  const texts = splitScript(script, CHUNK);
  return texts.map((text, i) => {
    const id = `el-${sha1(['elevenlabs', voiceId, m, speed, text].join('|')).slice(0, 12)}`;
    return {
      i, n: texts.length, text, id, dir, model: m,
      prev: i > 0 ? texts[i - 1].slice(-300) : '', next: i < texts.length - 1 ? texts[i + 1].slice(0, 300) : '',
      mp3: path.join(dir, `${id}.mp3`), json: path.join(dir, `${id}.json`), txt: path.join(dir, `${id}.txt`),
    };
  });
}

const isDone = c => fs.existsSync(c.mp3) && fs.existsSync(c.json);

async function makeChunks({ chunks, key, voiceId, speed, log }) {
  if (!chunks.length) return chunks;
  fs.mkdirSync(chunks[0].dir, { recursive: true });
  writeJson(path.join(chunks[0].dir, 'plan-elevenlabs.json'), {
    voiceId, model: chunks[0].model, speed, chunks: chunks.map(c => ({ id: c.id, words: countWords(c.text), chars: c.text.length })),
  });
  const settings = chunks.every(isDone) ? null : await settingsFor(key, voiceId, speed);
  // 2 at once: every ElevenLabs plan allows at least 2 requests at the same time (ELEVENLABS_PARALLEL to change)
  await eachLimit(chunks, Number(process.env.ELEVENLABS_PARALLEL) || 2, async c => {
    const tag = `chunk ${c.i + 1}/${c.n}`;
    if (isDone(c)) { log(`ElevenLabs ${tag}: already made`); return; }
    writeAtomic(c.txt, c.text);
    log(`ElevenLabs ${tag}: making the voice (${c.text.length} characters)`);
    const got = await ttsChunk(key, { voiceId, model: c.model, text: c.text, previousText: c.prev, nextText: c.next, settings });
    writeAtomic(c.mp3, got.audio);
    writeJson(c.json, { alignment: got.alignment, requestId: got.requestId, model: c.model });
    log(`ElevenLabs ${tag}: done`);
  });
  return chunks;
}

function readWords(c) {
  const j = readJson(c.json);
  const words = j?.alignment ? alignmentToWords(j.alignment) : [];
  return words.length ? words : null;
}

// Free, read-only: plan and characters left this month.
async function check(key) {
  const s = await get('/v1/user/subscription', key);
  const limit = Number(s.character_limit), used = Number(s.character_count);
  return { tier: s.tier || '', credits: isFinite(limit) && isFinite(used) ? limit - used : null, used, limit };
}

module.exports = { NAME, KEY_NAME, DEFAULT_VOICE, DEFAULT_MODEL, voiceIdOf, modelOf, creditsPerChar, planChunks, isDone, makeChunks, readWords, alignmentToWords, check };
