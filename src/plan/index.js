'use strict';
// ============================================================
//  PLAN: the planning part of heygen-tool
//
//    const { plan } = require('./src/plan');
//    const summary = await plan('data/jobs/<job-id>');
//
//  reads   input.json  voice/voiceover.srt  voice/words.json (optional)  voice/voiceover.mp3 (for its length)
//  writes  plan/timeline.json   slots of avatar / image / stock, whole sentences, 0 → end with no gaps
//          plan/keywords.json   one stock search (+2 alternatives) per stock slot, and one per sentence part ("parts")
//          plan/prompts.json    one image prompt per image slot ("multiple": 1-3 per slot)
//          plan/style.json      the shared look of the video (used by every prompt)
//          plan/summary.json    asked vs real split, counts, AI calls and cost
//          log.txt              plain progress lines (appended)
//  An older, different version of a plan file is copied to plan/old/ before it is replaced.
//  fillHoles(jobDir, { slots }) after the stock step: stock slots without a clip become pictures (see below)
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const N = require('./narration.js');
const T = require('./timeline.js');
const B = require('./basic.js');
const L = require('./llm.js');
const K = require('./keywords.js');
const P = require('./prompts.js');
const S = require('./subs.js');

const STEPS = ['timeline', 'keywords', 'prompts'];
const r3 = x => Math.round(x * 1000) / 1000;
const pad = n => String(n).padStart(2, '0');
const localTime = (d = new Date()) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const fileStamp = () => localTime().replace(/[-:]/g, '').replace(' ', '-');
const hash = s => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 12);

// arrays: one item per line (easy to read and compare); objects: indented
function toText(data) {
  if (Array.isArray(data)) return data.length ? `[\n${data.map(o => ' ' + JSON.stringify(o)).join(',\n')}\n]\n` : '[]\n';
  return JSON.stringify(data, null, 2) + '\n';
}

// Write a plan file. If an older, different version is there, copy it to plan/old/ first.
// ignore: keys that do not count as a change (e.g. the time stamp of the summary).
// Atomic (a temp file, then rename): a step that reads it while the plan runs never sees half a file.
function writePlanFile(file, data, ignore = []) {
  const text = toText(data);
  const put = () => { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); };
  if (fs.existsSync(file)) {
    const oldText = fs.readFileSync(file, 'utf8');
    const strip = t => { try { const o = JSON.parse(t); if (o && !Array.isArray(o)) for (const k of ignore) delete o[k]; return JSON.stringify(o); } catch { return t; } };
    if (oldText === text || strip(oldText) === strip(text)) {
      if (oldText !== text) put();
      return false;
    }
    const dir = path.join(path.dirname(file), 'old');
    fs.mkdirSync(dir, { recursive: true });
    const base = path.basename(file, '.json');
    let dest = path.join(dir, `${base}.${fileStamp()}.json`);
    for (let n = 2; fs.existsSync(dest); n++) dest = path.join(dir, `${base}.${fileStamp()}-${n}.json`);
    fs.copyFileSync(file, dest);
  }
  put();
  return true;
}

function logger(dir, onLog) {
  const file = path.join(dir, 'log.txt');
  return msg => {
    try { fs.appendFileSync(file, `${localTime()} [plan] ${msg}\n`); } catch { /* cannot write the log: still go on */ }
    if (onLog) onLog(msg);
  };
}

// pictures or clips already made from the timeline? then it must not change under them
function madeAssets(dir) {
  return ['avatar', 'images', 'stock', 'final'].some(d => {
    try { return fs.readdirSync(path.join(dir, d)).some(f => /\.(mp4|mov|webm|png|jpe?g|webp)$/i.test(f)); }
    catch { return false; }
  });
}

function normOnly(only) {
  if (!only) return null;
  const list = (Array.isArray(only) ? only : String(only).split(',')).map(s => String(s).trim().toLowerCase()).filter(Boolean);
  for (const s of list) if (!STEPS.includes(s)) throw new Error(`unknown step "${s}" (use ${STEPS.join(', ')})`);
  return list.length ? new Set(list) : null;
}

