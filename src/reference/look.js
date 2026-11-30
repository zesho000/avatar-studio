'use strict';
// The paid "look" step: ONE vision call with the user's own key (frames + titles → style JSON), plus the free
// defaults used when there is no key. A key is never printed, logged or put in a URL.
const fs = require('fs');
const path = require('path');

// USD per 1M tokens [input (text and images), output (answer and thinking)]. Checked 2026-11-15:
// OpenRouter https://openrouter.ai/api/v1/models, Google https://ai.google.dev/gemini-api/docs/pricing (paid tier).
const PROVIDERS = {
  openrouter: {
    keyName: 'OPENROUTER_API_KEY', label: 'OpenRouter',
    models: [
      { id: 'google/gemini-3.1-flash-lite', price: [0.25, 1.50] },
      { id: 'google/gemini-3.5-flash-lite', price: [0.30, 2.50] },
    ],
  },
  gemini: {
    keyName: 'GEMINI_API_KEY', label: 'Google Gemini',
    // Gemini 2.5 answers 404 for new keys since Nov 2026
    models: [
      { id: 'gemini-3.5-flash-lite', price: [0.30, 2.50] },
      { id: 'gemini-3.1-flash-lite', price: [0.25, 1.50] },
    ],
  },
};
const MAX_OUT = 1500;            // answer + thinking tokens, a hard cap (the answer itself is about 250)
const TOKENS_PER_IMAGE = 1120;   // worst case: Gemini 3 "high" media resolution (low is 280)

const ENV_FILE = path.resolve(__dirname, '..', '..', '.env');

// process.env plus heygen-tool/.env (process.env wins). Values are never printed.
function loadEnv(file = ENV_FILE) {
  const out = { ...process.env };
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || out[m[1]]) continue;
      out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* no .env file: fine */ }
  return out;
}

// OPENROUTER_API_KEY first, else GEMINI_API_KEY; null when neither is set. opts.model picks another model id.
function pickProvider(env, model) {
  for (const id of ['openrouter', 'gemini']) {
    const P = PROVIDERS[id];
    const key = String(env[P.keyName] || '').trim();
    if (!key) continue;
    let models = P.models;
    if (model) models = [{ id: model, price: (P.models.find(m => m.id === model) || P.models[0]).price }, ...P.models.filter(m => m.id !== model)];
    return { id, label: P.label, keyName: P.keyName, key, models };
  }
  return null;
}

// ---------- the question ----------
const SYSTEM = 'You study the visual style of a YouTube channel from a few still frames and its video titles, so a ' +
  'video tool can copy that style with AI pictures, stock clips and an AI presenter. Answer with JSON only.';

function question(free) {
  const titles = (free.videos || []).slice(0, 15).map(v => `- ${v.title}`).join('\n');
  const light = free.light || {};
  return `Channel: ${free.title || free.channel}
Recent video titles:
${titles || '- (none)'}

Measured for free: shape ${free.shape}; average shot ${free.shotSeconds} s; brightness ${light.brightness ?? '?'} and colour ${light.colour ?? '?'} (0..1).
The ${free.frames.length} images are frames spread evenly over parts of ${free.samples.length} recent video(s).

Return exactly this JSON:
{
  "look": "one line on the visual style, e.g. 'cinematic photo-real, warm golden light, slow drone shots'",
  "pictureStyle": "style words to add to AI picture prompts (medium, lighting, colour, lens, mood)",
  "stockStyle": ["3 to 6 short words or phrases for stock clip searches, e.g. 'drone', 'close up', 'warm light'"],
  "captions": { "on": true or false (are burned-in captions/subtitles shown?), "position": "top" | "middle" | "bottom", "style": "word" (1-3 words at a time, often highlighted) | "line" (a whole sentence), "uppercase": true or false },
  "presenter": true or false (is a talking presenter or host visible on screen?),
  "layout": "full" (presenter fills the frame, or no presenter) | "corner" (presenter in a small box in a corner) | "side" (presenter on one half, visuals on the other) | "circle" (presenter in a round bubble),
  "mix": { "avatar": share of screen time with the presenter, "images": share with still pictures, illustrations or animated stills, "stock": share with real filmed footage }
}
mix numbers are whole percentages that add up to 100. Use plain English, no channel or brand names in look, pictureStyle or stockStyle.`;
}

// Worst-case cost of the one call, before it is made.
function estimate(free, provider) {
  const p = provider || pickProvider({ OPENROUTER_API_KEY: 'x' });
  const m = p.models[0];
  const inTokens = Math.ceil((SYSTEM.length + question(free).length) / 3.5) + (free.frames || []).length * TOKENS_PER_IMAGE;
  const usd = (inTokens * m.price[0] + MAX_OUT * m.price[1]) / 1e6;
  const amount = Math.ceil(usd * 1e5) / 1e5;
  return {
    amount,
    currency: 'USD',
    model: m.id,
    provider: p.id,
    note: `at most $${amount.toFixed(5)} (${(amount * 100).toFixed(2)} cent): one call to ${m.id} on ${p.label} with your own ` +
      `${p.keyName}, ${(free.frames || []).length} small frames + ${(free.videos || []).length} titles in ` +
      `(up to ${inTokens} tokens), at most ${MAX_OUT} tokens out`,
  };
}

