// ============================================================
//  CDP: a tiny Chrome DevTools Protocol client (no npm packages).
//  Copied from src/images/cdp.js (the images part) so the stock part does not depend on another part's folder.
//
//  One WebSocket to the browser, "flat" sessions for each tab and each
//  out-of-process iframe inside it. Code runs with Runtime.evaluate in a
//  session's own page; the Runtime domain is never switched on, so the tool
//  leaves as small a footprint in the page as possible.
// ============================================================
'use strict';

const sleep = ms => new Promise(r => setTimeout(r, ms));

class Connection {
  constructor(ws) {
    this.ws = ws;
    this.lastId = 0;
    this.pending = new Map();
    this.listeners = new Set();
    this.closed = false;
    ws.onmessage = ev => this._onMessage(ev.data);
    ws.onclose = () => this._onClose();
    ws.onerror = () => {};
  }

  static async connect(port, timeoutMs = 8000) {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) });
    const { webSocketDebuggerUrl } = await r.json();
    const ws = new WebSocket(webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Chrome did not answer (DevTools connect timeout).')), timeoutMs);
      ws.onopen = () => { clearTimeout(t); resolve(); };
      ws.onerror = () => { clearTimeout(t); reject(new Error('Could not connect to Chrome (DevTools).')); };
    });
    const conn = new Connection(ws);
    await conn.send('Target.setDiscoverTargets', { discover: true }).catch(() => {});
    return conn;
  }

  _onMessage(data) {
    let m;
    try { m = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString('utf8')); } catch { return; }
    if (m.id) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.reject(new Error(`${p.method}: ${m.error.message}`));
      else p.resolve(m.result);
      return;
    }
    for (const fn of [...this.listeners]) { try { fn(m.method, m.params || {}, m.sessionId); } catch {} }
  }

  _onClose() {
    this.closed = true;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Chrome closed the connection (window closed?).')); }
    this.pending.clear();
    for (const fn of [...this.listeners]) { try { fn('__closed__', {}, null); } catch {} }
  }

  send(method, params = {}, sessionId, timeoutMs = 30000) {
    if (this.closed) return Promise.reject(new Error('Chrome connection is closed (window closed?).'));
    const id = ++this.lastId;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method}: no answer after ${Math.round(timeoutMs / 1000)}s`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      try { this.ws.send(JSON.stringify(msg)); } catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  close() { try { this.ws.close(); } catch {} this.closed = true; }
}

// One browser tab, plus every out-of-process iframe inside it.
class Page {
  constructor(conn, targetId, sessionId, url) {
    this.conn = conn;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.url = url || '';
    this.frames = new Map();     // sessionId -> { type, targetId, url }
    this.closed = false;
    this.listeners = new Set();  // fn(url) on every address change of the tab
    this.off = conn.on((method, params, sid) => this._onEvent(method, params, sid));
  }

  static async attach(conn, targetId) {
    const { targetInfo } = await conn.send('Target.getTargetInfo', { targetId });
    const { sessionId } = await conn.send('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(conn, targetId, sessionId, targetInfo.url);
    await page._setup(sessionId, 'page', targetId, targetInfo.url);
    return page;
  }

  async _setup(sessionId, type, targetId, url) {
    this.frames.set(sessionId, { type, targetId, url });
    await this.conn.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId).catch(() => {});
  }

  _onEvent(method, params, sid) {
    if (method === '__closed__') { this.closed = true; return; }
    if (method === 'Target.targetInfoChanged' || method === 'Target.targetCreated') {
      const info = params.targetInfo || {};
      for (const f of this.frames.values()) if (f.targetId === info.targetId) f.url = info.url;
      if (info.targetId === this.targetId && info.url !== this.url) {
        this.url = info.url;
        for (const fn of [...this.listeners]) { try { fn(info.url); } catch {} }
      }
      return;
    }
    if (method === 'Target.targetDestroyed' && params.targetId === this.targetId) { this.closed = true; return; }
    if (method === 'Target.detachedFromTarget') {
      if (params.sessionId === this.sessionId) this.closed = true;
      this.frames.delete(params.sessionId);
      return;
    }
    if (method === 'Target.attachedToTarget' && sid && this.frames.has(sid)) {
      const info = params.targetInfo || {};
      if (info.type === 'iframe') this._setup(params.sessionId, 'iframe', info.targetId, info.url).catch(() => {});
    }
  }

  onUrl(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  send(method, params = {}, timeoutMs) { return this.conn.send(method, params, this.sessionId, timeoutMs); }

  async goto(url) {
    const r = await this.send('Page.navigate', { url }, 60000);
    if (r && r.errorText && !/ERR_ABORTED/.test(r.errorText)) throw new Error(`Could not open ${url}: ${r.errorText}`);
  }

  async reload() { await this.send('Page.reload', { ignoreCache: false }, 60000); }

  // Runs fn(arg) inside one frame (default: the tab itself) and returns its JSON result.
  // fn must be self-contained: it is sent to the page as text.
  async evaluate(fn, arg, sessionId = this.sessionId, timeoutMs = 60000) {
    const expression = `(${String(fn)})(${arg === undefined ? '' : JSON.stringify(arg)})`;
    const r = await this.conn.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId, timeoutMs);
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error((d.exception && (d.exception.description || d.exception.value)) || d.text || 'script error');
    }
    return r.result ? r.result.value : undefined;
  }

  // Session id of the first frame where test(arg) returns something truthy (the tab first, then iframes).
  async findFrame(test, arg) {
    const ids = [this.sessionId, ...[...this.frames.keys()].filter(id => id !== this.sessionId)];
    for (const id of ids) {
      try { if (await this.evaluate(test, arg, id, 5000)) return id; } catch {}
    }
    return null;
  }

  async screenshot(file) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' }, 20000);
    require('fs').writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  }

  // Lets go of the tab without closing it.
  async detach() {
    this.off();
    if (!this.closed) await this.conn.send('Target.detachFromTarget', { sessionId: this.sessionId }).catch(() => {});
    this.closed = true;
  }

  async close() {
    this.off();
    await this.conn.send('Target.closeTarget', { targetId: this.targetId }).catch(() => {});
    this.closed = true;
  }
}

module.exports = { Connection, Page, sleep };
