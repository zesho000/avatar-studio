'use strict';
// Proxies for the yt-dlp sources (YouTube, Dailymotion), the way Frontier does it (same setting names):
//
//   YTDLP_PROXY            always go through this proxy (or these, comma or new line separated)
//   YTDLP_PROXY_FALLBACK   start on the computer's own address; after the first refusal ("not a bot", 429,
//                          "too many requests") use these proxies for 6 hours (STOCK_PROXY_HOLD_HOURS)
//   YTDLP_PROXY_FILE       a text file with one proxy per line (added to the fallback list)
//   WEBSHARE_API_KEY       the fallback list is loaded from your Webshare account (read-only API call)
//   YTDLP_PROXY_FIRST=1    use the fallback list from the start
//
// When a proxy is refused too, or does not answer, the next one is used (that one rests for 10 minutes).
// Proxy formats: http://user:pass@host:port, socks5://user:pass@host:port, host:port, user:pass@host:port,
// host:port:user:pass (Webshare's list). {session} anywhere in it gets a new random id for every call, which
// gives a new exit address on residential proxies (e.g. Evomi).
//
// yt-dlp downloads a part of a video with ffmpeg, and ffmpeg does not send the proxy password the way some
// providers want it (Frontier, 13 Oct 2026: Evomi answered 400). So every call goes through a small local relay
// without a password, which adds the credentials itself (HTTP CONNECT or SOCKS5 upstream).
// Proxy addresses and passwords are never logged: only "proxy 2 of 10".
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const { getJson } = require('./net.js');

// The site refused this address: switch to (the next) proxy.
const REFUSED = /not a bot|sign in to confirm|confirm you.{0,3}re not|\b429\b|too many requests|rate.?limit|captcha|unusual traffic/i;
// The proxy itself failed: try the next proxy.
const PROXY_FAIL = /proxy|tunnel|socks|\b40[07]\b|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND|socket hang up|timed? ?out/i;

const UA = 'heygen-tool-stock/1.0';
const MARK = 'SESSIONMARK7Q';

// ---------- parsing and masking ----------

function parseProxy(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  let url;
  if (/^[a-z0-9+.-]+:\/\//i.test(raw)) url = raw;
  else {
    const p = raw.split(':');
    if (p.length === 4 && /^\d+$/.test(p[1])) {
      url = `http://${encodeURIComponent(p[2])}:${encodeURIComponent(p[3])}@${p[0]}:${p[1]}`;   // host:port:user:pass
    } else url = `http://${raw}`;                                                                // host:port, user:pass@host:port
  }
  let u;
  try { u = new URL(url.replace(/\{session\}/g, MARK)); } catch { return null; }
  const protocol = u.protocol.replace(':', '').toLowerCase();
  if (!['http', 'https', 'socks5', 'socks5h'].includes(protocol) || !u.hostname || !u.port) return null;
  const back = s => decodeURIComponent(s || '').split(MARK).join('{session}');
  return {
    raw, protocol,
    host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port),
    user: back(u.username), pass: back(u.password),
    session: raw.includes('{session}'),
  };
}

function listFrom(text) {
  return String(text || '').split(/[\s,]+/).map(parseProxy).filter(Boolean);
}

// The same proxy with a fresh session id in place of {session}.
function withSession(p, id) {
  if (!p.session) return p;
  const f = s => String(s).split('{session}').join(id);
  return { ...p, user: f(p.user), pass: f(p.pass), host: f(p.host) };
}

const newSession = () => crypto.randomBytes(5).toString('hex').slice(0, 8);   // 8 letters/digits (Evomi: 6-10)

