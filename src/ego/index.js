'use strict';
// ============================================================
//  EGO LITE (the user's own install of https://lite.ego.app, a Chromium browser made for AI agents)
//
//    egoStatus({ probe })                     → { installed, ready, version, path, message }
//    egoRun(body, { args, timeoutMs, signal }) → the value the program returns (one program, no page)
//    egoSession(name, fn, { signal, log })    → fn(session) with session.run(body, args): one task space for a job
//    egoProfiles()                            → [{ id, name, isDefault }] (added and removed in ego lite itself)
//    egoPool({ lanes, profiles, signal, log }) → { search(site, query, limit), close() }: bulk, rotating over the profiles
//    searchVideos({ site, query, limit, signal, log, session })
//                                             → { ok: true, videos: [{ url, title, seconds, thumb, uploader, site }] } | { ok: false, reason, message }
//      site: 'youtube' | 'dailymotion' | a search URL with {q} in it. It opens the site's own search page in ego lite and
//      reads the results. Downloads stay with yt-dlp (src/stock).
//
//  How ego lite is driven (VidStudio's packages/core/src/browser/ego.js, checked against ego lite 2.2.1 on 29 Nov 2026):
//  `ego-browser nodejs` reads ONE JavaScript program from stdin and runs it inside ego lite (taskSpace(name) → task,
//  task.page("p1"), page.goto/evaluate/waitForTimeout, task.finish({ keep: [] })). The program gets nothing from our
//  environment: inputs are written into it (ARGS) and it prints one marked result line, which we read back.
//
//  Its terms (lite.ego.app/terms) are personal, non-commercial and forbid abnormal-load scraping: a few windows at most
//  (egoPool lanes), a pause between the pages of each window, a small number of pages per window (MAX_PAGES). The user installs and signs in to ego lite
//  himself; this part never installs it.
// ============================================================
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SITE = 'https://lite.ego.app';
const MARK = '@@HG_EGO@@';
const NOTE = `ego lite is your own install. Its terms are for personal, non-commercial use and forbid heavy scraping: each window pauses between its pages and stops at ${Number(process.env.HG_EGO_MAX_PAGES || 60)} pages.`;
const PAUSE_MS = Number(process.env.HG_EGO_PAUSE_MS || 1500);        // between two pages of one job
const MAX_PAGES = Number(process.env.HG_EGO_MAX_PAGES || 60);        // pages one job may open
const sleep = ms => new Promise(r => setTimeout(r, ms));
const err = (reason, message, extra) => Object.assign(new Error(message), { reason }, extra);

// ---------- finding the command ----------
function candidates() {
  const H = os.homedir();
  if (process.platform === 'win32') {
    const L = process.env.LOCALAPPDATA || path.join(H, 'AppData', 'Local');
    // shortcut: the Windows install folder is not documented; PATH is what ego lite's onboarding promises
    return [path.join(H, '.local', 'bin'), path.join(L, 'Programs', 'ego lite')].flatMap(d => ['ego-browser.exe', 'ego-browser.cmd'].map(f => path.join(d, f)));
  }
  const out = [path.join(H, '.local', 'bin', 'ego-browser'), '/usr/local/bin/ego-browser', '/opt/homebrew/bin/ego-browser'];
  for (const app of ['/Applications/ego lite.app', path.join(H, 'Applications', 'ego lite.app')]) {
    const fw = path.join(app, 'Contents', 'Frameworks');
    try { for (const f of fs.readdirSync(fw)) if (f.endsWith('.framework')) out.push(path.join(fw, f, 'Versions', 'Current', 'Helpers', 'ego-browser')); } catch {}
  }
  return out;
}
const isFile = f => { try { return fs.statSync(f).isFile(); } catch { return false; } };
function findEgo() {
  if (process.env.HG_EGO === 'off') return null;
  if (process.env.HG_EGO) return isFile(process.env.HG_EGO) ? process.env.HG_EGO : null;
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  for (const d of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const e of exts) { const f = path.join(d, `ego-browser${e}`); if (isFile(f)) return f; }
  }
  return candidates().find(isFile) || null;
}
const notInstalled = () => `ego lite is not installed (or its ego-browser command is missing): install it yourself from ${SITE}, finish its setup, then press Check.`;

