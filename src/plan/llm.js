'use strict';
// ============================================================
//  AI text calls with the USER'S OWN key. Four providers:
//    openrouter  OPENROUTER_API_KEY  DeepSeek V4.1 Flash (the default: cheap and good) and many more
//    openlux     OPENLUX_API_KEY     OpenLux gateway (DeepSeek, Claude, Gemini, GPT)
//    gemini      GEMINI_API_KEY      Google AI Studio (has a free tier)
//    openai      OPENAI_API_KEY      GPT-6 luna / terra / sol / astra
//  Each provider has a catalog of the models that suit this job (up to 10), each with
//  its real price and tags for the screen: Cheapest, Recommended (the default), Fast,
//  Good value, Better quality, Most accurate. Any other model id works too.
//
//  Keys come from the options, process.env (the main tool sets them) or, while
//  testing, heygen-tool/.env. A key is never printed, logged or put in a URL.
//  createClient() returns null when there is no key: the caller then uses the
//  free basic keywords/prompts, so the pipeline never blocks.
// ============================================================
const fs = require('fs');
const path = require('path');

// ---------- the model catalog: real list prices, USD per 1M tokens [input, output] ----------
// Checked 2026-11-15 (OpenRouter and OpenLux again on 2026-11-29: `checked` per provider). Sources:
//   OpenRouter  its public model list   https://openrouter.ai/api/v1/models
//   OpenLux     its public price list   https://api.openlux.ai/api/pricing  (ratio × $2 per 1M)
//   Gemini      Google's price page     https://ai.google.dev/gemini-api/docs/pricing  (paid tier; free tier = $0)
//   OpenAI      OpenAI's price page     https://platform.openai.com/docs/pricing  (standard)
// Left out on purpose: models that are shutting down (OpenAI gpt-5-mini / gpt-5-nano on 11 Dec 2026,
// gpt-4o-mini on 14 Jan 2027), Gemini 2.5 (404 "no longer available to new users" since Nov 2026),
// and models that cost the same or more than a newer one of the same maker.
// Tags: cheapest is worked out from the prices (see providers()); the others are our judgement for
// writing image prompts and stock searches.
const CHECKED = '2026-11-15';
const m = (id, label, price, tags, extra = {}) => ({ id, label, price, tags, ...extra });
const PROVIDERS = {
  openrouter: {
    name: 'OpenRouter', keyName: 'OPENROUTER_API_KEY', api: 'openai', base: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/keys',
    note: 'pay per use, hundreds of models; DeepSeek here is the cheapest good writer',
    priceSource: 'openrouter.ai/api/v1/models', checked: '2026-11-29',
    catalog: [
      m('z-ai/glm-5.3-flash', 'GLM 5.3 Flash', [0.15, 0.50], ['fast']),
      m('qwen/qwen3.7-flash', 'Qwen 3.7 Flash', [0.03, 0.13], ['fast']),
      m('deepseek/deepseek-v4-flash-0731', 'DeepSeek V4 Flash', [0.0456, 0.27], ['value']),
      m('deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', [0.051, 0.567], ['recommended']),
      m('openai/gpt-6-luna', 'GPT-6 luna', [0.10, 0.50], ['fast']),
      m('anthropic/claude-haiku-5.5', 'Claude Haiku 5.5', [0.10, 0.50], ['value']),
      m('google/gemini-3.1-flash-lite', 'Gemini 3.1 Flash-Lite', [0.25, 1.50], ['fast']),
      m('deepseek/deepseek-v4-pro', 'DeepSeek V4 Pro', [0.89, 1.5069], ['quality']),
      m('google/gemini-3.8-flash', 'Gemini 3.8 Flash', [0.825, 4.125], ['quality']),
      m('anthropic/claude-sonnet-5.5', 'Claude Sonnet 5.5', [2.00, 10.00], ['best']),
    ],
    models: ['deepseek/deepseek-v4.1-flash', 'deepseek/deepseek-v4-flash-0731', 'google/gemini-3.1-flash-lite'],
  },
  openlux: {
    name: 'OpenLux', keyName: 'OPENLUX_API_KEY', api: 'openai', base: 'https://api.openlux.ai/v1',
    keyUrl: 'https://openlux.ai',
    note: 'one key for DeepSeek, Claude, Gemini and GPT (top up first)',
    priceSource: 'api.openlux.ai/api/pricing', checked: '2026-11-29',
    catalog: [
      m('doubao-seed-2-0-mini-260428', 'Doubao Seed 2.0 mini', [0.03, 0.30], ['fast']),
      m('qwen-flash', 'Qwen Flash', [0.05, 0.40], ['fast']),
      m('claude-haiku-5-5', 'Claude Haiku 5.5', [0.10, 0.50], ['value']),
      m('gpt-6-luna', 'GPT-6 luna', [0.10, 0.50], ['fast']),
      m('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', [0.30, 1.20], ['recommended']),
      m('gemini-3.1-flash-lite', 'Gemini 3.1 Flash-Lite', [0.25, 1.50], ['fast']),
      m('deepseek-v4-flash-0731', 'DeepSeek V4 Flash', [0.44, 1.32], ['value']),
      m('gemini-3.8-flash', 'Gemini 3.8 Flash', [0.75, 3.75], ['quality']),
      m('deepseek-v4-pro', 'DeepSeek V4 Pro', [1.32, 3.96], ['quality']),
      m('claude-sonnet-5-5', 'Claude Sonnet 5.5', [2.00, 10.00], ['best']),
    ],
    models: ['deepseek-v4.1-flash', 'deepseek-v4-flash-0731', 'gemini-3.1-flash-lite', 'gpt-6-luna'],
  },
  gemini: {
    name: 'Google Gemini', keyName: 'GEMINI_API_KEY', api: 'gemini', base: 'https://generativelanguage.googleapis.com/v1beta',
    keyUrl: 'https://aistudio.google.com/apikey',
    note: 'has a free tier ($0 within its daily limits) for the models marked "free tier"',
    priceSource: 'ai.google.dev/gemini-api/docs/pricing',
    catalog: [
      m('gemini-3.1-flash-lite', 'Gemini 3.1 Flash-Lite', [0.25, 1.50], ['fast'], { freeTier: true }),
      m('gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite', [0.30, 2.50], ['recommended'], { freeTier: true }),
      m('gemini-3.8-flash', 'Gemini 3.8 Flash', [0.75, 3.75], ['value'], { freeTier: true, priceNote: '$1.50 / $7.50 from 1 Jan 2027' }),
      m('gemini-4-hydrogen', 'Gemini 4 Hydrogen', [1.50, 7.50], ['quality'], { freeTier: true }),
      m('gemini-4-argon', 'Gemini 4 Argon', [2.00, 10.00], ['quality'], { freeTier: false, priceNote: '$4 / $20 from 1 Dec 2026' }),
      m('gemini-4-carbon', 'Gemini 4 Carbon', [2.00, 10.00], ['best'], { freeTier: false, priceNote: '$4 / $20 from 1 Dec 2026' }),
    ],
    models: ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.1-flash-lite', 'gemini-flash-lite-latest', 'gemini-flash-latest'],
  },
  openai: {
    name: 'OpenAI', keyName: 'OPENAI_API_KEY', api: 'openai', base: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys',
    note: 'GPT models straight from OpenAI (the current GPT-6 family)',
    priceSource: 'platform.openai.com/docs/pricing',
    catalog: [
      m('gpt-6-luna', 'GPT-6 luna', [0.10, 0.50], ['recommended', 'fast']),
      m('gpt-6.1-terra', 'GPT-6.1 terra', [1.00, 5.00], ['value']),
      m('gpt-6.1-sol', 'GPT-6.1 sol', [2.00, 10.00], ['quality']),
      m('gpt-6-astra', 'GPT-6 astra', [10.00, 50.00], ['best']),
    ],
    models: ['gpt-6-luna', 'gpt-6.1-terra'],
  },
};
const AUTO_ORDER = ['openrouter', 'openlux', 'gemini', 'openai'];   // DeepSeek first: cheapest
const TAG_TEXT = {
  cheapest: 'Cheapest', recommended: 'Recommended', fast: 'Fast', value: 'Good value',
  quality: 'Better quality', best: 'Most accurate',
};
const TAG_ORDER = Object.keys(TAG_TEXT);
const TYPICAL_10MIN = { inTokens: 7600, outTokens: 7300 };          // measured with estimate() on a 10-minute voice
// every catalog price by model id (for ids that only one provider has, or the same price everywhere)
const PRICES = {};
for (const id of Object.keys(PROVIDERS)) for (const x of PROVIDERS[id].catalog) if (!PRICES[x.id]) PRICES[x.id] = x.price;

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

