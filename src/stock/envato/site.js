'use strict';
// The Envato Elements pages, driven in headless Chrome over DevTools (no npm packages).
//   search(q)      the stock-video search page → [{ id, title, url, author, preview }]
//   details(url)   an item page → { length, width, height, sizeMB, encoding, orientation, canDownload }
//   download(...)  "Download" → the license box (project name) → "License & download" → the file Chrome saves
// Buttons are found by their words (and test ids where known), so small design changes do not break it.
// A human check (Cloudflare, captcha) or a logged-out account stops the work with a clear message: never bypassed.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { Page, sleep } = require('./cdp.js');

const BASE = 'https://elements.envato.com';

const err = (message, extra = {}) => Object.assign(new Error(message), extra);

async function openPage(conn) {
  const { targetId } = await conn.send('Target.createTarget', { url: 'about:blank' });
  return Page.attach(conn, targetId);
}

// Poll fn(arg) in the page until it returns something truthy (or the time is up → null).
async function waitFor(page, fn, arg, timeoutMs = 25000, everyMs = 500) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { const v = await page.evaluate(fn, arg, undefined, 10000); if (v) return v; } catch { /* page is loading */ }
    await sleep(everyMs);
  }
  return null;
}

// A human check page (Cloudflare "Just a moment", captcha)? → its words, else ''.
const humanCheck = () => {
  const t = `${document.title} ${(document.body && document.body.innerText || '').slice(0, 3000)}`;
  if (/just a moment|attention required|verify you are human|checking your browser|are you a robot|captcha/i.test(t)) return t.slice(0, 80);
  if (document.querySelector('iframe[src*="challenges.cloudflare.com"], iframe[src*="captcha"]')) return 'challenge frame';
  return '';
};

async function stopIfChecked(page) {
  const why = await page.evaluate(humanCheck).catch(() => '');
  if (why) {
    throw err('Envato asked for a human check (Cloudflare/captcha). The tool does not get around it: open the account ' +
      'login window, pass the check there by hand, close the window, and try again', { sourceOff: true });
  }
}

// Envato ended the session: the page shows a "Sign in" button (seen on app.envato.com with a signed-out profile,
// 29 Nov 2026). A real sign-out, unlike a failed check (no internet, busy profile), which never counts as one.
const signedOutNow = () => [...document.querySelectorAll('a, button')]
  .some(e => /^\s*sign in\s*$/i.test(e.innerText || '') && e.getBoundingClientRect().width > 0);
const signedOutErr = () => err('Envato says this account is signed out', { sourceOff: true, loggedOut: true });

// Envato refused the download because this account reached its limit: the next account takes over (accountOff).
// shortcut: these words are a guess (Envato's limit message was not seen yet, 29 Nov 2026); add the real words when it shows
const limitNow = () => /download limit|reached (?:your|the) (?:daily |monthly )?(?:download )?limit|too many downloads/i
  .test((document.body && document.body.innerText || '').slice(0, 5000));
const noStart = async (page, why) => {
  if (page && await page.evaluate(limitNow).catch(() => false)) {
    throw err('Envato says this account reached its download limit', { accountOff: 'download limit', limit: true });
  }
  throw err(why);
};

// Signed in? The page shows "Sign in" (data-testid header-sign-in) only when nobody is signed in.
const signedInState = () => {
  const signIn = document.querySelector('[data-testid="header-sign-in"]') ||
    [...document.querySelectorAll('header a, header button')].find(e => /^\s*sign in\s*$/i.test(e.innerText || ''));
  const ready = document.querySelector('[data-testid="search-form-input"], [data-testid="search-box"], header');
  if (!ready) return '';
  return signIn ? 'out' : 'in';
};

async function signedIn(page, base = BASE) {
  await page.goto(`${base}/`);
  await sleep(1500);
  await stopIfChecked(page);
  const s = await waitFor(page, signedInState, undefined, 25000);
  await stopIfChecked(page);
  return s === 'in';
}

