'use strict';
// Optional check with Google Gemini (the user's own GEMINI_API_KEY): is this clip usable B-roll?
// It rejects talking heads, news, burned-in text, split screens, slideshows and cartoons.
// Cost: a 3-8 second clip at 640px is about 1,000-2,500 input tokens, well under 0.1 US cent per clip
// with a Flash / Flash-Lite model (and inside Google's free tier limits). Off unless the caller turns it on.
//
// Models: on 12 Nov 2026 a new free key got HTTP 404 "no longer available to new users" for gemini-2.5-flash
// (found by the plan chat), and Google named newer models in that answer. So the newest Flash-Lite goes first,
// and when a model answers 404 the models it names are tried next.
const fs = require('fs');
const { sleep, redact } = require('./net.js');

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-2.5-flash'];

// Strict since 29 Nov 2026 (the owner: no wrong clip at all, the videos go out worldwide). A wrong clip is worse than
// none: the render then shows a nearby picture. Tag matching alone let a subway door through for "wooden door closing"
// and a Shanghai skyline into an Amish story, so the check now also asks for the subject and the story's setting.
const one = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
function prompt(text, { query = '', topic = '', setting = '' } = {}) {
  return `This short clip may be used as B-roll (background footage) in a narrated video. It must be right: a wrong clip is worse than no clip.
${topic ? `Story: "${one(topic, 220)}"\n` : ''}${setting ? `Setting: "${one(setting, 220)}"\n` : ''}The narrator says at this moment: "${one(text, 220)}"
${query ? `The clip should show: "${one(query, 120)}"\n` : ''}
Answer BAD if ANY of these is true:
- it does not clearly show what the clip should show (another object, place or action; only a loose link is not enough)
- it does not fit the story's setting, place, era or culture (for example a modern city, neon lights, a factory, a
  stadium or another country in a rural, old-fashioned or plain story)
- a person talking to the camera (talking head, vlogger, presenter, interview), a news broadcast or a TV studio
- burned-in text, captions, titles, "subscribe" graphics, big logos or watermarks
- split screen, picture-in-picture, a screen recording or a photo slideshow
- a cartoon, an animation, a 3D render or abstract graphics

Small corner logos are fine.
Reply with one word, GOOD or BAD, then a short reason.`;
}

// Model names Google suggests in an error answer ("... try gemini-3.8-flash or gemini-3.5-flash-lite").
const namedModels = text => [...new Set((String(text).match(/gemini-[0-9][\w.-]*[a-z0-9]/gi) || []).map(m => m.toLowerCase()))];

async function askModel(model, key, b64, text, endpoint, context) {
  // 2.5 Flash thinks by default: switched off for a one-word answer. Newer models keep their own default.
  const old = /2\.5-flash/.test(model);
  const generationConfig = { temperature: 0, maxOutputTokens: old ? 512 : 1024 };
  if (old) generationConfig.thinkingConfig = { thinkingBudget: 0 };
  const body = {
    contents: [{ role: 'user', parts: [{ inline_data: { mime_type: 'video/mp4', data: b64 } }, { text: prompt(text, context) }] }],
    generationConfig,
  };
  let last = '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    let res, txt;
    try {
      res = await fetch(`${endpoint}/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(90000),
      });
      txt = await res.text();
    } catch (e) {
      last = e.name === 'TimeoutError' ? 'timeout' : e.message;
      await sleep(attempt * 4000);
      continue;
    }
    if (res.ok) {
      const d = JSON.parse(txt || '{}');
      const parts = (d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || [];
      const answer = parts.map(p => p.text).filter(Boolean).join(' ').trim();
      if (!answer) throw new Error(`empty answer from ${model}`);
      return answer;
    }
    last = `HTTP ${res.status} ${redact(String(txt).slice(0, 120).replace(/\s+/g, ' '), [key])}`;
    if (res.status === 401 || res.status === 403) throw new Error(`GEMINI_API_KEY was refused (${last})`);
    if (res.status !== 429 && res.status < 500) {
      const e = new Error(last);
      e.suggest = namedModels(txt).filter(m => m !== model);       // e.g. 404 "no longer available to new users"
      throw e;
    }
    await sleep(attempt * 8000);
  }
  throw new Error(last || 'no answer');
}

// → { ok: true|false, reason, model }  or  { ok: true, unavailable: 'why' } when the check could not run.
async function checkClip(file, { text = '', query = '', topic = '', setting = '', models = DEFAULT_MODELS, env = process.env } = {}) {
  const key = env.GEMINI_API_KEY;
  if (!key) return { ok: true, unavailable: 'GEMINI_API_KEY is not set' };
  const b = fs.readFileSync(file);
  if (b.length > 18 * 1024 * 1024) return { ok: true, unavailable: 'preview too big for the check' };
  const b64 = b.toString('base64');
  const endpoint = env.GEMINI_API_URL || ENDPOINT;                       // only the offline test changes this
  const queue = [...(Array.isArray(models) && models.length ? models : DEFAULT_MODELS)];
  const tried = new Set();
  let lastErr = '';
  while (queue.length && tried.size < 6) {
    const model = queue.shift();
    if (tried.has(model)) continue;
    tried.add(model);
    try {
      const answer = await askModel(model, key, b64, text, endpoint, { query, topic, setting });
      const reason = answer.replace(/\s+/g, ' ').slice(0, 100);
      if (/^\W*GOOD\b/i.test(answer)) return { ok: true, reason, model };
      return { ok: false, reason, model };                    // BAD, or anything unclear: never a guess in favour
    } catch (e) {
      lastErr = e.message;
      if (/refused/.test(lastErr)) break;
      for (const m of (e.suggest || []).reverse()) if (!tried.has(m)) queue.unshift(m);   // Google's suggestion next
    }
  }
  return { ok: true, unavailable: lastErr.slice(0, 120) };
}

module.exports = { checkClip, prompt, DEFAULT_MODELS, namedModels };