// 'auto' → the first provider in AUTO_ORDER that has a key. 'none' → no AI.
function pickProvider(want, env) {
  const w = String(want || 'auto').toLowerCase();
  if (['none', 'off', 'basic', 'free', 'false'].includes(w)) return null;
  const order = w === 'auto' ? AUTO_ORDER : [w];
  for (const id of order) {
    if (!PROVIDERS[id]) throw new Error(`unknown AI provider "${want}" (use auto, ${AUTO_ORDER.join(', ')} or none)`);
    if (env[PROVIDERS[id].keyName]) return id;
  }
  return null;
}

// cost of a call; the provider's own catalog price first (OpenLux and OpenRouter differ for the same model)
function priceUsd(model, inTokens, outTokens, provider) {
  const id = String(model || '').replace(/^models\//, '');
  const own = provider && PROVIDERS[provider] && PROVIDERS[provider].catalog.find(x => x.id === id);
  const p = own ? own.price : PRICES[id];
  return p ? (inTokens * p[0] + outTokens * p[1]) / 1e6 : null;
}
const round5 = x => (x == null ? null : Math.round(x * 1e5) / 1e5);

// For the settings screen: every provider with its models, cheapest first, each with its tags, its real
// price and a rough cost per 10-minute video. "Cheapest" is the lowest price of that provider's list.
function providers() {
  return AUTO_ORDER.map(id => {
    const P = PROVIDERS[id];
    const rows = P.catalog.map(x => ({ ...x, usd: priceUsd(x.id, TYPICAL_10MIN.inTokens, TYPICAL_10MIN.outTokens, id) }));
    const low = Math.min(...rows.map(r => r.usd));
    rows.sort((a, b) => a.usd - b.usd || a.label.localeCompare(b.label));
    return {
      id, name: P.name, keyName: P.keyName, keyUrl: P.keyUrl, note: P.note,
      priceSource: P.priceSource, pricesChecked: P.checked || CHECKED,
      defaultModel: P.catalog.find(x => x.tags.includes('recommended')).id,
      models: rows.map(r => {
        const tags = [...new Set([...(Math.abs(r.usd - low) < 1e-9 ? ['cheapest'] : []), ...r.tags])]
          .sort((a, b) => TAG_ORDER.indexOf(a) - TAG_ORDER.indexOf(b));
        const out = {
          id: r.id, label: r.label, tags, tagText: tags.map(t => TAG_TEXT[t]).join(' · '),
          usdPer1M: { in: r.price[0], out: r.price[1] }, usdPer10Min: round5(r.usd),
        };
        if (r.freeTier !== undefined) out.freeTier = r.freeTier;
        if (r.priceNote) out.priceNote = r.priceNote;
        return out;
      }),
    };
  });
}

// ---------- JSON out of a model answer ----------
function extractJson(raw) {
  let s = String(raw || '').trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const i1 = s.indexOf('{'), i2 = s.indexOf('[');
  const start = i1 < 0 ? i2 : i2 < 0 ? i1 : Math.min(i1, i2);
  const end = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
  if (start >= 0 && end > start) s = s.slice(start, end + 1);
  return s;
}
function parseJson(raw) {
  const body = extractJson(raw);
  const tries = [
    body,
    body.replace(/,\s*([}\]])/g, '$1').replace(/}\s*{/g, '},{'),          // trailing / missing commas
  ];
  // an answer cut off by the token limit: keep the complete items
  const lastObj = body.lastIndexOf('}');
  if (lastObj > 0) tries.push(body.slice(0, lastObj + 1) + ']}', body.slice(0, lastObj + 1) + ']');
  for (const t of tries) { try { return JSON.parse(t); } catch { /* next */ } }
  return undefined;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