// Remove proxy addresses, user names and passwords from a message.
function mask(text, proxies = []) {
  let s = String(text || '');
  const parts = new Set();
  for (const p of proxies) {
    for (const v of [p.raw, p.user, p.pass, `${p.host}:${p.port}`, p.host]) if (v && v.length >= 4) parts.add(v);
  }
  for (const v of [...parts].sort((a, b) => b.length - a.length)) s = s.split(v).join('…');
  return s
    .replace(/(?<=:\/\/)[^@\s/]+@/g, '…@')             // any user:password@ after a scheme
    .replace(/[^\s/@:'"(]+:[^@\s/]+@/g, '…@');         // and a bare user:password@host
}

// ---------- a tunnel through one proxy ----------

function readHead(sock, max = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const onData = d => {
      buf = Buffer.concat([buf, d]);
      const end = buf.indexOf('\r\n\r\n');
      if (end >= 0) {
        cleanup();
        resolve({ head: buf.slice(0, end).toString('latin1'), rest: buf.slice(end + 4) });
      } else if (buf.length > max) { cleanup(); reject(new Error('proxy answer too long')); }
    };
    const onEnd = () => { cleanup(); reject(new Error('proxy closed the connection')); };
    const onErr = e => { cleanup(); reject(e); };
    // pause: nothing that arrives before the pipe is set up may be lost (pipe() resumes the socket)
    const cleanup = () => { sock.off('data', onData); sock.off('end', onEnd); sock.off('error', onErr); sock.pause(); };
    sock.on('data', onData);
    sock.once('end', onEnd);
    sock.once('error', onErr);
    sock.resume();
  });
}

// Read exactly n bytes (SOCKS5 handshake).
function readBytes(sock, n, state) {
  return new Promise((resolve, reject) => {
    const take = () => {
      if (state.buf.length >= n) {
        const out = state.buf.slice(0, n);
        state.buf = state.buf.slice(n);
        cleanup();
        resolve(out);
        return true;
      }
      return false;
    };
    const onData = d => { state.buf = Buffer.concat([state.buf, d]); take(); };
    const onEnd = () => { cleanup(); reject(new Error('socks proxy closed the connection')); };
    const onErr = e => { cleanup(); reject(e); };
    const cleanup = () => { sock.off('data', onData); sock.off('end', onEnd); sock.off('error', onErr); sock.pause(); };
    if (take()) return;
    sock.on('data', onData);
    sock.once('end', onEnd);
    sock.once('error', onErr);
    sock.resume();
  });
}

function connectTo(p, timeoutMs) {
  return new Promise((resolve, reject) => {
    const opts = { host: p.host, port: p.port };
    const sock = p.protocol === 'https' ? tls.connect({ ...opts, servername: p.host }) : net.connect(opts);
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('proxy did not answer (timed out)')); }, timeoutMs);
    sock.once(p.protocol === 'https' ? 'secureConnect' : 'connect', () => { clearTimeout(timer); resolve(sock); });
    sock.once('error', e => { clearTimeout(timer); reject(new Error(`proxy connection failed (${e.code || e.message})`)); });
  });
}

