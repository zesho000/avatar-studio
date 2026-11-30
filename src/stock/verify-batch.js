'use strict';
// The AI check of stock clips, in batches (owner, 29 Nov 2026: every clip must be right, at the lowest cost, on weak
// student PCs, so no local model). Each item is ONE picture (3 frames of a clip side by side); 1-8 items per call.
// Providers, free first; a provider that is out (limit, quota, key refused, no credit, repeated failure) is off for the
// rest of the job with one log line, and the same batch goes to the next one:
//   1. gemini-api   GEMINI_API_KEY (Google's free tier: counted as $0)
//   2. gemini-web   the user's own logged-in Gemini web accounts (src/reference/gemini-web.js, headless, free)
//   3. openlux      OPENLUX_API_KEY     (paid, only with verifyPaid)
//   4. openrouter   OPENROUTER_API_KEY  (paid, only with verifyPaid)
// Only an explicit GOOD passes: a missing item or an unclear verdict is BAD ("no clear answer"), never a guess in favour.
//
//   const judge = makeJudge({ env, story: { topic, setting }, verifyPaid, geminiModels, log, deps });
//   await judge.check([{ id, image, query, text }]) → { results: { [id]: { ok, reason } }, provider, costUsd }
//                                                    | { unavailable: 'why' }
//   judge.state → { off: { provider: reason }, used: { provider: calls }, costUsd }
const fs = require('fs');
const { namedModels } = require('./verify.js');
const { parseJson } = require('../reference/look.js');

const PRICE = { in: 0.25, out: 1.50 };          // USD per 1M tokens, Gemini 3.1 Flash-Lite (OpenLux, OpenRouter list price)
const EST = { perImage: 1300, out: 300 };       // tokens, when a provider reports no usage
const sleep = ms => new Promise(r => setTimeout(r, ms));
const one = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const err = (message, extra = {}) => Object.assign(new Error(message), extra);

// The check judges the narrator's line, not the plan's scene: is the line's main subject (a concrete thing, named first in
// the answer) clearly shown? B-roll only has to show it: the same subject doing something else, somewhere else or from
// another angle is GOOD; another kind of thing is BAD. The plan's search words (query) are only a hint, never the judge.
// Changed 29 Nov 2026 (twice): "the lawn mower parked 8 inches from the whole stack" got BAD for a red mower mowing grass
// ("not parked near water"), and "keep stored water away from gasoline" for a fuel can pouring into a water bottle.
function promptFor(items, { topic = '', setting = '' } = {}) {
  return [
    'You check B-roll stock clips for a narrated video. Each image shows 3 frames of one clip side by side.',
    'A wrong clip is worse than no clip. A clean still picture will be used instead of any clip you reject.',
    topic ? `Story: "${one(topic, 220)}"` : '',
    setting ? `Setting: "${one(setting, 220)}"` : '',
    '',
    'FIRST, answer BAD for ANY text or mark laid over the picture, even when the subject fits (copyright strike risk, and',
    'the video adds its own captions): look at every corner and the edges of each frame:',
    '- a watermark, a logo or a channel bug, in a corner or in the middle, even small or faint',
    '- a news lower-third, ticker, banner, chyron or TV station mark',
    '- burned-in subtitles, captions, titles, a "subscribe" graphic or any other text overlay',
    '- a stock-site preview stamp (a site name, a big letter like "V" or "M", the word "preview")',
    '- a screen recording, an app or computer interface, split screen, picture-in-picture or a photo slideshow',
    'Only text printed on a real object in the scene (a shop sign, a label on a bottle) is not an overlay.',
    '',
    'Then name the main subject of the narrator\'s line: the concrete thing it is about (an object,',
    'animal, person or place), in the narrator\'s own words. If the line is abstract, take it from the hint and the story.',
    'GOOD when that subject is clearly visible. B-roll only has to show the subject: it may do something else, be in',
    'another place or be seen from any angle (a mower that is mowing fits "the mower parked by the wall"; a fuel can',
    'pouring into a water bottle fits "keep water away from fuel"). The hint\'s extra words (place, action, nearby',
    'objects) never decide.',
    '',
    'Answer BAD also if ANY of these is true:',
    '- the subject is not visible, or the clip shows another kind of thing (a tractor for a lawn mower, a lake for a',
    '  water jug); only a loose link is not enough',
    '- it does not fit the story\'s setting, era or culture (for example a modern city, neon lights, a factory, a',
    '  stadium or another country in a rural, old-fashioned or plain story)',
    '- a person talking to the camera (talking head, vlogger, presenter, interview), a news broadcast or a TV studio',
    '- politics or news footage (a rally, a press conference, a government building) unless the line is about exactly that',
    '- a cartoon, an animation, a 3D render or abstract graphics',
    'In the reason, name the overlay you saw ("watermark", "logo", "caption", "news banner", "screen recording").',
    '',
    ...items.map((it, k) => {
      const said = one(it.text, 200), q = one(it.query, 200);
      return !said || said.toLowerCase() === q.toLowerCase() ? `Image ${k + 1}: the narrator says "${q}"`
        : `Image ${k + 1}: the narrator says "${said}"; hint: "${one(q, 120)}"`;
    }),
    '',
    'Answer with ONLY this JSON, one entry per image, in order:',
    '{"results":[{"n":1,"subject":"the main subject","verdict":"GOOD or BAD","reason":"a few words"}]}',
  ].filter((l, k, a) => l !== '' || a[k - 1] !== '').join('\n');
}