// GPT-5 / GPT-6 / o-series are reasoning models: no temperature, max_completion_tokens, reasoning effort
const isReasoningModel = model => /^(gpt-[5-9]|o\d)/i.test(String(model).split('/').pop());
// models that only take their default temperature (OpenRouter's list: no "temperature" parameter)
const fixedTemperature = model => isReasoningModel(model)
  || /^claude-(haiku|sonnet|opus|fable)-[5-9]/i.test(String(model).split('/').pop());

// ---------- free: the user's own logged-in Gemini web accounts (no key) ----------
// Not in providers() (that list is the keyed APIs); the screen adds WEB to its list.
const WEB = {
  id: 'gemini-web', name: 'Gemini (your Gmail accounts)', keyName: null, keyUrl: '#accounts',
  note: 'free, uses the Gmail accounts on the Accounts page, slower (about 30 s per batch)',
  defaultModel: 'gemini-web',
  models: [{ id: 'gemini-web', label: 'Gemini in the browser', tags: ['free'], tagText: 'Free', usdPer1M: { in: 0, out: 0 }, usdPer10Min: 0 }],
};
// Most Gemini web answers come in 10-25 s (the slowest normal one 63 s); one stuck for 214 s held a 1-minute video
// (29 Nov). So an answer gets WEB_WAIT_MS, then the same question once more in a new chat, then the basic fallback.
const WEB_WAIT_MS = 75000;
// 29 Nov "full fast" (8 s since "speed barhane jitna ho sake"; 25 s before): an answer not there after 8 s from the ask is
// also asked on a free account (normal ones take 6-21 s from the send, plus 2-5 s to open Gemini). The slow one is not
// thrown away (some good ones took 59-63 s): whichever comes first is used and the other is stopped. Cost: a question
// often uses two accounts, so the Gmail limits come about twice as soon.
const WEB_HEDGE_MS = 8000;
// with a list, every ready account works at the same time (the owner: "dus ke dus accounts se"); without one, two at once
const WEB_ANY_AT_ONCE = 2;
// 30 Nov: a stopped chat (a race or hedge loser) keeps its account locked until Gemini web has closed its Chrome (about
// 2 s); the images step started in that gap and found no free account. release() waits for them, at most this long.
const WEB_RELEASE_MS = 5000;
// an account's limit: Gemini's own "you've reached your limit" answer (no JSON in it), or a quota / too-many error
const WEB_LIMIT = /reached (?:your|the|its)?\s*(?:daily |usage |message )?limit|limit (?:reached|exceeded|resets)|usage limit|too many requests|try again (?:later|tomorrow)|come back (?:later|tomorrow)|quota|rate.?limit|\b429\b/i;
function webClient(usage, opts) {
  const G = opts.webAsk ? null : require('../reference/gemini-web.js');   // lazy: Chrome helpers only when used
  const ask = opts.webAsk || G.askJsonWithGemini;
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const waitMs = Number(opts.webWaitMs) > 0 ? Number(opts.webWaitMs) : WEB_WAIT_MS;
  // accounts: the Gmail accounts that answered, in order (summary.json → ai.accounts)
  const client = { name: WEB.id, label: WEB.name, model: WEB.id, models: [WEB.id], usage, dead: null, accounts: [] };
  // The owner (29 Nov): every ready Gmail account is used, and one that hits its limit is left at once for the next.
  // The questions go round all the ready accounts in turn, all of them at the same time and never two on one
  // account (the account lock lets one process use an account twice, and the first run to finish would close the
  // other's Chrome). An account that hits its limit, is signed out or is not ready is out for the rest of the job and
  // the question goes straight to the next one; when every account is out, the AI stops (auto: the next step takes
  // over). With no list (a fake browser in the tests, or no account ready) the questions go to "any ready account".
  let names = null, listed = false, next = 0, anyBusy = 0;
  const out = new Map(), busy = new Set(), waiting = [];
  const live = new Map();                                // every try still open → its stop (a stopped loser too, until its Chrome is closed)
  const fatal = () => Object.assign(new Error(client.dead), { fatal: true });
  const pump = () => {
    while (waiting.length) {
      if (!client.dead && names && names.every(n => out.has(n))) {
        client.dead = `every Gmail account stopped (${[...out].map(([n, why]) => `${n}: ${why}`).join(', ')})`;
      }
      if (client.dead) { waiting.shift().reject(fatal()); continue; }
      let pick;
      if (!names) { if (anyBusy >= WEB_ANY_AT_ONCE) return; anyBusy++; }
      else {
        for (let k = 0; k < names.length && pick === undefined; k++) {
          const n = names[(next + k) % names.length];
          if (!out.has(n) && !busy.has(n)) { pick = n; next = (next + k + 1) % names.length; }
        }
        if (pick === undefined) return;                 // every account still in is busy: wait for one
        busy.add(pick);
      }
      waiting.shift().resolve(pick);
    }
  };
  const listOnce = () => {
    if (listed) return;
    listed = true;
    try { names = opts.webAccounts ? [...opts.webAccounts] : G ? G.candidates().list : null; } catch { names = null; }
    if (names && !names.length) names = null;            // none ready: askJsonWithGemini says why (no_account)
  };
  const take = () => new Promise((resolve, reject) => {
    listOnce();
    waiting.push({ resolve, reject });
    pump();
  });
  const give = account => { if (names) busy.delete(account); else anyBusy--; pump(); };
  // a ready account nobody is using and nobody is waiting for (a race or a hedge never queues behind other questions)
  const freeAccount = () => { listOnce(); return !!names && !client.dead && !waiting.length && names.some(n => !out.has(n) && !busy.has(n)); };
  const hedgeMs = Number(opts.webHedgeMs) > 0 ? Number(opts.webHedgeMs) : WEB_HEDGE_MS;
  // o.race: ask on that many free accounts at once (the style question, 29 Nov: "full fast"); the first good answer wins
  // and the others are stopped. Any question still without an answer after hedgeMs also goes to one free account more.
  client.askJson = (system, user, o = {}) => {
    if (client.dead) return Promise.reject(fatal());
    usage.calls++;
    const prompt = `${system}\n\n${user}\n\nAnswer with JSON only, no other text.`;
    return new Promise((resolve, reject) => {
      const stops = [];
      let running = 0, done = false, timer = null;
      const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); stops.forEach(s => s.abort()); fn(v); };
      const launch = () => {
        running++;
        const stop = new AbortController();
        stops.push(stop);
        const signal = AbortSignal.any([opts.signal, o.signal, stop.signal].filter(Boolean));
        const run = attempt(prompt, signal);
        live.set(run, stop);
        run.then(a => finish(resolve, a), e => {
          running--;
          if (e.fatal || !running) finish(reject, e);    // another try still running: its answer may still win
        }).finally(() => live.delete(run));
      };
      launch();
      const extra = Math.max(0, Math.floor(Number(o.race) || 1) - 1);
      for (let k = 0; k < extra && freeAccount(); k++) launch();
      if (running > 1) log(`Gemini web: this question goes to ${running} accounts at once - the first answer wins`);
      if (hedgeMs < waitMs) {
        timer = setTimeout(() => {
          if (done || !freeAccount()) return;
          log(`Gemini web: no answer in ${Math.round(hedgeMs / 1000)} s - asking the same question on one more account; the first answer wins`);
          launch();
        }, hedgeMs);
      }
    });
  };
  // the end of a plan run: stop every try still open and wait until each has closed its chat and given its account back
  client.release = async (ms = WEB_RELEASE_MS) => {
    if (!live.size) return;
    log(`Gemini web: closing ${live.size} stopped chat${live.size > 1 ? 's' : ''} so ${live.size > 1 ? 'their accounts are' : 'its account is'} free for the next step`);
    for (const stop of live.values()) stop.abort();
    await Promise.race([Promise.allSettled([...live.keys()]), sleep(ms)]);
  };
  // one try: an account, the answer; an account at its limit / signed out is left for the next one
  const attempt = async (prompt, signal) => {
    for (let timeouts = 0; ;) {
      const account = await take();                     // throws (fatal) once every account is out
      if (signal.aborted) { give(account); throw Object.assign(new Error('stopped'), { code: 'stopped' }); }   // another try won
      try {
        const r = await ask(prompt, { log: opts.log, signal, timeoutMs: waitMs, account });
        const who = account || r.account;
        if (who && !client.accounts.includes(who)) client.accounts.push(who);
        return r.answer;
      } catch (e) {
        if (signal.aborted) throw e;
        if (e.code === 'blocked') { client.dead = e.message; e.fatal = true; throw e; }   // the whole network: no account helps
        const why = e.code === 'not_logged_in' ? 'signed out' : e.code === 'no_account' ? 'not ready'
          : WEB_LIMIT.test(e.message) ? 'limit reached' : null;
        if (why && names) {
          out.set(account, why);
          const left = names.filter(n => !out.has(n)).length;
          log(`Gemini web: ${account} ${why === 'limit reached' ? 'hit its limit' : why === 'signed out' ? 'is signed out' : 'is not ready'}`
            + (left ? ` - switching to the next account (${left} left)` : ' - no Gmail account left'));
          continue;
        }
        if (why) { client.dead = e.message; e.fatal = true; throw e; }   // "any ready account" already went through them all
        if (e.code === 'timeout' && ++timeouts < 2) {
          log(`Gemini web: ${/did not finish/.test(e.message) ? `no answer in ${Math.round(waitMs / 1000)} s` : e.message} - asking once more in a new chat${names && names.length > 1 ? ' on the next account' : ''}`);
          continue;
        }
        throw e;
      } finally {
        give(account);
      }
    }
  };
  return client;
}

