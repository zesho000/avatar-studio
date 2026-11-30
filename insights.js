'use strict';
// Insights (owner, 30 Nov 2026: "cost, production, har ek cheez track kar saku"): what the videos cost and how fast they are
// made, counted from what each video already wrote: status.json, input.json and log.txt (log lines are local time).
// Each video also leaves ONE small record in data/insights/<id>.json (the ledger), so a video whose working folder was
// deleted ("Move to folder") still counts. Nothing here writes into a job folder, and nothing here costs money.
//   sync(jobsDir, ledgerDir)                  snapshots every job that changed since the last look
//   snapshotJob(jobDir, ledgerDir)            one job's record (written when it differs from the ledger)
//   report(jobsDir, ledgerDir, { range })     the answer of GET /api/insights (range: today | 7 | 30 | all)
// Money: credits and dollars are never added together. A number the logs do not hold is null ("not recorded"), never 0.
// shortcut: paid web search (Serper, Apify) writes no cost line yet, so stockUsd holds only the AI check; add it when stock logs it.
const fs = require('fs');
const path = require('path');

const STEPS = ['voice', 'plan', 'images', 'avatar', 'stock', 'render'];
const LABELS = { voice: 'Voice and timing', plan: 'Plan, prompts and keywords', images: 'Images', avatar: 'Avatar (HeyGen)', stock: 'Stock data', render: 'Final video' };
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const stampMs = s => { const m = String(s).match(/^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)/); return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : NaN; };
const clockSeconds = s => { const m = String(s).match(/^(\d+):(\d\d)(?::(\d\d))?\b/); return m ? (m[3] !== undefined ? +m[1] * 3600 + +m[2] * 60 + +m[3] : +m[1] * 60 + +m[2]) : null; };
const num = s => Number(String(s).replace(/,/g, ''));
const sum = (rows, f) => { const v = rows.map(f).filter(x => typeof x === 'number'); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
const usd = n => (n === null ? null : Math.round(n * 10000) / 10000);

// What one log says. The time of a video is its LAST start before it was first ready: a video that failed, was stopped and
// went on later is measured from the run that finished it, not from the first try. A "redo" afterwards does not change it.
function readLog(text) {
  const o = { started: null, ready: null, stepsReady: {}, planUsd: 0, stockUsd: 0, aiCalls: 0, images: 0, byAccount: {}, envato: 0, redone: false, clips: null, avatar: null, bySource: null, pictureSlots: null };
  const SRC_KEY = { envato: 'envato', youtube: 'youtube', dailymotion: 'dailymotion', apify: 'apify', serper: 'serper', pexels: 'pexels', pixabay: 'pixabay', 'my clips': 'library' };
  for (const line of String(text).split('\n')) {
    const m = line.match(/^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) \[(\w+)\] (.*)$/); if (!m) continue;
    const [, stamp, tag, msg] = m;
    if (tag === 'job') {
      if (/^redo:/.test(msg)) o.redone = true;
      else if (/^started\b/.test(msg)) { if (o.ready === null) { o.started = stampMs(stamp); o.stepsReady = {}; } }
      else if (o.ready === null && o.started !== null) {
        const d = msg.match(/^(voice|plan|images|avatar|stock|render): (?:done|warning)\b/);
        if (d && !(d[1] in o.stepsReady)) o.stepsReady[d[1]] = Math.max(0, Math.round((stampMs(stamp) - o.started) / 1000));
        else if (/^done:/.test(msg)) o.ready = stampMs(stamp);
      }
      const c = msg.match(/^stock: (?:done|warning), (\d+) of (\d+) clips/); if (c) o.clips = [+c[1], +c[2]];
      const a = msg.match(/^avatar: done, (\d+) of \d+ avatar clips(?:, (\d+) HeyGen credits?)?/); if (a) o.avatar = { clips: +a[1], credits: a[2] === undefined ? null : +a[2] };
    } else if (tag === 'plan') {
      const a = msg.match(/^ai: (\d+) calls?(?:.*?about \$([\d.]+))?/);
      if (a) { o.aiCalls += +a[1]; o.planUsd += a[2] ? +a[2] : 0; }
    } else if (tag === 'stock') {
      const c = msg.match(/^AI check: .*\$([\d.]+)\s*$/); if (c) o.stockUsd += +c[1];
      if (/^Envato: licensing\b/.test(msg)) o.envato++;
      // "clips by source: Envato N, YouTube N, ...; pictures used for M slot(s)" (owner, 30 Nov 2026)
      const bs = msg.match(/^clips by source: (.+); pictures used for (\d+) slot/);
      if (bs) {
        o.bySource = { library: 0, envato: 0, youtube: 0, dailymotion: 0, serper: 0, apify: 0, pexels: 0, pixabay: 0 };
        for (const [, name, n] of bs[1].matchAll(/([A-Za-z][A-Za-z ]*?) (\d+)(?=,|$)/g)) { const k = SRC_KEY[name.trim().toLowerCase()]; if (k) o.bySource[k] = +n; }
        o.pictureSlots = +bs[2];
      }
    } else if (tag === 'images') {
      const a = msg.match(/^Made \S+ \([^)]*\)(?: with account "([^"]+)")?/);
      if (a) { o.images++; const k = a[1] || 'other'; o.byAccount[k] = (o.byAccount[k] || 0) + 1; }
    }
  }
  return o;
}