// { results: [{ n, verdict, reason }] } → { [id]: { ok, reason } }. No list at all → throws (a provider error, not all-BAD).
function readResults(answer, items) {
  const list = answer && Array.isArray(answer.results) ? answer.results : null;
  if (!list) throw err('the answer has no "results" list', { retry: true });
  const byN = new Map(list.filter(r => r && typeof r === 'object').map(r => [Number(r.n), r]));
  return Object.fromEntries(items.map((it, k) => {
    const r = byN.get(k + 1);
    const v = String((r && r.verdict) || '').trim();
    if (/^GOOD\b/i.test(v)) return [it.id, { ok: true, reason: one(r.reason, 100) }];
    return [it.id, { ok: false, reason: /^BAD\b/i.test(v) ? one(r.reason, 100) || 'BAD' : 'no clear answer' }];
  }));
}

// An HTTP answer that is not 2xx → an error that says what to do: off (for this job), nextModel, or retry.
function httpError(status, text, label) {
  const t = one(text, 200);
  if (status === 401 || status === 403 || /api[_ ]?key[_ ]?(not valid|invalid)|invalid api key|incorrect api key/i.test(t)) {
    return err(`${label}: the key was refused (HTTP ${status})`, { off: true });
  }
  if (status === 402 || (status !== 429 && /insufficient|quota (is )?exhausted|no credit|credit balance|balance (is )?too low|payment required/i.test(t))) {
    return err(`${label}: no credit left (HTTP ${status})`, { off: true });
  }
  if (status === 429) {
    if (/per ?minute|PerMinute/i.test(t) && !/per ?day|daily|PerDay/i.test(t)) {
      const m = t.match(/retry(?:Delay)?"?\s*[:=]\s*"?(\d+(?:\.\d+)?)s/i);
      return err(`${label}: busy (HTTP 429)`, { retry: true, waitMs: Math.min(30000, m ? Math.ceil(m[1] * 1000) : 15000) });
    }
    return err(`${label}: today's limit is used up (HTTP 429)`, { off: true });
  }
  if (status === 408 || status >= 500) return err(`${label}: HTTP ${status}`, { retry: true });
  if (status === 400 || status === 404) return err(`${label}: HTTP ${status} ${t}`, { nextModel: true });
  return err(`${label}: HTTP ${status} ${t}`, { retry: true });
}