// A socket to host:port that goes through proxy p (credentials added here).
async function openTunnel(p, host, port, timeoutMs = 20000) {
  const sock = await connectTo(p, timeoutMs);
  const timer = setTimeout(() => sock.destroy(new Error('proxy tunnel timed out')), timeoutMs);
  try {
    if (p.protocol.startsWith('socks')) {
      const st = { buf: Buffer.alloc(0) };
      sock.write(Buffer.from(p.user ? [5, 2, 0, 2] : [5, 1, 0]));
      const [ver, method] = await readBytes(sock, 2, st);
      if (ver !== 5 || method === 0xff) throw new Error('socks proxy refused every login method');
      if (method === 2) {
        const u = Buffer.from(p.user), w = Buffer.from(p.pass);
        sock.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([w.length]), w]));
        const [, ok] = await readBytes(sock, 2, st);
        if (ok !== 0) throw new Error('socks proxy refused the user name or password');
      }
      const h = Buffer.from(host);
      sock.write(Buffer.concat([Buffer.from([5, 1, 0, 3, h.length]), h, Buffer.from([port >> 8, port & 255])]));
      const head = await readBytes(sock, 4, st);
      if (head[1] !== 0) throw new Error(`socks proxy could not connect (code ${head[1]})`);
      const len = head[3] === 1 ? 4 : head[3] === 4 ? 16 : (await readBytes(sock, 1, st))[0];
      await readBytes(sock, len + 2, st);
      if (st.buf.length) sock.unshift(st.buf);
    } else {
      const auth = p.user ? `Proxy-Authorization: Basic ${Buffer.from(`${p.user}:${p.pass}`).toString('base64')}\r\n` : '';
      sock.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${auth}\r\n`);
      const { head, rest } = await readHead(sock);
      const status = Number((head.match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})/) || [])[1]);
      if (status !== 200) throw new Error(`proxy answered ${status || 'nothing'} to CONNECT`);
      if (rest.length) sock.unshift(rest);
    }
    clearTimeout(timer);
    return sock;
  } catch (e) {
    clearTimeout(timer);
    sock.destroy();
    throw e;
  }
}

// ---------- the local relay (no password) for yt-dlp and its ffmpeg ----------

async function startRelay(p, { timeoutMs = 20000 } = {}) {
  const sockets = new Set();
  const track = s => { sockets.add(s); s.once('close', () => sockets.delete(s)); s.on('error', () => {}); };
  const join = (a, b) => {
    a.pipe(b); b.pipe(a);
    a.once('close', () => b.destroy());
    b.once('close', () => a.destroy());
  };
  const server = net.createServer(async client => {
    track(client);
    try {
      const { head, rest } = await readHead(client);
      const lines = head.split('\r\n');
      const c = lines[0].match(/^CONNECT\s+(\[[^\]]+\]|[^\s:]+):(\d+)\s+HTTP\/1\.[01]$/i);
      if (c) {
        const up = await openTunnel(p, c[1].replace(/^\[|\]$/g, ''), Number(c[2]), timeoutMs);
        track(up);
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (rest.length) up.write(rest);
        join(client, up);
        return;
      }
      const g = lines[0].match(/^([A-Z]+)\s+http:\/\/([^/\s:]+)(?::(\d+))?(\/\S*)?\s+(HTTP\/1\.[01])$/i);
      if (!g) { client.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
      const keep = lines.slice(1).filter(l => !/^proxy-/i.test(l));
      let up, out;
      if (p.protocol.startsWith('socks')) {                  // plain HTTP: through a tunnel, origin-form request
        up = await openTunnel(p, g[2], Number(g[3] || 80), timeoutMs);
        out = [`${g[1]} ${g[4] || '/'} ${g[5]}`, ...keep];
      } else {                                                // plain HTTP: ask the proxy, with the password added
        up = await connectTo(p, timeoutMs);
        const auth = p.user ? [`Proxy-Authorization: Basic ${Buffer.from(`${p.user}:${p.pass}`).toString('base64')}`] : [];
        out = [lines[0], ...keep, ...auth];
      }
      track(up);
      up.write(`${out.join('\r\n')}\r\n\r\n`);
      if (rest.length) up.write(rest);
      join(client, up);
    } catch {
      try { client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch { /* gone */ }
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close() {
      server.close();
      for (const s of sockets) s.destroy();
    },
  };
}

// GET JSON from an https URL through proxy p (Dailymotion search when it runs through a proxy).
async function getJsonVia(url, p, { headers = {}, timeoutMs = 30000, label = 'request' } = {}) {
  const u = new URL(url);
  const sock = await openTunnel(p, u.hostname, Number(u.port || 443), timeoutMs);
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: u.hostname, path: `${u.pathname}${u.search}`, method: 'GET', agent: false, timeout: timeoutMs,
      headers: { Host: u.hostname, 'User-Agent': UA, Accept: 'application/json', ...headers },
      createConnection: () => tls.connect({ socket: sock, servername: u.hostname }),
    }, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode === 429) return reject(new Error(`${label}: rate limit reached (HTTP 429)`));
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`${label}: HTTP ${res.statusCode}`));
        try { resolve(JSON.parse(body)); } catch { reject(new Error(`${label}: the answer was not JSON`)); }
      });
    });
    req.on('timeout', () => req.destroy(new Error(`${label}: timed out through the proxy`)));
    req.on('error', e => reject(new Error(`${label}: ${e.message}`)));
    req.end();
  });
}

// ---------- the pool: own address first, proxies after a refusal, next proxy when one fails ----------

class ProxyPool {
  constructor({ always = [], fallback = [], first = false, holdMs = 6 * 3600e3, restMs = 10 * 60e3, log = () => {} } = {}) {
    this.always = always;
    this.fallback = fallback;
    this.first = first;
    this.holdMs = holdMs;
    this.restMs = restMs;
    this.log = log;
    this.until = 0;          // fallback proxies are used until this time
    this.next = 0;
    this.resting = new Map(); // proxy index → time it may be used again
    this.all = [...always, ...fallback];
  }

  get size() { return this.always.length + this.fallback.length; }

  get mode() {
    if (this.always.length) return 'always';
    if (!this.fallback.length) return 'none';
    return this.first || Date.now() < this.until ? 'proxy' : 'own address';
  }

  list() {
    if (this.always.length) return this.always;
    if (this.fallback.length && (this.first || Date.now() < this.until)) return this.fallback;
    return [];
  }

  // null = the computer's own address; else { proxy (with a fresh session), index, label }
  pick() {
    const list = this.list();
    if (!list.length) return null;
    const now = Date.now();
    let i = this.next % list.length;
    for (let k = 0; k < list.length; k++) {
      const j = (this.next + k) % list.length;
      if (now >= (this.resting.get(list[j]) || 0)) { i = j; break; }
    }
    this.next = i;
    return { proxy: withSession(list[i], newSession()), base: list[i], label: `proxy ${i + 1} of ${list.length}` };
  }

  // What to do after an error on `route`: true = try again (on the new route).
  failed(route, message) {
    const msg = String(message || '');
    if (!route) {
      if (!REFUSED.test(msg) || !this.fallback.length || this.always.length) return false;
      if (Date.now() >= this.until) {
        this.until = Date.now() + this.holdMs;
        this.log(`the site refused this computer's address (${this.mask(msg).slice(0, 80)}): switching to the ` +
          `${this.fallback.length} fallback prox${this.fallback.length > 1 ? 'ies' : 'y'} for ${Math.round(this.holdMs / 3600e3)} h`);
      }
      return true;
    }
    if (!REFUSED.test(msg) && !PROXY_FAIL.test(msg)) return false;          // a problem with the video, not the route
    this.resting.set(route.base, Date.now() + this.restMs);
    const list = this.list();
    this.next = (this.next + 1) % Math.max(1, list.length);
    this.log(`${route.label} ${REFUSED.test(msg) ? 'was refused' : 'failed'} (${this.mask(msg).slice(0, 80)})` +
      `${list.length > 1 ? `: switching to proxy ${this.next + 1}` : ': trying it again with a new session'}`);
    return true;
  }

  // Run fn(route) and switch routes on refusals: route is null (own address) or { proxy, label }.
  async run(fn, { tries } = {}) {
    const max = tries || Math.min(4, this.size + 1);
    let last;
    for (let a = 0; a < max; a++) {
      const route = this.pick();
      try { return await fn(route); }
      catch (e) {
        last = e;
        e.message = this.mask(e.message);
        if (a === max - 1 || !this.failed(route, e.message)) throw e;
      }
    }
    throw last;
  }

  // Run a yt-dlp style command through the relay: fn(proxyUrl or null, route).
  async runRelayed(fn, opts) {
    return this.run(async route => {
      if (!route) return fn(null, null);
      const relay = await startRelay(route.proxy);
      try { return await fn(relay.url, route); } finally { relay.close(); }
    }, opts);
  }

  mask(text) { return mask(text, this.all); }
}