// ---------- running one program ----------
function killTree(p) {
  if (!p || p.exitCode !== null) return;
  if (process.platform === 'win32') execFile('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true }, () => {});
  else { try { process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch {} } }
}
function runCmd(file, args, { input = '', timeoutMs = 60000, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(err('stopped', 'stopped'));
    let p;
    try { p = spawn(file, args, { windowsHide: true, detached: process.platform !== 'win32', shell: /\.(cmd|bat)$/i.test(file) }); }
    catch (e) { return reject(err('not_installed', notInstalled())); }
    let out = '', errText = '', done = false;
    const finish = fn => { if (done) return; done = true; clearTimeout(t); if (signal) signal.removeEventListener('abort', onAbort); fn(); };
    const t = setTimeout(() => { killTree(p); finish(() => reject(err('timeout', `ego lite did not answer within ${Math.round(timeoutMs / 1000)} s`))); }, timeoutMs);
    const onAbort = () => { killTree(p); finish(() => reject(err('stopped', 'stopped'))); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { errText += d; });
    p.on('error', e => finish(() => reject(err(e.code === 'ENOENT' ? 'not_installed' : 'failed', e.code === 'ENOENT' ? notInstalled() : `ego-browser did not start: ${e.message}`))));
    p.on('close', code => finish(() => resolve({ code, out, err: errText })));
    p.stdin.on('error', () => {});
    p.stdin.end(input, 'utf8');
  });
}

// The marked lines a program printed. ego lite may put something in front of a console line, so the mark is looked
// for anywhere in the line.
function parseOut(out) {
  const msgs = [];
  for (const l of String(out || '').split(/\r?\n/)) {
    const i = l.indexOf(MARK);
    if (i < 0) continue;
    try { msgs.push(JSON.parse(l.slice(i + MARK.length))); } catch {}
  }
  return msgs;
}

// The program we send: inputs as JSON, the task space claimed (or none), the body in its own async function, every
// error caught and printed as one marked line.
function wrap(body, { args = {}, space = null, finish = false } = {}) {
  return [
    `const __MARK = ${JSON.stringify(MARK)};`,
    'const __emit = (o) => console.log(__MARK + JSON.stringify(o));',
    `const ARGS = ${JSON.stringify(args)};`,
    `const __SPACE = ${JSON.stringify(space)};`,
    `const __FINISH = ${finish ? 'true' : 'false'};`,
    'let task = null, page = null;',
    'try {',
    '  if (__SPACE) {',
    '    task = await taskSpace(__SPACE.id != null ? __SPACE.id : __SPACE.name, __SPACE.id == null && __SPACE.profileId ? { profileId: __SPACE.profileId } : undefined);',
    '    if (task && task.error_code) throw Object.assign(new Error(task.error || task.error_code), { error_code: task.error_code });',
    '    __emit({ space: task.spaceId });',
    '    page = (await task.pages())[0] || task.page("p1");',
    // headless as ego lite allows it: it has no hidden mode, so the job's own window is kept minimized (pages still load)
    '    if (__SPACE.hide) { try { const w = await page.cdp("Browser.getWindowForTarget", {}); if (w && w.bounds && w.bounds.windowState !== "minimized") await page.cdp("Browser.setWindowBounds", { windowId: w.windowId, bounds: { windowState: "minimized" } }); } catch {} }',
    '  }',
    `  const __r = await (async () => {\n${body}\n})();`,
    '  if (__FINISH && task) await task.finish({ keep: [] });',
    '  __emit({ ok: true, result: __r === undefined ? null : __r });',
    '} catch (e) {',
    '  const m = String((e && e.message) || e);',
    '  __emit({ ok: false, error: m.slice(0, 2000), code: (e && (e.error_code || (typeof e.code === "string" && e.code))) || (m.match(/\\bEGO_[A-Z_]+\\b/) || [])[0] || null });',
    '}',
  ].join('\n');
}
const PLAIN = {
  EGO_TASK_SPACE_USER_IN_CONTROL: 'you took control of the ego lite window: finish there, then start again',
  EGO_TASK_SPACE_INACTIVE: 'the ego lite task was closed: start again',
  EGO_TASK_SPACE_UNAVAILABLE: 'ego lite is busy with another job: try again in a moment',
  EGO_BROWSER_UNAVAILABLE: 'ego lite is not open: open ego lite, then try again',
  EGO_TASK_HOST_DISCONNECTED: 'the connection to ego lite was lost: open ego lite, then try again',
};
async function script(body, { args, space, finish, timeoutMs = 120000, signal, file } = {}) {
  const exe = file || findEgo();
  if (!exe) throw err('not_installed', notInstalled());
  const r = await runCmd(exe, ['nodejs'], { input: wrap(body, { args, space, finish }), timeoutMs, signal });
  // ego lite 2.2.1 prints the program's console on stderr, not stdout: read both
  const msgs = parseOut(`${r.out}\n${r.err}`);
  const spaceId = (msgs.find(m => m.space != null) || {}).space ?? null;
  const res = [...msgs].reverse().find(m => 'ok' in m);
  if (!res) {
    const text = `${r.err}\n${r.out}`.trim();
    if (/unknown command/i.test(text)) throw err('old_version', 'this ego lite is too old: update it (ego-browser upgrade), then press Check');
    throw err('failed', `ego lite: ${(text || `ended with code ${r.code}`).split('\n')[0].slice(0, 300)}`, { spaceId });
  }
  if (!res.ok) throw err(res.code === 'EGO_BROWSER_UNAVAILABLE' ? 'not_running' : 'failed', PLAIN[res.code] ? `${PLAIN[res.code]} (${res.code})` : `ego lite: ${String(res.error).split('\n')[0].slice(0, 300)}`, { code: res.code, spaceId });
  return { result: res.result, spaceId };
}
const egoRun = (body, o = {}) => script(body, o).then(r => r.result);

