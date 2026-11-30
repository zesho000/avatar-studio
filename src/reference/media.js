'use strict';
// The free steps: yt-dlp (channel list, short sample parts) and ffmpeg/ffprobe (cuts, size, light, frames).
// No keys, no paid calls. yt-dlp goes through the stock part's proxy pool when the user set proxies
// (YTDLP_PROXY_FALLBACK, WEBSHARE_API_KEY, ...); without proxies it uses the computer's own address.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// A command is a string ("yt-dlp") or an array ([node, fakeScript]) so tests can use a fake tool.
function cmdOf(bin) {
  const list = Array.isArray(bin) ? bin : [bin];
  return { cmd: list[0], pre: list.slice(1) };
}

// Run a program; resolves { stdout, stderr }. onErr(line) sees stderr while it runs (ffmpeg's filter output).
function run(bin, args, { timeoutMs = 600000, signal, onErr, binary = false } = {}) {
  const { cmd, pre } = cmdOf(bin);
  const name = path.basename(String(pre[0] && /node(\.exe)?$/i.test(cmd) ? pre[0] : cmd));
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(stopped());
    let child;
    try { child = spawn(cmd, [...pre, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); }
    catch (e) { return reject(e); }
    const out = [];
    let err = '', partial = '', killed = false;
    const kill = () => { killed = true; try { child.kill('SIGKILL'); } catch { /* gone */ } };
    const timer = setTimeout(kill, timeoutMs);
    const onAbort = () => kill();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', d => {
      const s = String(d);
      err += s;
      if (err.length > 40000) err = err.slice(-20000);
      if (onErr) {
        const lines = (partial + s).split(/\r?\n/);
        partial = lines.pop();
        for (const l of lines) onErr(l);
      }
    });
    const done = () => { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); };
    child.on('error', e => {
      done();
      reject(e.code === 'ENOENT' ? new Error(`${name} is not installed or not on PATH`) : e);
    });
    child.on('close', code => {
      done();
      if (onErr && partial) onErr(partial);
      if (signal && signal.aborted) return reject(stopped());
      if (killed) return reject(new Error(`${name} took too long (over ${Math.round(timeoutMs / 1000)}s)`));
      if (code !== 0) {
        const tail = err.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' | ').slice(0, 400);
        return reject(new Error(`${name} failed (exit ${code}): ${tail}`));
      }
      const buf = Buffer.concat(out);
      resolve({ stdout: binary ? buf : buf.toString('utf8'), stderr: err });
    });
  });
}

function stopped() { const e = new Error('stopped'); e.stopped = true; return e; }

// ---------- yt-dlp ----------

// The stock part's proxy pool, when it is there (same settings as the stock clips). Optional.
async function proxyPool(env, log) {
  try {
    const { getProxyPool } = require('../stock/proxy.js');
    return await getProxyPool(env, log);
  } catch { return null; }
}

// yt-dlp on the current route: own address (browser cookies allowed) or a proxy through the local relay.
async function ytdlp(args, ctx, opts = {}) {
  const bin = ctx.bins.ytdlp;
  const pool = ctx.proxies;
  const mask = s => (pool && pool.mask ? pool.mask(s) : s);
  const cookies = ctx.env.YTDLP_COOKIES_FROM_BROWSER ? ['--cookies-from-browser', ctx.env.YTDLP_COOKIES_FROM_BROWSER] : [];
  try {
    if (!pool || !pool.size) return await run(bin, [...cookies, ...args], { signal: ctx.signal, ...opts });
    return await pool.runRelayed(async proxyUrl => {
      if (opts.before) opts.before();
      const extra = proxyUrl ? ['--proxy', proxyUrl, '--socket-timeout', '20'] : cookies;
      return run(bin, [...extra, ...args], { signal: ctx.signal, ...opts });
    });
  } catch (e) {
    if (e.stopped) throw e;
    let msg = mask(e.message);
    if (/confirm you.?re not a bot|sign in to confirm/i.test(msg)) {
      msg = 'YouTube asks for a sign-in (bot check). Add proxies (YTDLP_PROXY_FALLBACK or WEBSHARE_API_KEY) ' +
        'or set YTDLP_COOKIES_FROM_BROWSER=chrome, then try again';
    }
    throw new Error(msg);
  }
}