// ---------- 'auto': the owner's free-first order (29 Nov, changed the same day: Gmail accounts first) ----------
// 1. his Gmail accounts in Gemini web (headless; every ready account in turn, see webClient)  2. the Gemini API key
// (Google's free tier)  3. OpenRouter with DeepSeek V4 Pro, paid, only with allowPaid (the user's yes at the cost gate).
// A step that is not set up is skipped; a step that refuses its key, runs out of quota or credits, has no ready account
// left or cannot be reached hands over to the next one for this request and every later one. Any other failure of a step
// (a stuck answer, bad JSON) sends just that request on to the next step. Nothing runs on the user's computer.
// 30 Nov ("cheezein instant karni hain"): a question with no answer from the free step it is on after CHAIN_HEDGE_MS also
// goes to the next FREE step (the Gemini key) at the same time; the first good answer wins and the other is dropped. The
// paid step is never asked in parallel: it starts only once every free step has failed for that question.
const CHAIN_HEDGE_MS = 20000;
const CHAIN = [
  { provider: WEB.id },
  { provider: 'gemini' },
  { provider: 'openrouter', model: 'deepseek/deepseek-v4-pro', paid: true },
];
function chainClient(usage, opts) {
  const env = { ...(opts.env || loadEnv()) };
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  // the Gmail step needs ready accounts. noWeb: a caller with its own env and no fake browser (the tests) never starts
  // the real Chrome. (Before 29 Nov an explicit env alone did that, and plan() always passes one: so in a real job the
  // Gmail accounts were never asked.)
  const webReady = () => {
    if (opts.webAsk) return true;
    if (opts.noWeb) return false;
    try { return require('../reference/gemini-web.js').candidates().list.length > 0; } catch { return false; }
  };
  const steps = CHAIN.filter(s => !s.paid || opts.allowPaid).map(s => ({ ...s })).filter(s => {
    if (s.provider === WEB.id) return webReady();
    return !!env[PROVIDERS[s.provider].keyName];
  });
  if (!steps.length) return null;
  const names = steps.map(s => (s.provider === WEB.id ? 'Gmail accounts' : s.paid ? 'DeepSeek V4 Pro' : 'Gemini key'));
  const client = { name: 'auto', label: `free first: ${names.join(', then ')}`, model: '', models: [], usage, dead: null, used: [], accounts: [] };
  usage.exact = true;                                     // costUsd = only what the paid step cost
  const stepClient = s => {
    if (s.client === undefined) s.client = createClient({ ...opts, provider: s.provider, model: s.model, fallback: !s.paid, env });
    return s.client;
  };
  // the job's totals: every step's own usage added up (a question can now run on two steps at once)
  const sync = () => {
    let calls = 0, inTokens = 0, outTokens = 0, costUsd = 0;
    for (const s of steps) {
      const c = s.client;
      if (!c) continue;
      calls += c.usage.calls; inTokens += c.usage.inTokens; outTokens += c.usage.outTokens;
      if (s.paid) costUsd += c.usage.costUsd > 0 ? c.usage.costUsd : priceUsd(c.model, c.usage.inTokens, c.usage.outTokens, s.provider) || 0;
    }
    Object.assign(usage, { calls, inTokens, outTokens, costUsd });
  };
  const hedgeMs = Number(opts.chainHedgeMs) > 0 ? Number(opts.chainHedgeMs) : CHAIN_HEDGE_MS;
  client.release = ms => Promise.all(steps.map(s => s.client && s.client.release && s.client.release(ms))).then(() => {});
  client.askJson = (system, user, o = {}) => {
    if (client.dead) return Promise.reject(Object.assign(new Error(client.dead), { fatal: true }));
    return new Promise((resolve, reject) => {
      const stop = new AbortController();               // drops the slower step once one has answered
      const signal = o.signal ? AbortSignal.any([o.signal, stop.signal]) : stop.signal;
      const started = new Set();
      let pending = 0, done = false, last = null, timer = null;
      const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); stop.abort(); fn(v); };
      // the next step in the free-first order not yet asked for this question (a step without a client is out)
      const nextStep = () => steps.find(s => !s.out && !started.has(s) && (stepClient(s) || ((s.out = true), false)));
      const start = s => {
        started.add(s);
        pending++;
        const c = s.client;
        c.askJson(system, user, { ...o, signal }).then(answer => {
          pending--; sync();
          if (done) return;
          client.model = c.model;
          if (!client.used.includes(c.label)) client.used.push(c.label);
          if (c.accounts) client.accounts = c.accounts;   // the Gmail step's accounts (the same list, kept up to date)
          finish(resolve, answer);
        }, e => {
          pending--; sync();
          if (done) return;                               // dropped after the other step answered
          if (o.signal && o.signal.aborted) return finish(reject, e);   // the caller stopped this question: no next step
          last = e;
          if (e.fatal || c.dead || /\b429\b|quota|RESOURCE_EXHAUSTED|rate.?limit/i.test(e.message)) {
            s.out = true;
            log(`ai: ${c.label} stopped (${String(e.message).slice(0, 140)}) - the next one in the free-first order takes over`);
          } else log(`ai: ${c.label} could not answer this batch (${String(e.message).slice(0, 100)}) - asking the next one`);
          advance();
        });
      };
      const advance = () => {
        const s = nextStep();
        if (s && (!s.paid || pending === 0)) return start(s);   // the paid step waits for a free one still working
        if (pending) return;
        if (steps.every(x => x.out)) client.dead = `every AI in the free-first order stopped (last: ${last ? String(last.message).slice(0, 140) : 'none set up'}).`;
        finish(reject, Object.assign(last || new Error('no AI answered'), { fatal: !!client.dead }));
      };
      advance();
      if (!done) {
        timer = setTimeout(() => {
          const s = !done && !(o.signal && o.signal.aborted) && nextStep();
          if (!s || s.paid) return;
          const on = [...started].filter(x => !x.out).map(x => x.client.label).join(', ');
          log(`ai: no answer from ${on || 'the first step'} in ${Math.round(hedgeMs / 1000)} s - ${s.client.label} (free) is asked at the same time; the first answer wins`);
          start(s);
        }, hedgeMs);
      }
    });
  };
  return client;
}