const slugOf = q => String(q || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

// The cards of a stock-video search page.
const readCards = () => {
  const out = [];
  // the new app (app.envato.com, where logged-in users land): div[data-cy=item-card] with the item in data attributes
  for (const c of document.querySelectorAll('[data-cy="item-card"]')) {
    const a = c.querySelector('a[data-analytics-item_id]');
    if (!a) continue;
    const box = c.closest('[data-item-uuid]') || c;
    const ar = parseFloat(((box.getAttribute('style') || '').match(/--ar:\s*([\d.]+)/) || [])[1]) || 0;
    const len = ((box.innerText || '').match(/(\d+:\d{2}(?::\d{2})?)\s*•/) || [])[1] || '';
    out.push({ id: a.getAttribute('data-analytics-item_id'), url: new URL(a.getAttribute('href'), location.href).href,
      title: a.getAttribute('data-analytics-item_title') || '', author: a.getAttribute('data-analytics-item_author') || '',
      length: len, ar, app: true, searchUrl: location.href });
  }
  if (out.length) {
    const notice = /payment failed|payment.*overdue/i.test((document.body && document.body.innerText || '').slice(0, 3000)) ? 'payment' : '';
    return { items: out, notice };
  }
  const cards = [...document.querySelectorAll('[data-testid="video-card"]')];
  for (const c of cards) {
    const a = c.querySelector('a[data-testid="title-link"], a[data-testid="item-link"], a[href]');
    if (!a) continue;
    const url = a.href;
    const m = url.match(/-([A-Z0-9]{6,})(?:[?#].*)?$/);
    if (!m) continue;
    const title = (c.querySelector('[data-testid="title-link"]') || a).innerText.trim();
    const author = ((c.querySelector('[data-testid="author-link"]') || {}).innerText || '').trim();
    const v = c.querySelector('video');
    out.push({ id: m[1], url: url.split(/[?#]/)[0], title, author, preview: v ? v.src : '' });
  }
  const none = /no results|nothing found|0 results|couldn.t find/i.test((document.body && document.body.innerText || '').slice(0, 5000));
  return out.length ? { items: out } : none ? { items: [] } : null;
};

// Close "what's new" boxes and tips (the new app shows some on every visit). Never inside an item card.
const closePopups = () => {
  let n = 0;
  for (const b of document.querySelectorAll('button')) {
    const l = (b.getAttribute('aria-label') || b.innerText || '').trim();
    if (/^(close|dismiss|×|x|skip|not now|maybe later|got it)$/i.test(l) && !b.closest('[data-cy="item-card"]')) { b.click(); n++; }
  }
  return n;
};

// Logged-in users land on the new app (app.envato.com); the old storefront path still works for others (and the tests).
const APP = 'https://app.envato.com';
const searchUrlOf = (q, base) => (base === BASE ? `${APP}/search?itemType=stock-video&term=${encodeURIComponent(q)}`
  : `${base}/stock-video/${slugOf(q)}`);

async function search(page, q, base = BASE) {
  await page.goto(searchUrlOf(q, base));
  await sleep(1500);
  await stopIfChecked(page);
  await page.evaluate(closePopups).catch(() => 0);
  const r = await waitFor(page, readCards, undefined, 30000, 700);
  await stopIfChecked(page);
  const seen = new Set();
  const items = ((r && r.items) || []).filter(x => !seen.has(x.id) && seen.add(x.id)).slice(0, 30);
  items.notice = (r && r.notice) || '';
  return items;
}

// "Length 0:16 Resolution 3840 x 2160 File Size 1.07 GB ... Video Encoding ProRes Orientation Horizontal"
const readDetails = () => {
  const box = document.querySelector('[data-testid="sidebar-container"]') || document.body;
  const t = (box.innerText || '').replace(/\s+/g, ' ');
  if (!/Length|Resolution|File Size/i.test(t)) return null;
  const pick = re => { const m = t.match(re); return m ? m[1].trim() : ''; };
  const sub = [...document.querySelectorAll('button, a')].some(e => /subscribe to download/i.test(e.innerText || ''));
  const title = ((document.querySelector('h1') || {}).innerText || document.title || '').trim();
  return {
    title,
    length: pick(/Length\s*([\d:.]+)/i),
    resolution: pick(/Resolution\s*(\d+\s*x\s*\d+)/i),
    size: pick(/File Size\s*([\d.,]+\s*[KMGT]?B)/i),
    encoding: pick(/Video Encoding\s*([A-Za-z0-9. /-]+?)(?=\s+[A-Z][a-z]+\s|$)/),
    orientation: pick(/Orientation\s*(Horizontal|Vertical|Square)/i),
    subscribeOnly: sub,
  };
};

const toMB = s => {
  const m = String(s || '').replace(',', '.').match(/([\d.]+)\s*([KMGT]?)B/i);
  if (!m) return 0;
  return parseFloat(m[1]) * ({ K: 1 / 1024, M: 1, G: 1024, T: 1024 * 1024, '': 1 / 1048576 })[m[2].toUpperCase()];
};
const toSec = s => String(s || '').split(':').map(Number).reduce((a, n) => a * 60 + (n || 0), 0);

async function details(page, url) {
  await page.goto(url);
  await sleep(1200);
  await stopIfChecked(page);
  const d = await waitFor(page, readDetails, undefined, 30000, 700);
  await stopIfChecked(page);
  if (!d) throw err('the Envato item page did not show its details');
  const [w, h] = (d.resolution.match(/\d+/g) || []).map(Number);
  return { ...d, seconds: toSec(d.length), width: w || 0, height: h || 0, sizeMB: Math.round(toMB(d.size)) };
}

// Click the item's own Download button (not "Download preview", not "Subscribe to download").
const clickDownload = () => {
  const els = [...document.querySelectorAll('button, a[role="button"], a')];
  const label = e => (e.innerText || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  const sub = els.find(e => /subscribe to download/i.test(label(e)));
  const btn = els.find(e => /download/i.test(e.getAttribute('data-testid') || '') && !/preview|subscribe/i.test(`${e.getAttribute('data-testid')} ${label(e)}`)) ||
    els.find(e => /^(download|download now)$/i.test(label(e)));
  if (!btn) return sub ? 'subscribe' : '';
  btn.click();
  return label(btn) || 'download';
};

// In the license box: put the project name in an empty text box (or pick that project), then press the button that
// licenses and downloads. → what was clicked, or ''.
const licenseBox = project => {
  const box = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"], dialog')].pop();
  if (!box) return '';
  const label = e => (e.innerText || e.value || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  const existing = [...box.querySelectorAll('label, button, [role="option"], [role="radio"], li')].find(e => label(e) === project);
  if (existing) existing.click();
  else {
    const input = [...box.querySelectorAll('input[type="text"], input:not([type]), textarea')].find(i => !i.disabled);
    if (input && !input.value) {
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set;
      set.call(input, project);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
  const buttons = [...box.querySelectorAll('button, a[role="button"]')].filter(b => !b.disabled);
  const go = buttons.find(b => /licen[cs]e.*download|download.*licen[cs]e|add.*download/i.test(label(b))) ||
    buttons.find(b => /^download$/i.test(label(b)));
  if (!go) return '';
  go.click();
  return label(go);
};

// Wait for the download Chrome starts after a click: cancel it when the file is bigger than maxMB. → saved file
async function catchDownload(conn, click, { dir, maxMB = 0, timeoutMs = 30 * 60000, page, poll } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  await conn.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: dir, eventsEnabled: true });
  let begin = null, done = null, failed = null, tooBig = 0;
  const off = conn.on((method, p) => {
    if (method === 'Browser.downloadWillBegin' && !begin) begin = p;
    if (method === 'Browser.downloadProgress' && begin && p.guid === begin.guid) {
      if (maxMB && p.totalBytes > maxMB * 1048576 && !tooBig) {
        tooBig = p.totalBytes;
        conn.send('Browser.cancelDownload', { guid: begin.guid }).catch(() => {});
      }
      if (p.state === 'completed') done = p;
      if (p.state === 'canceled') failed = 'the download was cancelled';
    }
  });
  try {
    await click();
    const t0 = Date.now();
    while (!begin && Date.now() - t0 < 60000) {
      await sleep(700);
      if (page) await stopIfChecked(page);
      if (poll && !begin) { try { await poll(); } catch (e) { if (e.scope) throw e; } }   // e.g. every size too big
    }
    if (!begin) await noStart(page, 'Envato did not start the download');
    while (!done && !failed && Date.now() - t0 < timeoutMs) await sleep(1000);
    const saved = path.join(dir, begin.guid);
    if (tooBig) {
      fs.rmSync(saved, { force: true });
      throw err(`file too big (${Math.round(tooBig / 1048576)} MB, limit ${maxMB} MB)`, { scope: 'clip' });
    }
    if (failed) throw err(`Envato: ${failed}`);
    if (!done) throw err('the Envato download took too long');
    const ext = (path.extname(begin.suggestedFilename || '') || '.mp4').toLowerCase();
    const file = path.join(dir, `envato_${Date.now()}${ext}`);
    fs.renameSync(saved, file);
    return /\.zip$/i.test(ext) ? unzipVideo(file, dir) : file;
  } finally { off(); }
}

// Some items open a size menu after the download icon: "4K (4096 x 2304 / 1.22 GB)  1080P (1920 x 1080 / 8.15 MB)".
// The 1080p file first (owner, 29 Nov 2026: never the 4K one), the smallest if there are two; a lower one only when no
// 1080p file is offered within maxMB, then the sharpest of those. → the label clicked, or ''.
const chooseQuality = ({ maxMB, maxH = 0, aspect = 0 }) => {
  const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const re = /\((\d+)\s*x\s*(\d+)\s*\/\s*([\d.,]+)\s*([KMGT]?B)\)/i;
  const mb = (n, u) => parseFloat(String(n).replace(',', '.')) * ({ KB: 1 / 1024, MB: 1, GB: 1024, TB: 1048576, B: 1 / 1048576 })[u.toUpperCase()];
  const opts = [];
  for (const box of [...document.querySelectorAll('[role="dialog"], [role="menu"], [role="listbox"]')].filter(vis)) {
    // the real button first (measured 15 Nov 2026: ul > li > button[data-analytics-format_label]; a click on the li does
    // nothing), then other clickable rows
    let els = [...box.querySelectorAll('button[data-analytics-format_label]')];
    if (!els.length) els = [...box.querySelectorAll('button, [role="menuitem"], [role="option"]')];
    if (!els.length) els = [...box.querySelectorAll('li, a')];
    for (const el of els) {
      const t = (el.getAttribute('data-analytics-format_label') || el.innerText || '').replace(/\s+/g, ' ').trim();
      const m = t.match(re);
      if (m && vis(el)) opts.push({ el, label: t, w: +m[1], h: +m[2], mb: mb(m[3], m[4]) });
    }
  }
  if (!opts.length) return '';
  const okShape = opts.filter(o => (!maxH || Math.min(o.w, o.h) <= maxH) && (!aspect || Math.abs(o.w / o.h - aspect) <= 0.03));
  if (!okShape.length) return `none: no ${maxH ? `${maxH}p-or-less ` : ''}version${aspect ? ' of the right shape' : ''}`;
  const ok = okShape.filter(o => !maxMB || o.mb <= maxMB);
  if (!ok.length) return `none: every allowed size is above ${maxMB} MB`;
  const side = o => Math.min(o.w, o.h);
  const pick = ok.filter(o => Math.abs(side(o) - 1080) <= 40).sort((a, b) => a.mb - b.mb)[0] ||
    ok.sort((a, b) => side(b) - side(a) || a.mb - b.mb)[0];
  pick.el.click();
  return pick.label;
};

// What an item's own page (the search overlay, its card link) says before any click (seen on the real site, 29 Nov 2026):
// "Download 211MB ... 11 seconds 1920 x 1080 px ... ProRes" for an item with one file, "Download 4K ... 3840 x 2160 px"
// for one with a size menu (its sizes come only after the click, which licenses it).
// → { size: '211MB' or '' (a size menu), w, h }, or null while the page has not shown its details.
const readItemSize = () => {
  const t = ((document.body && document.body.innerText) || '').replace(/\s+/g, ' ');
  const r = t.match(/\d+ seconds?\s+(\d{3,5})\s*x\s*(\d{3,5})\s*px/i);
  if (!r) return null;
  const s = t.match(/Download\s*([\d.,]+\s*[KMGT]B)\b/i);
  return { size: s ? s[1] : '', w: Number(r[1]), h: Number(r[2]) };
};

// → { mb (0: a size menu), w, h } or null (the page showed no details in 8 s: the download goes on as before)
async function itemSize(page, url) {
  await page.goto(url);
  await sleep(800);
  await stopIfChecked(page);
  const d = await waitFor(page, readItemSize, undefined, 8000, 500);
  return d ? { mb: d.size ? Math.round(toMB(d.size) * 10) / 10 : 0, w: d.w, h: d.h } : null;
}

// The new app: open the search page again, find the item's card and press its download icon. Envato licenses the item
// to the workspace that is active in the account ("Automatically licensed") and starts the download.
async function downloadFromCard(conn, page, { searchUrl, id, dir, maxMB, maxH = 0, aspect = 0, log = () => {} } = {}) {
  await page.goto(searchUrl);
  await sleep(1500);
  await stopIfChecked(page);
  await page.evaluate(closePopups).catch(() => 0);
  // the grid only draws the cards near the screen: scroll down until the card is there
  const ok = await waitFor(page, uid => {
    const b = document.querySelector(`[data-item-uuid="${uid}"] [data-cy="item-action-download"]`);
    if (b) { b.scrollIntoView({ block: 'center' }); return true; }
    window.scrollBy(0, Math.round(window.innerHeight * 0.8));
    return false;
  }, id, 40000, 800);
  if (!ok) throw err('the Envato item is no longer in the search results', { scope: 'run' });
  if (await page.evaluate(signedOutNow).catch(() => false)) throw signedOutErr();      // before the click
  const workspace = await page.evaluate(() => ((document.querySelector('[data-cy="active-workspace-menu-button"]') || {}).innerText ||
    '').replace(/\s+/g, ' ').trim()).catch(() => '');
  log(`Envato: licensing to the active workspace${workspace ? ` "${workspace}"` : ''}`);
  let chosen = '';
  const poll = async () => {
    if (chosen) return;
    const c = await page.evaluate(chooseQuality, { maxMB, maxH, aspect });
    if (/^none: /.test(c)) throw err(c.slice(6), { scope: 'clip' });
    if (c) { chosen = c; log(`Envato: chose ${c}`); }
  };
  return catchDownload(conn, () => page.evaluate(uid => {
    const b = document.querySelector(`[data-item-uuid="${uid}"] [data-cy="item-action-download"]`);
    b.click();
    return true;
  }, id), { dir, maxMB, page, poll });
}

// Press Download, handle the license box, and wait for Chrome to save the file in dir. → full path of the file.
async function download(conn, page, { dir, project = 'HeyGen tool videos', timeoutMs = 30 * 60000, log = () => {} } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  await conn.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: dir, eventsEnabled: true });
  let begin = null, done = null, failed = null;
  const off = conn.on((method, p) => {
    if (method === 'Browser.downloadWillBegin' && !begin) begin = p;
    if (method === 'Browser.downloadProgress' && begin && p.guid === begin.guid) {
      if (p.state === 'completed') done = p;
      if (p.state === 'canceled') failed = 'the download was cancelled';
    }
  });
  try {
    const clicked = await page.evaluate(clickDownload);
    if (clicked === 'subscribe') throw err('this Envato account has no active subscription (the page says "Subscribe to download")', { sourceOff: true, accountOff: 'no active subscription' });
    if (!clicked) {
      if (await page.evaluate(signedOutNow).catch(() => false)) throw signedOutErr();
      throw err('no Download button on the Envato item page', { sourceOff: true });
    }
    const t0 = Date.now();
    let boxDone = false;
    while (!begin && Date.now() - t0 < 60000) {                       // the license box, then the download starts
      await sleep(700);
      await stopIfChecked(page);
      if (!boxDone) {
        const b = await page.evaluate(licenseBox, project).catch(() => '');
        if (b) { boxDone = true; log(`Envato: license for project "${project}" (${b})`); }
      }
    }
    if (!begin) await noStart(page, 'Envato did not start the download (the license step may have changed)');
    while (!done && !failed && Date.now() - t0 < timeoutMs) await sleep(1000);
    if (failed) throw err(`Envato: ${failed}`);
    if (!done) throw err('the Envato download took too long');
    const saved = path.join(dir, begin.guid);
    const ext = (path.extname(begin.suggestedFilename || '') || '.mp4').toLowerCase();
    const file = path.join(dir, `envato_${Date.now()}${ext}`);
    fs.renameSync(saved, file);
    return /\.zip$/i.test(ext) ? unzipVideo(file, dir) : file;
  } finally {
    off();
  }
}

// Some items come as a zip: take the biggest video inside.
function unzipVideo(zip, dir) {
  const out = path.join(dir, `unzipped_${Date.now()}`);
  fs.mkdirSync(out, { recursive: true });
  try { execFileSync('tar', ['-xf', zip, '-C', out], { stdio: 'ignore' }); }
  catch { execFileSync('unzip', ['-o', '-q', zip, '-d', out], { stdio: 'ignore' }); }
  const vids = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (/\.(mp4|mov|m4v|webm|mkv)$/i.test(e.name)) vids.push(p);
  } };
  walk(out);
  fs.rmSync(zip, { force: true });
  if (!vids.length) { fs.rmSync(out, { recursive: true, force: true }); throw err('the Envato zip has no video file', { scope: 'clip' }); }
  vids.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
  const file = path.join(dir, `envato_${Date.now()}${path.extname(vids[0]).toLowerCase()}`);
  fs.renameSync(vids[0], file);                                   // the video out, the rest of the zip away
  fs.rmSync(out, { recursive: true, force: true });
  return file;
}

module.exports = { BASE, APP, openPage, signedIn, search, details, download, downloadFromCard, catchDownload, slugOf, toMB, toSec,
  readItemSize, itemSize,
  humanCheck, readCards, readDetails, closePopups, chooseQuality };