// ---------- configuration ----------

// Webshare's proxy list. Datacenter/ISP plans list in "direct" mode; a residential plan must use "backbone" mode
// (Webshare docs, Nov 2026), whose proxies all connect through p.webshare.io. So: direct first, backbone when direct
// gives nothing or is refused. The account's default plan is read (no plan_id).
async function webshareList(key, { api = 'https://proxy.webshare.io/api/v2/proxy/list/' } = {}) {
  let firstErr = null;
  for (const mode of ['direct', 'backbone']) {
    const out = [];
    try {
      for (let page = 1; page <= 10; page++) {
        const d = await getJson(`${api}?mode=${mode}&page=${page}&page_size=100`,
          { headers: { Authorization: `Token ${key}` }, label: 'Webshare proxy list', secrets: [key], tries: 2 });
        for (const r of (d && Array.isArray(d.results) ? d.results : [])) {
          const host = mode === 'backbone' ? 'p.webshare.io' : r && r.proxy_address;
          const port = (r && r.port) || (mode === 'backbone' ? 80 : 0);
          if (r && r.valid !== false && host && port) {
            out.push(`http://${encodeURIComponent(r.username || '')}:${encodeURIComponent(r.password || '')}@${host}:${port}`);
          }
        }
        if (!d || !d.next) break;
      }
    } catch (e) {
      if (e.auth) throw e;                                   // a wrong key: the other mode will not help
      firstErr = firstErr || e;
      continue;
    }
    if (out.length) return out;
  }
  if (firstErr) throw firstErr;
  return [];
}