// One task space (its own ego lite window, minimized) per job, on one ego lite profile; closed at the end unless the
// user took control of it.
const HIDE = process.env.HG_EGO_SHOW !== '1';
function openSession(name, { signal, log = () => {}, profileId = null } = {}) {
  const exe = findEgo();
  if (!exe) throw err('not_installed', notInstalled());
  const unique = `${String(name || 'Avatar Studio').slice(0, 50)} ${new Date().toISOString().slice(11, 19)} ${Math.random().toString(36).slice(2, 6)}`;
  let spaceId = null, lastCode = null, pages = 0, lastEnd = 0;
  return {
    profileId,
    async run(body, args = {}, o = {}) {
      try {
        const r = await script(body, { args, space: spaceId != null ? { id: spaceId, hide: HIDE } : { name: unique, profileId, hide: HIDE }, timeoutMs: o.timeoutMs || 120000, signal: o.signal || signal, file: exe });
        if (r.spaceId != null && spaceId == null) { spaceId = r.spaceId; log(`ego lite: task space ${spaceId}${profileId ? ` (profile ${profileId})` : ''}`); }
        return r.result;
      } catch (e) { if (e.spaceId != null && spaceId == null) spaceId = e.spaceId; lastCode = e.code || e.reason; throw e; }
      finally { lastEnd = Date.now(); }
    },
    // the polite part: a pause between pages and a cap per task space
    async page() {
      if (++pages > MAX_PAGES) throw err('limit', `ego lite: this job already read ${MAX_PAGES} pages (HG_EGO_MAX_PAGES)`);
      if (pages > 1) await sleep(PAUSE_MS - (Date.now() - lastEnd));   // the pause counts from the end of the last page
    },
    async close() {
      if (spaceId == null || ['EGO_TASK_SPACE_USER_IN_CONTROL', 'EGO_TASK_SPACE_INACTIVE', 'EGO_TASK_SPACE_NOT_FOUND'].includes(lastCode)) return;
      const id = spaceId; spaceId = null;
      await script('return true;', { space: { id }, finish: true, timeoutMs: 20000, file: exe }).catch(e => log(`ego lite: could not close task space ${id} (${e.message.slice(0, 100)})`));
    },
  };
}
async function egoSession(name, fn, o = {}) {
  const s = openSession(name, o);
  try { return await fn(s); } finally { await s.close(); }
}