// ---------- the client ----------
// opts: { provider: 'auto'|<id>|'none', model: 'id' or 'id1,id2', apiKey, env, fallback (default true),
//         fetchImpl, timeoutMs, retryWaitMs, mock, allowPaid (auto: may use the paid DeepSeek V4 Pro step),
//         webAsk / webAccounts (a fake browser and its accounts), noWeb (auto: leave the Gmail step out) }
// mock: async (system, user, opts) => object  (tests: no network)
function createClient(opts = {}) {
  const usage = { calls: 0, inTokens: 0, outTokens: 0, costUsd: 0 };
  if (opts.mock) {
    return {
      name: 'mock', label: 'mock', model: 'mock', usage, dead: null,
      async askJson(system, user, o) { usage.calls++; return opts.mock(system, user, o); },
    };
  }
  if (String(opts.provider || '').toLowerCase() === WEB.id) return webClient(usage, opts);
  if (String(opts.provider || 'auto').toLowerCase() === 'auto') return chainClient(usage, opts);
  const env = { ...(opts.env || loadEnv()) };
  if (opts.apiKey && PROVIDERS[String(opts.provider || '').toLowerCase()]) {
    env[PROVIDERS[String(opts.provider).toLowerCase()].keyName] = opts.apiKey;
  }
  const id = pickProvider(opts.provider, env);
  if (!id) return null;
  const P = PROVIDERS[id];
  const key = String(env[P.keyName]).trim();
  const chosen = opts.model ? String(opts.model).split(',').map(s => s.trim().replace(/^models\//, '')).filter(Boolean) : [];
  const models = [...new Set(chosen.length ? (opts.fallback === false ? chosen : [...chosen, ...P.models]) : P.models)];
  const doFetch = opts.fetchImpl || globalThis.fetch;
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 120000;
  const client = { name: id, label: P.name, model: models[0], models, usage, dead: null };

  const redact = s => String(s || '').split(key).join('***').replace(/\s+/g, ' ').slice(0, 220);

  function httpError(status, text, model) {
    const msg = redact(text);
    const e = new Error(`${model}: HTTP ${status} ${msg}`);
    const swap = String(text || '').match(/use (?:models\/)?(gemini-[\w.-]*\w)/i);   // "Please update your code to use models/X"
    if (swap && swap[1] !== model) e.suggest = swap[1];
    const noCredit = /quota (is )?exhausted|insufficient (credits|balance|quota)|no credits|credit balance|balance (is )?(too low|insufficient)|payment required/i.test(msg);
    if (status === 402 || (noCredit && status !== 429)) {
      e.fatal = true;
      e.message = `no credits left on ${P.name} (HTTP ${status}). Top up the account or pick another provider.`;
    } else if (status === 401 || status === 403 || /API[_ ]KEY[_ ]INVALID|API key not valid|invalid api key|incorrect api key|No auth credentials|User not found/i.test(msg)) {
      e.fatal = true;
      e.message = `${P.name} refused this key (${status}). Make a new key and save it as ${P.keyName}.`;
    } else if (status === 429 && /per ?day|daily|PerDay/i.test(msg)) {
      e.nextModel = true;                         // today's free quota of this model is used up: another model may have some
    } else if (status === 429 || status === 408 || status >= 500) {
      e.retry = true;
      const m = msg.match(/retry(?:Delay)?"?\s*[:=]\s*"?(\d+(?:\.\d+)?)s/i);
      if (m) e.waitMs = Math.min(30000, Math.ceil(Number(m[1]) * 1000));
    } else {
      e.nextModel = true;                         // 400 / 404: model missing or not suited → try the next one
      if (status === 404) e.gone = true;          // missing / retired: do not try it again in this run
    }
    return e;
  }

  async function post(url, body, headers) {
    const r = await doFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await r.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, ok: r.ok, text, data };
  }

  // Google's own API
  async function gemini(model, system, user, o, thinking = true) {
    // Gemini 3 and the -latest aliases: keep Google's default temperature, think only a little,
    // and leave room for the thinking tokens. Gemini 2.x: our temperature, thinking off.
    const older = /^gemini-[12]\./.test(model);
    const gen = { maxOutputTokens: older ? o.maxTokens : o.maxTokens + 8192, responseMimeType: 'application/json' };
    if (older) gen.temperature = o.temperature;
    if (thinking) {
      if (!older) gen.thinkingConfig = { thinkingLevel: 'low' };
      else if (/^gemini-2\.5-flash/.test(model)) gen.thinkingConfig = { thinkingBudget: 0 };
    }
    const res = await post(`${P.base}/models/${encodeURIComponent(model)}:generateContent`, {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: gen,
    }, { 'x-goog-api-key': key });
    if (!res.ok) {
      if (gen.thinkingConfig && res.status === 400 && /thinking/i.test(res.text)) {
        return gemini(model, system, user, o, false);          // this model has no such thinking setting: ask without it
      }
      throw httpError(res.status, res.text, model);
    }
    const d = res.data || {};
    const u = d.usageMetadata || {};
    usage.inTokens += u.promptTokenCount || 0;
    usage.outTokens += (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0);
    const cand = (d.candidates || [])[0] || {};
    const text = ((cand.content && cand.content.parts) || []).map(p => p.text || '').join('');
    if (!text) {
      const e = new Error(`${model}: empty answer (${cand.finishReason || (d.promptFeedback && d.promptFeedback.blockReason) || 'no text'})`);
      e.retry = true;
      throw e;
    }
    return text;
  }

  // OpenAI-style chat (OpenRouter, OpenLux, OpenAI)
  async function chat(model, system, user, o, plain = false) {
    const body = { model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] };
    if (!plain) {
      body.response_format = { type: 'json_object' };
      if (isReasoningModel(model)) {
        if (id === 'openrouter') { body.max_tokens = o.maxTokens + 4000; body.reasoning = { effort: 'low' }; }
        else { body.max_completion_tokens = o.maxTokens + 4000; body.reasoning_effort = 'low'; }
      } else {
        body.max_tokens = o.maxTokens;
      }
      if (!fixedTemperature(model)) body.temperature = o.temperature;
    }
    const headers = { Authorization: `Bearer ${key}` };
    if (id === 'openrouter') { body.usage = { include: true }; headers['X-Title'] = 'heygen-tool'; }
    const res = await post(`${P.base}/chat/completions`, body, headers);
    if (!res.ok) {
      // the model refuses one of our settings (JSON mode, temperature, token limit name, reasoning):
      // ask once more with the bare minimum (the prompt itself asks for JSON)
      if (!plain && [400, 404, 422].includes(res.status)
        && /response_format|json|temperature|max_tokens|max_completion_tokens|reasoning|unsupported|not support/i.test(res.text)) {
        return chat(model, system, user, o, true);
      }
      throw httpError(res.status, res.text, model);
    }
    const d = res.data || {};
    if (d.error) throw httpError(Number(d.error.code) || 500, JSON.stringify(d.error), model);
    const u = d.usage || {};
    usage.inTokens += u.prompt_tokens || 0;
    usage.outTokens += u.completion_tokens || 0;
    if (typeof u.cost === 'number') usage.costUsd += u.cost;
    const text = (((d.choices || [])[0] || {}).message || {}).content || '';
    if (!text) { const e = new Error(`${model}: empty answer`); e.retry = true; throw e; }
    return text;
  }

  async function askModel(model, system, user, o) {
    let last;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        usage.calls++;
        return P.api === 'gemini' ? await gemini(model, system, user, o) : await chat(model, system, user, o);
      } catch (err) {
        // timeouts and network failures come as DOMException / TypeError: wrap them in a plain Error
        // (a DOMException's message cannot be changed)
        let e = err;
        const timedOut = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
        if (timedOut) {
          e = new Error(`${model}: no answer within ${Math.round(timeoutMs / 1000)} s`);
          e.nextModel = true;                     // the model is slow or stuck: try the next one, do not wait again
        } else if (err && (err.cause || /fetch failed|network|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/i.test(String(err.message)))) {
          e = new Error(`${model}: network problem (${redact(err.message)})`);
          e.retry = true;
          e.network = true;
        }
        last = e;
        if (!e.retry || attempt === 3) break;
        await sleep(e.waitMs || attempt * (opts.retryWaitMs ?? 4000));
      }
    }
    if (last.retry) last.nextModel = true;        // still busy after 3 tries: another model may have room
    throw last;
  }

  // text answer from the first model that works (the one that worked is tried first next time).
  // A model that answers 404 is not tried again; a replacement it names is tried right after it.
  const gone = new Set();
  async function ask(system, user, o) {
    if (client.dead) throw Object.assign(new Error(client.dead), { fatal: true });
    const list = [client.model, ...models.filter(m => m !== client.model)].filter(m => !gone.has(m));
    let last = null, allNetwork = true;
    for (let k = 0; k < list.length; k++) {
      const m = list[k];
      try {
        const text = await askModel(m, system, user, o);
        client.model = m;
        return text;
      } catch (e) {
        last = e;
        if (e.fatal) { client.dead = e.message; throw e; }
        if (!e.network) allNetwork = false;
        if (e.gone) gone.add(m);
        if (e.suggest && !gone.has(e.suggest) && !list.includes(e.suggest)) {
          list.splice(k + 1, 0, e.suggest);
          if (!models.includes(e.suggest)) models.push(e.suggest);
        }
        if (!e.nextModel) throw e;
      }
    }
    if (!last) {                                   // every model is gone
      client.dead = `no ${P.name} model answered (all were missing)`;
      throw Object.assign(new Error(client.dead), { fatal: true });
    }
    // no model could be reached at all: the internet is down, so stop trying (the rest uses the basic path)
    if (allNetwork) { client.dead = `cannot reach ${P.name} (network problem)`; last.fatal = true; }
    throw last;
  }

  client.askJson = async function askJson(system, user, { maxTokens = 4000, temperature = 0.5 } = {}) {
    const o = { maxTokens, temperature };
    const first = await ask(system, user, o);
    let obj = parseJson(first);
    if (obj !== undefined) return obj;
    const again = await ask(system, `${user}\n\nYour last answer was not valid JSON. Return ONLY minified JSON, nothing else.`,
      { maxTokens, temperature: 0.2 });
    obj = parseJson(again);
    if (obj !== undefined) return obj;
    throw new Error(`${client.model}: the answer was not valid JSON`);
  };
  return client;
}