// Every setting with its default. Order: function options > input.json > env > default.
function settings(input, opts, env) {
  const extra = (input.plan && typeof input.plan === 'object') ? input.plan : {};   // optional, see README
  const { share, warnings } = T.readRatio(opts.ratio || input.ratio);
  const images = (input.images && typeof input.images === 'object') ? input.images : {};
  const canvas = (input.canvas && typeof input.canvas === 'object') ? input.canvas : {};
  const cfg = {
    share, warnings,
    multiple: /^multi/i.test(String(opts.imagesMode || images.mode || 'single')),
    style: String(opts.style ?? images.style ?? '').trim(),
    // a reference channel's look (docs/CONTRACT.md "Reference channel"): the one style line of every picture
    styleLine: String(opts.styleLine ?? extra.styleLine ?? (input.reference && input.reference.look) ?? '').trim(),
    frame: P.frameLabel(canvas.width, canvas.height),
    fps: Number(canvas.fps) > 0 ? Number(canvas.fps) : 30,
    hook: { ...(extra.hook || {}), ...(opts.hook || {}) },
    shot: { ...(extra.shot || {}), ...(opts.shot || {}) },
    // 8 s (was 12, 29 Nov: "zyada lambe clips na hon"): a longer sentence is cut at its best comma first
    maxSentenceSeconds: Number(opts.maxSentenceSeconds ?? extra.maxSentenceSeconds) || 8,
    // "A new picture every N s" (multiple mode): plan.subSeconds, default 3; at most plan.maxSubs pictures per slot
    subSeconds: Number(opts.subSeconds ?? extra.subSeconds ?? images.subSeconds) || 3,
    maxSubs: Math.min(10, Math.max(1, Math.floor(Number(opts.maxSubs ?? extra.maxSubs) || 6))),
    provider: opts.provider || extra.provider || env.PLAN_PROVIDER || 'auto',
    model: opts.model || extra.model || env.PLAN_MODEL || '',
  };
  // "My own number of seconds" for pictures (29 Nov): image parts are 4-6 s, so a slower pace (8 s, 10 s) gets image
  // parts long enough to hold one picture of that length; a set plan.shot.imageMin / imageMax still wins
  if (cfg.multiple && cfg.subSeconds > 6 && cfg.shot.imageMin == null && cfg.shot.imageMax == null) {
    cfg.shot = { ...cfg.shot, imageMin: cfg.subSeconds, imageMax: Math.round(cfg.subSeconds * 1.5 * 10) / 10 };
  }
  // A followed channel's pace (the screen sends plan.shot): whole sentences are too long for a 3.9 s channel (a 10-minute
  // voice could not get below 4.9 s a part), so a sentence longer than 1.25 x the shortest target is cut at its best
  // comma or pause first (1.25 measured best of 1.25 / 1.5 / 2 on a 1- and a 10-minute voice). Without plan.shot: 12 s.
  if (opts.maxSentenceSeconds == null && extra.maxSentenceSeconds == null && Object.keys(cfg.shot).length) {
    const t = T.shotSeconds(cfg.shot);
    cfg.maxSentenceSeconds = Math.min(12, Math.max(4, Math.round(12.5 * Math.min(t.image, t.stock, t.avatar)) / 10));
  }
  return cfg;
}
// shortest stock clip inside a slot: 2.5 s (at 4 s, 5-7 s stock slots could never change clip at a sentence end), or a
// followed channel's smaller minimum; with a channel's stock pace a clip only changes where that brings it closer to the pace
const stockMin = cfg => (Number(cfg.shot.stockClipMin) > 0 ? Number(cfg.shot.stockClipMin)
  : Math.min(2.5, Number(cfg.shot.minSeconds) > 0 ? Number(cfg.shot.minSeconds) : 2.5));
const stockPace = cfg => (cfg.shot.stockMin != null || cfg.shot.stockMax != null ? T.shotSeconds(cfg.shot).stock : 0);
// every stock part as its own unit for the keyword AI (ids 0..n-1), with the slot it belongs to
function stockUnits(stockSlots, nar, cfg) {
  return stockSlots.flatMap(s => S.stockParts(s, nar.sentences, nar.tokens, { minSeconds: stockMin(cfg), target: stockPace(cfg) }).map(p => ({ ...p, slot: s.i })))
    .map((p, k) => ({ ...p, i: k }));
}

