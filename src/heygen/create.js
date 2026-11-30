'use strict';
// ============================================================
//  VOICES (free, read-only) and A NEW AVATAR FROM A PHOTO (in the user's own HeyGen account, headless)
//
//    listVoices({ account })  → { ok: true, voices: [{ id, name, kind: 'mine', gender, language }] } | { ok: false, reason, message }
//      The account's own voices (HeyGen → Avatar → Voices → My voices), read with the page's own GET.
//
//    createAvatar({ image, name, voiceId, account, allowPaid, log, signal })
//      → { ok: true, avatar: { id, name }, credits }
//      → { ok: false, reason: 'needs_ok' | 'not_logged_in' | 'heygen_changed' | 'timeout' | 'photo_refused' | 'name_taken', message, estimate }
//      HeyGen's own flow, headless (nothing opens on the screen): Avatars → New Avatar → A new character → Get started
//      → Upload photo → "Looking good?" → the name → Continue. HeyGen makes the avatar at that Continue (seen 29 Nov 2026,
//      0 credits: photo avatars are part of the plan). Its next screen offers a HeyGen voice; the tool does not need one,
//      because the avatar speaks the tool's own voiceover, so that screen is left as it is (voiceId is not used yet).
//      A state file is written before the creating click, so a re-run never makes the same avatar twice.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const C = require('./clips.js');
const chrome = require('../chrome.js');
const { listAvatars } = require('./avatars.js');
const { sleep } = require('../images/cdp.js');

async function listVoices({ account = 'default' } = {}) {
  let hg = null;
  try {
    hg = await C._openPage(account);
    const j = await C._apiGet(hg.page, '/v2/pacific/voice_clone/voice.list');
    if (!j || j.code !== 100) return { ok: false, reason: 'heygen_changed', message: `HeyGen answered ${(j && (j.msg || j.message || j.code)) || 'nothing'}` };
    const list = (j.data && (j.data.data || j.data.list)) || [];
    return { ok: true, voices: list.filter(v => v.is_enabled !== false && v.status !== 'FAILED').map(v => ({
      id: v.voice_id, name: v.display_name || v.voice_name || 'Voice', kind: 'mine', gender: v.gender || null, language: v.language || null })) };
  } catch (e) {
    return { ok: false, reason: e.reason || 'heygen_failed', message: e.message };
  } finally { if (hg) await hg.close(); }
}

// ---------- a new avatar from a photo ----------
const MY_AVATARS = 'https://app.heygen.com/avatar/my-avatars';
const PHOTO = /\.(png|jpe?g|webp|heic|heif)$/i;                 // what HeyGen's upload box accepts
const NAME_BOX = 'input[placeholder^="e.g."]';
const ESTIMATE = { paid: false, credits: 0, amount: 'free', note: 'A photo avatar is part of your HeyGen plan (0 credits when measured, 29 Nov 2026).' };
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const writeJson = (f, d) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(d, null, 2) + '\n'); };
const fail = (reason, message, extra) => ({ ok: false, reason, message, ...extra });
const err = (reason, message) => Object.assign(new Error(message), { reason });
const changed = what => err('heygen_changed', `HeyGen's page has changed (${what})`);
const stateFileOf = (image, name, account) => path.join(chrome.dataDir(), 'heygen-avatars',
  crypto.createHash('sha1').update(fs.readFileSync(image)).update(`\0${name}\0${account}`).digest('hex').slice(0, 16) + '.json');
const listReason = r => (['not_logged_in', 'timeout'].includes(r) ? r : 'heygen_changed');

async function findAvatar(account, name, log) {
  const r = await listAvatars({ account, includePublic: false, log: () => {} });
  if (!r.ok) throw err(listReason(r.reason), r.message);
  return r.avatars.find(a => a.name === name) || null;
}