const pools = new Map();     // one pool per setting, kept for the whole process (the 6 h switch is remembered)

async function getProxyPool(env = {}, log = () => {}) {
  let fileText = '';
  if (env.YTDLP_PROXY_FILE) {
    try { fileText = fs.readFileSync(env.YTDLP_PROXY_FILE, 'utf8').replace(/^\s*#.*$/gm, ''); }
    catch { log('YTDLP_PROXY_FILE could not be read'); }
  }
  const sig = crypto.createHash('sha256').update([env.YTDLP_PROXY, env.YTDLP_PROXY_FALLBACK, fileText,
    env.WEBSHARE_API_KEY, env.YTDLP_PROXY_FIRST, env.STOCK_PROXY_HOLD_HOURS, env.WEBSHARE_API_URL].join('\n')).digest('hex');
  if (pools.has(sig)) { const p = pools.get(sig); p.log = log; return p; }

  const always = listFrom(env.YTDLP_PROXY);
  const fallback = [...listFrom(env.YTDLP_PROXY_FALLBACK), ...listFrom(fileText)];
  if (env.WEBSHARE_API_KEY) {
    try {
      const list = await webshareList(env.WEBSHARE_API_KEY, env.WEBSHARE_API_URL ? { api: env.WEBSHARE_API_URL } : {});
      fallback.push(...list.map(parseProxy).filter(Boolean));
      log(`Webshare: ${list.length} prox${list.length === 1 ? 'y' : 'ies'} loaded`);
    } catch (e) { log(`Webshare proxy list not loaded: ${e.message}`); }
  }
  const hours = Number(env.STOCK_PROXY_HOLD_HOURS);
  const pool = new ProxyPool({
    always, fallback, log,
    first: /^(1|true|yes|on)$/i.test(String(env.YTDLP_PROXY_FIRST || '')),
    holdMs: (hours > 0 ? hours : 6) * 3600e3,
  });
  pools.set(sig, pool);
  return pool;
}

module.exports = {
  REFUSED, PROXY_FAIL, parseProxy, listFrom, withSession, mask, openTunnel, startRelay, getJsonVia,
  ProxyPool, getProxyPool, webshareList,
};