function prepare(jobDir, opts) {
  const dir = path.resolve(String(jobDir || ''));
  if (!jobDir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`job folder not found: ${jobDir}`);
  const input = N.readJson(path.join(dir, 'input.json')) || {};
  // keys: opts.env (or process.env + .env), plus opts.keys { OPENROUTER_API_KEY: ... },
  // plus opts.apiKey for the chosen opts.provider (what the settings screen hands over)
  const env = { ...(opts.env || L.loadEnv()), ...(opts.keys || {}) };
  const pid = String(opts.provider || '').toLowerCase();
  if (opts.apiKey && L.PROVIDERS[pid]) env[L.PROVIDERS[pid].keyName] = String(opts.apiKey).trim();
  const cfg = settings(input, opts, env);
  const nar = N.loadNarration(dir, { fps: cfg.fps, maxSentenceSeconds: cfg.maxSentenceSeconds, audio: opts.audioSeconds });
  return { dir, input, env, cfg, nar };
}

const pct = o => `avatar ${o.avatar}% / images ${o.images}% / stock ${o.stock}%`;

// The AI for prompts and searches, or null (the free basic path). 'auto' = the owner's free-first order (llm.js CHAIN);
// its paid last step only with opts.allowPaid (the user's yes).
function aiClient(cfg, env, opts, say) {
  const client = L.createClient({ provider: cfg.provider, model: cfg.model, env, mock: opts.mockLlm, fetchImpl: opts.fetchImpl, log: say,
    webAsk: opts.webAsk, noWeb: !!opts.env && !opts.webAsk, allowPaid: opts.allowPaid === true, signal: opts.signal,   // noWeb: tests give their own env
    webAccounts: opts.webAccounts, webHedgeMs: opts.webHedgeMs, chainHedgeMs: opts.chainHedgeMs });                   // test knobs
  if (client && opts.madeClients) opts.madeClients.push(client);
  if (client && client.name === 'auto') say(`ai: ${client.label}${opts.allowPaid === true ? '' : ' (DeepSeek V4 Pro is off: it costs money and needs your yes)'}`);
  else if (client) say(`ai: ${client.label} (${client.model}) ${client.name === L.WEB.id ? 'for free' : "with the user's own key"}`);
  else {
    const p = String(cfg.provider).toLowerCase();
    const why = p === 'none' ? 'switched off'
      : p === 'auto' ? 'no ready Gmail account, no GEMINI_API_KEY, and DeepSeek V4 Pro needs OPENROUTER_API_KEY and your yes'
      : L.PROVIDERS[p] ? `no ${L.PROVIDERS[p].keyName} found`
        : `no AI key found (${L.AUTO_ORDER.map(x => L.PROVIDERS[x].keyName).join(', ')})`;
    say(`ai: ${why} - using the free basic keywords and prompts`);
  }
  return client;
}

// ------------------------------------------------------------
//  plan(jobDir, opts) → summary (also written to plan/summary.json)
//  opts (all optional):
//    only        'timeline' | 'keywords' | 'prompts' or a list: run just these steps
//    provider    'auto' (default: the first key found of openrouter, openlux, gemini, openai; none = free basic)
//                | 'openrouter' | 'openlux' | 'gemini' | 'openai' | 'none'
//    model       model id (see providers()), or "id1,id2" to try in order
//    apiKey      the key for `provider` (from the settings screen);  keys: { OPENROUTER_API_KEY: ..., ... }
//    force       rebuild the timeline even if pictures/clips were already made from it
//    ratio       { avatar, images, stock } instead of input.json's (this run only)
//    imagesMode  'single' | 'multiple' instead of input.json's;  style: text instead of images.style
//    onLog(msg)  called for every progress line (the CLI prints them)
//    onTimeline(slots)  called once plan/timeline.json is final, before the first AI call (the avatar can start then)
//    env         keys object instead of process.env + .env;  mockLlm / fetchImpl: for tests
// ------------------------------------------------------------
// 30 Nov: a run returns only once every Gmail account it used is free again (a stopped race / hedge loser closes its
// chat first), so the next step (images) never finds the accounts still locked by the plan
const releasing = fn => async (jobDir, opts = {}, ...rest) => {
  const madeClients = [];
  try { return await fn(jobDir, { ...opts, madeClients }, ...rest); }
  finally { await Promise.all(madeClients.map(c => c.release && c.release())); }
};