// One video as the ledger keeps it.
function record(st, input, log) {
  const step = s => (st.steps && st.steps[s]) || {};
  const warnings = Array.isArray(st.warnings) ? st.warnings : [];
  const mix = /came out as avatar (\d+)% \/ images (\d+)% \/ stock (\d+)%/.exec(warnings.join(' '));
  const r = input && input.ratio;
  const avatarNote = String(step('avatar').note || '');
  const credits = /(\d+) HeyGen credits?/.exec(avatarNote);
  const heygen = step('avatar').state === 'skipped' || (r && r.avatar === 0) ? 0 : credits ? +credits[1] : log.avatar && log.avatar.credits !== null ? log.avatar.credits : null;
  const voice = ((st.cost || {}).items || []).find(i => i.step === 'voice');
  const vc = voice && voice.paid ? /about ([\d,]+) credits?/i.exec(String(voice.amount)) : null;
  const stockNote = /^(\d+) of (\d+) clips/.exec(String(step('stock').note || ''));
  const clips = log.clips || (stockNote ? [+stockNote[1], +stockNote[2]] : null);
  const avatarClips = /^(\d+) of \d+ avatar clips/.exec(avatarNote);
  const made = log.ready !== null ? new Date(log.ready).toISOString() : st.state === 'done' ? st.finished || null : null;
  return {
    v: 1, id: st.id, title: (input && input.title) || String(st.id).replace(/^\d{8}-\d{6}-/, '').replace(/-[0-9a-f]{4}$/, '').replace(/-/g, ' '),
    state: st.state, created: st.created || null, finished: st.finished || null, made,
    videoSeconds: clockSeconds(String(step('render').note || '')),
    makeSeconds: log.started !== null && log.ready !== null ? Math.round((log.ready - log.started) / 1000) : null,
    stepsReady: log.stepsReady,
    heygenCredits: heygen,
    voiceCredits: voice ? (!voice.paid ? 0 : vc ? num(vc[1]) : null) : null,   // the price shown before the video started (the voice part logs no exact number)
    planUsd: usd(log.planUsd), stockUsd: usd(log.stockUsd), aiCalls: log.aiCalls,
    images: log.images, imagesByAccount: log.byAccount,
    avatarClips: avatarClips ? +avatarClips[1] : log.avatar ? log.avatar.clips : 0,
    clipsMade: clips ? clips[0] : null, clipsWanted: clips ? clips[1] : null,
    envatoDownloads: log.envato, bySource: log.bySource, pictureSlots: log.pictureSlots,
    asked: r && typeof r === 'object' ? { avatar: +r.avatar || 0, images: +r.images || 0, stock: +r.stock || 0 } : null,
    cameOut: mix ? { avatar: +mix[1], images: +mix[2], stock: +mix[3] } : null,
    notes: warnings.length, redone: log.redone,
    name: (st.video && st.video.name) || null,
  };
}

