// ============================================================
//  src/job: the "Make video" runner.
//  Takes what the user chose on the screen (input.json), makes the job folder, then runs every part:
//    voice → plan (timeline, then the AI prompts) → images → stock → render, with the avatar (HeyGen) made alongside
//    from the timeline on (NEEDS below), and links the finished video into data/videos/ so the Videos page lists it.
//
//  - Never spends without a yes: when a step would use paid credits, the job stops at "needs_ok" with
//    status.needsOk = { step, note, estimate } until the user approves that step (approve(id, { step })).
//    Free work (Whisper, the basic plan, Gemini in the browser, Pexels/Pixabay, the render) runs without asking.
//  - Progress: <job>/status.json (read it with status(id)), plus "[job]" lines in <job>/log.txt.
//  - Resume: running a job again picks up where it stopped; a finished step is never run again.
//  - One job at a time per process; more jobs wait in a queue.
// ============================================================
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const dataDir = () => path.resolve(process.env.HG_DATA_DIR || path.join(ROOT, 'data'));
const jobsDir = () => path.join(dataDir(), 'jobs');
const videosDir = () => path.join(dataDir(), 'videos');

const STEPS = ['voice', 'plan', 'images', 'stock', 'avatar', 'render'];
const LABELS = {
  voice: 'Voice and timing', plan: 'Plan, prompts and keywords', images: 'Images', stock: 'Stock data',
  avatar: 'Avatar (HeyGen)', render: 'Final video',
};
const CRITICAL = new Set(['voice', 'plan', 'render']);     // without these there is no video
// What each step waits for (owner, 29 Nov 2026: "isko ... fast fast karni hai"). The avatar needs only the voice and the
// plan's timeline, so HeyGen starts while the plan's AI still writes the prompts and keywords, and keeps working while the
// images and the stock clips are made. Images and stock stay one after the other: the stock part's free clip check uses
// the same Gmail accounts the images step takes all of, and the stock step's new pictures need the images part free.
const NEEDS = { voice: [], plan: ['voice'], images: ['plan'], stock: ['images'], avatar: ['timeline'], render: ['stock', 'avatar'] };

// Images and stock clips side by side (owner's yes, 30 Nov 2026). OFF by default since a live job failed with it the same
// day (the images step started while the stock step's AI held a Gmail account, and made 0 of 7 pictures):
// HG_TOGETHER=on switches it on; HG_TOGETHER=auto when this computer can carry both at once: 6 logical cores and 8 GB
// free memory, or 16 GB in all (macOS reports most free memory as cache, 0.3 GB "free" on a 24 GB Mac), and a Gemini key
// or 2 ready Gmail accounts (the images keep one spare for the stock part's clip check).
async function sideBySide(input, parts) {
  const force = String(process.env.HG_TOGETHER || '').toLowerCase();
  if (force !== 'auto') return force === 'on';
  const GB = 2 ** 30;
  if (os.cpus().length < 6 || !(os.freemem() >= 8 * GB || os.totalmem() >= 16 * GB)) return false;
  if (hasKey('GEMINI_API_KEY') || !parts.images || typeof parts.images.listAccounts !== 'function' || typeof parts.images.capacity !== 'function') return true;
  try { return parts.images.capacity(await parts.images.listAccounts({ live: false })).readyAccounts >= 2; } catch { return false; }
}
// Side by side, another part (the stock clip check) may hold a Gmail account for a few seconds: the images wait for it,
// every 3 s and at most 2 minutes, so they start with every ready account. HG_ACCOUNT_POLL_MS: the tests' shorter wait.
async function freeAccounts(ctx) {
  const im = ctx.parts.images;
  if (!im || typeof im.listAccounts !== 'function') return;
  const poll = Number(process.env.HG_ACCOUNT_POLL_MS) || 3000, end = Date.now() + 40 * poll;
  for (let k = 0; Date.now() < end && !ctx.signal.aborted; k++) {
    let busy = 0;
    try { busy = (await im.listAccounts({ live: false })).filter(a => a.status === 'busy').length; } catch { return; }
    if (!busy) return;
    if (k === 0) ctx.line(`waiting for ${plural(busy, 'Gmail account')} another part is using`);
    await new Promise(r => setTimeout(r, poll));
  }
}
const SECRET_FIELD = /^(api_?key|apikey|key|keys|token|password|secret)$/i;
const ID_OK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
const STOPPED_MSG = 'Stopped. Press Continue to pick up where it stopped.';

// ---------- small helpers ----------
const now = () => new Date().toISOString();
const pad = n => String(n).padStart(2, '0');
const stamp = (d = new Date()) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
const clock = s => { const t = Math.max(0, Math.round(Number(s) || 0)); return `${Math.floor(t / 60)}:${pad(t % 60)}`; };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const countWords = t => (String(t || '').trim().match(/\S+/g) || []).length;
const sentence = w => { const s = String(w || '').trim(); return !s || /[.!?]$/.test(s) ? s : `${s}.`; };

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
function writeJson(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, file);
}
function jobLog(dir, line) {
  const d = new Date();                                  // local time, like the other parts' lines in log.txt
  const t = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  try { fs.appendFileSync(path.join(dir, 'log.txt'), `${t} [job] ${line}\n`); } catch { /* the folder may be gone */ }
}
function jobError(code, message, extra = {}) { return Object.assign(new Error(message), { code }, extra); }
const needsOkError = (step, note, estimate) => jobError('NEEDS_OK', note, { step, estimate: estimate || null });
const isAbort = (e, signal) => (signal && signal.aborted) || (e && (e.name === 'AbortError' || e.code === 'ABORT_ERR' || e.code === 'STOPPED'));

// Keys never go into a job folder: drop any field that looks like one, at any depth.
function stripSecrets(v) {
  if (Array.isArray(v)) return v.map(stripSecrets);
  if (!v || typeof v !== 'object') return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) if (!SECRET_FIELD.test(k)) out[k] = stripSecrets(x);
  return out;
}