const plan = releasing(planSteps);
async function planSteps(jobDir, opts = {}) {
  const only = normOnly(opts.only);
  const { dir, env, cfg, nar } = prepare(jobDir, opts);
  const say = logger(dir, opts.onLog);
  const want = step => !only || only.has(step);
  const planDir = path.join(dir, 'plan');
  fs.mkdirSync(planDir, { recursive: true });
  const files = {};
  for (const f of [...STEPS, 'style', 'summary']) files[f] = path.join(planDir, `${f}.json`);
  const warnings = [...cfg.warnings, ...nar.warnings];
  warnings.forEach(w => say(`note: ${w}`));

  // ---- 1) timeline ----
  const existing = N.readJson(files.timeline);
  const haveOld = Array.isArray(existing) && existing.length > 0 && T.checkCoverage(existing).length === 0;
  const locked = haveOld && madeAssets(dir) && !opts.force;
  let slots, timelineState;
  if (haveOld && (locked || !want('timeline'))) {
    slots = existing;
    timelineState = locked ? 'kept (pictures or clips were already made from it)' : 'kept';
    if (locked && want('timeline')) say('timeline: kept the existing one, because pictures or clips were already made from it (force = rebuild, then remake them)');
    const off = T.checkCoverage(slots, nar.total);
    if (off.length) { const w = `the kept timeline does not fit the current voice: ${off.join('; ')}`; warnings.push(w); say(`note: ${w}`); }
  } else {
    slots = T.buildSlots(nar.sentences, { share: cfg.share, hook: cfg.hook, shot: cfg.shot, tokens: nar.tokens, fps: cfg.fps })
      .map(({ a, b, ...s }) => s);
    const problems = T.checkCoverage(slots, nar.total);
    if (problems.length) throw new Error(`timeline check failed: ${problems.join('; ')}`);
    writePlanFile(files.timeline, slots);
    timelineState = 'made';
  }
  // the timeline is final here (fillHoles later only turns stock slots into pictures): the avatar step may start now,
  // while the AI writes the searches and prompts (29 Nov, "full fast")
  if (typeof opts.onTimeline === 'function') {
    try { opts.onTimeline(slots); } catch (e) { say(`note: the timeline callback failed (${e.message})`); }
  }
  const tsum = T.summarize(slots, cfg.share);
  const covered = T.checkCoverage(slots, nar.total).length === 0;
  say(`timeline: ${tsum.slots} slots, ${tsum.seconds.toFixed(1)} s, ${covered ? 'every second covered' : 'NOT covering the whole voice'}`);
  say(`   asked  ${pct(tsum.asked)}`);
  say(`   got    ${pct(tsum.got)}   (counts: ${tsum.count.avatar} avatar, ${tsum.count.images} images, ${tsum.count.stock} stock)`);
  // a very short voice cannot always hold the split (no part under the minimum length): say so plainly
  if (tsum.maxDiff > 2) {
    const w = `the mix came out ${pct(tsum.got)}, up to ${tsum.maxDiff} points from the asked one: this voice (${Math.round(tsum.seconds)} s) is too short for this split, because no part is shorter than ${Number(cfg.shot.minSeconds) > 0 ? Number(cfg.shot.minSeconds) : 4} s`;
    warnings.push(w);
    say(`note: ${w}`);
  }

  // ---- 2 + 3) keywords and prompts ----
  const stockSlots = slots.filter(s => s.kind === 'stock');
  const imageSlots = slots.filter(s => s.kind === 'image');
  // with a locked timeline only missing files are made, unless a step is asked for by name
  const doStep = step => want(step) && (!locked || (only && only.has(step)) || !fs.existsSync(files[step]));
  const doKeywords = doStep('keywords');
  const doPrompts = doStep('prompts');
  const needAi = (doKeywords && stockSlots.length > 0) || (doPrompts && imageSlots.length > 0);
  const client = needAi ? aiClient(cfg, env, opts, say) : null;
  const fullText = nar.sentences.map(s => s.text).join(' ');
  const ctx = B.analyse(fullText);

  // the shared look (style.json): made once, reused while narration + style + frame + the rules stay the same
  // (P.RULES changes when the style rules change, so an old style.json with an invented narrator is made again)
  // a reference channel's look (plan.styleLine / reference.look) becomes the style line of every call
  let bible = P.withReference(P.basicBible(ctx, cfg.style), cfg.styleLine);
  if (needAi) {
    const sig = hash(`${fullText}|${cfg.style}|${cfg.frame}|${P.RULES}|${cfg.styleLine}`);
    const old = N.readJson(files.style);
    if (old && old.sig === sig && (old.src === 'llm' || !client) && !opts.force) bible = P.withReference(old, cfg.styleLine);
    else {
      bible = P.withReference(await P.makeBible({ client, text: fullText, style: cfg.style, frame: cfg.frame, ctx, log: say }), cfg.styleLine);
      bible.sig = sig;
      writePlanFile(files.style, bible);
      say(`style: ${bible.src === 'llm' ? 'made by the AI' : 'basic'} - "${bible.look}"${cfg.styleLine ? ` - reference look: "${cfg.styleLine}"` : ''}`);
    }
  } else {
    const old = N.readJson(files.style);
    if (old && old.look) bible = P.withReference(old, cfg.styleLine);
  }

  const counts = list => ({ count: list.length, llm: list.filter(x => x.src === 'llm').length, basic: list.filter(x => x.src !== 'llm').length });
  let kwInfo = { state: 'not changed' }, prInfo = { state: 'not changed' };
  // keywords and prompts do not need each other: they are asked at the same time (Gemini web: on two accounts)
  const [keywords, prompts] = await Promise.all([
    doKeywords ? K.makeKeywords(stockUnits(stockSlots, nar, cfg), { client, bible, ctx, log: say }) : null,
    doPrompts ? P.makePrompts(imageSlots, {
      tokens: nar.tokens, multiple: cfg.multiple, client, bible, ctx,
      frame: cfg.frame, fps: cfg.fps, subSeconds: cfg.subSeconds, maxSubs: cfg.maxSubs, log: say,
    }) : null,
  ]);
  if (doKeywords) {
    // one entry per stock slot; "parts" = one clip per sentence (part 0's search is also the slot's own, for older readers)
    const units = stockUnits(stockSlots, nar, cfg);
    const bySlot = stockSlots.map(s => {
      const parts = units.map((u, k) => ({ u, kw: keywords[k] })).filter(x => x.u.slot === s.i)
        .map(({ u, kw }) => ({ sub: u.sub, start: u.start, end: u.end, dur: u.dur, query: kw.query, alt: kw.alt, src: kw.src }));
      return { i: s.i, query: parts[0].query, alt: parts[0].alt, src: parts[0].src, parts };
    });
    writePlanFile(files.keywords, bySlot);
    const nParts = bySlot.reduce((a, k) => a + k.parts.length, 0);
    kwInfo = { state: 'made', ...counts(bySlot), parts: nParts };
    say(`keywords: ${bySlot.length} stock slots, ${nParts} clips (a clip changes only where a sentence ends; ${counts(keywords).llm} by the AI, ${counts(keywords).basic} basic)`);
  }
  if (doPrompts) {
    writePlanFile(files.prompts, prompts);
    prInfo = { state: 'made', mode: cfg.multiple ? 'multiple' : 'single', imageSlots: imageSlots.length, ...counts(prompts) };
    say(`prompts: ${prompts.length} pictures for ${imageSlots.length} image slots (${prInfo.mode}; ${prInfo.llm} by the AI, ${prInfo.basic} basic)`);
  }

  let ai = null;
  if (client) {
    const u = client.usage;
    const est = L.priceUsd(client.model, u.inTokens, u.outTokens, client.name);
    ai = {
      provider: client.name, model: client.model, calls: u.calls, inTokens: u.inTokens, outTokens: u.outTokens,
      costUsd: u.exact ? Math.round(u.costUsd * 1e6) / 1e6 : u.costUsd > 0 ? Math.round(u.costUsd * 1e6) / 1e6 : est != null ? Math.round(est * 1e6) / 1e6 : null,
      costNote: u.exact ? 'the Gmail accounts and the Gemini key are free; only DeepSeek V4 Pro costs (reported or list price)'
        : u.costUsd > 0 ? `reported by ${client.label}` : client.name === 'gemini' ? 'list price; $0 on the Gemini free tier' : 'list price estimate',
      used: client.used,
      accounts: client.accounts && client.accounts.length ? client.accounts : undefined,   // the Gmail accounts that answered
      stopped: client.dead || undefined,
    };
    say(`ai: ${u.calls} calls, ${u.inTokens} tokens in, ${u.outTokens} out${ai.costUsd != null ? `, about $${ai.costUsd} (${ai.costNote})` : ''}`);
    // say plainly why the pictures and searches came from the free path (a dead key, no credits, no internet)
    if (client.dead) say(`ai: stopped - ${client.dead} The free basic keywords and prompts were used instead.`);
  }

  const summary = {
    job: path.basename(dir),
    madeAt: localTime(),
    narration: { source: nar.source, sentences: nar.sentences.length, seconds: r3(nar.total) },
    timeline: { state: timelineState, covered, ...tsum },
    keywords: kwInfo,
    prompts: prInfo,
    look: bible.look,
    ai,
    warnings,
  };
  writePlanFile(files.summary, summary, ['madeAt']);
  return summary;
}