function snapshotJob(dir, ledgerDir) {
  const st = readJson(path.join(dir, 'status.json'));
  if (!st || !/^[\w.-]+$/.test(String(st.id || ''))) return null;
  let text = ''; try { text = fs.readFileSync(path.join(dir, 'log.txt'), 'utf8'); } catch { /* a job that never wrote a log */ }
  const rec = record(st, readJson(path.join(dir, 'input.json')) || {}, readLog(text));
  const file = path.join(ledgerDir, `${rec.id}.json`), body = JSON.stringify(rec);
  let same = false; try { same = fs.readFileSync(file, 'utf8') === body; } catch { /* no record yet */ }
  if (!same) {
    fs.mkdirSync(ledgerDir, { recursive: true });
    fs.writeFileSync(`${file}.tmp`, body); fs.renameSync(`${file}.tmp`, file);   // a reader never sees half a record
  }
  return rec;
}

const looked = new Map();   // ledger + job folder → size and time of its three files, to skip a job that did not change
function sync(jobsDir, ledgerDir) {
  let names; try { names = fs.readdirSync(jobsDir); } catch { return 0; }
  let n = 0;
  for (const name of names) {
    const dir = path.join(jobsDir, name);
    const key = ['status.json', 'log.txt', 'input.json'].map(f => { try { const s = fs.statSync(path.join(dir, f)); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } }).join('|');
    if (looked.get(`${ledgerDir}|${dir}`) === key) continue;
    try { if (snapshotJob(dir, ledgerDir)) n++; looked.set(`${ledgerDir}|${dir}`, key); } catch { /* a broken folder: the others still count */ }
  }
  return n;
}