// Is a key set? Looks at the environment and the git-ignored heygen-tool/.env; never reads a value out.
function hasKey(name) {
  if (process.env[name]) return true;
  try {
    const file = process.env.HG_ENV_FILE || path.join(ROOT, '.env');        // HG_ENV_FILE: the tests point it elsewhere
    const line = fs.readFileSync(file, 'utf8').split(/\r?\n/).find(l => l.trim().startsWith(`${name}=`));
    return !!(line && line.slice(line.indexOf('=') + 1).trim().replace(/^["']|["']$/g, ''));
  } catch { return false; }
}

// The parts, loaded when needed. A part that does not exist yet (the HeyGen part) is null, never a crash.
function tryRequire(rel) {
  try { return require(rel); } catch (e) {
    if (e && e.code === 'MODULE_NOT_FOUND' && String(e.message).includes(`'${rel}'`)) return null;
    throw e;
  }
}
function loadParts(over = {}) {
  const pick = (name, rel) => (Object.prototype.hasOwnProperty.call(over, name) ? over[name] : tryRequire(rel));
  return {
    voice: pick('voice', '../voice'), plan: pick('plan', '../plan'), images: pick('images', '../images'),
    stock: pick('stock', '../stock'), heygen: pick('heygen', '../heygen'), render: pick('render', '../render'),
  };
}
const renderFn = r => (typeof r === 'function' ? r : r && typeof r.render === 'function' ? r.render : null);
const heygenCan = (parts, fn) => !!(parts.heygen && typeof parts.heygen[fn] === 'function');
// The HeyGen voice function may be called makeHeygenVoice or makeVoice (both names were agreed at some point).
const heygenVoiceFn = parts => (heygenCan(parts, 'makeHeygenVoice') ? 'makeHeygenVoice' : heygenCan(parts, 'makeVoice') ? 'makeVoice' : null);
const voiceProvider = input => (input.mode === 'recording' ? 'recording' : (input.voice && input.voice.provider) || 'ai33');

// ---------- the job folder ----------
function newId(input) {
  const source = input.mode === 'recording' && !input.script
    ? path.basename(String(input.recording || 'recording')).replace(/\.[^.]+$/, '')
    : String(input.script || 'video');
  const slug = source.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .split('-').filter(Boolean).slice(0, 7).join('-').slice(0, 48) || 'video';
  return `${stamp()}-${slug}-${crypto.randomBytes(2).toString('hex')}`;
}

function resolveDir(idOrDir, opts = {}) {
  const s = String(idOrDir || '');
  if (!s) throw jobError('NO_JOB', 'No job given.');
  if (ID_OK.test(s) && !s.includes('/') && !s.includes('\\')) {
    const dir = path.join(opts.jobsDir || jobsDir(), s);
    if (!fs.existsSync(dir)) throw jobError('NO_JOB', `There is no job called ${s}.`, { status: 404 });
    return dir;
  }
  const dir = path.resolve(s);
  if (!fs.existsSync(path.join(dir, 'input.json'))) throw jobError('NO_JOB', `No input.json in ${dir}.`, { status: 404 });
  return dir;
}

const NO_AVATAR_PART_MSG = "This copy of the tool cannot make avatar clips. Choose the 'No avatar' mix, or update the tool.";

// What is missing before anything can start: [code, plain sentence], or '' when the job can run.
function problemWith(input, parts) {
  const mode = input.mode === 'recording' ? 'recording' : 'script';
  if (mode === 'script' && !countWords(input.script)) return ['NO_SCRIPT', 'Write the script first.'];
  if (mode === 'recording') {
    if (!input.recording) return ['NO_RECORDING', 'Choose your recording first.'];
    if (!fs.existsSync(String(input.recording))) return ['NO_RECORDING', 'The recording file was not found. Upload it again.'];
  }
  if (voiceProvider(input) === 'heygen' && !heygenVoiceFn(parts)) {
    return ['NEEDS_HEYGEN', 'The HeyGen voice is made inside HeyGen, and that part is not connected yet. For now choose ai33 or ElevenLabs as the voice, or upload your own recording.'];
  }
  // An avatar mix that cannot get its avatar clips would pay for the voice and then show images where the avatar should be
  // (27 Nov 2026: two paid videos came out with 0 s of avatar). Stop before anything runs.
  const avatarShare = Number((input.ratio || {}).avatar ?? 30);   // 30 = the plan's default mix
  if (avatarShare > 0 && !heygenCan(parts, 'makeAvatarClips')) return ['NO_AVATAR_PART', NO_AVATAR_PART_MSG];
  if (avatarShare > 0 && !String((input.avatar || {}).name || '').trim()) {
    return ['NO_AVATAR', 'Choose your HeyGen avatar first, or choose a mix with no avatar.'];
  }
  return '';
}

function freshStatus(id, dir) {
  return {
    id, dir, state: 'new', message: 'Not started yet.', step: null,
    steps: Object.fromEntries(STEPS.map(s => [s, { label: LABELS[s], state: 'waiting', note: '', pct: 0 }])),
    needsOk: null, approved: {}, cost: null, warnings: [], video: null,
    created: now(), started: null, finished: null, updated: now(),
  };
}

// Writes input.json into a new job folder. Throws (with .code and a plain .message) when something needed is missing.
function create(input, opts = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw jobError('BAD_INPUT', 'The job must be the input.json fields.');
  const clean = stripSecrets(input);
  delete clean.allowPaid;
  const parts = loadParts(opts.parts);
  const bad = problemWith(clean, parts);
  if (bad) throw jobError(bad[0], bad[1], { status: ['NEEDS_HEYGEN', 'NO_AVATAR_PART'].includes(bad[0]) ? 409 : 400 });
  const id = newId(clean);
  const dir = path.join(opts.jobsDir || jobsDir(), id);
  fs.mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, 'input.json'), clean);
  writeJson(path.join(dir, 'status.json'), freshStatus(id, dir));
  const r = clean.ratio || {};
  jobLog(dir, `new job: ${clean.mode === 'recording' ? 'own recording' : `script, ${countWords(clean.script)} words, voice ${voiceProvider(clean)}`}`
    + `, mix avatar ${r.avatar ?? 30} / images ${r.images ?? 40} / stock ${r.stock ?? 30}`);
  return { id, dir };
}

// ---------- cost ----------
// The AI that writes the plan. 'auto' (the screen's default) follows the plan part's own free-first order (llm.js CHAIN,
// 29 Nov): the Gmail accounts and the Gemini key are free; its paid step (DeepSeek V4 Pro on OpenRouter) runs only with
// the yes and only when the free ones stop. createClient makes no call, so asking it which free steps are ready is free.
// A plan part without that order keeps the old rule for 'auto': the first provider that has a key.
function planAi(input, parts) {
  const want = String((input.plan && input.plan.provider) || process.env.PLAN_PROVIDER || 'auto').toLowerCase();
  if (want === 'none' || !parts.plan || typeof parts.plan.providers !== 'function') return null;
  const list = parts.plan.providers();
  const chain = want === 'auto' && typeof parts.plan.createClient === 'function'
    ? parts.plan.CHAIN || (tryRequire('../plan/llm') || {}).CHAIN || [] : [];
  if (chain.length) {
    const step = chain.find(s => s.paid);
    const p = step && list.find(x => x.id === step.provider && hasKey(x.keyName));
    const paid = p ? priced(p, step.model, input) : null;
    const free = parts.plan.createClient({ provider: 'auto' });            // no allowPaid: only the free steps that are ready
    if (free) return { free: true, names: String(free.label || '').replace(/^free first:\s*/i, ''), paid };
    return paid && { ...paid, why: 'No free AI is ready: no Gmail account on the Accounts page is ready and no Gemini key is saved' };
  }
  const chosen = want === 'auto' ? list.find(p => hasKey(p.keyName)) : list.find(p => p.id === want && hasKey(p.keyName));
  return chosen ? priced(chosen, (input.plan && input.plan.model) || chosen.defaultModel, input) : null;
}
function priced(p, modelId, input) {
  const model = (p.models || []).find(m => m.id === modelId) || (p.models || [])[0] || {};
  const seconds = input.mode === 'recording' ? 300 : Math.max(60, countWords(input.script) / 2.5);
  const usd = (Number(model.usdPer10Min) || 0) * seconds / 600;
  return { provider: p.name || p.id, model: model.label || modelId, usd, amount: usd >= 0.01 ? `about $${usd.toFixed(2)}` : 'under 1 US cent' };
}
// What the stock step would pay for: the paid part of the clip check and the optional extra search / download through the
// user's own Apify credit (both used only when the free ones run out). The clip check itself (stock.verify) is free: the
// Gemini key's free tier, then the user's Gmail accounts; only stock.verifyPaid may go on with a paid OpenLux / OpenRouter
// key. Uses the stock part's own option rules when it has them. Screen wording stays neutral: no scraper or site names.
function stockPaid(input, parts, clips = 0) {
  const s = input.stock && typeof input.stock === 'object' ? input.stock : {};
  let cfg = null;
  if (parts.stock && typeof parts.stock.resolveOptions === 'function') {
    try { cfg = parts.stock.resolveOptions({}, s, process.env); } catch { cfg = null; }
  }
  const sources = (cfg && cfg.sources) || [];
  const search = cfg ? sources.includes('apify') : !!s.apify;
  const download = cfg ? !!cfg.apifyDownload && (sources.includes('youtube') || sources.includes('apify')) : !!s.apifyDownload;
  const budget = Number((cfg && cfg.apifyBudgetUsd) ?? s.apifyBudgetUsd) > 0 ? Number((cfg && cfg.apifyBudgetUsd) ?? s.apifyBudgetUsd) : 0.5;
  const extras = (search || download) && hasKey('APIFY_API_TOKEN');
  const checkOn = cfg ? !!cfg.verify : !!s.verify;
  const verify = checkOn && (cfg ? !!cfg.verifyPaid : !!s.verifyPaid) && (hasKey('OPENLUX_API_KEY') || hasKey('OPENROUTER_API_KEY'));
  if (!extras && !verify) return null;
  const what = search && download ? 'Extra search and download' : search ? 'Extra search' : 'Extra download';
  const upTo = `up to $${budget.toFixed(2)}`;
  const bits = [];
  if (extras) bits.push(`${what} for stock clips can cost ${upTo} from your own Apify credit (used only when the free sources fail)`);
  if (verify) bits.push(`checking the ${clips ? plural(clips, 'stock clip') : 'stock clips'} can use your own OpenLux or OpenRouter key when the free checks run out: about 0.05 US cent per clip`);
  const note = bits.join('; ').replace(/^./, c => c.toUpperCase());
  const amount = [extras ? upTo : '', verify ? 'about 0.05 US cent per clip for the paid check' : ''].filter(Boolean).join(', plus ');
  return { note, amount, estimate: { paid: true, usd: extras ? budget : null, amount, extras, verify, clips: clips || null, note } };
}

// What this job would spend, step by step (for a summary). Never spends anything. Each paid step still asks
// for its own yes when it is reached.
async function estimate(idOrDir, opts = {}) {
  const dir = resolveDir(idOrDir, opts);
  const input = readJson(path.join(dir, 'input.json')) || {};
  const parts = loadParts(opts.parts);
  const items = [];
  if (voiceProvider(input) === 'heygen') {
    items.push({ step: 'voice', paid: true, amount: 'HeyGen credits', note: 'HeyGen speaks the whole script; the cost is shown before it starts' });
  } else if (parts.voice && typeof parts.voice.estimate === 'function') {
    try {
      const v = parts.voice.estimate(dir);
      items.push({ step: 'voice', paid: !!v.paid, amount: v.paid ? `about ${Number(v.credits).toLocaleString('en-US')} ${v.unit}` : 'free', note: v.note || '' });
    } catch (e) { items.push({ step: 'voice', paid: false, amount: 'not known', note: e.message }); }
  }
  const ai = planAi(input, parts);
  items.push(!ai ? { step: 'plan', paid: false, amount: 'free', note: 'basic prompts and keywords (no AI set up)' }
    : ai.free ? { step: 'plan', paid: false, amount: 'free', note: `free first: ${ai.names}`,
      ...(ai.paid ? { atMost: `${ai.paid.model} with your own ${ai.paid.provider} key, at most ${ai.paid.usd >= 0.01 ? `about $${ai.paid.usd.toFixed(2)}` : '1 US cent'}` } : {}) }
    : { step: 'plan', paid: true, amount: ai.amount, note: `${ai.provider}, ${ai.model}, with your own key` });
  items.push({ step: 'images', paid: false, amount: 'free', note: 'Gemini in your own Google accounts' });
  const sp = stockPaid(input, parts);
  items.push(sp
    ? { step: 'stock', paid: true, amount: sp.amount, note: sp.note }
    : { step: 'stock', paid: false, amount: 'free', note: 'free stock sources' });
  if (heygenCan(parts, 'estimate')) {
    try {
      // either { paid, amount, note } or { ok, seconds, renders, credits, note }
      const h = (await parts.heygen.estimate(dir)) || {};
      const credits = Number(h.credits) || 0;
      const paid = typeof h.paid === 'boolean' ? h.paid : credits > 0;
      items.push(h.ok === false && typeof h.paid !== 'boolean'
        ? { step: 'avatar', paid: false, amount: 'counted after the plan', note: h.note || '' }
        : { step: 'avatar', paid, amount: h.amount || (credits > 0 ? `about ${plural(credits, 'HeyGen credit')}` : paid ? 'HeyGen credits' : 'free'), note: h.note || '' });
    } catch (e) { items.push({ step: 'avatar', paid: false, amount: 'not known', note: e.message }); }
  } else {
    items.push({ step: 'avatar', paid: false, amount: 'not connected yet', note: 'the avatar parts show images until the HeyGen part is connected' });
  }
  items.push({ step: 'render', paid: false, amount: 'free', note: 'made on this computer' });
  const paidItems = items.filter(i => i.paid);
  // a cost that is not known yet must not read as "Free" (each such step still asks before it spends)
  const later = items.filter(i => i.amount === 'counted after the plan' || i.amount === 'not known')
    .map(i => (i.amount === 'counted after the plan' && i.step === 'avatar' ? "The avatar's HeyGen credits are counted after the plan."
      : `${LABELS[i.step]}: the cost is not known yet; it is shown before anything is spent.`)).join(' ');
  // a free step with a paid fallback ('auto' plan): never "Free: nothing is paid for"
  const maybe = items.filter(i => i.atMost).map(i => `${LABELS[i.step]}: free first; only if the free ones stop, ${i.atMost}.`);
  const extra = [...maybe, later].filter(Boolean).join(' ');
  return {
    paid: paidItems.length > 0, items,
    note: paidItems.length
      ? `This video uses paid credits: ${paidItems.map(i => `${LABELS[i.step].toLowerCase()} ${i.amount}`).join('; ')}.${extra ? ` ${extra}` : ''}`
      : extra ? `${extra} Everything else is free.` : 'Free: nothing in this video is paid for.',
  };
}

// ---------- status ----------
const active = new Map();     // id → { controller }
const queue = [];             // [{ id, dir, opts }]

// One runner per job across every window of the tool (29 Nov 2026: a second runner in the same folder overwrote the
// first one's stock clips and video). jobs/<id>/run.lock { pid, host, startedAt, beat } is written when a job is queued or
// run here, its beat refreshed every 5 s, and removed at the end. Another tool process (VidStudio's server, the CLI) then
// sees the job as live and refuses to start it again. A lock whose process is gone, or whose beat is older than 30 s,
// is stale: it is ignored and replaced.
const LOCK_BEAT_MS = 5000, LOCK_STALE_MS = 30000;
const held = new Map();       // dir → heartbeat timer, for the locks this process holds
const lockFile = dir => path.join(dir, 'run.lock');
function lockLive(dir) {
  const l = readJson(lockFile(dir));
  if (!l || !l.pid) return false;
  if (l.pid === process.pid && l.host === os.hostname()) return held.has(dir);
  if (!(Date.now() - Date.parse(l.beat) < LOCK_STALE_MS)) return false;     // no beat for 30 s: that runner is gone
  if (l.host !== os.hostname()) return true;                                 // another computer: only the beat can tell
  try { process.kill(l.pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
function takeLock(dir) {
  if (held.has(dir)) return;
  const startedAt = now();
  const body = () => ({ pid: process.pid, host: os.hostname(), startedAt, beat: now() });
  for (let k = 0; ; k++) {
    try { fs.writeFileSync(lockFile(dir), JSON.stringify(body()), { flag: 'wx' }); break; }   // wx: of two at once, one wins
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (k > 0 || lockLive(dir)) {
        throw jobError('BUSY', 'This video is already being made in another window of the tool. Wait until it is finished there.', { status: 409 });
      }
      try { fs.unlinkSync(lockFile(dir)); } catch { /* the other one removed it first */ }   // stale: replace it
    }
  }
  const timer = setInterval(() => { try { writeJson(lockFile(dir), body()); } catch { /* the folder may be gone */ } }, LOCK_BEAT_MS);
  timer.unref();
  held.set(dir, timer);
}
function dropLock(dir) {
  const timer = held.get(dir);
  if (!timer) return;
  clearInterval(timer);
  held.delete(dir);
  try { if ((readJson(lockFile(dir)) || {}).pid === process.pid) fs.unlinkSync(lockFile(dir)); } catch { /* already gone */ }
}

function loadStatus(dir) {
  const st = readJson(path.join(dir, 'status.json'));
  if (st) { st.approved = st.approved || {}; if (!('needsOk' in st)) st.needsOk = null; }
  return st;
}
function saveStatus(st) { st.updated = now(); writeJson(path.join(st.dir, 'status.json'), st); }
function tail(file, n = 30) { try { return fs.readFileSync(file, 'utf8').trimEnd().split('\n').slice(-n); } catch { return []; } }

// The job's state for the screen. A job left "running" by a closed tool reads as stopped.
function status(idOrDir, opts = {}) {
  const dir = resolveDir(idOrDir, opts);
  const st = loadStatus(dir);
  if (!st) throw jobError('NO_JOB', 'This folder was not made by Make video (no status.json).', { status: 404 });
  const live = active.has(st.id) || queue.some(q => q.id === st.id) || lockLive(dir);   // here, or in another window
  if (!live && (st.state === 'running' || st.state === 'waiting')) {
    st.state = 'stopped';
    st.message = 'The tool was closed before this video was finished. Press Continue to pick up where it stopped.';
  }
  return opts.log === false ? st : { ...st, log: tail(path.join(dir, 'log.txt'), opts.lines || 30) };
}

// The newest jobs first (only folders made by Make video).
function list(opts = {}) {
  const root = opts.jobsDir || jobsDir();
  let names = [];
  try { names = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch { return []; }
  return names
    .filter(n => fs.existsSync(path.join(root, n, 'status.json')))
    .sort().reverse().slice(0, opts.limit || 50)
    .map(n => {
      const st = status(path.join(root, n), { ...opts, log: false });
      return { id: st.id, state: st.state, message: st.message, step: st.step, needsOk: st.needsOk, video: st.video, created: st.created, finished: st.finished };
    });
}

// ---------- running ----------
// Runs the whole job and resolves with its final status. Used by start() (the queue), the CLI and the tests.
//   opts: allowPaid (yes to every paid step), approve (['voice', ...]: yes to these steps), signal,
//         fakeImages (test images, no browser), parts (replacement parts, for tests), onStatus(status) after changes
async function run(idOrDir, opts = {}) {
  const dir = resolveDir(idOrDir, opts);
  const mine = !held.has(dir);
  if (mine) takeLock(dir);                     // run() called straight (the CLI, the tests) holds its own lock
  try { return await runSteps(dir, opts); } finally { if (mine) dropLock(dir); }
}
async function runSteps(dir, opts) {
  const input = readJson(path.join(dir, 'input.json'));
  if (!input) throw jobError('NO_INPUT', `input.json in ${dir} cannot be read.`);
  const parts = loadParts(opts.parts);
  const signal = opts.signal || new AbortController().signal;
  const st = loadStatus(dir) || freshStatus(path.basename(dir), dir);
  let lastSave = 0, later = null;
  const changed = (force = false) => {
    if (st.state === 'running') {                       // every step running now, in step order; step = the first of them
      st.running = STEPS.filter(s => st.steps[s].state === 'running');
      st.step = st.running[0] || null;
      if (st.running.length) st.message = `${st.running.map(s => LABELS[s]).join(', ')}…`;
    }
    const t = Date.now();
    if (!force && t - lastSave < 400) {
      // at most one save per 400 ms, but the last change still reaches the screen when they are up (a note followed by
      // a long wait, like "making the backup pictures", used to stay unsaved until something else changed)
      if (!later) {
        later = setTimeout(() => { later = null; try { changed(true); } catch { /* the job folder may be gone */ } }, 400 - (t - lastSave));
        later.unref();
      }
      return;
    }
    if (later) { clearTimeout(later); later = null; }
    lastSave = t;
    saveStatus(st);
    if (opts.onStatus) { try { opts.onStatus(st); } catch { /* the screen's problem */ } }
  };
  const finish = (state, message) => {
    st.state = state; st.message = message; st.finished = now();
    changed(true);
    jobLog(dir, `${state}: ${message}`);
    return st;
  };

  // yes-answers: kept in status.json, so a later Continue remembers them
  if (opts.allowPaid === true) STEPS.forEach(s => { st.approved[s] = true; });
  for (const s of [].concat(opts.approve || [])) if (STEPS.includes(s)) st.approved[s] = true;
  const yes = step => st.approved[step] === true;

  // A job that stopped, failed or waited for a yes runs its unfinished steps again.
  for (const s of STEPS) if (!['done', 'skipped'].includes(st.steps[s].state)) Object.assign(st.steps[s], { state: 'waiting', note: '', pct: 0 });
  Object.assign(st, { needsOk: null, warnings: [], started: now(), finished: null });

  const bad = problemWith(input, parts);
  if (bad) return finish('failed', bad[1]);

  st.cost = await estimate(dir, opts);                 // the whole picture, for the screen's summary
  st.state = 'running'; st.message = 'Starting…';
  jobLog(dir, `started${Object.keys(st.approved).length ? ` (yes given for: ${Object.keys(st.approved).join(', ')})` : ''}`);
  changed(true);

  // Every step starts as soon as what it needs is ready (gates below), so several can run at once. A step that fails or
  // waits for a yes only holds back the steps after it: the others finish their work (nothing paid is thrown away), then
  // the job ends. Stop aborts every running step.
  const gate = {};
  for (const name of [...STEPS, 'timeline', 'clips']) {
    gate[name] = {};
    gate[name].promise = new Promise((resolve, reject) => Object.assign(gate[name], { resolve, reject }));
    gate[name].promise.catch(() => {});                // a step that ended badly just holds its followers back
  }
  const settle = (step, ok) => {
    const also = { plan: gate.timeline, stock: gate.clips }[step];      // a milestone inside the step ends with it at the latest
    for (const g of also ? [gate[step], also] : [gate[step]]) (ok ? g.resolve : g.reject)();
  };
  const failed = {}, asks = {};
  // images and stock clips side by side when this computer can carry it (sideBySide); else stock waits for the images
  const together = await sideBySide(input, parts);
  const needs = together ? { ...NEEDS, stock: ['plan'], render: ['images', 'stock', 'avatar'] } : NEEDS;
  if (together && ['images', 'stock'].some(s => st.steps[s].state !== 'done')) jobLog(dir, 'images and stock clips side by side');
  // every step its own stop, so a failed images or stock step can end the other one; Stop ends all of them
  const ctl = Object.fromEntries(STEPS.map(s => [s, new AbortController()]));
  const stopAll = () => STEPS.forEach(s => ctl[s].abort());
  signal.addEventListener('abort', stopAll);
  // the render part's prebuilder (optional): starts with the run, stops right before the final render or at the end
  let pre = null;
  if (st.steps.render.state !== 'done' && parts.render && typeof parts.render.startPrebuilder === 'function') {
    try { pre = await parts.render.startPrebuilder(dir, { log: line => jobLog(dir, `render prebuild: ${line}`), signal: ctl.render.signal }); }
    catch (e) { jobLog(dir, `render prebuild could not start: ${e && e.message}`); }
  }
  const stopPre = async () => {
    const p = pre;
    pre = null;
    if (p && typeof p.stop === 'function') { try { await p.stop(); } catch (e) { jobLog(dir, `render prebuild: ${e && e.message}`); } }
  };
  const task = async step => {
    const info = st.steps[step];
    const sig = ctl[step].signal;
    try { await Promise.all(needs[step].map(n => gate[n].promise)); } catch { return settle(step, false); }
    if (info.state === 'done') return settle(step, true);   // finished in an earlier run: keep it (a re-run could pay twice)
    if (sig.aborted) return settle(step, false);
    Object.assign(info, { state: 'running', note: '', pct: 0 });
    changed(true);
    const ctx = {
      dir, input, parts, signal: sig, yes: () => yes(step), yesTo: yes, fakeImages: !!opts.fakeImages, together,
      reached: name => gate[name].resolve(),
      imagesEnded: () => gate.images.promise.catch(() => {}),   // one images run per job at a time
      clipsEnded: () => gate.clips.promise.catch(() => {}),     // the stock clip search is over (the stock step goes on)
      beforeRender: stopPre,
      line: text => { info.note = String(text).replace(/^\S+ \S+ \[\w+\] /, '').slice(0, 200); changed(); },
      progress: (done, total) => { if (total > 0) { info.pct = Math.max(0, Math.min(100, Math.round((done / total) * 100))); changed(); } },
    };
    try {
      const r = (await STEP_FN[step](ctx)) || {};
      Object.assign(info, { state: r.state || 'done', note: r.note || info.note, pct: r.state === 'skipped' ? 0 : 100 });
      if (r.warning) st.warnings.push(`${LABELS[step]}: ${r.warning}`);
      if (r.video) st.video = r.video;
      jobLog(dir, `${step}: ${info.state}${info.note ? `, ${info.note}` : ''}`);
      changed(true);
      return settle(step, true);
    } catch (e) {
      if (e && e.code === 'NEEDS_OK') {
        const est = e.estimate || null;
        Object.assign(info, { state: 'waiting', note: 'waiting for your yes', pct: 0 });
        asks[step] = { step: e.step || step, note: sentence((est && est.note) || e.message || 'This step uses paid credits'), estimate: est };
        changed(true);
        return settle(step, false);
      }
      if (isAbort(e, sig)) {
        Object.assign(info, { state: 'stopped', note: 'stopped' });
        changed(true);
        return settle(step, false);
      }
      const critical = CRITICAL.has(step) || !!(e && e.critical);
      if (critical && together && (step === 'images' || step === 'stock')) ctl[step === 'images' ? 'stock' : 'images'].abort();
      const msg = plainError(e);
      Object.assign(info, { state: critical ? 'failed' : 'warning', note: msg });
      if (e && e.resetStep && st.steps[e.resetStep]) {               // that earlier step runs again on Continue, and asks again
        Object.assign(st.steps[e.resetStep], { state: 'waiting', note: 'will be made again', pct: 0 });
        delete st.approved[e.resetStep];
      }
      jobLog(dir, `${step}: ${critical ? 'failed' : 'problem'}: ${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : msg}`);
      if (critical) failed[step] = msg;
      else st.warnings.push(`${LABELS[step]}: ${msg}`);
      changed(true);
      return settle(step, !critical);
    }
  };
  await Promise.all(STEPS.map(task));
  await stopPre();                             // the job ended before the render (failed, a yes, Stop): stop it too
  signal.removeEventListener('abort', stopAll);

  st.running = [];
  const broke = STEPS.find(s => failed[s]), ask = STEPS.map(s => asks[s]).find(Boolean);
  if (broke) { st.step = broke; return finish('failed', `${LABELS[broke]} did not work: ${failed[broke]}`); }
  if (signal.aborted) { st.step = null; return finish('stopped', STOPPED_MSG); }
  if (ask) { st.step = ask.step; st.needsOk = ask; return finish('needs_ok', `${ask.note} Press Go ahead to continue.`); }
  // the notes in step order (steps that ran side by side may have finished in any order)
  st.warnings = STEPS.flatMap(s => st.warnings.filter(w => w.startsWith(`${LABELS[s]}: `)));
  const extra = st.warnings.length ? ` ${plural(st.warnings.length, 'note')}: ${st.warnings.map(sentence).join(' ')}` : '';
  st.step = null;
  return finish('done', `Your video is ready.${extra}`);
}

// One sentence a beginner can act on, from any part's error.
function plainError(e) {
  const m = String((e && e.message) || e || 'unknown problem').split('\n')[0].slice(0, 300);
  const code = String((e && e.code) || '');
  if (code === 'NO_KEY' || /_KEY_BAD$/.test(code) || /[A-Z0-9]+_API_KEY/.test(m)) return `${sentence(m)} Add or check the key on the API keys page.`;
  if (code === 'NO_WHISPER' || code === 'NO_FFMPEG') return `${sentence(m)} See the Settings page: tools on this computer.`;
  if (/_NO_CREDITS$/.test(code)) return `${sentence(m)} Top up that account, then press Continue.`;
  return m;
}

// Calls a HeyGen function. A thrown error (other than "needs a yes" or a stop) means the HeyGen step failed: once the
// HeyGen part is connected, a video without its avatar or voice is not made.
async function callHeygen(parts, fn, dir, o, step, signal) {
  let r;
  try { r = (await parts.heygen[fn](dir, o)) || {}; } catch (e) {
    if ((e && e.code === 'NEEDS_OK') || isAbort(e, signal)) throw e;
    throw jobError((e && e.code) || 'HEYGEN_FAILED', `HeyGen: ${plainError(e)}`, { critical: true });
  }
  heygenOutcome(r, step, signal);
  return r;
}

// A stock failure, said in neutral words for the screen (the full error is in log.txt).
function stockProblem(e) {
  const m = String((e && e.message) || e || '');
  if (/PEXELS_API_KEY|PIXABAY_API_KEY|no stock source/i.test(m)) return 'No stock source can run yet: add a free Pexels or Pixabay key on the API keys page.';
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|fetch failed|network|internet/i.test(m)) return 'No internet connection for the stock clips.';
  return 'The stock clips could not be made (details in log.txt).';
}

const stockClipOk = (dir, i) => { try { return fs.statSync(path.join(dir, 'stock', `stk_${i}.mp4`)).size > 0; } catch { return false; } };
// the images part's own rule: a row with sub (even 0) is img_<i>_<sub>.png; no sub (or null / '') is img_<i>.png
const pictureMade = (dir, p) => fs.existsSync(path.join(dir, 'images', p.sub == null || p.sub === '' ? `img_${p.i}.png` : `img_${p.i}_${p.sub}.png`));
const mixText = o => `avatar ${o.avatar}% / images ${o.images}% / stock ${o.stock}%`;

// The stock clips: { note: '3 of 4 clips, extras cost $0.08', failed: 1 }, or { note: <a plain problem>, problem: true }.
async function stockClips(ctx, total) {
  const { dir, parts } = ctx;
  if (!parts.stock) throw jobError('NO_PART', 'the stock part is missing from this copy of the tool.');
  // The screen sees only neutral progress here (no scraper or site names); the stock part's own lines go to log.txt.
  let finished = 0, r;
  ctx.line(`finding ${plural(total, 'clip')}`);
  try {
    r = await parts.stock.fillStock(dir, {
      quiet: true, signal: ctx.signal,                     // shortcut: fillStock has no Stop of its own yet; it ends its search first
      onProgress: ev => {
        if (ev && ev.stage === 'slot' && (ev.status === 'done' || ev.status === 'failed')) { ctx.progress(++finished, total); ctx.line(`${finished} of ${total} clips looked for`); }
      },
    });
  } catch (e) {
    jobLog(dir, `stock: ${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e}`);
    return { note: stockProblem(e), problem: true };
  }
  const failed = Array.isArray(r.failed) ? r.failed : [];
  if (failed.length) jobLog(dir, `stock: no clip for ${failed.map(f => `slot ${f.i}${f.reason ? ` (${String(f.reason).slice(0, 160)})` : ''}`).join('; ')}`);
  const checkUsd = Number(r.verify && r.verify.costUsd) || 0;
  const extra = `${Number(r.apifyUsd) > 0 ? `, extras cost $${Number(r.apifyUsd).toFixed(2)}` : ''}${checkUsd > 0 ? `, paid check $${checkUsd.toFixed(2)}` : ''}`;
  if (Array.isArray(r.warnings) && r.warnings.length) jobLog(dir, `stock notes: ${r.warnings.map(w => String(w).slice(0, 200)).join(' | ')}`);
  return { note: `${(r.total ?? total) - failed.length} of ${r.total ?? total} clips${extra}`, failed: failed.length };
}

// The mix as the video will show it, by time: a stock part without a clip shows a picture, so it counts as images.
function mixLine(dir, slots, input) {
  const sec = { avatar: 0, images: 0, stock: 0 };
  for (const s of slots) sec[s.kind === 'avatar' ? 'avatar' : s.kind === 'stock' && stockClipOk(dir, s.i) ? 'stock' : 'images'] += Number(s.dur) || 0;
  const all = sec.avatar + sec.images + sec.stock || 1;
  const got = Object.fromEntries(Object.entries(sec).map(([k, v]) => [k, Math.round((v / all) * 100)]));
  const r = input.ratio || {};
  return `The mix came out as ${mixText(got)} (asked ${mixText({ avatar: r.avatar ?? 30, images: r.images ?? 40, stock: r.stock ?? 30 })}).`;
}

// Backup pictures for every stock slot, made while the clips are searched (owner, 29 Nov 2026: "speed barhane jitna ho
// sake"): the plan part writes their prompts (backup rows in prompts.json, the timeline unchanged), then the images part
// makes them, keeping one Gmail account free for the stock part's clip check. Their own lines go to log.txt only, so the
// step shows the neutral clip progress. Any problem here only means the holes are filled the slower way afterwards.
async function backupPictures(ctx, signal) {
  const { dir, parts } = ctx;
  try {
    // after the images step: the images get the first claim on the Gmail accounts (the backup prompts' AI uses one too;
    // 30 Nov 2026 it held one while the images started, and they made 0 of 7), and one images run per job at a time
    await ctx.imagesEnded();
    if (signal.aborted) return;
    await parts.plan.backupPrompts(dir, { onLog: () => {}, allowPaid: ctx.yesTo('plan'), signal });
    if (signal.aborted || !parts.images) return;
    await parts.images.generateImages(dir, { log: () => {}, signal, spare: 1, ...(ctx.fakeImages ? { engine: 'fake' } : {}) });
  } catch (e) {
    if (!isAbort(e, signal)) jobLog(dir, `backup pictures: ${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e}`);
  }
}

// Stock parts that got no clip become short new pictures (owner, 29 Nov 2026: one borrowed picture stood for 16 s). The
// plan part's fillHoles turns each such slot into image parts of about plan.subSeconds (kind 'image', wasStock), the images
// part makes the new pictures (it skips the ones already made), then the render shows them. The clip check stays strict.
// Slots turned into pictures in an earlier run count too, so Continue makes the pictures still missing.
async function holePictures(ctx, head, problem, backups) {
  const { dir, input, parts, signal } = ctx;
  const holes = readTimeline(dir).filter(s => s.kind === 'stock' && !stockClipOk(dir, s.i)).map(s => s.i);
  let why = '';
  if (holes.length || backups) {           // with backups: a hole flips to its pictures at once; other backups are dropped
    if (holes.length) ctx.line(`${plural(holes.length, 'stock part')} without a clip: ${backups ? 'using their backup pictures' : 'planning new pictures'}`);
    try {
      await parts.plan.fillHoles(dir, { slots: holes, onLog: holes.length ? ctx.line : () => {}, allowPaid: ctx.yesTo('plan'), signal });
    } catch (e) {
      if (isAbort(e, signal)) throw e;
      jobLog(dir, `stock holes: ${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e}`);
      why = plainError(e);
    }
  }
  const slots = readTimeline(dir);
  const pics = slots.filter(s => s.wasStock);
  const left = slots.filter(s => s.kind === 'stock' && !stockClipOk(dir, s.i));
  if (!pics.length && !left.length) return problem ? { state: 'warning', note: head, warning: head } : { note: head };
  const mine = new Set(pics.map(s => Number(s.i)));
  const prompts = (readJson(path.join(dir, 'plan', 'prompts.json')) || []).filter(p => mine.has(Number(p.i)));
  const todo = prompts.filter(p => !pictureMade(dir, p)).length;
  if (todo) {
    ctx.line(`making ${plural(todo, 'new picture')}`);
    try {
      if (!parts.images) throw jobError('NO_PART', 'the images part is missing from this copy of the tool.');
      const g = await parts.images.generateImages(dir, {
        log: ctx.line, signal, onProgress: p => ctx.progress(p.done, p.total), ...(ctx.fakeImages ? { engine: 'fake' } : {}),
      });
      if ((g && g.reason === 'stopped') || signal.aborted) throw jobError('STOPPED', 'stopped');
      if (g && g.ok === false) why = sentence(g.message || g.reason || '');
    } catch (e) {
      if (isAbort(e, signal)) throw e;
      jobLog(dir, `stock holes: new pictures: ${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e}`);
      why = plainError(e);
    }
  }
  const n = prompts.length, made = prompts.filter(p => pictureMade(dir, p)).length;
  // under half of them made: stop here, like the images step (Continue makes the rest and keeps what is made)
  if (n && made < n / 2) {
    throw jobError('TOO_FEW_PICTURES', `${made} of ${n} new pictures could be made for the stock parts without a clip. ${sentence(why)} Press Continue to try again later; the clips and pictures already made are kept.`.replace(/\s+/g, ' ').trim(), { critical: true });
  }
  const secs = pics.reduce((a, s) => a + (Number(s.dur) || 0), 0);
  const bits = [sentence(head)];
  if (pics.length) bits.push(`${plural(pics.length, 'stock part')} had no matching clip: ${plural(n, 'new picture')}, about ${(secs / Math.max(1, n)).toFixed(1)} s each.`);
  if (made < n) bits.push(`${made} of ${n} new pictures were made${why ? ` (${why.replace(/\.$/, '')})` : ''}; the missing ones borrow a nearby picture.`);
  if (left.length) bits.push(`The ${plural(left.length, 'part')} without a clip show${left.length === 1 ? 's' : ''} an image instead${why && !pics.length ? ` (no new pictures: ${why.replace(/\.$/, '')})` : ''}.`);
  bits.push(mixLine(dir, slots, input));
  const warning = bits.filter(Boolean).join(' ');
  return { state: 'warning', note: warning, warning };
}

// The HeyGen part answers { ok, reason, message, estimate }; reasons become plain sentences.
function heygenOutcome(r, step, signal) {
  if (r.reason === 'needs_ok' || r.needsOk === true) throw needsOkError(step, (r.estimate && r.estimate.note) || r.message || 'This uses HeyGen credits.', r.estimate);
  if (r.reason === 'stopped' || (signal && signal.aborted)) throw jobError('STOPPED', 'stopped');
  if (r.ok) return;
  const why = {
    needs_login: 'HeyGen is not logged in. Log in on the Accounts page, then press Continue.',
    heygen_changed: `HeyGen's page has changed, so the tool could not finish there. ${r.message || ''}`.trim(),
    timeout: 'HeyGen took too long to answer. Press Continue to try again.',
  }[r.reason] || r.message || 'HeyGen did not finish.';
  throw jobError(String(r.reason || 'heygen_failed').toUpperCase(), why, { critical: true });
}

// ---------- the steps ----------
const readTimeline = dir => readJson(path.join(dir, 'plan', 'timeline.json')) || readJson(path.join(dir, 'timeline.json')) || [];
const avatarClip = (dir, i) => path.join(dir, 'avatar', `avatar_${i}.mp4`);
const avatarClipOk = (dir, i) => { try { return fs.statSync(avatarClip(dir, i)).size > 0; } catch { return false; } };

// The render's own warnings say which avatar slots ended up as an image: a missing clip, or a clip it could not use.
function avatarLosses(dir, warnings) {
  const slots = new Set(readTimeline(dir).filter(s => s.kind === 'avatar').map(s => Number(s.i)));
  const lost = new Set(), broken = new Set();
  for (const w of Array.isArray(warnings) ? warnings : []) {
    const missing = String(w).match(/avatar slot (\d+):/), failed = String(w).match(/\(slot (\d+), avatar\) failed/);
    if (missing && slots.has(Number(missing[1]))) lost.add(Number(missing[1]));
    if (failed && slots.has(Number(failed[1]))) { lost.add(Number(failed[1])); broken.add(Number(failed[1])); }
  }
  return { total: slots.size, lost, broken };
}

const STEP_FN = {
  async voice(ctx) {
    const { dir, input, parts, signal } = ctx;
    if (!parts.voice) throw jobError('NO_PART', 'the voice part is missing from this copy of the tool.');
    // HeyGen voice: HeyGen speaks the whole script first (voice/voiceover.mp3), then Whisper times it below.
    if (voiceProvider(input) === 'heygen' && !fs.existsSync(path.join(dir, 'voice', 'voiceover.mp3'))) {
      ctx.line('HeyGen is speaking the script');
      await callHeygen(parts, heygenVoiceFn(parts), dir, { allowPaid: ctx.yes(), log: ctx.line, signal }, 'voice', signal);
      if (!fs.existsSync(path.join(dir, 'voice', 'voiceover.mp3'))) throw jobError('NO_AUDIO', 'HeyGen finished but no voice/voiceover.mp3 was saved.');
    }
    const r = await parts.voice.makeVoice(dir, { allowPaid: ctx.yes(), onLog: ctx.line });     // a paid TTS throws NEEDS_OK
    return { note: `${r.skipped ? 'already made: ' : ''}${clock(r.seconds)} of voice${r.lines ? `, ${plural(r.lines, 'caption line')}` : ''}` };
  },

  async plan(ctx) {
    const { dir, input, parts } = ctx;
    if (!parts.plan) throw jobError('NO_PART', 'the plan part is missing from this copy of the tool.');
    const ai = planAi(input, parts);
    if (ai && !ai.free && !ctx.yes()) {
      throw needsOkError('plan', `The AI that writes the image prompts and stock keywords (${ai.provider}, ${ai.model}) costs ${ai.amount} for this video, with your own key${ai.why ? `. ${ai.why}` : ''}`,
        { paid: true, usd: Math.round(ai.usd * 1e5) / 1e5, provider: ai.provider, model: ai.model });
    }
    const web = String((input.plan && input.plan.provider) || '').toLowerCase() === 'gemini-web';   // free: the user's Google accounts
    // allowPaid: 'auto' may go on to its paid step only with the yes; its free steps run without one
    // onTimeline: the timeline is on disk and final (before the first AI call), so the avatar starts while the AI writes
    // the prompts and keywords; a plan part without the hook just lets the avatar start when the plan is done
    const s = await parts.plan.plan(dir, { onTimeline: () => ctx.reached('timeline'),
      ...(ai || web ? { onLog: ctx.line, allowPaid: ctx.yes() } : { onLog: ctx.line, provider: 'none' }) });
    const slots = readTimeline(dir);
    const n = k => slots.filter(x => x.kind === k).length;
    const usd = s && s.ai && s.ai.provider === 'auto' ? Number(s.ai.costUsd) || 0 : 0;   // 'auto' counts only its paid step
    const note = `${plural(slots.length, 'part')}: ${n('avatar')} avatar, ${n('image')} images, ${n('stock')} stock`
      + (usd > 0 ? `, the paid AI cost ${usd < 0.01 ? 'under 1 US cent' : `$${usd.toFixed(2)}`}` : '');
    // the plan's own check of the mix: say it when the split that came out is more than 2 points off the one asked for
    const t = s && s.timeline;
    if (t && Number(t.maxDiff) > 2 && t.asked && t.got) {
      const warning = `The mix came out as ${mixText(t.got)} (asked ${mixText(t.asked)}).`;
      return { state: 'warning', note: `${note}. ${warning}`, warning };
    }
    return { note };
  },

  async images(ctx) {
    const { dir, parts, signal } = ctx;
    const prompts = readJson(path.join(dir, 'plan', 'prompts.json')) || [];
    if (!prompts.length) return { state: 'skipped', note: 'no image parts in this mix' };
    if (!parts.images) throw jobError('NO_PART', 'the images part is missing from this copy of the tool.');
    const make = async () => {
      try {
        return await parts.images.generateImages(dir, {
          log: ctx.line, signal, onProgress: p => ctx.progress(p.done, p.total), ...(ctx.fakeImages ? { engine: 'fake' } : {}),
          ...(ctx.together ? { spare: 1 } : {}),             // next to stock: one Gmail account stays free for its clip check
        });
      } catch (e) {
        if (isAbort(e, signal)) throw e;
        const made = prompts.filter(p => pictureMade(dir, p)).length;
        return { ok: false, reason: 'error', message: plainError(e), done: made, total: prompts.length };
      }
    };
    if (ctx.together) await freeAccounts(ctx);           // a Gmail account another part holds for a few seconds
    let r = await make();
    // Side by side, the images never fail for want of an account the stock part holds: under half made, they are made
    // again as soon as the stock clip search is over (no Continue needed), the way they would have been one after the other
    if (ctx.together && !r.ok && (r.done ?? 0) < (r.total ?? prompts.length) / 2 && r.reason !== 'stopped' && !signal.aborted) {
      jobLog(dir, `images: ${r.done ?? 0} of ${r.total ?? prompts.length} next to the stock search (${r.reason || r.message}); again when the stock clips are found`);
      ctx.line('waiting for the stock clips, then making the images again');
      await ctx.clipsEnded();
      if (!signal.aborted) { await freeAccounts(ctx); r = await make(); }
    }
    if (r.reason === 'stopped' || signal.aborted) throw jobError('STOPPED', 'stopped');
    const total = r.total ?? prompts.length, done = r.done ?? 0;
    const got = `${done} of ${total} images`;
    if (r.ok) return { note: `${got}${ctx.fakeImages ? ' (test images)' : ''}` };
    // Under half made: the render would fill the video with one frozen image (29 Nov 2026: 45 of 57 s, 0 of 8 images).
    // Stop here; Continue starts again at Images and keeps the ones already made.
    if (done < total / 2) {
      throw jobError('TOO_FEW_IMAGES', `${got}. ${sentence(r.message || r.reason || '')} Press Continue to try again later; the images already made are kept.`.replace(/\s+/g, ' ').trim(), { critical: true });
    }
    const warning = `${got}. ${sentence(r.message || r.reason || '')} The missing ones borrow a nearby image.`.replace(/\s+/g, ' ').trim();
    return { state: 'warning', note: warning, warning };
  },

  async stock(ctx) {
    const { dir, parts } = ctx;
    const slots = readTimeline(dir);
    const total = slots.filter(s => s.kind === 'stock').length;
    // with the plan part's fillHoles, stock parts without a clip become new pictures; without it the render borrows one
    const canFill = !!(parts.plan && typeof parts.plan.fillHoles === 'function');
    if (!total && !(canFill && slots.some(s => s.wasStock))) return { state: 'skipped', note: 'no stock parts in this mix' };
    if (total && parts.stock) {                          // the yes first, so nothing starts before it
      const paid = stockPaid(ctx.input, parts, total);
      if (paid && !ctx.yes()) throw needsOkError('stock', paid.note, paid.estimate);
    }
    // backup pictures for every stock slot, made while the clips are searched (the plan part's backupPrompts)
    const backup = new AbortController();
    const stopBackup = () => backup.abort();
    ctx.signal.addEventListener('abort', stopBackup);
    const backups = total && canFill && typeof parts.plan.backupPrompts === 'function' ? backupPictures(ctx, backup.signal) : null;
    let c;
    try {
      c = total ? await stockClips(ctx, total) : { note: '', failed: 0 };
      ctx.reached('clips');
    } finally {
      // every clip found (or the search broke): the backups are not needed, so stop them instead of waiting for them
      if (!c || !readTimeline(dir).some(s => s.kind === 'stock' && !stockClipOk(dir, s.i))) backup.abort();
      if (backups) { if (!backup.signal.aborted) ctx.line('making the backup pictures'); await backups; }
      ctx.signal.removeEventListener('abort', stopBackup);
    }
    if (ctx.signal.aborted) throw jobError('STOPPED', 'stopped');
    if (canFill) {
      // the holes come after BOTH: their new pictures need the images part free, and fillHoles changes the plan files
      if (ctx.together) { ctx.line('waiting for the images to finish'); await ctx.imagesEnded(); }
      if (ctx.signal.aborted) throw jobError('STOPPED', 'stopped');
      return holePictures(ctx, c.note, c.problem, !!backups);
    }
    if (c.problem) { const warning = `${c.note} Those parts show an image instead.`; return { state: 'warning', note: warning, warning }; }
    if (!c.failed) return { note: c.note };
    const warning = `${c.note}. The ${plural(c.failed, 'part')} without a clip show${c.failed === 1 ? 's' : ''} an image instead.`;
    return { state: 'warning', note: warning, warning };
  },

  async avatar(ctx) {
    const { dir, parts, signal } = ctx;
    const slots = readTimeline(dir).filter(s => s.kind === 'avatar');
    if (!slots.length) return { state: 'skipped', note: 'no avatar parts in this mix' };
    if (!heygenCan(parts, 'makeAvatarClips')) throw jobError('NO_AVATAR_PART', NO_AVATAR_PART_MSG, { critical: true });
    const r = await callHeygen(parts, 'makeAvatarClips', dir,
      // HeyGen's live note ("making it for 23 min ...") goes to the step note only, not log.txt. The note goes first: the
      // status save is throttled to one per 400 ms, so whichever change comes second may wait for the next save
      { allowPaid: ctx.yes(), log: ctx.line, signal, onProgress: p => { if (p && p.message) ctx.line(p.message); if (p) ctx.progress(p.done, p.total); } }, 'avatar', signal);
    const made = slots.filter(s => avatarClipOk(dir, s.i)).length;       // an empty (0-byte) file is not a clip
    if (made < slots.length) {
      throw jobError('AVATAR_MISSING', `${made} of ${slots.length} avatar clips were made. ${sentence(r.message || '')} Press Continue to make the rest.`.replace(/\s+/g, ' ').trim(), { critical: true });
    }
    return { note: `${made} of ${slots.length} avatar clips${Number(r.credits) > 0 ? `, ${plural(Number(r.credits), 'HeyGen credit')}` : ''}` };
  },

  async render(ctx) {
    const { dir, parts, signal } = ctx;
    const fn = renderFn(parts.render);
    if (!fn) throw jobError('NO_PART', 'the render part is missing from this copy of the tool.');
    if (ctx.beforeRender) await ctx.beforeRender();      // the prebuilder hands over to the real render
    const r = await fn(dir, { quiet: true, signal, onProgress: p => { if (p && Number.isFinite(p.pct)) ctx.progress(p.pct, 100); if (p && p.message) ctx.line(p.message); } });
    if (signal.aborted) throw jobError('STOPPED', 'stopped');
    const file = (r && r.file) || path.join(dir, 'final', 'final.mp4');
    if (!fs.existsSync(file)) throw jobError('NO_VIDEO', 'the final video was not written.');
    const av = avatarLosses(dir, r && r.warnings);
    if (av.total && av.lost.size === av.total) {
      // not one avatar part made it into the video: do not call it ready. Unusable clips move aside (never deleted),
      // the avatar step runs again on Continue, and it asks again before it uses HeyGen credits.
      const aside = path.join(dir, 'avatar', '_unusable');
      for (const i of av.broken) {
        try { fs.mkdirSync(aside, { recursive: true }); fs.renameSync(avatarClip(dir, i), path.join(aside, `avatar_${i}.${stamp()}.mp4`)); } catch { /* already gone */ }
      }
      jobLog(dir, `render: none of the ${av.total} avatar slots got an avatar (${[...av.lost].join(', ')}); ${av.broken.size} unusable clip(s) moved to avatar/_unusable`);
      throw jobError('NO_AVATAR_SHOWN', `none of the ${plural(av.total, 'avatar part')} could be shown, so the video was not finished. Press Continue to make the avatar clips again (it asks before it uses HeyGen credits).`,
        { critical: true, resetStep: 'avatar' });
    }
    const video = publish(dir, file);
    const copy = saveCopy(video.file, ctx.input);
    if (copy && copy.file) video.saved = copy.file;
    const others = (Array.isArray(r && r.warnings) ? r.warnings.length : 0) - av.lost.size;
    const base = `${clock(r && r.seconds)} video, ${r && r.width ? `${r.width}x${r.height}` : 'ready'}${copy && copy.file ? `, saved in ${copy.folder}` : ''}${others > 0 ? `, ${plural(others, 'small note')} in log.txt` : ''}`;
    const warns = [];
    if (av.lost.size) warns.push(`${av.lost.size} of ${plural(av.total, 'avatar part')} show${av.lost.size === 1 ? 's' : ''} an image instead of the avatar.`);
    if (copy && copy.error) warns.push(`It could not be saved in your folder (${copy.folder}): ${copy.error}. It is in the Videos list.`);
    if (warns.length) {
      const warning = warns.join(' ');
      return { state: 'warning', note: `${base}. ${warning}`, warning, video };
    }
    return { note: base, video };
  },
};

// Puts the finished video in data/videos/<job id>.mp4 (the Videos page lists that folder) as a hard link to
// final/final.mp4, so it takes disk space once (owner, 29 Nov 2026: the second copy kept filling his storage); a copy only
// when linking fails (another disk, a drive without hard links). An older entry is moved aside first.
// shortcut: relies on the render putting a new final.mp4 in place by rename (src/render), never writing it in place; an
// in-place writer would change the linked entry too, so copy here if the render ever does that.
function publish(dir, file) {
  const out = videosDir();
  fs.mkdirSync(out, { recursive: true });
  const name = `${path.basename(dir)}.mp4`;
  const dest = path.join(out, name);
  if (fs.existsSync(dest)) {
    const old = path.join(out, 'old');
    fs.mkdirSync(old, { recursive: true });
    fs.renameSync(dest, path.join(old, `${path.basename(dir)}-${stamp()}.mp4`));
  }
  try { fs.linkSync(file, dest); } catch { fs.copyFileSync(file, dest); }
  return { name, file: dest, url: `/videos/${encodeURIComponent(name)}` };
}

// The student's own folder (input.output.folder, chosen on the screen): the finished video goes there as well.
// Never overwrites: a name already there gets " (2)", " (3)"... A hard link costs no extra disk space; else a copy.
function saveCopy(file, input) {
  const folder = String((input && input.output && input.output.folder) || '').trim();
  if (!folder) return null;
  try {
    if (!path.isAbsolute(folder) || !fs.statSync(folder).isDirectory()) throw Object.assign(new Error('x'), { code: 'ENOENT' });
    const ext = path.extname(file), base = path.basename(file, ext);
    let target = path.join(folder, `${base}${ext}`);
    for (let k = 2; fs.existsSync(target); k++) target = path.join(folder, `${base} (${k})${ext}`);
    try { fs.linkSync(file, target); } catch { fs.copyFileSync(file, target); }
    return { folder, file: target };
  } catch (e) {
    const why = { ENOENT: 'that folder was not found', ENOTDIR: 'that folder was not found', EACCES: 'no permission to write there', EPERM: 'no permission to write there', ENOSPC: 'the disk is full' }[e && e.code];
    return { folder, error: why || String((e && e.message) || e) };
  }
}

// ---------- the queue (what the server uses) ----------
// Starts a job in the background (or queues it behind the one running). Returns its status at once.
function start(idOrDir, opts = {}) {
  const dir = resolveDir(idOrDir, opts);
  const st = loadStatus(dir) || freshStatus(path.basename(dir), dir);
  if (active.has(st.id) || queue.some(q => q.id === st.id)) return status(dir, { ...opts, log: false });
  takeLock(dir);                               // 409 BUSY when another window of the tool is making this video
  st.state = 'waiting';
  st.message = active.size ? 'Waiting for the video before it to finish.' : 'Starting…';
  saveStatus(st);
  queue.push({ id: st.id, dir, opts });
  setImmediate(pump);
  return status(dir, { ...opts, log: false });
}

function pump() {
  if (active.size || !queue.length) return;
  const next = queue.shift();
  const controller = new AbortController();
  active.set(next.id, { controller });
  run(next.dir, { ...next.opts, signal: controller.signal })
    .catch(e => {
      try {
        const st = loadStatus(next.dir) || freshStatus(next.id, next.dir);
        Object.assign(st, { state: 'failed', message: `Something went wrong: ${e.message}`, finished: now() });
        saveStatus(st);
        jobLog(next.dir, `failed: ${e.stack || e.message}`);
      } catch { /* nothing more to do */ }
    })
    .finally(() => { active.delete(next.id); dropLock(next.dir); setImmediate(pump); });
}

// create + start: what the Make video button calls. allowPaid: true = yes to every paid step up front.
function make(input, opts = {}) {
  const { id, dir } = create(input, opts);
  return { id, dir, ...start(dir, opts) };
}

// Continue a stopped, failed or waiting job (paid steps not yet approved ask again).
function resume(idOrDir, opts = {}) { return start(idOrDir, opts); }

// Make some steps of a job again and keep the rest (owner, 29 Nov 2026: "yeh video recreate karo"). { steps: ['stock'] }
// keeps the voice, the plan, the images and the avatar clips (no new HeyGen credits) and makes the stock clips, the new
// pictures for stock parts without a clip, and the final video again. The final video is always made again. Each part
// still keeps what it already made, and a redone paid step asks for its yes again (or pass allowPaid with the user's yes).
function markRedo(idOrDir, steps, opts = {}) {
  const dir = resolveDir(idOrDir, opts);
  const st = loadStatus(dir);
  if (!st) throw jobError('NO_JOB', 'This folder was not made by Make video.', { status: 404 });
  const list = [...new Set([...[].concat(steps || []).map(String), 'render'])];
  const bad = list.find(s => !STEPS.includes(s));
  if (bad) throw jobError('BAD_STEP', `There is no step called ${bad}.`, { status: 400 });
  if (active.has(st.id) || queue.some(q => q.id === st.id) || lockLive(dir)) {
    throw jobError('BUSY', 'This video is still being made. Wait until it is finished, or stop it first.', { status: 409 });
  }
  for (const s of list) { Object.assign(st.steps[s], { state: 'waiting', note: 'will be made again', pct: 0 }); delete st.approved[s]; }
  saveStatus(st);
  jobLog(dir, `redo: ${list.join(', ')} again; the other steps are kept`);
  return dir;
}
function redo(idOrDir, { steps, ...opts } = {}) { return start(markRedo(idOrDir, steps, opts), opts); }

// For server.js at start: jobs that a closed or killed tool left running or waiting go on by themselves (owner, 29 Nov
// 2026: he had to press Continue by hand after every restart). Newest first, at most once per tool start, only when
// status.json changed in the last 24 hours, with the yes answers stored in the job (like Continue). Returns their ids.
const resumedOnce = new Set();
function resumeInterrupted(opts = {}) {
  const root = opts.jobsDir || jobsDir();
  let names = [];
  try { names = fs.readdirSync(root).sort().reverse(); } catch { return []; }
  const ids = [];
  for (const n of names) {
    const dir = path.join(root, n);
    const st = loadStatus(dir);
    if (!st || !['running', 'waiting'].includes(st.state) || resumedOnce.has(dir)) continue;
    if (!(Date.now() - Date.parse(st.updated) < 24 * 3600 * 1000)) continue;
    if (active.has(st.id) || queue.some(q => q.id === st.id) || lockLive(dir)) continue;   // really running somewhere
    resumedOnce.add(dir);
    try { start(dir, opts); jobLog(dir, 'resumed after the tool was restarted'); ids.push(st.id); }
    catch (e) { jobLog(dir, `could not resume after the restart: ${e.message}`); }
  }
  return ids;
}

// The user said yes to the cost shown in status.needsOk: { step } approves that step (default: the waiting one),
// { all: true } approves every paid step of this job. Then the job continues.
function approve(idOrDir, { step, all, ...opts } = {}) {
  const dir = resolveDir(idOrDir, opts);
  const st = loadStatus(dir);
  if (!st) throw jobError('NO_JOB', 'This folder was not made by Make video.', { status: 404 });
  const steps = all ? STEPS : [step || (st.needsOk && st.needsOk.step)].filter(Boolean);
  if (!steps.length || steps.some(s => !STEPS.includes(s))) {
    throw jobError('NOTHING_TO_APPROVE', step ? `There is no step called ${step}.` : 'Nothing in this job is waiting for a yes.', { status: 400 });
  }
  const r = start(dir, { ...opts, approve: steps });          // 409 BUSY when another window is making it
  jobLog(dir, `yes given for: ${steps.join(', ')}`);
  return r;
}

function stop(idOrDir, opts = {}) {
  const dir = resolveDir(idOrDir, opts);
  const id = path.basename(dir);
  const i = queue.findIndex(q => q.id === id);
  if (i >= 0) {
    queue.splice(i, 1);
    dropLock(dir);
    const st = loadStatus(dir);
    Object.assign(st, { state: 'stopped', message: 'Stopped before it started. Press Continue to start it.', finished: now() });
    saveStatus(st);
    jobLog(dir, 'stopped while waiting');
  } else if (active.has(id)) {
    active.get(id).controller.abort();
    const st = loadStatus(dir);
    if (st) { st.message = 'Stopping after the step in progress…'; saveStatus(st); }
    jobLog(dir, 'stop asked: finishing the step in progress, then stopping');
  }
  return status(dir, { ...opts, log: false });
}

// Waits up to `ms` for a new job's first answer: a paid first step stops at needs_ok within a moment, so the Make video
// reply can carry the cost. A free first step (Whisper on a recording) just answers "running".
async function firstAnswer(id, opts = {}, ms = 800) {
  const end = Date.now() + ms;
  let st = status(id, { ...opts, log: false });
  while (Date.now() < end && !['needs_ok', 'failed', 'done', 'stopped'].includes(st.state)) {
    if (st.state === 'running' && st.step && st.step !== 'voice') break;
    await new Promise(r => setTimeout(r, 40));
    st = status(id, { ...opts, log: false });
  }
  return st;
}

// ---------- server routes (one call wires them all) ----------
// In server.js:  if (await job.handle(req, res, url, { send, readBody })) return;
//   POST /api/make                 input.json fields (+ "allowPaid": true = yes to every paid step up front) → { ok, jobId, state, needsOk, cost, message }
//   GET  /api/jobs                 the newest jobs
//   GET  /api/jobs/<id>            status (with needsOk when a step waits for a yes) + the last log lines
//   POST /api/jobs/<id>/approve    { "step": "voice" } yes to that step (default: the waiting one), { "all": true } every step
//   POST /api/jobs/<id>/resume     continue a stopped or failed job
//   POST /api/jobs/<id>/stop       stop after the step in progress
async function handle(req, res, url, { send, readBody, options = {} }) {
  const p = url.pathname;
  const reply = (code, body) => { send(res, code, body); return true; };
  const fail = e => reply(e.status || (e.code === 'NO_JOB' ? 404 : 400), { ok: false, code: e.code || 'ERROR', message: e.message });
  try {
    if (p === '/api/make' && req.method === 'POST') {
      const body = await readBody(req);
      const r = make(body, { ...options, allowPaid: !!(body && body.allowPaid === true) });
      const st = await firstAnswer(r.id, options);        // a paid first step answers needs_ok right here
      const message = ['needs_ok', 'failed', 'done'].includes(st.state) ? st.message
        : /before it/.test(st.message) ? 'Added. It starts when the video before it is finished. Follow it on the Videos page.'
          : 'Started. Follow it on the Videos page.';
      return reply(200, { ok: st.state !== 'failed', jobId: r.id, state: st.state, needsOk: st.needsOk || null, cost: st.cost || null, message });
    }
    if (p === '/api/jobs' && req.method === 'GET') return reply(200, { ok: true, jobs: list(options) });
    const m = p.match(/^\/api\/jobs\/([^/]+)(?:\/(approve|resume|stop|redo))?$/);
    if (!m) return false;
    const id = decodeURIComponent(m[1]);
    if (!ID_OK.test(id)) return reply(404, { ok: false, code: 'NO_JOB', message: 'There is no such job.' });
    if (!m[2] && req.method === 'GET') return reply(200, { ok: true, ...status(id, options) });
    if (req.method !== 'POST') return reply(405, { ok: false, message: 'Use POST for this.' });
    if (m[2] === 'stop') return reply(200, { ok: true, ...stop(id, options) });
    if (m[2] === 'resume') return reply(200, { ok: true, ...resume(id, options) });
    const body = (await readBody(req)) || {};
    if (m[2] === 'redo') return reply(200, { ok: true, ...redo(id, { ...options, steps: body.steps, allowPaid: body.allowPaid === true }) });
    return reply(200, { ok: true, ...approve(id, { ...options, step: typeof body.step === 'string' ? body.step : undefined, all: body.all === true }) });
  } catch (e) { return fail(e); }
}

module.exports = {
  make, create, estimate, run, start, resume, approve, stop, status, list, handle, redo, markRedo, resumeInterrupted,
  STEPS, LABELS, jobsDir, videosDir,
};
