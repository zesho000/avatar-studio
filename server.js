#!/usr/bin/env node
// ============================================================
//  heygen-tool — local screen + API (no npm install needed)
//    node server.js          → http://127.0.0.1:4870
//  Only listens on this computer (127.0.0.1).
//
//  API (the main tool can call these too):
//    GET  /api/status          login state of the HeyGen account
//    POST /api/login           opens the HeyGen login window (returns at once)
//    POST /api/close           closes the tool's Chrome window
//    GET  /api/videos          finished videos in data/videos, and that folder's path on this computer
//    POST /api/videos/reveal   { name? } shows the videos folder, or one video in it, in Finder / Explorer
//    POST /api/videos/move     { name, dir? } the video leaves the tool: the mp4 goes to the user's folder (dir, else the
//                              chosen "Finished videos" folder, else a folder window), then its entry in the list and
//                              the job's working files are deleted. Both only for the tool's own screen
//    POST /api/make            make a video (src/job): { ok, jobId, state, needsOk, cost, message }
//    GET  /api/jobs[/<id>]      jobs and their progress; POST /api/jobs/<id>/approve|resume|stop
//    GET  /api/sound           { on }: does the tool ring when a video is ready, fails or waits for a yes (public/sounds,
//                              played by this server on this computer's speakers). POST { on } changes it (own screen only);
//                              POST /api/sound/test plays the "ready" sound now, even when it is off (own screen only)
//    GET  /api/insights        ?range=today|7|30|all (default 30): what the videos cost and how fast they are made, counted from
//                              each video's status.json, log.txt and input.json and kept in data/insights (insights.js)
//    GET  /api/keys            which keys are saved (only the last 4 characters)
//    POST /api/keys            { name, value } saves one key in heygen-tool/.env (never logged); an empty value takes
//                              the saved key out again (answered only to the tool's own screen)
//    POST /api/keys/reveal     { name } the saved key itself, for the key fields on the API keys page; answered only
//                              to the tool's own screen (never logged)
//    GET  /api/proxies         how many proxies are saved
//    POST /api/proxies         { text } one proxy per line → data/proxies.txt (stock part reads YTDLP_PROXY_FILE)
//    POST /api/upload          raw file body + X-File-Name header → data/uploads/…  { path }
//    GET  /api/plan/providers  prompt writers and their models with prices (src/plan)
//    GET  /api/tools           Chrome, ffmpeg, Whisper, Pillow, yt-dlp on this computer
//    GET  /api/gemini/accounts Google accounts for pictures + pictures left today; POST { count } opens login
//                              windows one after another; POST …/skip, …/stop; POST …/remove { name } takes one
//                              account off the list (its saved login is put aside, never deleted)
//    GET  /api/ego/status      ego lite on this computer (src/ego): { installed, ready, version, message, site, note };
//                              ?probe=1 also asks ego lite itself. POST /api/ego/open opens the app (macOS)
// ============================================================
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile, execFileSync, spawn } = require('child_process');
const hg = require('./src/index.js');
let images = null;                                     // Google accounts for pictures (src/images)
try { images = require('./src/images'); } catch (e) { console.error('src/images did not load:', e.message); }
const gAdd = { running: false, statuses: [], control: null, last: null };
let envato = null;                                     // Envato Elements accounts for stock (src/stock/envato), background downloads
try { envato = require('./src/stock/envato'); } catch (e) { console.error('src/stock/envato did not load:', e.message); }
const eAdd = { running: false, name: null, last: null };
const egoPart = () => { try { return require('./src/ego'); } catch { return null; } };   // ego lite, the user's own install (src/ego)
const refPart = () => { try { return require('./src/reference'); } catch { return null; } };   // reference channel (src/reference)
const refStudy = { running: false, line: '', last: null };
let job = null;                                        // the Make video runner (src/job); the screen still works without it
try { job = require('./src/job'); } catch (e) { console.error('src/job did not load:', e.message); }
let insights = null;                                   // cost and production numbers (insights.js); the screen still works without it
try { insights = require('./insights.js'); } catch (e) { console.error('insights.js did not load:', e.message); }

const PORT = Number(process.env.HG_PORT || 4870);
const PUBLIC = path.join(__dirname, 'public');
const DATA = () => hg.chrome.dataDir();
const VIDEOS = () => path.join(DATA(), 'videos');
const LEDGER = () => path.join(DATA(), 'insights');   // one small record per video (insights.js), kept when its folder is deleted
const ENV_FILE = process.env.HG_ENV_FILE || path.join(__dirname, '.env');   // HG_ENV_FILE: keep the keys outside a read-only tool folder (src/job reads the same name)
// HeyGen accounts: "default" is account 1; more are added as heygen-2, heygen-3, … (one Chrome profile each).
const HG_ACTIVE_FILE = () => path.join(DATA(), 'heygen-active.json');
function hgAccounts() {
  let names = [];
  try { names = fs.readdirSync(path.join(DATA(), 'profiles')).filter(n => n === 'default' || /^heygen-\d+$/.test(n)); } catch {}
  if (!names.includes('default')) names.push('default');
  const num = n => (n === 'default' ? 1 : Number(n.split('-')[1]));
  return names.sort((a, b) => num(a) - num(b));
}
function activeAccount() {
  try { const a = JSON.parse(fs.readFileSync(HG_ACTIVE_FILE(), 'utf8')).account; if (hgAccounts().includes(a)) return a; } catch {}
  return 'default';
}
function setActive(account) { fs.mkdirSync(DATA(), { recursive: true }); fs.writeFileSync(HG_ACTIVE_FILE(), JSON.stringify({ account })); }
const avCache = {};
const hgLabel = n => `Account ${n === 'default' ? 1 : Number(n.split('-')[1])}`;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
                '.svg': 'image/svg+xml', '.png': 'image/png', '.mp4': 'video/mp4', '.json': 'application/json',
                '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const KEY_NAMES = ['AI33_API_KEY', 'ELEVENLABS_API_KEY', 'OPENROUTER_API_KEY', 'OPENLUX_API_KEY', 'GEMINI_API_KEY', 'OPENAI_API_KEY',
                   'PEXELS_API_KEY', 'PIXABAY_API_KEY', 'WEBSHARE_API_KEY', 'APIFY_API_TOKEN', 'SERPER_API_KEY'];