// ------------------------------------------------------------
//  testKey({ provider, key, model }) → for the screen's "Test" button.
//  One tiny call (about 30 tokens: far below $0.001) with exactly that model.
//  → { ok, provider, model, ms, message }   (the key is never in the answer)
// ------------------------------------------------------------
async function testKey({ provider, key, model, fetchImpl, timeoutMs = 45000 } = {}) {
  const id = String(provider || '').toLowerCase();
  const P = PROVIDERS[id];
  if (!P) return { ok: false, provider: id, model: model || '', ms: 0, message: `unknown provider "${provider}" (use ${AUTO_ORDER.join(', ')})` };
  if (!key || !String(key).trim()) return { ok: false, provider: id, model: model || '', ms: 0, message: `paste the ${P.name} API key first` };
  const client = createClient({
    provider: id, apiKey: String(key).trim(), model: model || P.catalog.find(x => x.tags.includes('recommended')).id, fallback: false,
    env: {}, fetchImpl, timeoutMs, retryWaitMs: 1500,
  });
  const t0 = Date.now();
  try {
    await client.askJson('You answer with JSON only.', 'Reply with exactly this JSON: {"ok": true}', { maxTokens: 30, temperature: 0 });
    return { ok: true, provider: id, model: client.model, ms: Date.now() - t0, message: `the ${P.name} key works with ${client.model}` };
  } catch (e) {
    return { ok: false, provider: id, model: client.model, ms: Date.now() - t0, message: e.message };
  }
}

