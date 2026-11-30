// ============================================================
//  AVATAR LIST (read-only)
//  Lists the avatars in the user's own logged-in HeyGen account, in a
//  headless Chrome on the saved profile (nothing opens on the screen).
//
//    listAvatars({ account, log, includePublic, timeoutMs })
//      → { ok: true, avatars: [{ id, name, kind, type, preview, lookCount, looks }], counts, source, ms }
//      → { ok: false, reason: 'not_logged_in' | 'profile_busy' | 'timeout' | 'chrome_failed' | 'api_error', message }
//
//  How: open https://app.heygen.com/avatar/my-avatars and read the JSON that the
//  page itself asks HeyGen for (GET api2.heygen.com/v2/avatar_group.private.list),
//  via Network.responseReceived + Network.getResponseBody. The remaining pages
//  (and the public avatars, GET /v3/avatar_group.public.list, the "Public Avatars"
//  tab) are read with the same GET calls from inside the page, so the browser
//  adds the login cookies itself. The tool never reads, prints or stores them.
//
//  STRICTLY READ-ONLY: only GET list calls. Nothing is clicked, created,
//  uploaded, bought or deleted, and no credits are used.
// ============================================================
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const chrome = require('../chrome.js');

const PAGE_URL = 'https://app.heygen.com/avatar/my-avatars';
const API = 'https://api2.heygen.com';
const PRIVATE_LIST = /\/v2\/avatar_group\.private\.list(\?|$)/;
const LOGIN_PATH = /\/(login|signin|sign-in|signup|sign-up|register|auth|oauth|sso)(\/|$)/i;
const PAGE_SIZE = 100;          // HeyGen allows limit <= 100
const LOOK_LIMIT = 50;          // and look_limit <= 50
const MAX_PAGES = 30;           // safety stop (3,000 avatars)
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Runs INSIDE the page: keeps only the fields we use, so the answer stays small
// (a full public page is about 1 MB, which is too big for one DevTools message).
function slimInPage(j) {
  if (!j || j.code !== 100 || !j.data) return j ? { code: j.code, msg: j.msg || j.message } : null;
  const d = j.data;
  const list = d.avatar_groups_with_looks || d.avatar_groups || [];
  return { code: j.code, data: { total: d.total, avatar_groups_with_looks: list.map(e => {
    const g = e.avatar_group || e;
    return {
      avatar_group: { id: g.id, name: g.name, group_type: g.group_type, preview_image: g.preview_image,
        num_looks: g.num_looks, is_premium: g.is_premium, is_expired: g.is_expired },
      looks: (e.looks || []).map(x => { const l = x.look || x; return { look: {
        id: l.id || l.look_id, look_name: l.look_name, name: l.name, status: l.status,
        image_url: l.image_url, preview_image_url: l.preview_image_url, motion_preview_url: l.motion_preview_url } }; }),
    };
  }) } };
}

// ---------- tiny CDP client for one tab ----------

function connectTab(wsUrl, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    const listeners = new Set();
    let lastId = 0, closed = false;
    const t = setTimeout(() => reject(new Error('Chrome tab did not answer.')), timeoutMs);
    ws.onerror = () => { clearTimeout(t); reject(new Error('Could not connect to the Chrome tab.')); };
    ws.onclose = () => {
      closed = true;
      for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('Chrome closed the connection.')); }
      pending.clear();
    };
    ws.onmessage = ev => {
      let m;
      try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')); } catch { return; }
      if (m.id) {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id); clearTimeout(p.timer);
        m.error ? p.reject(new Error(`${p.method}: ${m.error.message}`)) : p.resolve(m.result);
        return;
      }
      for (const fn of listeners) { try { fn(m.method, m.params || {}); } catch {} }
    };
    ws.onopen = () => {
      clearTimeout(t);
      resolve({
        send(method, params = {}, ms = 30000) {
          if (closed) return Promise.reject(new Error('Chrome connection is closed.'));
          const id = ++lastId;
          return new Promise((res, rej) => {
            const timer = setTimeout(() => { pending.delete(id); rej(new Error(`${method}: no answer`)); }, ms);
            pending.set(id, { resolve: res, reject: rej, timer, method });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        on(fn) { listeners.add(fn); },
        close() { try { ws.close(); } catch {} },
      });
    };
  });
}

// ---------- Chrome: headless on the profile, or re-use an open one ----------