// A hole's pictures: one about every `ideal` seconds, none longer than maxPart. The render shows a slot's pictures for
// equal times, so the cuts are even (on frames); each part gets the words spoken in it.
function holeParts(slot, tokens, { fps = 30, ideal = 3, maxPart = 4.3 } = {}) {
  // shortcut: at most 10 pictures (ids a-j), so a stock slot over 10 x maxPart (43 s) keeps longer pictures
  const n = Math.min(P.LETTERS.length, Math.max(S.subCount(slot.dur, ideal, P.LETTERS.length), Math.ceil(slot.dur / maxPart - 1e-6)));
  const cuts = Array.from({ length: n + 1 }, (_, k) => (k === 0 ? slot.start : k === n ? slot.end : Math.round((slot.start + (slot.dur * k) / n) * fps) / fps));
  return cuts.slice(0, -1).map((a, k) => {
    const b = cuts[k + 1];
    const words = (tokens || []).filter(t => { const m = (t.start + t.end) / 2; return m >= a && m < b; }).map(t => t.w).join(' ');
    return { sub: k, start: r3(a), end: r3(b), dur: r3(b - a), text: words || slot.text };
  });
}

// ------------------------------------------------------------
//  fillHoles(jobDir, { slots, onLog, allowPaid, signal }) → { added, skipped }
//  The owner (29 Nov): a stock slot that ended without a clip held one picture for 16-20 s; "3.6 second ek image".
//  slots = ids of stock slots without a clip. Each becomes an image slot (timeline kind 'image', wasStock: true) with a
//  new picture about every plan.subSeconds, none longer than plan.shot.imageMax (else 1.2 x subSeconds). Prompts for
//  the words of each part, in the job's look (plan/style.json), with the same rules and the same free-first AI as plan();
//  the basic prompts when no AI answers. Writes plan/prompts.json, plan/timeline.json, plan/summary.json (mix asked vs
//  got, "holes"). A slot already filled is skipped: a second run changes nothing.
//  A slot with backup rows (backupPrompts) that still fit its parts uses them as they are: no AI, they lose "backup".
//  Backup rows of every other slot (its clip was found) are removed. slots: [] = only that clean-up.
//  added: [{ id: '2_0' (the images key: img_2_0.png), slot, sub, start, end, dur, text, prompt, src: 'llm' | 'basic' }]
//  skipped: [{ slot, why }]. Tests may also pass env / fetchImpl / webAsk / mockLlm / audioSeconds, as for plan().
//
//  backupPrompts(jobDir, { onLog, allowPaid, signal }) → { added, skipped }
//  29 Nov, "speed barhane jitna ho sake": while the stock step searches, the same rows for every stock slot that has none
//  yet go into plan/prompts.json with backup: true, so the images part makes those pictures early and a failed slot
//  flips at once. timeline.json and summary.json are not touched. A stopped run (signal) throws and writes nothing.
// ------------------------------------------------------------
const fillHoles = releasing((jobDir, opts) => holes(jobDir, opts, false));
const backupPrompts = releasing((jobDir, opts) => holes(jobDir, opts, true));