async function createAvatar({ image, name, voiceId = '', account = 'default', allowPaid = false, log = () => {}, signal } = {}) {
  name = String(name || '').trim();
  if (!image || !PHOTO.test(image) || !fs.existsSync(image)) return fail('photo_refused', 'Choose a PNG, JPG, WEBP or HEIC photo.', { estimate: ESTIMATE });
  if (!name || name.length > 40) return fail('photo_refused', 'Give the avatar a name (40 characters at most).', { estimate: ESTIMATE });
  const stateFile = stateFileOf(image, name, account);
  const state = readJson(stateFile);
  let hg = null, before = null, after = null;
  try {
    // 1. the name must be new (or this very photo + name was sent before: then it is the same avatar, never a second one)
    const had = await findAvatar(account, name, log);
    if (had && state) { writeJson(stateFile, { ...state, done: true, avatarId: had.id }); return { ok: true, avatar: { id: had.id, name }, credits: state.credits ?? 0 }; }
    if (had) return fail('name_taken', `An avatar called "${name}" is already in this HeyGen account. Choose another name.`, { estimate: ESTIMATE });
    if (state && !state.done && Date.now() - state.at < 10 * 60e3) return fail('timeout', 'HeyGen is still making this avatar. Press Refresh in a few minutes.', { estimate: ESTIMATE });

    // 2. HeyGen's own steps, headless
    hg = await C._openPage(account);
    const p = hg.page;
    before = await C._creditsLeft(p);
    await p.send('Page.navigate', { url: MY_AVATARS });
    if (!(await C._waitText(p, /New Avatar/, 45000, signal))) {
      const u = await p.evaluate(() => location.href).catch(() => '');
      if (/login|signin|sign-in|auth/i.test(u)) throw err('not_logged_in', 'HeyGen is not logged in');
      throw changed('the avatar page did not open');
    }
    await sleep(1500);
    for (const [label, next] of [['New Avatar', /A new character/], ['A new character', /Get started/], ['Get started', /Upload photo/]]) {
      if (!(await C._click(p, label))) throw changed(`"${label}" not found`);
      if (!(await C._waitText(p, next, 20000, signal))) throw changed(`no "${next.source}" after "${label}"`);
      await sleep(1200);
    }
    const box = await p.send('Runtime.evaluate', { expression: "[...document.querySelectorAll('input[type=file]')].filter(i => /image/.test(i.accept || '')).pop()" });
    if (!box || !box.result || !box.result.objectId) throw changed('the photo upload box was not found');
    await p.send('DOM.setFileInputFiles', { files: [path.resolve(image)], objectId: box.result.objectId });
    log('HeyGen: photo sent');

    // 3. HeyGen checks the photo: "Looking good?" with the name box, or a message why not
    const until = Date.now() + 90000;
    let ready = false;
    while (Date.now() < until && !ready) {
      if (signal && signal.aborted) throw err('timeout', 'stopped');
      const s = await p.evaluate(sel => ({ text: document.body.innerText, box: !!document.querySelector(sel) }), NAME_BOX).catch(() => ({ text: '' }));
      if (/Looking good\?/i.test(s.text) && s.box) ready = true;
      else if (/no face|face (was|is) not|couldn.t|could not|not supported|try another photo|unable to/i.test(s.text)) {
        const why = s.text.split('\n').find(l => /face|couldn.t|could not|not supported|another photo|unable/i.test(l)) || '';
        return fail('photo_refused', why.trim().slice(0, 200), { estimate: ESTIMATE });
      } else await sleep(1000);
    }
    if (!ready) throw err('timeout', 'HeyGen did not take the photo within 90 seconds');
    // a price on this screen means HeyGen now charges for it: ask first
    const price = await p.evaluate(() => (document.body.innerText.match(/\d+(?:\.\d+)?\s+credits?\b/i) || [])[0] || null);
    if (price && !allowPaid) return fail('needs_ok', `HeyGen shows ${price} for a new avatar.`, { estimate: { paid: true, amount: price, note: `HeyGen shows ${price} for a new photo avatar.` } });

    // 4. the name, then Continue: HeyGen makes the avatar here
    await p.evaluate(sel => document.querySelector(sel).focus(), NAME_BOX);
    await p.send('Input.insertText', { text: name });
    await sleep(800);
    writeJson(stateFile, { name, image: path.basename(image), account, at: Date.now(), done: false });
    if (!(await C._click(p, 'Continue'))) throw changed('"Continue" not found after the name');
    log(`HeyGen: avatar "${name}" sent`);
    if (!(await C._waitText(p, /set your avatar.s voice/i, 45000, signal))) log('HeyGen: the voice screen did not show; checking the avatar list');
    if (voiceId) log('HeyGen: the voice choice is not used yet; the avatar speaks the video\'s own voiceover');
    after = await C._creditsLeft(p);
  } catch (e) {
    return fail(e.reason || 'heygen_changed', e.message, { estimate: ESTIMATE });
  } finally { if (hg) await hg.close().catch(() => {}); }

  // 5. its id, from the same list the tool's Avatar box shows
  for (let k = 0; k < 4; k++) {
    let a = null; try { a = await findAvatar(account, name, log); } catch {}
    if (a) {
      const credits = before != null && after != null ? Math.max(0, before - after) : null;
      writeJson(stateFile, { ...readJson(stateFile), done: true, avatarId: a.id, credits });
      log(`HeyGen: avatar "${name}" is ready (${credits == null ? 'credits unknown' : `${credits} credits`})`);
      return { ok: true, avatar: { id: a.id, name }, credits };
    }
    await sleep(5000);
  }
  return fail('timeout', `HeyGen took the avatar "${name}" but it is not in the list yet. Press Refresh in a few minutes.`, { estimate: ESTIMATE });
}

// first real run passed 29 Nov 2026 (32 s, 0 credits, a re-run returned the same avatar)
module.exports = { listVoices, createAvatar, _createAvatar: createAvatar };