// The profiles ego lite has (each one is its own set of sign-ins). They are added and removed in ego lite itself.
async function egoProfiles({ timeoutMs = 25000 } = {}) {
  const list = await egoRun('return await profiles();', { timeoutMs });
  return (Array.isArray(list) ? list : []).map(p => ({ id: String(p.id), name: String(p.name || p.id), isDefault: !!p.isDefault }));
}

// Bulk: several searches at the same time, spread over every ego lite profile in turn (each search goes to the next
// profile, so no profile does all the work). One task space per slot, opened when first needed; at most LANES pages load
// at once, and each task space still pauses between its own pages.
//   const pool = egoPool({ lanes, profiles, signal, log });
//   await pool.search(site, query, limit)  → the same answer as searchVideos (plus .profile)
//   await pool.close()
const LANES = Math.max(1, Number(process.env.HG_EGO_LANES || 3));
const RETRY = new Set(['failed', 'timeout', 'limit']);   // limit: that slot is full, another may still have pages
function egoPool({ lanes = LANES, profiles = null, signal, log = () => {} } = {}) {
  lanes = Math.max(1, Math.min(8, Number(lanes) || LANES));
  let slots = null, cursor = 0, active = 0, closed = false;
  const waiters = [];
  const setup = async () => {
    let profs = await egoProfiles();
    if (Array.isArray(profiles) && profiles.length) profs = profs.filter(p => profiles.includes(p.id));
    if (!profs.length) throw err('no_profile', 'none of the chosen ego lite profiles is in ego lite');
    // one slot per profile, and at least one per lane (a profile may get two windows when there are few profiles)
    return Array.from({ length: Math.max(lanes, profs.length) }, (_, j) => ({ profile: profs[j % profs.length], s: null, busy: false, dead: false }));
  };
  let ready = null;
  const wake = () => { while (waiters.length) waiters.shift()(); };
  async function acquire(skip) {
    for (;;) {
      if (closed || (signal && signal.aborted)) throw err('stopped', 'stopped');
      const live = slots.filter(x => !x.dead);
      if (!live.length) throw err('limit', `ego lite: every task space already read ${MAX_PAGES} pages (HG_EGO_MAX_PAGES)`);
      if (active < lanes) {
        for (let k = 0; k < slots.length; k++) {
          const x = slots[(cursor + k) % slots.length];
          if (x.busy || x.dead || (x === skip && live.length > 1)) continue;
          cursor = (slots.indexOf(x) + 1) % slots.length;
          x.busy = true; active++;
          if (!x.s) x.s = openSession(`search ${slots.indexOf(x) + 1}`, { signal, log, profileId: x.profile.isDefault ? null : x.profile.id });
          return x;
        }
      }
      await new Promise(r => waiters.push(r));
    }
  }
  const release = x => { x.busy = false; active--; wake(); };
  async function search(site, query, limit = 20) {
    try { slots = slots || await (ready = ready || setup()); }
    catch (e) { ready = null; return { ok: false, reason: e.reason || 'failed', message: e.message }; }
    let last = null, prev = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      let x;
      try { x = await acquire(prev); } catch (e) { return { ok: false, reason: e.reason || 'failed', message: e.message }; }
      const r = await searchVideos({ site, query, limit, session: x.s, signal, log });
      if (r.ok) { release(x); return { ...r, profile: x.profile.id }; }
      if (r.reason === 'limit') x.dead = true;
      release(x);
      last = { ...r, profile: x.profile.id };
      if (!RETRY.has(r.reason)) return last;
      prev = x;     // one more try, on another task space
    }
    return last;
  }
  async function close() {
    closed = true; wake();
    await Promise.all((slots || []).filter(x => x.s).map(x => x.s.close()));
  }
  return { search, close, get lanes() { return lanes; }, get slots() { return (slots || []).map(x => ({ profile: x.profile.id, open: !!x.s, dead: x.dead })); } };
}