// ---------- the answer → profile fields ----------
const LAYOUTS = ['full', 'corner', 'side', 'circle'];

function paceWords(shot) {
  if (!(shot > 0)) return null;
  if (shot < 2.5) return 'fast cuts, punchy energetic edit';
  if (shot < 6) return 'steady documentary pace';
  return 'slow, calm, lingering shots';
}

function lightWords(light = {}) {
  const w = [];
  if (light.brightness != null) w.push(light.brightness < 0.3 ? 'dark moody light' : light.brightness > 0.55 ? 'bright airy light' : 'natural light');
  if (light.colour != null) w.push(light.colour < 0.15 ? 'muted colours' : light.colour > 0.4 ? 'vivid saturated colours' : 'natural colours');
  return w;
}

// Profile fields from the free measures only (no key, or the user said no to the paid step).
function defaults(free) {
  const pace = paceWords(free.shotSeconds);
  const lw = lightWords(free.light);
  const fast = free.shotSeconds > 0 && free.shotSeconds < 2.5;
  const slow = free.shotSeconds >= 6;
  return {
    look: ['cinematic photo-real', ...lw, pace].filter(Boolean).join(', '),
    pictureStyle: ['cinematic photo-real', ...lw, 'sharp detail'].join(', '),
    stockStyle: fast ? ['dynamic', 'close up', 'handheld', 'fast motion']
      : slow ? ['wide shot', 'slow motion', 'calm', 'drone']
        : ['cinematic', 'b roll', 'natural light', 'wide shot'],
    captions: { on: true, position: 'bottom', style: free.shape === '9:16' || fast ? 'word' : 'line', uppercase: false },
    presenter: null,
    layout: 'full',
    mix: { avatar: 30, images: 40, stock: 30 },
  };
}

const text = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const bool = (v, d) => (typeof v === 'boolean' ? v : /^(true|yes|on|1)$/i.test(String(v)) ? true : /^(false|no|off|0)$/i.test(String(v)) ? false : d);

// Whole percentages that add up to exactly 100 (largest remainder).
function mix100(m, d) {
  const keys = ['avatar', 'images', 'stock'];
  const raw = keys.map(k => Math.max(0, Number(m && m[k]) || 0));
  const sum = raw.reduce((a, b) => a + b, 0);
  if (!(sum > 0)) return { ...d };
  const exact = raw.map(v => (v * 100) / sum);
  const out = exact.map(Math.floor);
  let left = 100 - out.reduce((a, b) => a + b, 0);
  const order = exact.map((v, i) => [v - Math.floor(v), i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0; k++, left--) out[order[k % 3][1]]++;
  return Object.fromEntries(keys.map((k, i) => [k, out[i]]));
}

// Clean a model answer; anything missing or odd falls back to the free defaults.
function normalize(ans, free) {
  const d = defaults(free);
  const a = ans && typeof ans === 'object' ? ans : {};
  let stock = Array.isArray(a.stockStyle) ? a.stockStyle : String(a.stockStyle || '').split(',');
  stock = [...new Set(stock.map(s => text(s, 40).toLowerCase().split(' ').slice(0, 3).join(' ')).filter(Boolean))].slice(0, 6);
  if (stock.length < 3) stock = [...new Set([...stock, ...d.stockStyle])].slice(0, Math.max(3, stock.length));
  const c = a.captions && typeof a.captions === 'object' ? a.captions : {};
  const pos = String(c.position || '').toLowerCase();
  const sty = String(c.style || '').toLowerCase();
  const layout = String(a.layout || '').toLowerCase();
  return {
    look: text(a.look, 200) || d.look,
    pictureStyle: text(a.pictureStyle, 240) || d.pictureStyle,
    stockStyle: stock,
    captions: {
      on: bool(c.on, d.captions.on),
      position: ['top', 'middle', 'bottom'].includes(pos) ? pos : pos === 'center' ? 'middle' : d.captions.position,
      style: ['word', 'line'].includes(sty) ? sty : /word|karaoke/.test(sty) ? 'word' : d.captions.style,
      uppercase: bool(c.uppercase, d.captions.uppercase),
    },
    presenter: bool(a.presenter, null),
    layout: LAYOUTS.includes(layout) ? layout : d.layout,
    mix: mix100(a.mix, d.mix),
  };
}

function parseJson(raw) {
  let s = String(raw || '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) s = s.slice(a, b + 1);
  try { return JSON.parse(s); } catch { return JSON.parse(s.replace(/,\s*([}\]])/g, '$1')); }
}