// ------------------------------------------------------------
//  listModels({ provider, key }) → every text model the provider offers (free, reads only).
//  OpenRouter and OpenLux: their public lists with prices (no key needed).
//  Gemini and OpenAI: the models this key can use (the key is needed); prices where known.
//  → { ok, provider, models: [{ id, usdPer1M }], message }
// ------------------------------------------------------------
async function listModels({ provider, key, fetchImpl = globalThis.fetch } = {}) {
  const id = String(provider || '').toLowerCase();
  const P = PROVIDERS[id];
  if (!P) return { ok: false, provider: id, models: [], message: `unknown provider "${provider}"` };
  const get = async (url, headers = {}) => {
    const r = await fetchImpl(url, { headers, signal: AbortSignal.timeout(30000) });
    const text = await r.text();
    if (!r.ok) throw new Error(`HTTP ${r.status} ${String(text).split(String(key || '\u0000')).join('***').replace(/\s+/g, ' ').slice(0, 160)}`);
    return JSON.parse(text);
  };
  // a negative price means "decided per request" (OpenRouter's routers): shown as unknown
  const price = (i, o) => (Number.isFinite(i) && Number.isFinite(o) && i >= 0 && o >= 0
    ? { in: Math.round(i * 1e4) / 1e4, out: Math.round(o * 1e4) / 1e4 } : null);
  const known = m => (PRICES[m] ? price(PRICES[m][0], PRICES[m][1]) : null);
  const NOT_TEXT = /image|tts|audio|speech|transcri|embed|realtime|live|moderation|search|vision-exp|robotics|computer-use|aqa|dall-e|whisper|sora|veo|imagen|lyria|banana|decision/i;
  try {
    let models = [];
    if (id === 'openrouter') {
      const d = await get('https://openrouter.ai/api/v1/models');
      models = (d.data || [])
        .filter(m => {
          const a = m.architecture || {};
          return (a.output_modalities || ['text']).includes('text') && !NOT_TEXT.test(m.id) && !/:batch$/.test(m.id);   // batch ids are not for live calls
        })
        .map(m => ({ id: m.id, usdPer1M: price(Number(m.pricing && m.pricing.prompt) * 1e6, Number(m.pricing && m.pricing.completion) * 1e6) }));
    } else if (id === 'openlux') {
      const d = await get('https://api.openlux.ai/api/pricing');
      const list = Array.isArray(d) ? d : Array.isArray(d.data) ? d.data : [];
      models = list
        .filter(m => (m.supported_endpoint_types || []).includes('openai') && Number(m.quota_type) === 0 && !NOT_TEXT.test(m.model_name))
        .map(m => ({ id: m.model_name, usdPer1M: price(m.model_ratio * 2, m.model_ratio * 2 * m.completion_ratio) }));
    } else {
      if (!key) return { ok: false, provider: id, models: [], message: `the ${P.name} key is needed to list its models` };
      if (id === 'gemini') {
        const d = await get(`${P.base}/models?pageSize=1000`, { 'x-goog-api-key': key });
        models = (d.models || [])
          .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
          .map(m => m.name.replace(/^models\//, ''))
          .filter(n => /^gemini/.test(n) && !NOT_TEXT.test(n))
          .map(n => ({ id: n, usdPer1M: known(n) }));
      } else {
        const d = await get(`${P.base}/models`, { Authorization: `Bearer ${key}` });
        models = (d.data || []).map(m => m.id)
          .filter(n => /^(gpt-|o\d|chatgpt)/.test(n) && !NOT_TEXT.test(n) && !/instruct/.test(n))
          .map(n => ({ id: n, usdPer1M: known(n) }));
      }
    }
    const cost = m => (m.usdPer1M ? m.usdPer1M.in + m.usdPer1M.out : Infinity);
    models.sort((a, b) => cost(a) - cost(b) || a.id.localeCompare(b.id));
    return { ok: true, provider: id, models, message: `${models.length} models` };
  } catch (e) {
    return { ok: false, provider: id, models: [], message: e.message };
  }
}

// ------------------------------------------------------------
//  checkKey(name, { env }) → for the API keys page's Test button, with a call that costs nothing:
//  OpenRouter reads the key's own info, OpenLux / Gemini / OpenAI list their models.
//  → Promise<{ ok, message }>, or null for a key name that is not one of these four. The key is never in the message.
// ------------------------------------------------------------
async function checkKey(name, { env = loadEnv(), fetchImpl = globalThis.fetch, timeoutMs = 20000 } = {}) {
  const id = Object.keys(PROVIDERS).find(k => PROVIDERS[k].keyName === name);
  if (!id) return null;
  const P = PROVIDERS[id];
  const key = String(env[name] || '').trim();
  if (!key) return { ok: false, message: `No ${P.name} key is saved.` };
  const url = id === 'openrouter' ? `${P.base}/key` : id === 'gemini' ? `${P.base}/models?pageSize=1` : `${P.base}/models`;
  const headers = id === 'gemini' ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${key}` };
  let r, text;
  try {
    r = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    text = String(await r.text()).split(key).join('***');
  } catch (e) {
    return { ok: false, message: `Could not reach ${P.name} (${e && e.name === 'TimeoutError' ? 'no answer' : 'network problem'}). Check the internet and try again.` };
  }
  if (r.ok) {
    let left = '';
    try { const d = JSON.parse(text).data || {}; if (typeof d.limit_remaining === 'number') left = ` ($${d.limit_remaining.toFixed(2)} credit left)`; } catch { /* no key info */ }
    return { ok: true, message: `${P.name} key works${left}.` };
  }
  if (r.status === 402 || /quota (is )?exhausted|insufficient (credits|balance|quota)|no credits|credit balance|payment required/i.test(text)) {
    return { ok: false, message: `${P.name} has no credits left on this key (${r.status}). Top up the account.` };
  }
  if (r.status === 401 || r.status === 403 || /API[_ ]KEY[_ ]INVALID|API key not valid|invalid api key|incorrect api key/i.test(text)) {
    return { ok: false, message: `${P.name} refused this key (${r.status}). Make a new key.` };
  }
  if (r.status === 429) return { ok: false, message: `${P.name} is busy (429). Try again in a minute.` };
  return { ok: false, message: `${P.name} answered ${r.status}. Try again later.` };
}

// rough token count for estimates (about 4 characters per token)
const tokensOf = s => Math.ceil(String(s || '').length / 4);

module.exports = {
  WEB, CHAIN, PROVIDERS, PRICES, AUTO_ORDER, TAG_TEXT, loadEnv, pickProvider, providers, extractJson, parseJson,
  createClient, testKey, checkKey, listModels, tokensOf, priceUsd, isReasoningModel, fixedTemperature, CHECKED,
};