async function openChrome(account, log) {
  const dir = chrome.profileDir(account);
  let port = await chrome.runningPort(dir);
  if (port) { log('This account\'s Chrome is already open. Re-using it (a new background tab).'); return { port, fresh: false }; }
  if (chrome.profilePids(dir).length) {
    const e = new Error('This account\'s login window is open. Close it first, then try again.');
    e.reason = 'profile_busy'; throw e;
  }
  fs.rmSync(path.join(dir, 'DevToolsActivePort'), { force: true });
  const args = [`--user-data-dir=${dir}`, '--remote-debugging-port=0', '--headless=new',
    '--no-first-run', '--no-default-browser-check', '--window-size=1400,900', 'about:blank'];
  const child = spawn(chrome.findChrome(), args, { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
  for (let i = 0; i < 60 && !port; i++) { await sleep(500); port = await chrome.runningPort(dir); }
  if (!port) { const e = new Error('Chrome did not start for this account.'); e.reason = 'chrome_failed'; throw e; }
  log('Headless Chrome started (nothing on screen).');
  return { port, fresh: true };
}

// ---------- turning HeyGen's JSON into a simple list ----------

function cleanLook(entry) {
  const l = (entry && entry.look) || entry || {};
  return {
    id: l.id || l.look_id || null,
    name: l.look_name || l.name || '',
    status: l.status || null,                       // e.g. completed, moderation_rejected
    preview: l.image_url || l.preview_image_url || l.motion_preview_url || null,
  };
}

function cleanGroup(e, kind) {
  const g = (e && e.avatar_group) || e || {};
  const looks = Array.isArray(e && e.looks) ? e.looks.map(cleanLook) : [];
  return {
    id: g.id,
    name: g.name || '',
    kind,                                           // 'mine' | 'public'
    type: g.group_type || null,                     // e.g. PHOTO, VIDEO, PUBLIC
    preview: g.preview_image || (looks[0] && looks[0].preview) || null,
    lookCount: typeof g.num_looks === 'number' ? g.num_looks : looks.length,
    looks,
    ...(g.is_premium ? { premium: true } : {}),
    ...(g.is_expired ? { expired: true } : {}),
  };
}

const groupsOf = data => (data && (data.avatar_groups_with_looks || data.avatar_groups)) || [];

// ---------- main ----------

async function listAvatars({ account = 'default', log = () => {}, includePublic = true, timeoutMs = 60000 } = {}) {
  const t0 = Date.now();
  const done = (r) => ({ ...r, ms: Date.now() - t0 });
  let browser, tab, tabId;

  try {
    if (!fs.existsSync(chrome.profileDir(account))) return done({ ok: false, reason: 'not_logged_in', message: `No saved profile for "${account}". Log in first.` });
    browser = await openChrome(account, log);
    const { port } = browser;

    // Quick cookie check (names/flag only, nothing is printed or kept).
    const cookies = await chrome.liveCookies(port, 'heygen.com').catch(() => null);
    if (cookies) {
      const flag = cookies.find(c => c.name === 'heygen_is_login');
      if (flag ? flag.value !== 'true' : !cookies.some(c => c.name === 'heygen_token'))
        return done({ ok: false, reason: 'not_logged_in', message: 'This HeyGen account is not logged in. Log in first.' });
    }

    const r = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT', signal: AbortSignal.timeout(5000) });
    const t = await r.json();
    tabId = t.id;
    tab = await connectTab(t.webSocketDebuggerUrl);

    // Watch the page's own call to the private avatar list.
    let firstUrl = null, firstId = null, firstStatus = 0, loginSeen = false;
    let gotBody = null;
    const bodyReady = new Promise(resolve => { gotBody = resolve; });
    tab.on(async (method, p) => {
      if (method === 'Page.frameNavigated' && p.frame && !p.frame.parentId) {
        try { const u = new URL(p.frame.url); if (u.hostname.endsWith('heygen.com') && LOGIN_PATH.test(u.pathname)) { loginSeen = true; gotBody(null); } } catch {}
      }
      if (method === 'Network.responseReceived' && !firstId && PRIVATE_LIST.test(p.response.url) && p.type !== 'Preflight') {
        firstId = p.requestId; firstUrl = p.response.url; firstStatus = p.response.status;
      }
      if (method === 'Network.loadingFinished' && p.requestId === firstId) {
        try {
          const b = await tab.send('Network.getResponseBody', { requestId: firstId });
          gotBody(JSON.parse(b.base64Encoded ? Buffer.from(b.body, 'base64').toString('utf8') : b.body));
        } catch { gotBody(undefined); }
      }
    });
    await tab.send('Network.enable', { maxResourceBufferSize: 10e6, maxTotalBufferSize: 40e6 });
    await tab.send('Page.enable');
    log('Opening HeyGen avatars page…');
    await tab.send('Page.navigate', { url: PAGE_URL });

    let timer;
    const first = await Promise.race([bodyReady, new Promise(r => { timer = setTimeout(() => r('timeout'), timeoutMs); })]);
    clearTimeout(timer);
    if (loginSeen) return done({ ok: false, reason: 'not_logged_in', message: 'HeyGen showed its login page. Log in first.' });
    if (first === 'timeout') return done({ ok: false, reason: 'timeout', message: `HeyGen did not load the avatar list within ${Math.round(timeoutMs / 1000)} s.` });
    if (firstStatus === 401 || firstStatus === 403) return done({ ok: false, reason: 'not_logged_in', message: 'HeyGen refused the avatar list (not logged in).' });
    if (!first || first.code !== 100 || !first.data) return done({ ok: false, reason: 'api_error', message: `HeyGen avatar list answered with an error${first && (first.msg || first.message) ? ': ' + (first.msg || first.message) : ''}.` });
    log(`Page loaded. HeyGen says ${first.data.total} own avatar(s).`);

    // Same GET call, from inside the page (the browser adds its own cookies).
    const getJson = async url => {
      const expr = `fetch(${JSON.stringify(url)}, { credentials: 'include' }).then(async r => ({ http: r.status, j: (${slimInPage.toString()})(await r.json().catch(() => null)) }))`;
      const res = await tab.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, 30000);
      const v = res.result && res.result.value;
      if (!v || !v.j || v.j.code !== 100 || !v.j.data) throw new Error(`HeyGen answered ${v ? v.http : 'nothing'}${v && v.j && (v.j.msg || v.j.message) ? ': ' + (v.j.msg || v.j.message) : ''}`);
      return v.j.data;
    };
    const readAll = async (base, kind) => {
      const out = new Map();
      let total = Infinity;
      for (let page = 1; page <= MAX_PAGES && out.size < total; page++) {
        const data = await getJson(`${base}&page=${page}`);
        total = typeof data.total === 'number' ? data.total : 0;
        const list = groupsOf(data);
        const before = out.size;
        for (const e of list) { const a = cleanGroup(e, kind); if (a.id && !out.has(a.id)) out.set(a.id, a); }
        if (!list.length || out.size === before) break;
      }
      return [...out.values()];
    };

    let mine, source = 'GET /v2/avatar_group.private.list (page response + same call from the page)';
    try {
      mine = await readAll(`${API}/v2/avatar_group.private.list?limit=${PAGE_SIZE}&display_type=LIST&look_limit=${LOOK_LIMIT}`, 'mine');
    } catch (e) {
      log(`Could not read every page (${e.message}). Using what the page loaded.`);
      mine = groupsOf(first.data).map(e => cleanGroup(e, 'mine'));
      source = 'GET /v2/avatar_group.private.list (page response only)';
    }

    let pub = [], publicError = null;
    if (includePublic) {
      log('Reading public avatars…');
      try {
        pub = await readAll(`${API}/v3/avatar_group.public.list?limit=${PAGE_SIZE}&list_filter=ALL&display_type=LIST&look_limit=1`, 'public');
        source += ' + GET /v3/avatar_group.public.list';
      } catch (e) { publicError = e.message; log(`Public avatars not read: ${e.message}`); }
    }

    const mineIds = new Set(mine.map(a => a.id));
    const avatars = [...mine, ...pub.filter(a => !mineIds.has(a.id))];
    const counts = avatars.reduce((c, a) => { c[a.kind] = (c[a.kind] || 0) + 1; return c; }, {});
    log(`Done: ${counts.mine || 0} own, ${counts.public || 0} public.`);
    return done({ ok: true, account, avatars, counts, source, ...(publicError ? { publicError } : {}) });
  } catch (e) {
    return done({ ok: false, reason: e.reason || 'error', message: e.message });
  } finally {
    if (tab) tab.close();
    if (browser) {
      if (browser.fresh) await chrome.closeProfile(account).catch(() => {});
      else if (tabId) await fetch(`http://127.0.0.1:${browser.port}/json/close/${tabId}`, { signal: AbortSignal.timeout(3000) }).catch(() => {});
    }
  }
}

module.exports = { listAvatars };