async function holes(jobDir, opts, asBackup) {
  const { dir, env, cfg, nar } = prepare(jobDir, opts);
  const say = logger(dir, opts.onLog);
  const file = f => path.join(dir, 'plan', `${f}.json`);
  const timeline = N.readJson(file('timeline'));
  if (!Array.isArray(timeline) || !timeline.length) throw new Error('plan/timeline.json is missing: run the plan first');
  const prompts = N.readJson(file('prompts')) || [];
  const want = asBackup ? timeline.filter(s => s.kind === 'stock').map(s => s.i) : [...new Set((opts.slots || []).map(Number))];
  const list = [], skipped = [];
  for (const id of want) {
    const s = timeline.find(x => x.i === id);
    const filled = s && s.kind === 'image' && s.wasStock;
    if (s && (s.kind === 'stock' || (filled && !prompts.some(p => Number(p.i) === id)))) list.push(s);
    else skipped.push({ slot: id, why: !s ? 'no such slot' : filled ? 'already filled' : `not a stock slot (${s.kind})` });
  }
  const maxPart = Number(cfg.shot.imageMax) > 0 ? Number(cfg.shot.imageMax) : Math.round(cfg.subSeconds * 12) / 10;
  const parts = new Map(list.map(s => [s.i, holeParts(s, nar.tokens, { fps: cfg.fps, ideal: cfg.subSeconds, maxPart })]));
  // a slot's backup rows, when they still fit its parts (same pictures, same times); else null
  const fromBackup = s => {
    const mine = prompts.filter(r => r.backup && Number(r.i) === s.i);
    const rows = parts.get(s.i).map(p => mine.find(r => r.sub === p.sub && r.start === p.start && r.end === p.end));
    return rows.every(Boolean) && mine.length === rows.length ? rows : null;
  };
  const ready = list.filter(fromBackup);
  if (asBackup) ready.forEach(s => skipped.push({ slot: s.i, why: 'backup ready' }));
  const ask = list.filter(s => !ready.includes(s));
  const ids = new Set(list.map(s => s.i));
  const stale = asBackup ? [] : prompts.filter(r => r.backup && !ids.has(Number(r.i)));   // their slots got a clip
  const bySlotSub = (x, y) => Number(x.i) - Number(y.i) || (x.sub ?? 0) - (y.sub ?? 0);
  if (asBackup ? !ask.length : !list.length) {
    if (stale.length) {
      writePlanFile(file('prompts'), prompts.filter(r => !r.backup));
      say(`holes: ${stale.length} backup pictures dropped (their stock slots got a clip)`);
    } else if (skipped.length) say(`${asBackup ? 'backup' : 'holes'}: nothing to do (${skipped.map(x => `slot ${x.slot}: ${x.why}`).join('; ')})`);
    return { added: [], skipped };
  }

  for (const s of asBackup ? ask : list) {
    const n = parts.get(s.i).length;
    say(`${asBackup ? `backup: stock slot ${s.i} (${s.dur.toFixed(1)} s) gets ` : `holes: stock slot ${s.i} (${s.dur.toFixed(1)} s) has no clip - `}${n} picture${n === 1 ? '' : 's'} of about ${(s.dur / n).toFixed(1)} s${!asBackup && ready.includes(s) ? ' (from the backup)' : ''}`);
  }
  let client = null, made = [];
  if (ask.length) {
    const ctx = B.analyse(nar.sentences.map(s => s.text).join(' '));
    const style = N.readJson(file('style'));
    const bible = P.withReference(style && style.look ? style : P.basicBible(ctx, cfg.style), cfg.styleLine);
    client = aiClient(cfg, env, opts, say);
    made = await P.makePrompts(ask, { tokens: nar.tokens, multiple: true, client, bible, ctx, frame: cfg.frame, fps: cfg.fps,
      log: say, partsOf: s => parts.get(s.i) });
  }
  if (opts.signal && opts.signal.aborted) throw opts.signal.reason || new Error('stopped');   // nothing written
  const toAdded = p => ({ id: `${p.i}_${p.sub}`, slot: p.i, sub: p.sub, start: p.start, end: p.end, dur: p.dur,
    text: parts.get(p.i)[p.sub].text, prompt: p.prompt, src: p.src });
  const now = N.readJson(file('prompts')) || prompts;     // read again: the AI took a while
  if (asBackup) {
    const askIds = new Set(ask.map(s => s.i));
    writePlanFile(file('prompts'), [...now.filter(r => !askIds.has(Number(r.i))), ...made.map(p => ({ ...p, backup: true }))].sort(bySlotSub));
    say(`backup: ${made.length} pictures for ${ask.length} stock slots, used only where a slot finds no clip (${made.filter(p => p.src === 'llm').length} by the AI)`);
    return { added: made.map(toAdded), skipped };
  }
  made = [...ready.flatMap(fromBackup).map(({ backup, ...r }) => r), ...made].sort(bySlotSub);
  const rows = [...now.filter(p => !ids.has(Number(p.i)) && !p.backup), ...made].sort(bySlotSub);
  writePlanFile(file('prompts'), rows);
  const slots = timeline.map(s => (ids.has(s.i) ? { ...s, kind: 'image', wasStock: true } : s));
  writePlanFile(file('timeline'), slots);
  const tsum = T.summarize(slots, cfg.share);
  const all = slots.filter(s => s.wasStock).map(s => s.i);
  const pics = rows.filter(p => all.includes(Number(p.i)));
  const summary = N.readJson(file('summary'));
  if (summary) {
    summary.madeAt = localTime();
    summary.timeline = { ...summary.timeline, ...tsum };
    summary.holes = { slots: all, pictures: pics.length, llm: pics.filter(p => p.src === 'llm').length, basic: pics.filter(p => p.src !== 'llm').length,
      maxSeconds: maxPart, note: 'stock slots without a clip, shown as pictures instead' };
    if (client) summary.holes.ai = { calls: client.usage.calls, costUsd: Math.round(client.usage.costUsd * 1e6) / 1e6, used: client.used };
    writePlanFile(file('summary'), summary, ['madeAt']);
  }
  const added = made.map(toAdded);
  say(`holes: ${list.length} stock slots are pictures now (${added.length} pictures, ${ready.length} slots from the backup, ${ask.length} asked${stale.length ? `; ${stale.length} backup pictures dropped` : ''}); mix now ${pct(tsum.got)}, asked ${pct(tsum.asked)}`);
  return { added, skipped };
}