// ---------- the call ----------
// Returns { answer, model, provider, usage: { inTokens, outTokens, costUsd } }. Throws a plain Error.
async function askLook(free, frameFiles, { env, model, fetchImpl, signal, timeoutMs = 90000 } = {}) {
  const p = pickProvider(env, model);
  if (!p) throw new Error('no OPENROUTER_API_KEY or GEMINI_API_KEY');
  const doFetch = fetchImpl || globalThis.fetch;
  const redact = s => String(s || '').split(p.key).join('***').replace(/\s+/g, ' ').slice(0, 240);
  const images = frameFiles.map(f => fs.readFileSync(f).toString('base64'));
  const q = question(free);
  const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);

  async function post(url, body, headers) {
    let r;
    try {
      r = await doFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: sig });
    } catch (e) {
      if (signal && signal.aborted) { const s = new Error('stopped'); s.stopped = true; throw s; }
      throw new Error(`network problem (${redact(e.message)})`);
    }
    const t = await r.text();
    let data = null;
    try { data = JSON.parse(t); } catch { /* not JSON */ }
    return { status: r.status, ok: r.ok, text: t, data };
  }

  const fail = (status, t, m) => {
    const e = new Error(status === 401 || status === 403 ? `${p.keyName} was refused (HTTP ${status}). Check the key.`
      : status === 402 ? `no credits left on ${p.label} (HTTP 402)` : `${m}: HTTP ${status} ${redact(t)}`);
    e.nextModel = status === 404 || (status === 400 && /model|not found|not available|no longer/i.test(t));
    return e;
  };

  async function openrouter(m, plain) {
    const content = [{ type: 'text', text: q }, ...images.map(b => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b}` } }))];
    const body = { model: m, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content }], max_tokens: MAX_OUT, temperature: 0.2, usage: { include: true } };
    if (!plain) body.response_format = { type: 'json_object' };
    const res = await post('https://openrouter.ai/api/v1/chat/completions', body, { Authorization: `Bearer ${p.key}`, 'X-Title': 'heygen-tool' });
    if (!res.ok || (res.data && res.data.error)) {
      const st = res.ok ? Number(res.data.error.code) || 500 : res.status;
      const t = res.ok ? JSON.stringify(res.data.error) : res.text;
      if (!plain && st === 400 && /response_format|json/i.test(t)) return openrouter(m, true);
      throw fail(st, t, m);
    }
    const u = (res.data && res.data.usage) || {};
    const out = ((((res.data || {}).choices || [])[0] || {}).message || {}).content || '';
    return { raw: out, usage: { inTokens: u.prompt_tokens || 0, outTokens: u.completion_tokens || 0, costUsd: typeof u.cost === 'number' ? u.cost : null } };
  }

  async function gemini(m, plain) {
    const gen = { maxOutputTokens: MAX_OUT, responseMimeType: 'application/json' };   // Gemini 3: Google's default temperature
    if (!plain) { gen.thinkingConfig = { thinkingLevel: 'low' }; gen.mediaResolution = 'MEDIA_RESOLUTION_LOW'; }
    const parts = [{ text: q }, ...images.map(b => ({ inlineData: { mimeType: 'image/jpeg', data: b } }))];
    const res = await post(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`,
      { systemInstruction: { parts: [{ text: SYSTEM }] }, contents: [{ role: 'user', parts }], generationConfig: gen },
      { 'x-goog-api-key': p.key });
    if (!res.ok) {
      if (!plain && res.status === 400 && /thinking|media_?resolution/i.test(res.text)) return gemini(m, true);
      throw fail(res.status, res.text, m);
    }
    const d = res.data || {};
    const u = d.usageMetadata || {};
    const cand = (d.candidates || [])[0] || {};
    const out = ((cand.content && cand.content.parts) || []).map(x => x.text || '').join('');
    const inT = u.promptTokenCount || 0, outT = (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0);
    const pr = (p.models.find(x => x.id === m) || p.models[0]).price;
    return { raw: out, usage: { inTokens: inT, outTokens: outT, costUsd: Math.round(((inT * pr[0] + outT * pr[1]) / 1e6) * 1e6) / 1e6 } };
  }

  let last;
  for (const m of p.models) {
    try {
      const r = p.id === 'openrouter' ? await openrouter(m.id) : await gemini(m.id);
      if (!r.raw) throw new Error(`${m.id}: empty answer`);
      let answer;
      try { answer = parseJson(r.raw); } catch { throw new Error(`${m.id}: the answer was not JSON`); }
      return { answer, model: m.id, provider: p.id, usage: r.usage };
    } catch (e) {
      if (e.stopped) throw e;
      last = e;
      if (!e.nextModel) break;           // only a missing model (not charged) moves on to the next one
    }
  }
  throw last;
}

module.exports = {
  PROVIDERS, MAX_OUT, TOKENS_PER_IMAGE, SYSTEM, loadEnv, pickProvider, question, estimate,
  defaults, normalize, mix100, parseJson, paceWords, lightWords, askLook,
};