const dayKey = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function report(jobsDir, ledgerDir, { range = '30', now = Date.now(), state } = {}) {
  const span = { today: 1, 7: 7, 30: 30, all: null }[String(range)];
  if (span === undefined) range = '30';
  const days = span === undefined ? 30 : span;
  let from = null;
  if (days) { const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (days - 1)); from = d.getTime(); }
  let all = [];
  try { all = fs.readdirSync(ledgerDir).filter(f => f.endsWith('.json')).map(f => readJson(path.join(ledgerDir, f))).filter(r => r && r.id); } catch { /* no ledger yet */ }
  // a video the tool is making now: what the screen shows (a runner that died reads "stopped"), and a deleted folder cannot be running
  const live = r => {
    if (!['running', 'waiting'].includes(r.state)) return r.state;
    if (!fs.existsSync(path.join(jobsDir, r.id))) return 'stopped';
    try { return (state && state(r.id)) || r.state; } catch { return r.state; }
  };
  const at = r => Date.parse(r.made || r.finished || r.created);
  const rows = all.map(r => ({ ...r, state: live(r), at: at(r) })).sort((a, b) => (b.at || 0) - (a.at || 0));
  const inRange = rows.filter(r => from === null || (r.at >= from && r.at <= now + 86400000));
  const done = inRange.filter(r => r.state === 'done');
  const timed = done.filter(r => typeof r.makeSeconds === 'number');
  const both = timed.filter(r => typeof r.videoSeconds === 'number' && r.videoSeconds > 0);
  const make = sum(timed, r => r.makeSeconds), length = sum(both, r => r.videoSeconds);
  const t = {
    videos: done.length,
    problems: inRange.filter(r => r.state === 'failed' || r.state === 'needs_ok').length,
    stopped: inRange.filter(r => r.state === 'stopped').length,
    running: rows.filter(r => r.state === 'running' || r.state === 'waiting').length,
    videoSeconds: sum(done, r => r.videoSeconds) || 0,
    makeSeconds: make === null ? 0 : make,
    avgMakeSeconds: timed.length ? Math.round(make / timed.length) : null,
    workPerVideoMinute: both.length && length ? Math.round((sum(both, r => r.makeSeconds) / length) * 10) / 10 : null,
    heygenCredits: sum(inRange, r => r.heygenCredits),
    voiceCredits: sum(inRange, r => r.voiceCredits),
    planUsd: usd(sum(inRange, r => r.planUsd)), stockUsd: usd(sum(inRange, r => r.stockUsd)), aiCalls: sum(inRange, r => r.aiCalls) || 0,
    images: sum(inRange, r => r.images) || 0, avatarClips: sum(inRange, r => r.avatarClips) || 0,
    clipsMade: sum(inRange, r => r.clipsMade), clipsWanted: sum(inRange, r => r.clipsWanted),
    envatoDownloads: sum(inRange, r => r.envatoDownloads) || 0,
  };
  // one row per day, oldest first, zeros included (for "all": from the first video, at most 90 days back)
  const times = inRange.map(r => r.at).filter(Number.isFinite), first = times.length ? Math.min(...times) : now;
  const start = from !== null ? from : Math.max(first, now - 89 * 86400000);
  const perDay = {};
  for (const r of inRange) {
    if (!Number.isFinite(r.at)) continue;
    const d = perDay[dayKey(r.at)] || (perDay[dayKey(r.at)] = { videos: 0, videoSeconds: 0, heygenCredits: 0 });
    if (r.state === 'done') { d.videos++; d.videoSeconds += r.videoSeconds || 0; }
    d.heygenCredits += r.heygenCredits || 0;
  }
  const dayRows = [], d = new Date(start);
  d.setHours(0, 0, 0, 0);                                  // from midnight, so today's row is always there
  for (; d.getTime() <= now; d.setDate(d.getDate() + 1)) dayRows.push({ day: dayKey(d.getTime()), ...(perDay[dayKey(d.getTime())] || { videos: 0, videoSeconds: 0, heygenCredits: 0 }) });
  const steps = STEPS.map(s => { const v = done.map(r => r.stepsReady && r.stepsReady[s]).filter(x => typeof x === 'number'); return { step: s, label: LABELS[s], avgSeconds: v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null, videos: v.length }; }).filter(s => s.videos);
  // Does a longer video take proportionally longer? No: a short one has waits that do not shrink with it (the avatar on HeyGen, the
  // AI answer, stock searches). So the time is shown per length group, never as one average of short and long videos together.
  const GROUPS = [['short', 'Under 3 minutes'], ['medium', '3 to 20 minutes'], ['long', 'Over 20 minutes']];
  const lengths = GROUPS.map(([key, label], i) => {
    const g = both.filter(r => (r.videoSeconds < 180 ? 0 : r.videoSeconds <= 1200 ? 1 : 2) === i);
    if (!g.length) return null;
    const took = g.map(r => r.makeSeconds);
    return { key, label, videos: g.length, avgVideoSeconds: Math.round(sum(g, r => r.videoSeconds) / g.length), avgMakeSeconds: Math.round(sum(g, r => r.makeSeconds) / g.length), fastestSeconds: Math.min(...took), slowestSeconds: Math.max(...took) };
  }).filter(Boolean);
  const byAccount = {};
  for (const r of inRange) for (const [k, n] of Object.entries(r.imagesByAccount || {})) byAccount[k] = (byAccount[k] || 0) + n;
  const accounts = Object.entries(byAccount).map(([account, images]) => ({ account, images })).sort((a, b) => b.images - a.images);
  // where the stock clips came from (owner, 30 Nov 2026: "kahan se kitne clips liye"); null when no video recorded it
  const SRC = ['library', 'envato', 'youtube', 'dailymotion', 'serper', 'apify', 'pexels', 'pixabay'];
  const stockSources = { pictures: 0 }; let stockAny = false;
  for (const key of SRC) { let n = 0; for (const r of inRange) if (r.bySource && r.bySource[key]) n += r.bySource[key]; stockSources[key] = n; if (n) stockAny = true; }
  for (const r of inRange) if (typeof r.pictureSlots === 'number') stockSources.pictures += r.pictureSlots;
  const videos = inRange.slice(0, 200).map(r => ({
    id: r.id, title: r.title, state: r.state, made: r.made, videoSeconds: r.videoSeconds, makeSeconds: r.makeSeconds, stepsReady: r.stepsReady || {},
    heygenCredits: r.heygenCredits, voiceCredits: r.voiceCredits, planUsd: r.planUsd, stockUsd: r.stockUsd,
    images: r.images, avatarClips: r.avatarClips, clipsMade: r.clipsMade, clipsWanted: r.clipsWanted, envatoDownloads: r.envatoDownloads,
    bySource: r.bySource || null, pictureSlots: typeof r.pictureSlots === 'number' ? r.pictureSlots : null,
    asked: r.asked, cameOut: r.cameOut, notes: r.notes, redone: r.redone, name: r.name, gone: !fs.existsSync(path.join(jobsDir, r.id)),
  }));
  return { ok: true, range: String(range), from: from === null ? null : new Date(from).toISOString(), generated: new Date(now).toISOString(), totals: t, lengths, days: dayRows, steps, accounts, stockSources: stockAny || stockSources.pictures ? stockSources : null, videos };
}

module.exports = { sync, snapshotJob, report, readLog, record };