// ------------------------------------------------------------
//  estimate(jobDir, opts) → how many AI calls and roughly what they cost.
//  Calls nothing and writes nothing (the screen can show it before the user agrees).
// ------------------------------------------------------------
function estimate(jobDir, opts = {}) {
  const { cfg, nar } = prepare(jobDir, opts);
  const slots = T.buildSlots(nar.sentences, { share: cfg.share, hook: cfg.hook, shot: cfg.shot, tokens: nar.tokens, fps: cfg.fps });
  const stock = stockUnits(slots.filter(s => s.kind === 'stock'), nar, cfg);
  const images = slots.filter(s => s.kind === 'image').map(s => ({
    ...s,
    parts: (cfg.multiple ? S.splitSlot(s, nar.tokens, { fps: cfg.fps, ideal: cfg.subSeconds, max: cfg.maxSubs }) : [{ sub: 0, text: s.text }])
      .map(p => ({ ...p, id: cfg.multiple ? `${s.i}${P.LETTERS[p.sub]}` : String(s.i) })),
  }));
  const fullText = nar.sentences.map(s => s.text).join(' ');
  const bible = P.withReference(P.basicBible(B.analyse(fullText), cfg.style), cfg.styleLine);
  const MARGIN = 250;                                   // the real style block is a bit longer than the basic one
  let calls = 0, inTokens = 0, outTokens = 0;
  if (stock.length || images.length) { calls++; inTokens += L.tokensOf(P.bibleMessage(fullText, cfg.style, cfg.frame)) + 60; outTokens += 400; }
  let group = [], n = 0;
  const flush = () => { if (!group.length) return; calls++; inTokens += L.tokensOf(P.promptsMessage(group, bible, cfg.multiple)) + MARGIN; group = []; n = 0; };
  for (const s of images) { if (group.length && n + s.parts.length > P.BATCH) flush(); group.push(s); n += s.parts.length; outTokens += s.parts.length * 75; }
  flush();
  for (let k = 0; k < stock.length; k += K.BATCH) { calls++; inTokens += L.tokensOf(K.userMessage(stock.slice(k, k + K.BATCH), bible)) + MARGIN; }
  outTokens += stock.length * 35;
  const pictures = images.reduce((a, s) => a + s.parts.length, 0);
  // the price of this job with every pick of every provider (recommended / cheapest / most accurate)
  const costs = [];
  for (const p of L.providers()) {
    for (const m of p.models) {
      const usd = L.priceUsd(m.id, inTokens, outTokens, p.id);
      costs.push({ provider: p.id, providerName: p.name, model: m.id, label: m.label, tags: m.tags, tagText: m.tagText,
        usd: usd == null ? null : Math.round(usd * 1e5) / 1e5 });
    }
  }
  return {
    seconds: r3(nar.total), stockSlots: new Set(stock.map(u => u.slot)).size, stockClips: stock.length, imageSlots: images.length, pictures,
    calls, inTokens, outTokens, costs,
    note: 'rough numbers; the Gemini free tier costs $0; GPT-5 and Gemini 3 also spend some "thinking" tokens; '
      + 'a failed call is retried (up to 3 times), which can add a little',
  };
}

module.exports = {
  plan, estimate, fillHoles, backupPrompts,
  // for the settings screen: provider + model choice, key test, all models of a provider
  providers: L.providers, testKey: L.testKey, checkKey: L.checkKey, listModels: L.listModels,
  // building blocks, for the main tool or other parts
  loadNarration: N.loadNarration, parseSrt: N.parseSrt, buildSlots: T.buildSlots, summarize: T.summarize,
  checkCoverage: T.checkCoverage, readRatio: T.readRatio, simulate: T.simulate, splitSlot: S.splitSlot,
  createClient: L.createClient,
};