// "https://www.youtube.com/@name", "@name", "youtube.com/channel/UC...", ".../c/x", ".../user/x" → the channel's
// main address and its "Videos" tab (long videos only: Shorts and live streams have their own tabs).
function channelUrls(input) {
  let s = String(input || '').trim();
  if (!s) throw new Error('no channel link given');
  if (/^@[\w.-]+$/.test(s)) s = `https://www.youtube.com/${s}`;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  let u;
  try { u = new URL(s); } catch { throw new Error(`not a link: ${input}`); }
  if (!/(^|\.)youtube\.com$/i.test(u.hostname)) throw new Error('only YouTube channel links work (youtube.com/@name)');
  const m = u.pathname.match(/^\/(@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)/i);
  if (!m) throw new Error('this is not a channel link; use one like https://www.youtube.com/@name');
  const base = `https://www.youtube.com/${decodeURIComponent(m[1])}`;
  return { channel: base, videosUrl: `${base}/videos` };
}

// A video id from a watch / youtu.be / shorts / live / embed link, else null.
function videoIdOf(u) {
  const host = u.hostname.toLowerCase();
  let id = null;
  if (/(^|\.)youtu\.be$/.test(host)) id = u.pathname.split('/')[1];
  else if (u.pathname === '/watch') id = u.searchParams.get('v');
  else { const m = u.pathname.match(/^\/(?:shorts|live|embed|v)\/([^/?#]+)/i); if (m) id = m[1]; }
  return id && /^[\w-]{6,20}$/.test(id) ? id : null;
}

// What the user pasted: a channel, 1-3 videos (comma, space or newline between them), or a playlist.
//   → { kind: 'channel', channel, videosUrl } | { kind: 'videos', ids: [...] } | { kind: 'playlist', listId, url }
// A watch link that also carries &list= counts as that one video (use a /playlist?list= link for the playlist).
function parseInput(input) {
  const parts = String(input || '').split(/[\s,]+/).map(x => x.trim()).filter(Boolean);
  if (!parts.length) throw new Error('no channel link given');
  const ids = [];
  let other = null;
  for (const p of parts) {
    let u = null;
    if (!/^@/.test(p)) {
      try { u = new URL(/^https?:\/\//i.test(p) ? p : `https://${p}`); } catch { throw new Error(`not a link: ${p}`); }
      if (!/(^|\.)(youtube\.com|youtu\.be)$/i.test(u.hostname)) throw new Error('only YouTube links work (a channel, 1-3 videos or a playlist)');
    }
    const vid = u && videoIdOf(u);
    if (vid) { if (!ids.includes(vid)) ids.push(vid); continue; }
    const listId = u && u.pathname === '/playlist' && u.searchParams.get('list');
    if (listId && /^[\w-]{2,64}$/.test(listId)) other = other || { kind: 'playlist', listId, url: `https://www.youtube.com/playlist?list=${listId}` };
    else other = other || { kind: 'channel', ...channelUrls(p) };
    if (parts.length > 1) throw new Error('give ONE channel or playlist link, or 1-3 video links');
  }
  if (other) return other;
  return { kind: 'videos', ids: ids.slice(0, 3), dropped: Math.max(0, ids.length - 3) };
}

const watchUrl = id => `https://www.youtube.com/watch?v=${id}`;

// Title, length and channel of each given video (one yt-dlp call each, at the same time). Failed ones are left out.
async function videoInfo(ids, ctx) {
  const res = await eachLimited(ids, 3, async id => {
    const { stdout } = await ytdlp(['-j', '--skip-download', '--no-playlist', '--no-warnings', watchUrl(id)], ctx, { timeoutMs: 120000 });
    const j = JSON.parse(stdout.trim().split('\n').pop());
    return {
      id: String(j.id || id), title: String(j.title || '').trim(), seconds: Math.round(Number(j.duration) || 0),
      channelName: String(j.channel || j.uploader || '').trim(), channelUrl: j.channel_url || j.uploader_url || null,
    };
  });
  for (const r of res) if (!r.ok && r.error.stopped) throw r.error;
  const videos = res.filter(r => r.ok).map(r => r.value);
  if (!videos.length) throw new Error(`yt-dlp could not read the video(s): ${res[0].error.message}`);
  return { videos, failed: res.map((r, k) => (r.ok ? null : { id: ids[k], error: r.error.message })).filter(Boolean) };
}

// The first `max` videos of a playlist: { title, channelName, channelUrl, videos: [{ id, title, seconds }] }.
async function listPlaylist(url, ctx, { max = 3 } = {}) {
  const { stdout } = await ytdlp(['--flat-playlist', '--playlist-end', String(max + 3), '-J', '--no-warnings', url], ctx, { timeoutMs: 120000 });
  let j;
  try { j = JSON.parse(stdout); } catch { throw new Error('yt-dlp gave no playlist (is the link right, and the playlist public?)'); }
  const videos = (j.entries || []).filter(e => e && e.id && !/^\[(private|deleted) video\]$/i.test(e.title || ''))
    .map(e => ({ id: String(e.id), title: String(e.title || '').trim(), seconds: Math.round(Number(e.duration) || 0) }))
    .slice(0, max);
  return {
    title: String(j.title || '').trim(), channelName: String(j.channel || j.uploader || '').trim(),
    channelUrl: j.channel_url || j.uploader_url || null, videos,
  };
}

// Long videos of a channel: [{ id, title, seconds, views }]. Shorts (60 s or less) and lives are skipped.
//   pick 'newest' → the newest first;  pick 'top' → the most viewed first (by the view counts on the Videos tab).
// shortcut: 'top' ranks the newest TOP_SCAN long videos only (about 5 s to list); raise it for very old hits.
const TOP_SCAN = 300;
async function listVideos(videosUrl, ctx, { max = 15, pick = 'newest' } = {}) {
  const scan = pick === 'top' ? TOP_SCAN : max + 10;
  const { stdout } = await ytdlp(['--flat-playlist', '--playlist-end', String(scan), '-J',
    '--no-warnings', videosUrl], ctx, { timeoutMs: 180000 });
  let j;
  try { j = JSON.parse(stdout); } catch { throw new Error('yt-dlp gave no channel list (is the link right?)'); }
  return { title: String(j.channel || j.uploader || j.title || '').replace(/\s+-\s+Videos$/i, '').trim(), videos: pickVideos(j.entries, { max, pick }) };
}

// The long videos from a flat list, in the order the pick rule wants (pure; tested offline).
function pickVideos(entries, { max = 15, pick = 'newest' } = {}) {
  let videos = [];
  for (const e of entries || []) {
    if (!e || !e.id || /^(is_live|is_upcoming|post_live)$/.test(e.live_status || '')) continue;
    if (/\/shorts\//.test(e.url || '')) continue;
    const seconds = Math.round(Number(e.duration) || 0);
    if (seconds <= 60) continue;
    videos.push({ id: String(e.id), title: String(e.title || '').trim(), seconds, views: Number(e.view_count) || 0 });
  }
  if (pick === 'top') videos = videos.map((v, k) => [v, k]).sort((a, b) => b[0].views - a[0].views || a[1] - b[1]).map(x => x[0]);
  return videos.slice(0, max);
}

// Which part of a video to sample: from about 25% in (past the intro), `len` seconds long.
function sectionOf(seconds, len) {
  if (!(seconds > 0)) return { start: 30, end: 30 + len };
  const l = Math.min(len, Math.max(10, seconds - 10));
  const start = Math.round(clamp(seconds * 0.25, 5, Math.max(0, seconds - l - 5)));
  return { start, end: start + Math.round(l) };
}

// Download one short low-resolution part (video only). Returns the file path.
// seconds 0 = the whole video (still 360p, video only).
async function downloadSample(video, dir, ctx, { seconds = 75 } = {}) {
  const stem = `sample_${video.id.replace(/[^\w-]/g, '_')}`;
  const clean = () => {
    for (const f of fs.readdirSync(dir)) if (f.startsWith(`${stem}.`)) fs.rmSync(path.join(dir, f), { force: true });
  };
  const { start, end } = sectionOf(video.seconds, seconds);
  clean();
  const part = seconds > 0 ? ['--download-sections', `*${start}-${end}`,
    // seek straight to the part (behind a proxy ffmpeg would read the whole file up to it otherwise)
    '--downloader-args', 'ffmpeg_i:-short_seek_size 65536'] : [];
  await ytdlp([
    '-f', 'bv*[height<=360]/bv*[height<=480]/b[height<=480]/wv*/w',
    '-S', 'res:360', '--no-playlist', '--no-warnings', '--quiet', '--no-progress', '--no-part',
    ...part,
    '-o', path.join(dir, `${stem}.%(ext)s`).replace(/%(?!\(ext\)s)/g, '%%'),
    watchUrl(video.id),
  ], ctx, { timeoutMs: seconds > 0 ? 300000 : 1800000, before: clean });
  const made = fs.readdirSync(dir).filter(f => f.startsWith(`${stem}.`) && /\.(mp4|webm|mkv|mov)$/i.test(f) && !/\.f\d+\./.test(f));
  if (!made.length) throw new Error('yt-dlp made no file');
  return path.join(dir, made[0]);
}

// Words per minute from YouTube's own auto subtitles (the original-language track, "<lang>-orig"); null when there are
// none. "429 Too Many Requests" is tried again after a pause (pauseMs, then twice that).
async function wordsPerMinute(video, dir, ctx, { tries = 3, pauseMs = 15000 } = {}) {
  const stem = `subs_${video.id.replace(/[^\w-]/g, '_')}`;
  const file = () => fs.readdirSync(dir).find(f => f.startsWith(`${stem}.`) && f.endsWith('.json3'));
  const busy = s => /\b429\b|too many requests/i.test(s);
  for (let k = 1; ; k++) {
    let err = '';
    try {
      ({ stderr: err } = await ytdlp(['--skip-download', '--write-auto-subs', '--sub-langs', '.*-orig', '--sub-format', 'json3',
        '--no-playlist', '--quiet', '--no-progress', '-o', path.join(dir, `${stem}.%(ext)s`).replace(/%(?!\(ext\)s)/g, '%%'),
        watchUrl(video.id)], ctx, { timeoutMs: 120000 }));
    } catch (e) {
      if (e.stopped) throw e;
      err = e.message;
      if (!busy(err)) throw e;
    }
    if (file() || !busy(err)) break;
    if (k >= tries) throw new Error('YouTube said "too many requests" for the subtitles');
    await sleep(pauseMs * k, ctx.signal);
  }
  const f = file();
  if (!f) return null;
  const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  let words = 0, endMs = 0;
  for (const e of j.events || []) {
    for (const sg of e.segs || []) words += String(sg.utf8 || '').split(/\s+/).filter(Boolean).length;
    endMs = Math.max(endMs, (Number(e.tStartMs) || 0) + (Number(e.dDurationMs) || 0));
  }
  const secs = video.seconds > 0 ? video.seconds : endMs / 1000;
  return words > 0 && secs > 0 ? Math.round(words / (secs / 60)) : null;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(stopped());
    const t = setTimeout(() => { if (signal) signal.removeEventListener('abort', on); resolve(); }, ms);
    const on = () => { clearTimeout(t); reject(stopped()); };
    if (signal) signal.addEventListener('abort', on, { once: true });
  });
}

// ---------- ffmpeg / ffprobe ----------

async function probe(file, ctx) {
  const { stdout } = await run(ctx.bins.ffprobe, ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height:stream_side_data=rotation:format=duration', '-of', 'json', file],
  { timeoutMs: 60000, signal: ctx.signal });
  const j = JSON.parse(stdout || '{}');
  const s = (j.streams || [])[0] || {};
  let width = Number(s.width) || 0, height = Number(s.height) || 0;
  const rot = Math.abs(Number(((s.side_data_list || [])[0] || {}).rotation) || 0);
  if (rot === 90 || rot === 270) [width, height] = [height, width];
  return { width, height, duration: Number((j.format || {}).duration) || 0 };
}

// Cut times (seconds) with ffmpeg scene detection. Cuts closer than `minGap` to the last one (a flash, a
// fast dissolve) count once.
async function sceneCuts(file, ctx, { threshold = 0.3, minGap = 0.4, timeoutMs = 300000 } = {}) {
  const times = [];
  await run(ctx.bins.ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-an', '-sn',
    '-vf', `select='gt(scene,${threshold})',showinfo`, '-f', 'null', '-'], {
    timeoutMs, signal: ctx.signal,
    onErr: line => {
      if (!/Parsed_showinfo/.test(line)) return;
      const m = line.match(/pts_time:\s*([\d.]+)/);
      if (m) times.push(Number(m[1]));
    },
  });
  return cutsOf(times, minGap);
}

// Scene-change times → cuts: closer than minGap to the last one counts once; none in the first 0.2 s.
function cutsOf(times, minGap = 0.4) {
  const cuts = [];
  for (const t of times.slice().sort((a, b) => a - b)) if (!cuts.length || t - cuts[cuts.length - 1] >= minGap) cuts.push(t);
  return cuts.filter(t => t > 0.2);
}

// Average brightness and colour (0..1) from one frame a second (signalstats, free).
async function lightOf(file, ctx, { timeoutMs = 300000 } = {}) {
  const y = [], sat = [];
  await run(ctx.bins.ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-an', '-sn',
    '-vf', 'fps=1,scale=160:-2,signalstats,metadata=print', '-f', 'null', '-'], {
    timeoutMs, signal: ctx.signal,
    onErr: line => {
      let m = line.match(/lavfi\.signalstats\.YAVG=([\d.]+)/);
      if (m) y.push(Number(m[1]));
      m = line.match(/lavfi\.signalstats\.SATAVG=([\d.]+)/);
      if (m) sat.push(Number(m[1]));
    },
  });
  const avg = a => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
  const b = avg(y), s = avg(sat);
  // YAVG is 0..255 (8-bit); SATAVG is about 0..128 in practice
  return { brightness: b == null ? null : round2(b / 255), colour: s == null ? null : round2(Math.min(1, s / 128)) };
}

async function frameAt(file, t, out, ctx) {
  await run(ctx.bins.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', t.toFixed(2), '-i', file,
    '-frames:v', '1', '-vf', 'scale=480:480:force_original_aspect_ratio=decrease', '-q:v', '5', out],
  { timeoutMs: 60000, signal: ctx.signal });
  if (!fs.existsSync(out)) throw new Error('ffmpeg made no frame');
}

const round2 = x => Math.round(x * 100) / 100;

// "16:9" or "9:16" (square counts as 16:9: the tool only makes these two shapes).
const shapeOf = (w, h) => (w > 0 && h > w * 1.05 ? '9:16' : '16:9');

// Run fn over items, `limit` at a time; results in item order. Errors are kept per item.
async function eachLimited(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const k = next++;
      try { out[k] = { ok: true, value: await fn(items[k], k) }; }
      catch (e) { out[k] = { ok: false, error: e }; }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

module.exports = {
  run, stopped, proxyPool, ytdlp, channelUrls, parseInput, videoIdOf, watchUrl, videoInfo, listPlaylist, listVideos, pickVideos, TOP_SCAN, sectionOf, downloadSample, wordsPerMinute,
  probe, sceneCuts, cutsOf, lightOf, frameAt, shapeOf, eachLimited, round2,
};