// prompt/read/label: another task on the same pictures and the same free-first chain (library-index.js: "what is in
// this clip?"). read(answer, items) → { [id]: {...} } and throws { retry: true } when the answer has no list.
function makeJudge({ env = process.env, story = {}, verifyPaid = false, geminiModels, log = () => {}, deps = {},
  prompt = promptFor, read = readResults, label = 'clip check' } = {}) {
  const doFetch = deps.fetchImpl || globalThis.fetch;
  const keys = ['GEMINI_API_KEY', 'OPENLUX_API_KEY', 'OPENROUTER_API_KEY'].map(k => String(env[k] || '').trim()).filter(Boolean);
  const redact = s => keys.reduce((t, k) => t.split(k).join('***'), String(s || ''));
  const state = { off: {}, used: {}, costUsd: 0 };

  async function post(url, body, headers, label) {
    let r, text;
    try {
      r = await doFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body), signal: require('./stop.js').fetchSignal(120000) });
      text = await r.text();
    } catch (e) {
      throw err(`${label}: ${e.name === 'TimeoutError' ? 'no answer in 120 s' : redact(e.message)}`, { retry: true });
    }
    if (!r.ok) throw httpError(r.status, redact(text), label);
    try { return JSON.parse(text); } catch { throw err(`${label}: the answer was not JSON`, { retry: true }); }
  }

  // Google's own API shape, also passed through by OpenLux (which needs role:'user' and a Bearer header too).
  async function geminiNative({ base, key, models, bearer, label }, text, images) {
    const body = {
      contents: [{ role: 'user', parts: [{ text }, ...images.map(data => ({ inline_data: { mime_type: 'image/jpeg', data } }))] }],
      generationConfig: { temperature: 0, maxOutputTokens: 1024, responseMimeType: 'application/json' },
    };
    const headers = { 'x-goog-api-key': key, ...(bearer ? { Authorization: `Bearer ${key}` } : {}) };
    const queue = [...models], tried = new Set();
    let last = null;
    while (queue.length) {
      const model = queue.shift();
      if (tried.has(model)) continue;
      tried.add(model);
      try {
        const d = await post(`${base}/${encodeURIComponent(model)}:generateContent`, body, headers, label);
        const parts = (d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || [];
        const raw = parts.map(p => p.text).filter(Boolean).join(' ');
        const u = d.usageMetadata;
        return { raw, usage: u ? { in: u.promptTokenCount || 0, out: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) } : null };
      } catch (e) {
        if (!e.nextModel) throw e;
        last = e;
        for (const m of namedModels(e.message).reverse()) if (!tried.has(m)) queue.unshift(m);   // a 404 that names a newer model
      }
    }
    throw err((last && last.message) || `${label}: no model answered`, { off: true });
  }

  const PROVIDERS = [
    {
      name: 'gemini-api', paid: false, ready: () => !!env.GEMINI_API_KEY,
      ask: (text, items, images) => geminiNative({ base: env.GEMINI_API_URL || 'https://generativelanguage.googleapis.com/v1beta/models',
        key: String(env.GEMINI_API_KEY).trim(), models: geminiModels && geminiModels.length ? geminiModels : ['gemini-3.5-flash-lite', 'gemini-3.8-flash'],
        label: 'Gemini API' }, text, images()),
    },
    {
      name: 'gemini-web', paid: false, ready: () => true,
      async ask(text, items) {
        let gw = deps.geminiWeb;
        if (!gw) { try { gw = require('../reference/gemini-web.js'); } catch { throw err('Gemini web: that part is not in this copy of the tool', { off: true }); } }
        try {
          const r = await gw.askJsonWithGemini(text, { files: items.map(i => i.image), log, timeoutMs: 240000 });
          return { answer: r.answer };
        } catch (e) {
          if (e.code === 'stopped') throw err('stopped', { stopped: true });
          throw err(`Gemini web: ${one(e.message, 160)}`, { off: true });
        }
      },
    },
    {
      name: 'openlux', paid: true, ready: () => verifyPaid && !!env.OPENLUX_API_KEY,
      ask: (text, items, images) => geminiNative({ base: env.OPENLUX_API_URL || 'https://api.openlux.ai/v1beta/models',
        key: String(env.OPENLUX_API_KEY).trim(), models: ['gemini-3.1-flash-lite', 'gemini-3.5-flash'], bearer: true, label: 'OpenLux' }, text, images()),
    },
    {
      name: 'openrouter', paid: true, ready: () => verifyPaid && !!env.OPENROUTER_API_KEY,
      async ask(text, items, images) {
        const d = await post(`${env.OPENROUTER_API_URL || 'https://openrouter.ai/api/v1'}/chat/completions`, {
          model: 'google/gemini-3.1-flash-lite', temperature: 0, response_format: { type: 'json_object' },
          messages: [{ role: 'user', content: [{ type: 'text', text },
            ...images().map(b => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b}` } }))] }],
        }, { Authorization: `Bearer ${String(env.OPENROUTER_API_KEY).trim()}` }, 'OpenRouter');
        const raw = (d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || '';
        const u = d.usage;
        return { raw, usage: u ? { in: u.prompt_tokens || 0, out: u.completion_tokens || 0 } : null };
      },
    },
  ];

  const setOff = (name, why) => {
    if (state.off[name]) return;
    state.off[name] = redact(why);
    log(`${label}: ${name} is off for this job (${state.off[name]})`);
  };
  const costOf = (usage, n) => (usage ? usage.in * PRICE.in + usage.out * PRICE.out
    : n * EST.perImage * PRICE.in + EST.out * PRICE.out) / 1e6;

  async function check(items) {
    let b64 = null;
    const images = () => b64 || (b64 = items.map(it => fs.readFileSync(it.image).toString('base64')));
    const text = prompt(items, story);
    for (const p of PROVIDERS) {
      if (state.off[p.name] || !p.ready()) continue;
      // two tries at most: a busy moment or an unreadable answer; on a paid provider a third POST would spend again
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const r = await p.ask(text, items, images);
          const cost = p.paid ? costOf(r.usage, items.length) : 0;
          state.costUsd += cost;                             // paid even when the answer turns out unreadable
          let answer = r.answer;
          if (!answer) { try { answer = parseJson(r.raw); } catch { throw err(`${p.name}: the answer was not JSON`, { retry: true }); } }
          const results = read(answer, items);
          state.used[p.name] = (state.used[p.name] || 0) + 1;
          return { results, provider: p.name, costUsd: cost };
        } catch (e) {
          if (e.stopped) throw e;
          if (e.off || attempt === 2) { setOff(p.name, e.off ? e.message : `${e.message}, twice`); break; }
          if (e.waitMs) await sleep(e.waitMs);
        }
      }
    }
    const off = Object.entries(state.off).map(([n, w]) => `${n}: ${w}`);
    return { unavailable: off.length ? off.join('; ') : `no ${label} is set up (a Gemini key or a ready Gemini web account)` };
  }

  return { check, state };
}

// Many slots ask at once and one call judges up to `batch` of their clips (30 Nov 2026: the check moved inside the
// search, so a BAD clip makes its slot look further at once, without one AI call per clip).
//   const q = queueJudge(judge, { batch: 8, waitMs: 700 });  await q.ask({ id, image, query, text })
//     → { ok, reason, provider } | { unavailable }   (unavailable stays for the rest of the job)
function queueJudge(judge, { batch = 8, waitMs = 700 } = {}) {
  const waiting = [];
  let timer = null, off = '';
  async function flush() {
    clearTimeout(timer);
    timer = null;
    const items = waiting.splice(0, batch);
    if (waiting.length) timer = setTimeout(flush, 0);
    if (!items.length) return;
    let r;
    if (off) r = { unavailable: off };
    else {
      try { r = await judge.check(items.map(w => w.item)); } catch (e) { r = { unavailable: one(e.message, 160) }; }
      if (r.unavailable) off = r.unavailable;
    }
    for (const w of items) {
      w.resolve(r.unavailable ? { unavailable: r.unavailable }
        : { ...((r.results && r.results[w.item.id]) || { ok: false, reason: 'no clear answer' }), provider: r.provider });
    }
  }
  return {
    ask: item => new Promise(resolve => {
      waiting.push({ item, resolve });
      if (waiting.length >= batch) flush(); else if (!timer) timer = setTimeout(flush, waitMs);
    }),
    get off() { return off; },
  };
}

module.exports = { queueJudge, makeJudge, promptFor, readResults };