// ---------- status (Accounts page "Check") ----------
async function egoStatus({ probe = true, timeoutMs = 25000 } = {}) {
  const file = findEgo();
  if (!file) return { installed: false, ready: false, version: null, path: null, message: notInstalled(), site: SITE, note: NOTE };
  let version = null;
  try {
    const r = await runCmd(file, ['skill'], { timeoutMs });
    const text = `${r.out}\n${r.err}`;
    if (/unknown command/i.test(text)) return { installed: true, ready: false, version: null, path: file, message: 'this ego lite is too old: update it, then press Check', site: SITE, note: NOTE };
    version = (text.match(/usage guide v(\d+(?:\.\d+)+)/i) || text.match(/\bv(\d+\.\d+(?:\.\d+)?)\b/) || [])[1] || null;
  } catch (e) {
    return { installed: true, ready: false, version: null, path: file, message: e.reason === 'timeout' ? 'ego lite did not answer: open it, then press Check' : e.message, site: SITE, note: NOTE };
  }
  if (!probe) return { installed: true, ready: null, version, path: file, message: `installed${version ? `, v${version}` : ''}`, site: SITE, note: NOTE };
  try {
    const r = await egoRun('return { ready: true, profiles: await profiles() };', { timeoutMs, file });
    const profs = (r && Array.isArray(r.profiles) ? r.profiles : []).map(p => ({ id: String(p.id), name: String(p.name || p.id), isDefault: !!p.isDefault }));
    return { installed: true, ready: !!(r && r.ready), version, path: file, profiles: profs, message: `ready${version ? `, v${version}` : ''}, ${profs.length} profile${profs.length === 1 ? '' : 's'}`, site: SITE, note: NOTE };
  } catch (e) {
    return { installed: true, ready: false, version, path: file, message: e.reason === 'timeout' ? 'ego lite did not answer in time: open it (and finish its setup), then press Check' : e.message, site: SITE, note: NOTE };
  }
}