// ---------- the user's own keys, kept in heygen-tool/.env on this computer ----------
function readEnvFile() {
  if (!fs.existsSync(ENV_FILE)) return [];
  return fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/);
}
function setEnvValue(name, value) {
  const lines = readEnvFile().filter(l => !new RegExp(`^\\s*${name}\\s*=`).test(l));
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (value) lines.push(`${name}=${value}`);              // '' takes the key out of the file again
  fs.writeFileSync(ENV_FILE, lines.length ? lines.join('\n') + '\n' : '', { mode: 0o600 });
  fs.chmodSync(ENV_FILE, 0o600);
  if (value) process.env[name] = value; else delete process.env[name];
}
function loadEnv() {                                   // keys saved earlier become visible to every part
  for (const l of readEnvFile()) {
    const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
loadEnv();
const last4 = v => (v && v.length >= 8 ? v.slice(-4) : '');

// ---------- what is installed on this computer ----------
function works(cmd, args) { try { execFileSync(cmd, args, { stdio: 'ignore', timeout: 20000 }); return true; } catch { return false; } }
function checkTools() {
  let chrome = false; try { chrome = !!hg.chrome.findChrome(); } catch {}
  // the tool's own .venv first (README.md, Install), then a .venv one folder up, then the system Pythons
  const venv = dir => path.join(dir, '.venv', ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']));
  const pythons = [process.env.WHISPER_PYTHON, process.env.HG_PYTHON, venv(__dirname), venv(path.join(__dirname, '..')), 'python3', 'python', 'py'].filter(Boolean);
  const py = mod => pythons.some(p => works(p, ['-c', `import ${mod}`]));
  return [
    { name: 'Google Chrome', ok: chrome, fix: 'Install Google Chrome' },
    { name: 'ffmpeg (video)', ok: works(process.env.FFMPEG_PATH || 'ffmpeg', ['-version']), fix: 'Install ffmpeg' },
    { name: 'Whisper (free SRT)', ok: py('faster_whisper'), fix: 'Install the Python packages into .venv (README.md, Install)' },
    { name: 'Pillow (captions)', ok: py('PIL'), fix: 'Install the Python packages into .venv (README.md, Install)' },
    { name: 'yt-dlp (YouTube and Dailymotion clips)', ok: works(process.env.YTDLP_PATH || 'yt-dlp', ['--version']), fix: 'Install yt-dlp (optional)' },
  ];
}

// Streams a raw upload to data/uploads (recordings can be large).
function saveUpload(req, name) {
  const dir = path.join(DATA(), 'uploads', String(Date.now()));   // own folder, so the file keeps its own name
  fs.mkdirSync(dir, { recursive: true });
  const safe = path.basename(name || 'file').replace(/[^\w.\- ]+/g, '_').slice(-80) || 'file';
  const file = path.join(dir, safe);
  return new Promise((resolve, reject) => {
    let size = 0; const out = fs.createWriteStream(file);
    req.on('data', c => { size += c.length; if (size > 2e9) { req.destroy(); out.destroy(); fs.rmSync(file, { force: true }); reject(new Error('file too large (2 GB at most)')); } });
    req.pipe(out);
    out.on('finish', () => resolve({ path: file, bytes: size }));
    out.on('error', reject); req.on('error', reject);
  });
}

// The login runs in the background; the screen asks /api/status every few seconds.
const login = { running: false, last: null };

function send(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

// A saved key is shown only to the tool's own screen: the Host must be this computer (a web page that points its own
// name at 127.0.0.1 is refused), and the request must not come from another page (Origin).
function ownScreen(req) {
  const host = String(req.headers.host || '');
  if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host)) return false;
  return !req.headers.origin || req.headers.origin === `http://${host}`;
}

// A folder from the user: the path the screen sent, or the computer's own folder window when none was sent.
// Answers { dir }, or { answer: [status, body] } to send back (cancelled, or "ask for the path": needPath).
async function pickFolder(sent, prompt) {
  let dir = sent;
  if (!dir) {
    const ask = process.platform === 'darwin' ? ['osascript', ['-e', `POSIX path of (choose folder with prompt "${prompt}")`]]
      // shortcut: the Windows folder window is written from its documentation and not tried on a Windows PC; if it fails the screen asks for the path
      : process.platform === 'win32' ? ['powershell', ['-NoProfile', '-STA', '-Command', `Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = '${prompt}'; if ($d.ShowDialog() -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }`]]
      : null;
    if (!ask) return { answer: [200, { ok: false, needPath: true, message: 'Paste the full path of the folder.' }] };
    const out = await new Promise(done => execFile(ask[0], ask[1], { timeout: 300000 }, (e, so) => done(e ? null : String(so || '').trim())));
    if (out === null && process.platform !== 'darwin') return { answer: [200, { ok: false, needPath: true, message: 'The folder window did not open. Paste the full path of the folder.' }] };
    if (!out) return { answer: [200, { ok: false, cancelled: true }] };
    dir = out;
  }
  dir = path.resolve(String(dir).trim().replace(/^"(.*)"$/, '$1'));
  let isDir = false; try { isDir = fs.statSync(dir).isDirectory(); } catch { /* not there */ }
  return isDir ? { dir } : { answer: [400, { ok: false, needPath: true, message: 'That folder was not found. Check the path.' }] };
}
const OUT_FILE = () => path.join(DATA(), 'output-folder.json');
function outputFolder() {
  try { const d = JSON.parse(fs.readFileSync(OUT_FILE(), 'utf8')).dir; if (d && fs.statSync(d).isDirectory()) return d; } catch { /* none chosen, or the folder is gone */ }
  return '';
}

// ---------- My clips: the user's own folder of clips, used first by the stock part ----------
const CLIPS_FILE = () => path.join(DATA(), 'my-clips.json');
function myClipsDir() {
  try { const d = JSON.parse(fs.readFileSync(CLIPS_FILE(), 'utf8')).dir; if (d && fs.statSync(d).isDirectory()) return d; } catch { /* none chosen yet, or the folder is gone */ }
  const dir = path.join(DATA(), 'my-clips'); fs.mkdirSync(dir, { recursive: true }); return dir;
}
const clipIndex = { running: false, stop: false, done: 0, of: 0, last: null };
function myClipsState() {
  const dir = myClipsDir(); let count = 0, indexed = 0;
  try {
    const files = require('./src/stock/sources/library.js').listFiles(dir), words = require('./src/stock/library-index.js').loadIndex(dir);
    count = files.length; indexed = files.filter(f => words[path.relative(dir, f)]).length;
  } catch { try { count = fs.readdirSync(dir).filter(f => /\.(mp4|mov|m4v|webm|mkv)$/i.test(f)).length; } catch { /* unreadable folder */ } }
  return { dir, count, indexed, indexing: clipIndex.running ? { done: clipIndex.done, of: clipIndex.of } : null, last: clipIndex.last };
}
// The AI looks at the clips in small runs, so Stop takes effect after a few calls; every call is saved, nothing is lost.
async function runClipIndex(dir, verifyPaid) {
  const before = myClipsState();
  const control = new AbortController();                // Stop: no new AI call is started; the one already running is saved
  Object.assign(clipIndex, { running: true, stop: false, control, done: 0, of: Math.max(0, before.count - before.indexed), last: null });
  let made = 0, r = null;
  try {
    while (!clipIndex.stop) {                              // small runs, so one run never holds a Gmail account for long
      r = await require('./src/stock/library-index.js').indexFolder(dir, { env: process.env, verifyPaid, max: 24, signal: control.signal, onProgress: p => { clipIndex.done = made + p.done; } });
      made += r.newNow; clipIndex.done = made;
      if (r.stopped || r.unavailable || !r.left || !r.newNow) break;
    }
    const sum = r ? `${r.indexed} of ${r.total} clips are described` : 'Stopped';
    clipIndex.last = r && r.unavailable
      ? { ok: false, message: `${sum}. The AI could not look at more clips now (${String(r.unavailable).slice(0, 120)}). Add a free Gemini key on the API keys page, or try again later.` }
      : { ok: true, message: `${sum}${r && r.left ? (clipIndex.stop ? '. Stopped; press Index now to go on.' : `. ${r.left} could not be described; press Index now to try them again.`) : '.'}` };
  } catch (e) { clipIndex.last = { ok: false, message: `The clips could not be looked at: ${String((e && e.message) || e).slice(0, 160)}` }; }
  finally { clipIndex.running = false; }
}

function readBody(req, limit = 1e6) {
  return new Promise((resolve, reject) => {
    let size = 0; const parts = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('request too large')); req.destroy(); } else parts.push(c); });
    req.on('end', () => { try { resolve(parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {}); } catch { reject(new Error('body is not JSON')); } });
    req.on('error', reject);
  });
}