// ---------- video search on a site's own page ----------
const SEARCH = {
  youtube: { url: 'https://www.youtube.com/results?search_query={q}&sp=EgIQAQ%253D%253D', link: '^https://www\\.youtube\\.com/watch\\?v=[\\w-]{11}' },
  // Dailymotion's search PAGE finds nothing from here (seen 29 Nov 2026: "We couldn't find anything" for every query);
  // its public JSON list answers, so ego lite opens that instead
  dailymotion: { url: 'https://api.dailymotion.com/videos?search={q}&fields=id,title,duration,thumbnail_240_url,owner.screenname&limit=30&sort=relevance', json: true },
};
// Runs IN the page: video links with their titles, durations and thumbnails (a card is the link's nearest block that
// also holds a duration like 4:05).
function PAGE_VIDEOS({ linkRx, limit }) {   // ego lite's evaluate() passes ONE argument
  // the site says it found nothing: what it shows below are suggestions, not results
  if (/couldn.t find anything|no results found|no results for|did not match any/i.test(document.body.innerText.slice(0, 3000))) return [];
  const rx = new RegExp(linkRx);
  const secs = t => { const m = String(t || '').match(/\b(?:(\d+):)?(\d{1,2}):(\d{2})\b/); return m ? (Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3])) : null; };
  const out = [], seen = new Set();
  for (const a of document.querySelectorAll('a[href]')) {
    let url; try { url = new URL(a.getAttribute('href'), location.href).href; } catch { continue; }
    const m = url.match(rx); if (!m) continue;
    url = m[0];
    // the thumbnail link's text is only the duration ("30:07 Now playing"): keep the real title from the other link
    const junk = t => !t || /^[\d:\s]*(now playing)?[\d:\s]*$/i.test(t) || /^(watch|play|now playing|play all)$/i.test(t);
    let title = (a.getAttribute('title') || a.getAttribute('aria-label') || a.textContent || '').replace(/\s+/g, ' ').trim();
    if (junk(title)) title = '';
    if (seen.has(url)) { const o = out.find(x => x.url === url); if (o && title && title.length > o.title.length) o.title = title.slice(0, 200); continue; }
    seen.add(url);
    // the video's own result block (YouTube); the walk up never leaves it, or it reads the next video's duration (seen 30 Nov 2026)
    const box = a.closest('ytd-video-renderer, ytd-rich-item-renderer, yt-lockup-view-model');
    let card = a, seconds = null;
    for (let k = 0; k < 6 && card && seconds == null; k++) { seconds = secs(card.innerText); if (seconds == null && card !== box) card = card.parentElement; else break; }
    const img = (card || a).querySelector('img[src^="http"]');
    // the channel: the first named /@ or /channel/ link in that block; '' when there is none
    const ch = box && [...box.querySelectorAll('a[href^="/@"], a[href^="/channel/"]')].map(l => l.textContent.replace(/\s+/g, ' ').trim()).find(Boolean);
    out.push({ url, title: title.slice(0, 200), seconds, thumb: img ? img.src : null, uploader: (ch || '').slice(0, 100) });
    if (out.length >= limit) break;
  }
  return out;
}
async function searchVideos({ site = 'youtube', query, limit = 20, signal, log = () => {}, session = null } = {}) {
  const def = SEARCH[site] || (/\{q\}/.test(site) ? { url: site, link: '^https?://[^ ]+' } : null);
  if (!def) return { ok: false, reason: 'bad_site', message: `unknown site "${site}"` };
  if (!String(query || '').trim()) return { ok: false, reason: 'bad_query', message: 'no search words' };
  // YouTube takes + for spaces in its query string; Dailymotion's search is a path, where only %20 works
  const q = encodeURIComponent(String(query).trim());
  const url = def.url.replace('{q}', site === 'youtube' ? q.replace(/%20/g, '+') : q);
  const one = async s => {
    await s.page();
    if (def.json) return s.run(`
      await page.goto(ARGS.url, { timeout: 45000 });
      const j = JSON.parse(await page.evaluate(() => document.body.innerText));
      return (j.list || []).slice(0, ARGS.limit).map(v => ({ url: 'https://www.dailymotion.com/video/' + v.id, title: String(v.title || '').slice(0, 200), seconds: v.duration || null, thumb: v.thumbnail_240_url || null, uploader: String(v['owner.screenname'] || '').slice(0, 100) }));
    `, { url, limit }, { timeoutMs: 90000, signal });
    return s.run(`
      await page.goto(ARGS.url, { timeout: 45000 });
      try { await page.waitForLoadState("load"); } catch {}
      // wait only as long as the results need (YouTube had 36 links at load, 29 Nov 2026), not a fixed 3.7 s
      const seen = () => page.evaluate(src => { const r = new RegExp(src), s = new Set(); for (const a of document.querySelectorAll('a[href]')) { const m = a.href.match(r); if (m) s.add(m[0]); }
        return { n: s.size, none: /couldn.t find anything|no results found|no results for|did not match any/i.test(document.body.innerText.slice(0, 3000)) }; }, ARGS.link);
      const until = async (ms, ok) => { const end = Date.now() + ms; let st = await seen(); while (!ok(st) && !st.none && Date.now() < end) { await page.waitForTimeout(200); st = await seen(); } return st; };
      let st = await until(4000, x => x.n > 0);
      // fewer than asked: one scroll so lazy results load
      if (!st.none && st.n < ARGS.limit) { await page.evaluate(() => window.scrollBy(0, 1600)); await until(2500, x => x.n >= ARGS.limit); }
      return await page.evaluate(${PAGE_VIDEOS.toString()}, { linkRx: ARGS.link, limit: ARGS.limit });
    `, { url, link: def.link, limit, site }, { timeoutMs: 90000, signal });
  };
  try {
    const raw = session ? await one(session) : await egoSession(`search ${site}`, one, { signal, log });
    const videos = (raw || []).map(v => ({ uploader: '', ...v, site: SEARCH[site] ? site : 'web' }));
    log(`ego lite: ${videos.length} ${site} results for "${query}"`);
    return { ok: true, videos };
  } catch (e) {
    return { ok: false, reason: e.reason || 'failed', message: e.message };
  }
}

module.exports = { egoStatus, egoRun, egoSession, egoProfiles, egoPool, searchVideos, findEgo, SITE, NOTE, _parseOut: parseOut, _wrap: wrap, _PAGE_VIDEOS: PAGE_VIDEOS, _SEARCH: SEARCH };