// Serves a file from a folder, refusing anything outside it.
// A part of the file is sent when the browser asks for one (Range): without it a video player cannot jump forward.
function serveFile(req, res, root, rel) {
  const file = path.resolve(root, '.' + path.sep + rel);
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { ok: false, error: 'not found' });
  const size = fs.statSync(file).size;
  const head = { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes' };
  const range = req.headers.range;
  if (!range) { res.writeHead(200, { ...head, 'Content-Length': size }); return fs.createReadStream(file).pipe(res); }
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
  // "5-" from byte 5 to the end, "5-9" those bytes, "-3" the last 3 bytes
  const start = !m || (m[1] === '' && m[2] === '') ? NaN : m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  const end = !m ? NaN : m[1] === '' || m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (!(start >= 0) || !(end >= start) || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}`, 'Cache-Control': 'no-store' }); return res.end(); }
  res.writeHead(206, { ...head, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
  fs.createReadStream(file, { start, end }).pipe(res);
}

// A name from the Videos list: a plain .mp4 file name, never a path.
const videoFile = name => { const n = String(name || ''); return /^[\w .()-]+\.mp4$/i.test(n) && !n.includes('..') ? path.join(VIDEOS(), n) : null; };
function folderBytes(dir) {
  let n = 0;
  try { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); n += e.isDirectory() ? folderBytes(p) : e.isFile() ? fs.statSync(p).size : 0; } } catch { /* gone meanwhile */ }
  return n;
}
function listVideos() {
  const dir = VIDEOS();
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => /\.mp4$/i.test(f)).map(f => {
    const st = fs.statSync(path.join(dir, f));
    return { name: f, bytes: st.size, made: st.mtime.toISOString(), url: '/videos/' + encodeURIComponent(f) };
  }).sort((a, b) => b.made.localeCompare(a.made));
}

async function api(req, res, url) {
  if (url.pathname === '/api/status' && req.method === 'GET') {
    const s = await hg.status(activeAccount());
    return send(res, 200, { ok: true, ...s, loginRunning: login.running, lastLogin: login.last });
  }
  if (url.pathname === '/api/heygen/accounts' && req.method === 'GET') {
    const active = activeAccount();
    const accounts = [];
    for (const a of hgAccounts()) {
      const s = await hg.status(a);
      accounts.push({ account: a, label: hgLabel(a), loggedIn: !!s.loggedIn, windowOpen: !!s.windowOpen, active: a === active });
    }
    return send(res, 200, { ok: true, active, accounts, loginRunning: login.running, loginAccount: login.account || null, lastLogin: login.last });
  }
  if (url.pathname === '/api/heygen/use' && req.method === 'POST') {
    const { account } = await readBody(req);
    if (!hgAccounts().includes(account)) return send(res, 400, { ok: false, message: 'Unknown account.' });
    setActive(account);
    return send(res, 200, { ok: true, active: account });
  }
  if ((url.pathname === '/api/login' || url.pathname === '/api/heygen/add') && req.method === 'POST') {
    if (login.running) return send(res, 200, { ok: true, started: false, loginRunning: true });
    const body = await readBody(req).catch(() => ({}));
    let acc = body && hgAccounts().includes(body.account) ? body.account : activeAccount();
    if (url.pathname === '/api/heygen/add') {                       // a new, empty profile for one more HeyGen account
      const nums = hgAccounts().map(n => (n === 'default' ? 1 : Number(n.split('-')[1])));
      acc = `heygen-${Math.max(...nums) + 1}`;
    }
    login.running = true; login.last = null; login.account = acc;
    hg.login(acc, { timeoutMin: 15 })
      .then(r => { if (r && r.ok) { const cur = activeAccount(); hg.status(cur).then(s => { if (!s.loggedIn) setActive(acc); }).catch(() => {}); } return r; })
      .then(r => { login.last = r; })
      .catch(e => { login.last = { ok: false, reason: 'error', message: e.message }; })
      .finally(() => { login.running = false; });
    return send(res, 200, { ok: true, started: true, loginRunning: true });
  }
  if (url.pathname === '/api/logout' && req.method === 'POST') {
    if (login.running) return send(res, 409, { ok: false, message: 'A login is still open. Finish or close it first.' });
    const body = await readBody(req).catch(() => ({}));
    if (!body || !hgAccounts().includes(body.account)) return send(res, 400, { ok: false, message: 'Say which HeyGen account to sign out.' });
    const r = await hg.logout(body.account);                       // only the account named, never a guess
    login.last = null;
    return send(res, r.ok ? 200 : 409, r);
  }
  if (url.pathname === '/api/close' && req.method === 'POST') {
    const closed = await hg.closeWindow(login.account || activeAccount());
    return send(res, 200, { ok: true, closed });
  }
  if (url.pathname === '/api/videos' && req.method === 'GET') {
    return send(res, 200, { ok: true, folder: VIDEOS(), videos: listVideos() });
  }
  // Where the videos are on this computer: opens the folder, or shows one video in it (Finder / Explorer).
  if (url.pathname === '/api/videos/reveal' && req.method === 'POST') {
    if (!ownScreen(req)) return send(res, 403, { ok: false, message: 'A folder is opened only from the tool\'s own screen.' });
    const { name } = (await readBody(req)) || {};
    const file = name ? videoFile(name) : null;
    if (name && (!file || !fs.existsSync(file))) return send(res, 200, { ok: false, message: 'This video is not in the folder any more.' });
    fs.mkdirSync(VIDEOS(), { recursive: true });
    const [cmd, args] = process.platform === 'darwin' ? ['open', file ? ['-R', file] : [VIDEOS()]]
      : process.platform === 'win32' ? ['explorer', [file ? `/select,${file}` : VIDEOS()]] : ['xdg-open', [VIDEOS()]];
    // HG_NO_WINDOWS=1: the tests check the answer without a window opening on the screen
    if (process.env.HG_NO_WINDOWS !== '1') { try { spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref(); } catch { return send(res, 200, { ok: false, message: 'Could not open the folder.', folder: VIDEOS() }); } }
    return send(res, 200, { ok: true, folder: VIDEOS(), file: file || '' });
  }
  // "Move to folder" (the owner's "cut", 29 Nov 2026): the video leaves the tool. The mp4 goes to the user's own folder;
  // then the tool keeps nothing of it: its entry in the Videos list and the job's working files are deleted.
  if (url.pathname === '/api/videos/move' && req.method === 'POST') {
    if (!ownScreen(req)) return send(res, 403, { ok: false, message: 'A video is moved only from the tool\'s own screen.' });
    const body = (await readBody(req)) || {};
    const file = videoFile(body.name);
    if (!file || !fs.existsSync(file)) return send(res, 200, { ok: false, message: 'This video is not in the list any more.' });
    const id = String(body.name).replace(/\.mp4$/i, ''), jobDir = path.join(DATA(), 'jobs', id);
    let state = ''; try { state = JSON.parse(fs.readFileSync(path.join(jobDir, 'status.json'), 'utf8')).state || 'unknown'; } catch { /* a video with no job folder */ }
    if (['new', 'waiting', 'running', 'needs_ok'].includes(state)) return send(res, 409, { ok: false, message: 'This video is still being made. Wait until it is finished, or stop it first.' });
    const picked = await pickFolder(body.dir || outputFolder(), 'Choose the folder for this video');
    if (picked.answer) return send(res, ...picked.answer);
    const dir = path.resolve(picked.dir), data = path.resolve(DATA());
    if (dir === data || dir.startsWith(data + path.sep)) return send(res, 400, { ok: false, message: 'Choose a folder of your own, outside the tool\'s own folders.' });
    const size = fs.statSync(file).size, ext = path.extname(body.name), stem = path.basename(body.name, ext);
    let target = path.join(dir, body.name), there = false;
    // already saved there when it was made (the chosen "Finished videos" folder): nothing to copy
    try { there = fs.statSync(target).size === size; } catch { /* not there */ }
    try {
      if (there) fs.rmSync(file);
      else {
        for (let n = 2; fs.existsSync(target); n++) target = path.join(dir, `${stem} (${n})${ext}`);   // never over a file that is already there
        try { fs.renameSync(file, target); }
        catch { fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL); if (fs.statSync(target).size !== size) throw new Error('the copy is not complete'); fs.rmSync(file); }   // another disk: copy, check, then remove
      }
    } catch (e) { return send(res, 200, { ok: false, message: `The video could not be moved: ${String((e && e.message) || e).slice(0, 160)}` }); }
    // only now, with the video safe in its place, the working files go
    let freed = 0;
    if (state) {
      if (insights) { try { insights.snapshotJob(jobDir, LEDGER()); } catch { /* the record is a bonus: the move goes on */ } }   // Insights keeps this video's numbers
      freed = folderBytes(jobDir); fs.rmSync(jobDir, { recursive: true, force: true });
    }
    // earlier versions of this video that the list had put aside (videos/old/<id>-<time>.mp4) go with it
    try { for (const f of fs.readdirSync(path.join(VIDEOS(), 'old'))) if (f.startsWith(`${id}-`) && /\.mp4$/i.test(f)) fs.rmSync(path.join(VIDEOS(), 'old', f)); } catch { /* no old folder */ }
    return send(res, 200, { ok: true, movedTo: target, folder: dir, freedBytes: freed });
  }
  // Make video and its progress: POST /api/make, GET /api/jobs, GET /api/jobs/<id>, POST /api/jobs/<id>/approve|resume|stop
  // Insights: cost and production of the videos (insights.js). Credits and dollars stay apart; what the logs do not hold is null.
  if (url.pathname === '/api/insights' && req.method === 'GET') {
    if (!insights) return send(res, 200, { ok: false, notWired: true, message: 'The Insights part did not load. See the server log.' });
    try {
      insightsKeep();
      return send(res, 200, insights.report(path.join(DATA(), 'jobs'), LEDGER(), { range: url.searchParams.get('range') || '30', state: job ? (id => job.status(id, { log: false }).state) : undefined }));
    } catch (e) { return send(res, 200, { ok: false, message: `Insights could not be read: ${String((e && e.message) || e).slice(0, 160)}` }); }
  }
  // A sound when a video is ready (playSound above). The setting is the server's, because the server rings.
  if (url.pathname === '/api/sound' && req.method === 'GET') return send(res, 200, { ok: true, on: soundOn() });
  if (url.pathname === '/api/sound' && req.method === 'POST') {
    if (!ownScreen(req)) return send(res, 403, { ok: false, message: 'The sound is changed only on the tool\'s own screen.' });
    const on = ((await readBody(req)) || {}).on !== false;
    fs.mkdirSync(DATA(), { recursive: true });
    fs.writeFileSync(path.join(DATA(), 'sound.json'), JSON.stringify({ on }));
    return send(res, 200, { ok: true, on });
  }
  if (url.pathname === '/api/sound/test' && req.method === 'POST') {
    if (!ownScreen(req)) return send(res, 403, { ok: false, message: 'The sound is tried only on the tool\'s own screen.' });
    const started = await new Promise(r => playSound('done', r));
    return send(res, 200, started ? { ok: true } : { ok: false, message: 'This computer has no sound player the tool can use (it needs afplay on a Mac, PowerShell on Windows, paplay on Linux).' });
  }
  if (job && await job.handle(req, res, url, { send, readBody })) return;
  if (url.pathname === '/api/make' && req.method === 'POST') {
    return send(res, 200, { ok: false, notWired: true, message: 'The Make video runner (src/job) did not load. See the server log.' });
  }
  if (images && url.pathname === '/api/gemini/accounts' && req.method === 'GET') {
    const list = await images.listAccounts({ live: false });
    return send(res, 200, { ok: true, capacity: images.capacity(list), adding: gAdd.running ? gAdd.statuses : null, lastAdd: gAdd.last,
      accounts: list.map(a => ({ name: a.name, email: a.email || '', status: a.status, today: a.imagesToday ?? 0,
        // the limit that really applies: the tool's cap (1,000 a day), the learned limit or Google's number, whichever is lowest
        limit: a.dailyLimitEstimate ?? a.dailyLimit ?? null, left: a.leftTodayEstimate ?? a.leftToday ?? null,
        limitSource: a.limitSource || null, limitNote: a.limitNote || '' })) });
  }
  if (images && url.pathname === '/api/gemini/accounts' && req.method === 'POST') {
    if (gAdd.running) return send(res, 409, { ok: false, message: 'Login windows are already opening. Finish or stop those first.' });
    const { count } = await readBody(req);
    const n = Math.max(1, Math.min(100, Math.round(Number(count) || 1)));
    Object.assign(gAdd, { running: true, statuses: [], control: {}, last: null });
    images.addAccounts(n, { control: gAdd.control, onStatus: s => { gAdd.statuses = s; } })
      .then(r => { const done = gAdd.statuses.filter(s => s.state === 'logged_in').length; gAdd.last = { ok: true, message: `${done} of ${n} account${n === 1 ? '' : 's'} logged in.`, result: r && r.summary }; })
      .catch(e => { gAdd.last = { ok: false, message: e.message }; })
      .finally(() => { gAdd.running = false; });
    return send(res, 200, { ok: true, started: true, message: `Opening ${n} login window${n === 1 ? '' : 's'}, one after another. Log in to a Google account in each.` });
  }
  // Log in ONE account that is already in the list (a row that is not signed in): the same login window, for that slot only.
  if (images && url.pathname === '/api/gemini/accounts/login' && req.method === 'POST') {
    if (gAdd.running) return send(res, 409, { ok: false, message: 'A login window is already open. Finish or stop that one first.' });
    const { name } = (await readBody(req)) || {};
    const acc = (await images.listAccounts({ live: false })).find(a => a.name === name);
    if (!acc) return send(res, 400, { ok: false, message: 'There is no such account.' });
    if (acc.status !== 'logged_out') return send(res, 200, { ok: true, started: false, message: 'This account is already logged in.' });
    Object.assign(gAdd, { running: true, statuses: [], control: {}, last: null });
    images.addAccounts(1, { names: [name], control: gAdd.control, onStatus: s => { gAdd.statuses = s; } })
      .then(() => { const done = gAdd.statuses.some(s => s.state === 'logged_in'); gAdd.last = { ok: done, message: done ? 'Logged in.' : 'Not logged in. Press Log in to try again.' }; })
      .catch(e => { gAdd.last = { ok: false, message: e.message }; })
      .finally(() => { gAdd.running = false; });
    return send(res, 200, { ok: true, started: true, message: 'A login window is opening for this account. Log in to Google there.' });
  }
  // Takes ONE Gmail account off the list. Its profile (the saved login) is put aside by src/images, never deleted.
  if (images && url.pathname === '/api/gemini/accounts/remove' && req.method === 'POST') {
    if (!ownScreen(req)) return send(res, 403, { ok: false, message: 'An account is removed only on the tool\'s own screen.' });
    if (typeof images.removeAccount !== 'function') return send(res, 200, { ok: false, message: 'This copy of the tool cannot remove a Gmail account yet.' });
    if (gAdd.running) return send(res, 409, { ok: false, message: 'A login window is open. Finish or stop it first.' });
    const { name } = (await readBody(req)) || {};
    if (!(await images.listAccounts({ live: false })).some(a => a.name === name)) return send(res, 400, { ok: false, message: 'There is no such account.' });
    let r; try { r = await images.removeAccount(name); } catch (e) { r = { ok: false, message: String((e && e.message) || e) }; }
    if (r && r.ok === false) return send(res, 200, { ok: false, message: r.message || 'This account could not be removed.' });
    return send(res, 200, { ok: true });
  }
  if (images && /^\/api\/gemini\/accounts\/(skip|stop)$/.test(url.pathname) && req.method === 'POST') {
    const what = url.pathname.endsWith('stop') ? 'stop' : 'skip';
    if (gAdd.running && gAdd.control && typeof gAdd.control[what] === 'function') gAdd.control[what]();
    return send(res, 200, { ok: true, running: gAdd.running });
  }
  // Avatar list of the HeyGen account in use (src/heygen/avatars.js: headless, read-only, free). Cached 10 minutes.
  if (url.pathname === '/api/avatars' && req.method === 'GET') {
    let av = null;
    try { av = require('./src/heygen/avatars.js'); } catch (e) { return send(res, 200, { ok: false, notWired: true, message: 'The avatar list part did not load.' }); }
    const acc = activeAccount(), pub = url.searchParams.get('public') === '1', key = `${acc}|${pub}`;
    const fresh = url.searchParams.get('fresh') === '1';
    if (!fresh && avCache[key] && Date.now() - avCache[key].at < 600000) return send(res, 200, avCache[key].data);
    const r = await av.listAvatars({ account: acc, includePublic: pub }).catch(e => ({ ok: false, reason: 'error', message: e.message }));
    const data = r.ok
      ? { ok: true, account: acc, avatars: r.avatars.map(a => ({ id: a.id, name: a.name, kind: a.kind, lookCount: a.lookCount,
          usable: !(a.looks || []).length || (a.looks || []).some(l => !/reject|fail/i.test(String(l.status || ''))) })), counts: r.counts }
      : { ok: false, reason: r.reason, message: r.reason === 'not_logged_in' ? 'Log in to HeyGen on the Accounts page first.' : (r.message || 'Could not read your avatars.') };
    if (data.ok) avCache[key] = { at: Date.now(), data };
    return send(res, 200, data);
  }
  // The account's own HeyGen voices, for a new avatar (src/heygen/create.js: headless, read-only, free). Cached 10 minutes.
  if (url.pathname === '/api/heygen/voices' && req.method === 'GET') {
    let create = null;
    try { create = require('./src/heygen/create.js'); } catch (e) { return send(res, 200, { ok: false, notWired: true, message: 'The HeyGen voices part did not load.' }); }
    const acc = activeAccount(), key = `voices|${acc}`;
    if (avCache[key] && Date.now() - avCache[key].at < 600000) return send(res, 200, avCache[key].data);
    const r = await create.listVoices({ account: acc }).catch(e => ({ ok: false, reason: 'error', message: e.message }));
    const data = r.ok
      ? { ok: true, account: acc, voices: r.voices }
      : { ok: false, reason: r.reason, message: r.reason === 'not_logged_in' ? 'Log in to HeyGen on the Accounts page first.' : (r.message || 'Could not read your HeyGen voices.') };
    if (data.ok) avCache[key] = { at: Date.now(), data };
    return send(res, 200, data);
  }
  // A new avatar from a photo, made in the user's own HeyGen account (src/heygen/create.js, headless). It goes live when
  // that file exports createAvatar; until then the answer is a calm "not connected yet".
  if (url.pathname === '/api/avatars/from-image' && req.method === 'POST') {
    let create = null; try { create = require('./src/heygen/create.js'); } catch {}
    if (!create || typeof create.createAvatar !== 'function') return send(res, 200, { ok: false, notWired: true, message: 'Photo saved. Making the avatar in HeyGen is not connected yet.' });
    const body = (await readBody(req)) || {};
    const uploads = path.resolve(DATA(), 'uploads') + path.sep, image = path.resolve(String(body.image || ''));
    const name = String(body.name || '').trim();
    if (!image.startsWith(uploads) || !fs.existsSync(image)) return send(res, 400, { ok: false, message: 'Choose the photo again.' });   // only a photo uploaded through this tool
    if (!name || name.length > 40) return send(res, 400, { ok: false, message: 'Give the avatar a name (40 characters at most).' });
    const r = await Promise.resolve().then(() => create.createAvatar({ image, name, voiceId: String(body.voiceId || '').slice(0, 100), account: activeAccount(), allowPaid: body.allowPaid === true }))
      .catch(e => ({ ok: false, reason: (e && e.reason) || 'error', message: e && e.message }));
    if (r && r.ok) { for (const k of Object.keys(avCache)) delete avCache[k]; return send(res, 200, { ok: true, avatar: r.avatar, credits: r.credits ?? null }); }
    const reason = (r && r.reason) || 'error';
    const why = { not_logged_in: 'Log in to HeyGen on the Accounts page first.',
      photo_refused: `HeyGen did not accept this photo. ${(r && r.message) || ''}`.trim(),
      timeout: 'HeyGen took too long. Press Refresh in a few minutes to see whether the avatar is there.' }[reason] || (r && r.message) || 'HeyGen could not make the avatar.';
    return send(res, 200, { ok: false, reason, message: why, estimate: (r && r.estimate) || null });
  }
  // Test a saved key with a call that costs nothing. The part that owns the key does the call (its checkKey).
  if (url.pathname === '/api/keys/test' && req.method === 'POST') {
    const { name } = await readBody(req);
    if (!KEY_NAMES.includes(name)) return send(res, 400, { ok: false, message: 'Unknown key name.' });
    const key = process.env[name];
    if (!key) return send(res, 200, { ok: true, works: false, message: 'No key saved yet.' });
    for (const part of ['voice', 'plan', 'stock']) {
      let check; try { check = require(`./src/${part}`).checkKey; } catch { continue; }
      if (typeof check !== 'function') continue;
      let r; try { r = await check(name, { env: process.env }); } catch (e) { r = { ok: false, message: String((e && e.message) || e) }; }
      if (!r) continue;                                 // not this part's key
      const text = String(r.message || (r.ok ? 'This key works.' : 'This key did not work.')).split(key).join('****').slice(0, 200);   // a key is never shown
      return send(res, 200, { ok: true, works: r.ok === true ? true : r.ok === false ? false : null, message: text });
    }
    return send(res, 200, { ok: true, works: null, message: 'This key cannot be tested yet.' });
  }
  // The eye button on the API keys page: the user's own saved key, shown on their own screen. Never logged.
  if (url.pathname === '/api/keys/reveal' && req.method === 'POST') {
    if (!ownScreen(req)) return send(res, 403, { ok: false, message: 'A saved key is shown only on the tool\'s own screen.' });
    const { name } = await readBody(req);
    if (!KEY_NAMES.includes(name)) return send(res, 400, { ok: false, message: 'Unknown key name.' });
    return process.env[name] ? send(res, 200, { ok: true, value: process.env[name] }) : send(res, 200, { ok: false, message: 'No key saved yet.' });
  }
  if (url.pathname === '/api/keys' && req.method === 'GET') {
    return send(res, 200, { ok: true, keys: Object.fromEntries(KEY_NAMES.map(k => [k, { set: !!process.env[k], last4: last4(process.env[k]) }])) });
  }
  if (url.pathname === '/api/keys' && req.method === 'POST') {
    const { name, value } = await readBody(req);
    if (!KEY_NAMES.includes(name)) return send(res, 400, { ok: false, message: 'Unknown key name.' });
    const v = String(value || '').trim();
    if (!v) {                                           // the field was emptied and saved: the key is taken out
      if (!ownScreen(req)) return send(res, 403, { ok: false, message: 'A saved key is removed only on the tool\'s own screen.' });
      setEnvValue(name, '');
      return send(res, 200, { ok: true, removed: true, last4: '' });
    }
    if (v.length < 8 || v.length > 400 || /\s/.test(v)) return send(res, 400, { ok: false, message: 'That does not look like a key.' });
    setEnvValue(name, v);
    return send(res, 200, { ok: true, last4: last4(v) });
  }
  // Reference channel: study a YouTube channel once, so videos follow its look (src/reference).
  if (url.pathname.startsWith('/api/reference/')) {
    const ref = refPart();
    if (!ref) return send(res, 200, { ok: false, notWired: true, message: 'The reference part is not in this copy of the tool yet.' });
    if (url.pathname === '/api/reference/status' && req.method === 'GET') return send(res, 200, { ok: true, ...refStudy });
    if (url.pathname === '/api/reference/list' && req.method === 'GET') {
      const ids = (await Promise.resolve(ref.list()).catch(() => [])) || [];
      const out = [];
      for (const it of ids) {
        const id = typeof it === 'string' ? it : it.id;
        const p = await Promise.resolve(ref.load(id)).catch(() => null);
        const profile = p && (p.profile || p);
        if (profile) out.push({ id, title: profile.title || id, channel: profile.channel || '', profile });
      }
      return send(res, 200, { ok: true, references: out });
    }
    if (url.pathname === '/api/reference/study' && req.method === 'POST') {
      if (refStudy.running) return send(res, 409, { ok: false, message: 'A channel is already being studied.' });
      const { url: link, allowPaid, freeOnly, fullVideo } = await readBody(req);
      if (!/^https?:\/\/(www\.|m\.)?youtube\.com\/|^https?:\/\/youtu\.be\//i.test(String(link || ''))) return send(res, 400, { ok: false, message: 'Paste a YouTube channel link.' });
      refStudy.running = true; refStudy.line = 'Starting…'; refStudy.last = null;
      Promise.resolve(ref.study(link, { allowPaid: allowPaid === true, freeOnly: freeOnly === true, fullVideo: fullVideo === true, log: l => { refStudy.line = String(l).slice(0, 200); } }))
        .then(r => { refStudy.last = r; }).catch(e => { refStudy.last = { ok: false, reason: 'error', message: e.message }; })
        .finally(() => { refStudy.running = false; });
      return send(res, 200, { ok: true, started: true });
    }
  }
  // Envato Elements accounts (stock): login in a plain window, then downloads run headless in the background.
  if (envato && url.pathname === '/api/envato/accounts' && req.method === 'GET') {
    return send(res, 200, { ok: true, accounts: envato.listAccounts(), adding: eAdd.running ? eAdd.name : null, last: eAdd.last });
  }
  if (envato && url.pathname === '/api/envato/add' && req.method === 'POST') {
    if (eAdd.running) return send(res, 409, { ok: false, message: 'A login window is already open. Finish it first.' });
    const names = new Set(envato.listAccounts().map(a => a.name));
    let n = 1; while (names.has(`envato-${n}`)) n++;
    const name = `envato-${n}`;
    try { envato.addAccount(name); } catch (e) { return send(res, 200, { ok: false, message: e.message }); }
    eAdd.running = true; eAdd.name = name; eAdd.last = null;
    envato.waitForLogin(name).then(r => { eAdd.last = r; }).catch(e => { eAdd.last = { name, loggedIn: false, note: e.message }; })
      .finally(() => { eAdd.running = false; });
    return send(res, 200, { ok: true, name });
  }
  if (envato && url.pathname === '/api/envato/finish' && req.method === 'POST') {   // "I'm signed in": close the login window, check
    const { name } = await readBody(req);
    if (!envato.listAccounts().some(a => a.name === name)) return send(res, 400, { ok: false, message: 'Unknown account.' });
    const r = await envato.finishLogin(name).catch(e => ({ name, loggedIn: false, note: e.message }));
    eAdd.last = r;
    return send(res, 200, { ok: true, ...r });
  }
  if (envato && url.pathname === '/api/envato/pause' && req.method === 'POST') {
    const { name, on } = await readBody(req);
    if (!envato.listAccounts().some(a => a.name === name)) return send(res, 400, { ok: false, message: 'Unknown account.' });
    envato.setDisabled(name, !!on);
    return send(res, 200, { ok: true });
  }
  if (envato && url.pathname === '/api/envato/remove' && req.method === 'POST') {
    const { name } = await readBody(req);
    if (!envato.listAccounts().some(a => a.name === name)) return send(res, 400, { ok: false, message: 'Unknown account.' });
    try { await envato.removeAccount(name); } catch (e) { return send(res, 200, { ok: false, message: e.message }); }
    if (eAdd.last && eAdd.last.name === name) eAdd.last = null;
    return send(res, 200, { ok: true });
  }
  // ego lite (src/ego): a browser the user installs and signs in to himself; stock searches can be read through it.
  if (url.pathname.startsWith('/api/ego/')) {
    const ego = egoPart();
    if (!ego) return send(res, 200, { ok: false, notWired: true, message: 'ego lite is not in this copy of the tool yet.' });
    if (url.pathname === '/api/ego/status' && req.method === 'GET') {
      const { path: _file, ...status } = await ego.egoStatus({ probe: url.searchParams.get('probe') === '1' });   // the file path stays on the server
      return send(res, 200, { ok: true, ...status });
    }
    if (url.pathname === '/api/ego/open' && req.method === 'POST') {
      // shortcut: only macOS opens an app by its name; on Windows the user opens it himself until the command is tried there
      if (process.platform !== 'darwin') return send(res, 200, { ok: false, message: 'Open ego lite from your apps, then press Check.' });
      try { execFileSync('open', ['-a', 'ego lite'], { stdio: 'ignore', timeout: 15000 }); }
      catch { return send(res, 200, { ok: false, message: 'ego lite did not open. Install it first (Get ego lite).' }); }
      return send(res, 200, { ok: true, message: 'ego lite is opening. Sign in to your sites inside it, then press Check.' });
    }
  }
  // My clips: a folder of the user's own licensed clips (e.g. Envato downloads), used first by the stock part.
  // Any folder can be chosen, and an AI describes each clip once (src/stock/library-index.js), so a file named
  // IMG_4821.mp4 is found by what it shows.
  if (url.pathname === '/api/my-clips' && req.method === 'GET') return send(res, 200, { ok: true, ...myClipsState() });
  if (url.pathname === '/api/my-clips/choose' && req.method === 'POST') {
    if (!ownScreen(req)) return send(res, 403, { ok: false, message: 'Only the tool\'s own screen can choose the folder.' });
    const got = await pickFolder(((await readBody(req)) || {}).dir, 'Choose the folder with your own clips');
    if (!got.dir) return send(res, ...got.answer);
    fs.writeFileSync(CLIPS_FILE(), JSON.stringify({ dir: got.dir }, null, 1));
    clipIndex.last = null;
    return send(res, 200, { ok: true, ...myClipsState() });
  }
  // Where finished videos are also saved: a folder of the user's choice. The screen sends it with every video as
  // output.folder, and src/job saves the video there too (never over another file).
  if (url.pathname === '/api/output-folder' && req.method === 'GET') return send(res, 200, { ok: true, dir: outputFolder() });
  if (url.pathname === '/api/output-folder' && req.method === 'POST') {
    if (!ownScreen(req)) return send(res, 403, { ok: false, message: 'Only the tool\'s own screen can choose the folder.' });
    const body = (await readBody(req)) || {};
    const got = body.clear === true ? { dir: '' } : await pickFolder(body.dir, 'Choose the folder for your finished videos');
    if (got.dir === undefined) return send(res, ...got.answer);
    fs.writeFileSync(OUT_FILE(), JSON.stringify({ dir: got.dir }, null, 1));
    return send(res, 200, { ok: true, dir: got.dir });
  }
  if (url.pathname === '/api/my-clips/index' && req.method === 'POST') {
    if (!ownScreen(req)) return send(res, 403, { ok: false, message: 'Only the tool\'s own screen can start this.' });
    if (clipIndex.running) return send(res, 409, { ok: false, message: 'The clips are already being looked at.' });
    const { verifyPaid } = (await readBody(req)) || {};
    runClipIndex(myClipsDir(), verifyPaid === true);      // in the background; GET /api/my-clips shows the progress
    return send(res, 200, { ok: true, started: true });
  }
  if (url.pathname === '/api/my-clips/index/stop' && req.method === 'POST') { clipIndex.stop = true; if (clipIndex.control) clipIndex.control.abort(); return send(res, 200, { ok: true }); }
  if (url.pathname === '/api/my-clips/open' && req.method === 'POST') {
    const dir = myClipsDir();
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
    try { spawn(cmd, [dir], { detached: true, stdio: 'ignore' }).unref(); } catch (e) { return send(res, 200, { ok: false, message: 'Could not open the folder.' }); }
    return send(res, 200, { ok: true, dir });
  }
  if (url.pathname === '/api/proxies' && req.method === 'GET') {
    const f = process.env.YTDLP_PROXY_FILE;
    const count = f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(l => l.trim()).length : 0;
    return send(res, 200, { ok: true, count });
  }
  if (url.pathname === '/api/proxies' && req.method === 'POST') {
    const { text } = await readBody(req);
    const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length > 1000 || lines.some(l => l.length > 300 || /\s/.test(l))) return send(res, 400, { ok: false, message: 'One proxy per line, without spaces (1,000 at most).' });
    const file = path.join(DATA(), 'proxies.txt');
    fs.mkdirSync(DATA(), { recursive: true });
    fs.writeFileSync(file, lines.join('\n') + (lines.length ? '\n' : ''), { mode: 0o600 });
    setEnvValue('YTDLP_PROXY_FILE', file);
    return send(res, 200, { ok: true, count: lines.length });
  }
  if (url.pathname === '/api/upload' && req.method === 'POST') {
    const name = decodeURIComponent(req.headers['x-file-name'] || 'file');
    const r = await saveUpload(req, name);
    return send(res, 200, { ok: true, ...r });
  }
  if (url.pathname === '/api/plan/providers' && req.method === 'GET') {
    // the owner's list (29 Nov 2026): Automatic first, then exactly these four, the free one first
    const by = Object.fromEntries([...require('./src/plan').providers(), require('./src/plan/llm.js').WEB].map(p => [p.id, p]));
    // Automatic = the plan part's own free-first order (CHAIN in src/plan/llm.js): keep these words in step with it
    const paid = ((by.openrouter && by.openrouter.models) || []).find(m => m.id === 'deepseek/deepseek-v4-pro');
    const auto = { id: 'auto', name: 'Automatic, free first', keyName: '', keyUrl: '', defaultModel: '',
      note: 'your Gmail accounts write the prompts; when they stop, your Gemini key takes over, and after that OpenRouter (DeepSeek V4 Pro, paid). It switches by itself',
      paidUsdPer10Min: (paid && paid.usdPer10Min) || 0,
      models: [{ id: '', label: 'Gmail accounts, then Gemini key, then OpenRouter', usdPer10Min: 0 }] };
    return send(res, 200, { ok: true, providers: [auto, ...['gemini-web', 'gemini', 'openlux', 'openrouter'].map(id => by[id]).filter(Boolean)] });
  }
  if (url.pathname === '/api/tools' && req.method === 'GET') {
    return send(res, 200, { ok: true, tools: checkTools() });
  }
  return send(res, 404, { ok: false, error: 'unknown API route' });
}

// ---------- a sound when a video is ready (owner, 30 Nov 2026: "done ka ... thoda loud sa") ----------
// "done" (a bright chime) when a video is ready, "problem" (a lower one) when one fails or waits for your yes. THIS SERVER plays
// it, with the computer's own player, not the page: a page is gone when VidStudio shows another screen, and its timers slow down
// in a hidden window, but this process always runs (and sees a video that another window or the command line makes too).
// HG_SOUND_CMD replaces the player (tests: a script that notes the file it is given). HG_SOUND_EVERY_MS: how often it looks.
// shortcut: Linux needs paplay (PulseAudio or PipeWire); add aplay when someone without it asks.
const soundOn = () => { try { return JSON.parse(fs.readFileSync(path.join(DATA(), 'sound.json'), 'utf8')).on !== false; } catch { return true; } };
function playSound(kind, then) {
  const file = path.join(PUBLIC, 'sounds', `${kind}.wav`), own = process.env.HG_SOUND_CMD;
  const [cmd, args] = own ? [own, [file]]
    : process.platform === 'darwin' ? ['/usr/bin/afplay', [file]]
    : process.platform === 'win32' ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(New-Object System.Media.SoundPlayer '${file.replace(/'/g, "''")}').PlaySync()`]]
    : ['paplay', [file]];
  let told = false; const tell = started => { if (!told) { told = true; if (then) then(started); } };
  try { spawn(cmd, args, { stdio: 'ignore', windowsHide: true }).on('spawn', () => tell(true)).on('error', () => tell(false)); } catch { tell(false); }
}
// Insights keeps one record per video in data/insights, so a video whose folder is deleted still counts. Looked at when the tool
// starts, every minute, when a page asks, and when a video is ready or has a problem. It only READS the job folders.
function insightsKeep() { if (insights) { try { insights.sync(path.join(DATA(), 'jobs'), LEDGER()); } catch { /* the next look tries again */ } } }
const soundSeen = {};
function soundScan() {
  let names = []; try { if (job) names = fs.readdirSync(job.jobsDir()).sort().reverse().slice(0, 12); } catch { return; }
  let kind = null;
  for (const n of names) {
    let j; try { j = job.status(n, { log: false }); } catch { continue; }   // a folder that is no video, or half deleted: skipped, the others still ring
    const was = soundSeen[j.id]; soundSeen[j.id] = j.state;
    if (was === undefined || was === j.state) continue;          // seen for the first time (the tool just started), or no change: silent
    if (j.state === 'failed' || j.state === 'needs_ok') kind = 'problem';
    else if (j.state === 'done' && kind !== 'problem') kind = 'done';
  }
  if (kind) insightsKeep();
  if (kind && soundOn()) playSound(kind);                        // two at once: one sound, the problem first
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (url.pathname.startsWith('/videos/')) return serveFile(req, res, VIDEOS(), decodeURIComponent(url.pathname.slice(8)));
    return serveFile(req, res, PUBLIC, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1)));
  } catch (e) {
    send(res, 500, { ok: false, error: e.message });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`heygen-tool screen: http://127.0.0.1:${PORT}`);
  // First look before anything is resumed: every video is remembered as it is, so only what changes from now on rings.
  soundScan();
  setInterval(soundScan, Number(process.env.HG_SOUND_EVERY_MS) || 2000).unref();
  setTimeout(insightsKeep, 1500).unref(); setInterval(insightsKeep, 60000).unref();   // Insights: the first records, then every minute
  // A video that was being made when the tool was closed or killed goes on by itself (owner, 29 Nov 2026: no more
  // "Continue" by hand after every restart). It uses the yes answers stored in the job; HeyGen is never paid twice.
  if (job && typeof job.resumeInterrupted === 'function') {
    try { const ids = job.resumeInterrupted(); if (ids.length) console.log(`resumed after the restart: ${ids.join(', ')}`); }
    catch (e) { console.error('resuming interrupted videos failed:', e.message); }
  }
});
