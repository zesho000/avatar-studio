// Avatar Studio screen. Talks only to the local server (server.js); no keys or passwords live in the page.
// A route the server does not have yet answers 404, and the screen says so plainly instead of pretending.
(() => {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const state = { mode: 'script', voice: 'heygen', planChoice: 'recommended', lay: 'full', color: '#FFFFFF', highlight: '#F7A600',
                  recording: null, recordingPath: '', recSeconds: 0, providers: null };
  const NOT_YET = 'Not connected yet. This part is wired in the next step.';

  // ---------- talking to the server ----------
  async function call(url, opts = {}) {
    let r;
    try { r = await fetch(url, { cache: 'no-store', ...opts }); }
    catch { return { ok: false, offline: true, message: 'The tool is not running. Start it with: node server.js' }; }
    const body = await r.json().catch(() => ({}));
    if ((r.status === 404 && !body.ok) || body.notWired) return { ok: false, missing: true, message: body.message };
    return { ...body, status: r.status, ok: r.ok && body.ok !== false };
  }
  const post = obj => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });
  const upload = f => call('/api/upload', { method: 'POST', headers: { 'Content-Type': f.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(f.name) }, body: f });
  const say = (el, text, kind = '') => { el.textContent = text; el.classList.toggle('is-err', kind === 'err'); el.classList.toggle('is-ok', kind === 'ok'); };
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const fmt = n => n.toLocaleString('en-US');
  const words = t => (t.trim().match(/\S+/g) || []).length;
  const clock = s => { const t = Math.round(s); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };

  // ---------- pages ----------
  function show(page) {
    if (!document.getElementById(`page-${page}`)) page = 'new';
    $$('.page').forEach(p => { p.hidden = p.id !== `page-${page}`; });
    $$('.nav__links a').forEach(a => a.classList.toggle('is-on', a.dataset.page === page));
    clearTimeout(jobsT); clearTimeout(gT); clearTimeout(insT);
    if (page === 'videos') refreshVideosPage();
    if (page === 'insights') loadInsights();
    if (page === 'new') loadQuota();
    if (page === 'accounts') { refreshStatus(); loadGoogle(); loadEnvato(); loadEgo(); }
    if (page === 'keys') loadKeys();
    paintMix();                                           // the Mix preview walks through its looks only while the New video page is open
  }
  $$('.nav__links a').forEach(a => a.addEventListener('click', e => { e.preventDefault(); history.replaceState(null, '', `#${a.dataset.page}`); show(a.dataset.page); }));
  addEventListener('hashchange', () => show(location.hash.slice(1)));

  // ---------- 1 & 2: script or recording, voice ----------
  $$('.seg[data-name]').forEach(seg => seg.addEventListener('click', e => {
    const b = e.target.closest('.seg__b'); if (!b) return;
    seg.querySelectorAll('.seg__b').forEach(x => x.classList.toggle('is-on', x === b));
    state[seg.dataset.name] = b.dataset.value;
    if (seg.dataset.name === 'mode') $$('.mode--script, .mode--recording').forEach(m => { m.hidden = !m.classList.contains(`mode--${state.mode}`); });
    if (seg.dataset.name === 'voice') { $('.voice-heygen').hidden = state.voice !== 'heygen'; $('.voice-id').hidden = state.voice === 'heygen'; }
    summary();
  }));
  $('#script').addEventListener('input', () => {
    const n = words($('#script').value);
    $('#script-help').textContent = n ? `${fmt(n)} words, about ${clock(n / 2.5)} when spoken` : '0 words so far';
    $('#script').removeAttribute('aria-invalid');
    summary();
  });

  async function pickRecording(f) {
    if (!f) return;
    const msg = $('#rec-msg');
    if (!/\.(mp3|wav|m4a)$/i.test(f.name)) { say(msg, 'That file is not MP3, WAV or M4A. Choose an audio file.', 'err'); return; }
    Object.assign(state, { recording: f, recordingPath: '', recSeconds: 0 });
    $('#rec-name').textContent = f.name; $('#rec-file').hidden = false;
    const a = $('#rec-audio');
    if (a.src) URL.revokeObjectURL(a.src);
    a.onloadedmetadata = () => { if (Number.isFinite(a.duration)) { state.recSeconds = a.duration; summary(); } };
    a.src = URL.createObjectURL(f);
    say(msg, 'Saving the file into the tool…');
    const r = await upload(f);
    if (r.ok && r.path) { state.recordingPath = r.path; say(msg, 'Saved in the tool.', 'ok'); }
    else say(msg, r.missing ? NOT_YET : (r.message || 'Could not save the file. Try again.'), r.missing ? '' : 'err');
  }
  $('#recording').addEventListener('change', () => pickRecording($('#recording').files[0]));
  const drop = $('#drop');
  ['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('is-over'); }));
  ['dragleave', 'drop'].forEach(t => drop.addEventListener(t, () => drop.classList.remove('is-over')));
  drop.addEventListener('drop', e => { e.preventDefault(); pickRecording(e.dataTransfer.files[0]); });

  // ---------- 3: avatar ----------
  async function loadAvatars() {
    const sel = $('#avatar'), btn = $('#avatar-refresh'), msg = $('#avatar-msg');
    btn.disabled = true; btn.setAttribute('aria-busy', 'true');
    say(msg, 'Reading your HeyGen avatars…');
    const r = await call('/api/avatars?fresh=' + (loadAvatars.done ? '1' : '0'));
    loadAvatars.done = true;
    const list = r.ok && Array.isArray(r.avatars) ? r.avatars.filter(a => a && a.name) : [];
    loadAvatars.ok = list.length > 0;                      // Make video needs a real avatar when the mix has avatar parts
    if (loadAvatars.ok) sel.removeAttribute('aria-invalid');
    const keep = sel.value;
    sel.replaceChildren();
    if (list.length) {
      const g = el('optgroup'); g.label = 'My avatars';
      list.forEach(a => { const o = new Option(`${a.name}${a.lookCount > 1 ? ` (${a.lookCount} looks)` : ''}${a.usable ? '' : ' (rejected by HeyGen)'}`, a.name); o.disabled = !a.usable; o.dataset.id = a.id || ''; g.append(o); });
      sel.append(g);
      if (list.some(a => a.name === keep)) sel.value = keep;
      say(msg, `${list.length} avatar${list.length === 1 ? '' : 's'} in your HeyGen account.`);
    }
    else {
      sel.add(new Option('No avatar yet', ''));
      say(msg, r.missing ? 'Your own avatar list loads here once the HeyGen part is wired in.' : (r.message || 'No avatars found in your HeyGen account.'));
    }
    btn.disabled = false; btn.removeAttribute('aria-busy');
  }
  $('#avatar-refresh').addEventListener('click', loadAvatars);
  $('#avatar-photo').addEventListener('change', async () => {
    const f = $('#avatar-photo').files[0], msg = $('#avatar-msg'); if (!f) return;
    say(msg, `Saving ${f.name}…`);
    const up = await upload(f);
    if (!up.ok) { say(msg, up.missing ? NOT_YET : (up.message || 'Could not save the photo.'), up.missing ? '' : 'err'); return; }
    // the photo is saved; now only the name (owner, 29 Nov 2026), then HeyGen makes the avatar in the user's own account
    newAvatar.image = up.path; $('#new-avatar-file').textContent = f.name; $('#new-avatar').hidden = false;
    say(msg, 'Give the avatar a name, then press Create avatar.');
    $('#new-avatar-name').focus();
  });
  const newAvatar = { image: '', yes: false };
  const closeNewAvatar = () => { $('#new-avatar').hidden = true; $('#avatar-photo').value = ''; newAvatar.yes = false; $('#new-avatar-go').textContent = 'Create avatar'; };
  $('#new-avatar-cancel').addEventListener('click', () => { closeNewAvatar(); say($('#avatar-msg'), ''); });
  $('#new-avatar-name').addEventListener('input', () => { if ($('#avatar-msg').classList.contains('is-err')) say($('#avatar-msg'), ''); });
  $('#new-avatar-go').addEventListener('click', async () => {
    const msg = $('#avatar-msg'), btn = $('#new-avatar-go'), name = $('#new-avatar-name').value.trim();
    if (!name) { say(msg, 'Give the avatar a name first.', 'err'); $('#new-avatar-name').focus(); return; }
    btn.disabled = true; btn.setAttribute('aria-busy', 'true'); say(msg, 'HeyGen is making the avatar. This takes about a minute.');
    const r = await call('/api/avatars/from-image', post({ image: newAvatar.image, name, allowPaid: newAvatar.yes }));
    btn.disabled = false; btn.removeAttribute('aria-busy');
    if (r.ok) {
      closeNewAvatar(); await loadAvatars();
      if ([...$('#avatar').options].some(o => o.value === name)) $('#avatar').value = name;
      say(msg, `Avatar "${name}" is ready and chosen.`, 'ok'); summary(); return;
    }
    if (r.reason === 'needs_ok' && !newAvatar.yes) {       // it costs HeyGen credits: show the cost, the next press is the yes
      newAvatar.yes = true; btn.textContent = 'Go ahead';
      say(msg, `${(r.estimate && r.estimate.note) || r.message || 'This uses HeyGen credits.'} Press Go ahead to make it.`); return;
    }
    newAvatar.yes = false; btn.textContent = 'Create avatar';
    say(msg, r.missing ? 'Photo saved. Making the avatar in HeyGen is not connected yet.' : (r.message || 'HeyGen could not make the avatar.'), r.missing ? '' : 'err');
  });
  $('#shape').addEventListener('change', () => { $('#preview').dataset.shape = { '1920x1080': '16:9', '1080x1920': '9:16', '1080x1080': '1:1' }[$('#shape').value]; });

  // ---------- 4: mix (always 100) ----------
  const ranges = $$('[data-mix]');
  function paintMix() {
    ranges.forEach(r => { r.nextElementSibling.textContent = `${r.value}%`; });
    const [a, i, s] = ranges.map(r => Number(r.value));
    $('.mixbar__a').style.flex = a; $('.mixbar__i').style.flex = i; $('.mixbar__s').style.flex = s;
    summary();
  }
  ranges.forEach(r => r.addEventListener('input', () => {
    const others = ranges.filter(x => x !== r), rest = 100 - Number(r.value);
    const sum = others.reduce((t, x) => t + Number(x.value), 0);
    const first = sum ? Math.round(rest * Number(others[0].value) / sum) : Math.round(rest / 2);
    others[0].value = first; others[1].value = rest - first;
    $$('[data-preset]').forEach(p => p.classList.remove('is-on'));
    paintMix();
  }));
  $$('[data-preset]').forEach(p => p.addEventListener('click', () => {
    p.dataset.preset.split(',').forEach((n, k) => { ranges[k].value = n; });
    $$('[data-preset]').forEach(x => x.classList.toggle('is-on', x === p));
    paintMix();
  }));

  // ---------- 5: pictures. Which AI writes the prompts is chosen once, on the API keys page ----------
  // The choice (AI + model) is kept in this browser; its key is kept on this computer by the server.
  const PLAN_KEY = 'avatarStudio.plan.auto';             // a new name on 29 Nov 2026: every screen starts on Automatic once (owner: "yeh auto pe ho")
  const readPlan = () => { try { return JSON.parse(localStorage.getItem(PLAN_KEY)) || {}; } catch { return {}; } };
  state.plan = { provider: 'auto', model: '', ...readPlan() };   // Automatic: the free ones first, switching by itself; a choice that is no longer offered falls back to the first of the list
  state.keys = {};                                       // env name → { set, last4 }, from GET /api/keys
  const aiProvider = () => (state.providers || []).find(p => p.id === state.plan.provider) || (state.providers || [])[0];
  const aiModel = p => (p ? p.models.find(m => m.id === state.plan.model) || p.models.find(m => m.id === p.defaultModel) || p.models[0] : null);
  const keySaved = env => !!(state.keys[env] && state.keys[env].set);
  const price = m => (m.usdPer10Min ? `about $${m.usdPer10Min.toFixed(3)} per 10-minute video` : 'free, with your Gmail accounts');

  async function loadProviders() {
    const [r, k] = await Promise.all([call('/api/plan/providers'), call('/api/keys')]);
    if (k.ok && k.keys) state.keys = k.keys;
    if (r.ok && Array.isArray(r.providers)) state.providers = r.providers;
    paintAi();
  }
  function paintAi() {
    const p = aiProvider(), m = aiModel(p);
    if (!p || !m) { $('#plan-line').textContent = 'Free basic prompts'; state.planModel = null; summary(); return; }
    const has = !p.keyName || keySaved(p.keyName);       // Gemini in the browser needs no key
    state.planModel = has ? m : null;                    // no key: the plan part uses its free basic prompts
    // New video, section 5: one line
    $('#plan-line').textContent = p.id === 'auto' ? `${p.name}: ${m.label}` : !p.keyName ? `${p.name}, free` : has ? `${m.label} (${p.name}), ${price(m)}` : `Free basic prompts (no ${p.name} key saved yet)`;
    $('#plan-change').textContent = has ? 'Change' : 'Add a key';
    // API keys page: the AI block
    const sp = $('#ai-provider');
    if (sp) {
      sp.replaceChildren(...state.providers.map(x => new Option(`${x.name}${keySaved(x.keyName) ? ' (key saved)' : ''}`, x.id)));
      sp.value = p.id;
      $('#ai-model').replaceChildren(...p.models.map(x => new Option(`${x.label}${x.tagText ? ` (${x.tagText.split(' · ')[0]})` : ''}`, x.id)));
      $('#ai-model').value = m.id;
      $('#ai-note').textContent = `${p.keyName ? `${m.label}: ${price(m)}. ` : ''}${p.name}: ${p.note}.`;   // the free writer has one model: its name once
      $('#ai-get').href = p.keyUrl; $('#ai-get').hidden = !p.keyName;   // every AI key has its own row below (keyRow)
    }
    summary();
  }
  // Automatic: what it costs depends on what is set up. Free while a Gmail account is ready or a Gemini key is saved;
  // OpenRouter (paid) only after those stop, or at once when it is the only one set up.
  function autoCost(seconds) {
    const free = state.gmailReady > 0 || keySaved('GEMINI_API_KEY'), paid = keySaved('OPENROUTER_API_KEY');
    const usd = (aiProvider().paidUsdPer10Min || 0) * Math.max(seconds, 60) / 600, at = usd >= 0.01 ? `about $${usd.toFixed(2)}` : 'under 1 cent';
    return free ? `free first${paid ? `; OpenRouter only if the free ones stop (${at})` : ''}` : paid ? `${at} (OpenRouter: no free AI is set up)` : 'free (basic prompts)';
  }
  function choosePlan(provider, model) {
    state.plan = { provider, model };
    try { localStorage.setItem(PLAN_KEY, JSON.stringify(state.plan)); } catch { /* private window: kept for this visit only */ }
    paintAi();
  }
  // Character photo (src/images, images.character): one photo, and every image shows that same person. It is kept for
  // this visit only, so a later video never points at a photo that is gone.
  const CHAR_NONE = 'Optional. One photo, and every image shows that same person.';
  function paintCharacter() {
    const c = state.character;
    $('#char-line').textContent = c ? `${c.name}: the same person in every image` : CHAR_NONE;
    $('#char-remove').hidden = !c; summary();
  }
  $('#char-photo').addEventListener('change', async () => {
    const f = $('#char-photo').files[0], msg = $('#char-msg'); if (!f) return;
    // src/images refuses a photo above 20 MB: said here, before anything is sent
    if (f.size > 20 * 1048576) { $('#char-photo').value = ''; say(msg, 'This photo is bigger than 20 MB. Choose a smaller one.', 'err'); return; }
    say(msg, `Saving ${f.name}…`);
    const up = await upload(f);
    $('#char-photo').value = '';                           // the same file can be chosen again
    if (!up.ok || !up.path) { say(msg, up.missing ? NOT_YET : (up.message || 'Could not save the photo.'), up.missing ? '' : 'err'); return; }
    state.character = { path: up.path, name: f.name }; say(msg, ''); paintCharacter();
  });
  $('#char-remove').addEventListener('click', () => { state.character = null; paintCharacter(); });
  // 'single', or seconds per image ('custom' reads the owner's own number)
  const pace = () => { const v = $('#img-mode').value; return v === 'custom' ? String(Math.min(30, Math.max(1, Number($('#img-secs').value) || 4))) : v; };
  $('#img-mode').addEventListener('change', () => { $('#img-secs-lab').hidden = $('#img-mode').value !== 'custom'; summary(); });
  $('#img-secs').addEventListener('input', summary);

  // ---------- 7 & 8: layout and captions, live in the preview ----------
  $$('.lay__b').forEach(b => b.addEventListener('click', () => {
    $$('.lay__b').forEach(x => x.classList.toggle('is-on', x === b));
    if (b.dataset.lay === 'mix' && state.lay !== 'mix') mixN = 1;      // a fresh Mix starts with its first look
    state.lay = b.dataset.lay; $('#preview').dataset.lay = state.lay;
    paintMix();
  }));
  // Mix = a fixed playlist of nine looks, one per avatar part, then again (src/render, 30 Nov 2026); the Corner and Side
  // pickers do not drive it. The button shows all nine as a sheet. The big preview walks through them about every 1.5 s while
  // Mix is chosen, the New video page is open and the visitor has not asked for less motion; with less motion the CSS shows
  // the sheet of all nine instead and nothing moves.
  const nine = () => Array.from({ length: 9 }, (_, k) => el('i', `mv mv${k + 1}`));
  $('.lay__pic--mix').append(...nine()); $('.preview__sheet').append(...nine());
  const lessMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let mixT = null, mixN = 1;
  function paintMix() {
    clearTimeout(mixT); mixT = null;
    const mix = state.lay === 'mix', pv = $('#preview');
    $('#mix-hint').hidden = $('#corner-note').hidden = $('#side-note').hidden = !mix;
    $('#lay-corner').disabled = $('#lay-side').disabled = mix;         // the values are still sent; the render part ignores them for Mix
    if (!mix) return;
    pv.dataset.mix = String(mixN);
    if (lessMotion.matches || document.hidden || $('#page-new').hidden) return;
    mixT = setTimeout(() => { mixN = (mixN % 9) + 1; pv.dataset.flip = pv.dataset.flip === '1' ? '0' : '1'; paintMix(); }, 1500);
  }
  lessMotion.addEventListener('change', paintMix); document.addEventListener('visibilitychange', paintMix);
  const cap = $('#cap');
  function paintCaption() {
    cap.style.fontFamily = `"Cap ${$('#cap-font').value}", sans-serif`;
    cap.dataset.pos = $('#cap-pos').value;
    cap.style.fontSize = `calc(clamp(14px, 2.2vw, 26px) * ${Number($('#cap-size').value) / 64})`;
    cap.classList.toggle('is-upper', $('#cap-upper').checked);
    cap.classList.toggle('is-outline', $('#cap-outline').checked);
    cap.classList.toggle('no-shadow', !$('#cap-shadow').checked);
    cap.classList.toggle('is-off', !$('#cap-on').checked);
    cap.style.setProperty('--capc', state.color); cap.style.setProperty('--hlc', hlColor());
  }
  ['#cap-font', '#cap-pos', '#cap-size', '#cap-upper', '#cap-outline', '#cap-shadow', '#cap-on'].forEach(s => $(s).addEventListener('change', paintCaption));
  // swatches, plus a free colour picker in each group; highlight "none" = one colour only
  [['.col:not(.col--hl)', 'color'], ['.col--hl', 'highlight']].forEach(([sel, key]) => {
    const cols = $$(sel), pick = c => { cols.forEach(x => x.classList.toggle('is-on', x === c)); state[key] = c.dataset.c || c.querySelector('input').value; paintCaption(); };
    cols.forEach(c => { c.addEventListener('click', () => pick(c)); c.querySelector('input')?.addEventListener('input', () => pick(c)); });
  });
  const hlColor = () => state.highlight === 'none' ? state.color : state.highlight;

  // ---------- summary (estimates, shown before anything is spent) ----------
  function seconds() { return state.mode === 'recording' ? state.recSeconds : words($('#script').value) / 2.5; }
  function summary() {
    const s = seconds(), [a, i, k] = ranges.map(r => Number(r.value) / 100);
    const set = (id, t) => { $(id).textContent = t; };
    const chars = $('#script').value.trim().length;
    const paid = { ai33: `about ${fmt(Math.round(chars * 1.3))} ai33 credits`, elevenlabs: `about ${fmt(chars)} ElevenLabs credits` };
    $('#voice-cost').textContent = state.voice === 'heygen' ? 'Included in your HeyGen credits' : `${paid[state.voice]} for this script`;
    if (!s) {
      set('#s-len', state.mode === 'recording' ? 'choose a recording' : 'add a script');
      ['#s-av', '#s-img', '#s-stk', '#s-hg', '#s-voice', '#s-plan'].forEach(id => set(id, '-'));
      return;
    }
    const p = pace(), av = s * a, per = p === 'single' ? 5 : Number(p);
    set('#s-len', `about ${clock(s)}`);
    set('#s-av', av ? `about ${Math.round(av)} s` : 'none');
    set('#s-img', i ? `about ${Math.max(1, Math.round(s * i / per))}${state.character ? ', same person in each' : ''}` : 'none');
    const clips = Math.max(1, Math.round(s * k / 5)), checkUsd = clips * 0.0005;   // the paid part of the clip check: about 0.05 cent a clip (src/stock)
    const check = !$('#stock-verify').checked ? '' : $('#stock-verify-paid').checked ? `, checked (paid part up to ${checkUsd < 0.01 ? '1 cent' : `$${checkUsd.toFixed(2)}`})` : ', checked free';
    set('#s-stk', k ? `about ${clips}${check}${stockExtras() ? `, paid extras up to $${stockBudget().toFixed(2)}` : ''}` : 'none');
    const heygenVoice = state.mode === 'script' && state.voice === 'heygen';
    const hgSec = heygenVoice ? s : av;                                 // HeyGen's own voice means HeyGen speaks the whole script
    const hgN = Math.max(1, Math.ceil(hgSec / 10));
    set('#s-hg', hgSec ? `about ${hgN} credit${hgN === 1 ? '' : 's'}` : 'none');
    set('#s-voice', state.mode === 'recording' ? 'your recording, free' : heygenVoice ? 'in the HeyGen credits' : paid[state.voice]);
    const m = state.planModel, usd = m ? m.usdPer10Min * Math.max(s, 60) / 600 : 0, money = u => (u >= 0.01 ? `about $${u.toFixed(2)}` : 'under 1 cent');
    set('#s-plan', !i ? 'none' : !m ? 'free (basic prompts)' : aiProvider().id === 'auto' ? autoCost(s) : !m.usdPer10Min ? 'free (Gmail accounts)' : money(usd));
  }

  // Stock extras (paid, the user's own Apify key): neutral words on the screen, the budget shows only when one is on.
  const srcOn = v => $(`input[name="src"][value="${v}"]`).checked;   // a chip in the Sources row
  function stockExtras() { return srcOn('apify'); }                  // Apify is the paid source: it shows the budget
  function stockBudget() { const v = Number($('#stock-budget').value); return Number.isFinite(v) && v > 0 ? Math.min(20, v) : 0.5; }
  ['input[name="src"][value="apify"]', '#stock-budget'].forEach(id => $(id).addEventListener('input', () => {
    $('#stock-extra').hidden = $('#stock-extra-hint').hidden = !stockExtras();
    summary();
  }));

  // Envato Elements accounts (stock, background downloads)
  let eT = null;
  async function loadEnvato() {
    clearTimeout(eT);
    const r = await call('/api/envato/accounts'), list = $('#env-list');
    if (!r.ok) { list.replaceChildren(el('p', 'hint', r.missing ? 'Not available in this copy of the tool.' : (r.message || 'Could not read the Envato accounts.'))); return; }
    list.replaceChildren();
    if (!r.accounts.length) list.append(el('p', 'hint', 'No Envato account yet.'));
    for (const a of r.accounts) {
      const row = el('div', 'line hg-row'), who = el('span');
      const state = r.adding === a.name ? "waiting: sign in, then press I'm signed in" : a.loggedIn ? 'signed in' : a.loggedIn === false ? 'not signed in' : 'not checked yet';
      who.append(el('b', '', a.name), ` · ${state} · ${a.usedToday || 0} of ${a.dailyCap || 500} today${a.limitedToday ? ' · Envato limit reached today, back tomorrow' : ''}${a.disabled ? ' · paused' : ''}`);
      const act = el('span', 'line__act'), b = el('button', 'link', a.disabled ? 'Resume' : 'Pause'); b.type = 'button';
      if (r.adding === a.name) {
        const f = el('button', 'btn btn--main', "I'm signed in"); f.type = 'button';
        f.onclick = async () => { f.disabled = true; say($('#env-msg'), 'Checking the login…'); await call('/api/envato/finish', post({ name: a.name })); loadEnvato(); };
        act.append(f);
      }
      b.onclick = async () => { b.disabled = true; await call('/api/envato/pause', post({ name: a.name, on: !a.disabled })); loadEnvato(); };
      const x = el('button', 'link', 'Remove'); x.type = 'button';
      x.onclick = async () => {
        if (!confirm(`Remove ${a.name} from the tool? Its saved login is put aside on this computer, not deleted. Your Envato account itself stays.`)) return;
        x.disabled = true; const q = await call('/api/envato/remove', post({ name: a.name }));
        if (!q.ok) say($('#env-msg'), q.message || 'Could not remove it.', 'err'); loadEnvato();
      };
      act.append(b, x); row.append(who, act); list.append(row);
    }
    say($('#env-msg'), r.last && !r.adding ? (r.last.loggedIn ? `${r.last.name} is signed in.` : `${r.last.name}: not signed in yet. Press Add account again when ready.`) : '');
    $('#env-add').disabled = !!r.adding;
    if (r.adding && !$('#page-accounts').hidden) eT = setTimeout(loadEnvato, 3000);
  }
  $('#env-add').addEventListener('click', async () => { $('#env-add').disabled = true; const r = await call('/api/envato/add', { method: 'POST' }); if (!r.ok) say($('#env-msg'), r.message || 'Could not open the login window.', 'err'); loadEnvato(); });

  // ego lite (src/ego): the user's own install. Accounts page: its state. New video, Stock data: the switch is on
  // from the start when ego lite is installed, so every YouTube and Dailymotion search goes through it.
  // its profiles are ego lite's own accounts: listed here, added and removed inside ego lite (its API only lists them)
  const egoProfiles = s => { const p = Array.isArray(s.profiles) ? s.profiles : []; return p.length ? ` · ${p.length} profile${p.length === 1 ? '' : 's'}: ${p.map(x => x.name).join(', ')}` : ''; };
  const egoWords = s => !s.installed ? 'not installed on this computer'
    : s.ready === true ? `ready${s.version ? ` · version ${s.version}` : ''}${egoProfiles(s)}`
    : s.ready === null ? `installed${s.version ? ` · version ${s.version}` : ''}`
    : `not ready: ${s.message}`;
  const egoHint = () => { $('#stock-ego-hint').hidden = !($('#stock-ego').checked && state.ego && !state.ego.installed); };   // switched on without ego lite
  function paintEgo(r) {
    if (r.ok) state.ego = r;
    const line = $('#ego-line');
    if (r.ok) line.replaceChildren(el('b', '', 'ego lite'), ` · ${egoWords(r)}`);
    else line.textContent = r.missing ? 'Not available in this copy of the tool.' : (r.message || 'Could not check ego lite.');
    if (r.ok) { $('#ego-note').textContent = r.note || ''; if (r.site) $('#ego-get').href = r.site; }
    $('#ego-open').hidden = !(r.ok && r.installed);
    egoHint();
  }
  async function loadEgo() {                             // the quick answer first, then ego lite itself is asked
    const quick = await call('/api/ego/status'); paintEgo(quick);
    if (quick.ok && quick.installed) paintEgo(await call('/api/ego/status?probe=1'));
  }
  $('#ego-check').addEventListener('click', async () => { $('#ego-check').disabled = true; say($('#ego-msg'), ''); await loadEgo(); $('#ego-check').disabled = false; });
  $('#ego-open').addEventListener('click', async () => {
    const r = await call('/api/ego/open', { method: 'POST' });
    say($('#ego-msg'), r.message || (r.ok ? 'ego lite is opening.' : 'ego lite did not open.'), r.ok ? '' : 'err');
  });
  $('#stock-ego').addEventListener('change', egoHint);
  // the clip check: free checkers first; the paid ones only when the second switch is on
  $('#stock-verify').addEventListener('change', () => { $('#stock-verify-paid-row').hidden = !$('#stock-verify').checked; summary(); });
  $('#stock-verify-paid').addEventListener('change', summary);
  call('/api/ego/status').then(r => { $('#stock-ego').checked = !!(r.ok && r.installed); paintEgo(r); });
  // Envato is the first stock source: it starts ticked when an Envato account is signed in (the owner can untick it)
  call('/api/envato/accounts').then(r => { if (r.ok && Array.isArray(r.accounts) && r.accounts.some(a => a.loggedIn && !a.disabled)) { $('input[name="src"][value="envato"]').checked = true; summary(); } });

  // ---------- Follow a channel (src/reference): fills the form from the channel's profile ----------
  state.reference = null;
  const REF_HINT = $('#ref-line').textContent;
  const lookedAt = p => p.lookFrom !== 'defaults';        // the image style and captions were described, not filled in with defaults
  // The channel's pace for the plan part (plan.shot / plan.hook): images and clips about as long as its shots, avatar
  // visits about as long as its presenter's. Never under 2 s, so a very fast channel does not turn choppy.
  function refPace(p) {
    const s = Number(p.shotSeconds); if (!(s > 0)) return {};
    const each = Number(p.breakdown && p.breakdown.presenter_seconds_each), av = each > 0 ? each : s;
    const n = x => Math.round(Math.min(30, Math.max(2, x)) * 10) / 10;
    return { hook: { cutSeconds: n(s), avatarOpenSeconds: n(av) },
      shot: { imageMin: n(0.8 * s), imageMax: n(1.2 * s), stockMin: n(0.8 * s), stockMax: n(1.2 * s), avatarMin: n(0.8 * av), avatarMax: n(1.2 * av), minSeconds: n(0.8 * Math.min(s, av)) } };
  }
  function withReference(job) {
    const r = state.reference; if (!r) return job;
    const p = r.profile || {}, looked = lookedAt(p);
    return { ...job, reference: { id: r.id, channel: p.channel || '', look: looked ? (p.look || '') : '' },
      stock: { ...job.stock, ...(looked && Array.isArray(p.stockStyle) && p.stockStyle.length ? { style: p.stockStyle } : {}) },
      plan: { ...job.plan, ...(looked && p.look ? { styleLine: p.look } : {}), ...refPace(p) } };
  }
  function applyReference(id, p) {
    state.reference = { id, profile: p };
    const s = Number(p.shotSeconds), paced = Number.isFinite(s) && s > 0;
    const measured = !!p.breakdown, looked = lookedAt(p);   // mix and layout are measured from the videos; style and captions come from the look step
    if (paced) { $('#img-mode').value = 'custom'; $('#img-secs').value = String(Math.round(Math.min(30, Math.max(1, s)) * 10) / 10); $('#img-secs-lab').hidden = false; }   // the channel's own number of seconds
    if (looked && p.pictureStyle) $('#img-style').value = p.pictureStyle;
    if (p.shape) { $('#shape').value = p.shape === '9:16' ? '1080x1920' : '1920x1080'; $('#shape').dispatchEvent(new Event('change')); }
    if (measured && p.mix && [p.mix.avatar, p.mix.images, p.mix.stock].every(Number.isFinite)) {
      [p.mix.avatar, p.mix.images, p.mix.stock].forEach((n, k) => { ranges[k].value = Math.round(n); });
      $$('[data-preset]').forEach(x => x.classList.remove('is-on')); paintMix();
    }
    if (measured && p.layout) { const b = $(`.lay__b[data-lay="${p.layout}"]`); if (b) b.click(); }
    const c = looked ? (p.captions || {}) : {};
    if (typeof c.on === 'boolean') $('#cap-on').checked = c.on;
    if (c.position && $(`#cap-pos option[value="${c.position}"]`)) $('#cap-pos').value = c.position;
    if (c.style && $(`#cap-style option[value="${c.style}"]`)) $('#cap-style').value = c.style;
    if (typeof c.uppercase === 'boolean') $('#cap-upper').checked = c.uppercase;
    paintCaption(); summary();
    const got = [paced ? `a new shot about every ${s.toFixed(1)} s` : '', measured ? 'its mix and layout' : '', looked ? 'its image style and captions' : ''].filter(Boolean);
    const not = [measured ? '' : 'mix and layout', looked ? '' : 'image style and captions'].filter(Boolean);
    say($('#ref-line'), `Following ${p.title || 'this channel'}: ${got.join(', ') || 'its pace'}.${not.length ? ` Its ${not.join(' and ')} could not be read, so yours stay as they are.` : ''} You can still change anything below. To stop following, choose the first line of the list.`);
  }
  async function loadRefs() {
    const r = await call('/api/reference/list'), sel = $('#ref-pick');
    if (!r.ok || !Array.isArray(r.references) || !r.references.length) { sel.hidden = true; return; }
    state.refs = r.references;
    sel.replaceChildren(new Option('Or pick a channel you studied before', ''));
    r.references.forEach(x => sel.add(new Option(x.title, x.id)));
    sel.value = state.reference ? state.reference.id : '';     // never show a channel as chosen unless it really is applied
    sel.hidden = false;
  }
  $('#ref-pick').addEventListener('change', () => {
    const x = (state.refs || []).find(v => v.id === $('#ref-pick').value);
    if (x) return applyReference(x.id, x.profile);
    state.reference = null; say($('#ref-line'), REF_HINT);   // the first line: stop following; the boxes below stay as they are
  });
  let refT = null;
  async function pollRef() {
    clearTimeout(refT);
    const r = await call('/api/reference/status');
    if (!r.ok) { say($('#ref-line'), r.message || 'Could not study the channel.', 'err'); $('#ref-go').disabled = false; return; }
    if (r.running) { $('#ref-line').textContent = `Studying the channel… ${r.line || ''}`; refT = setTimeout(pollRef, 2000); return; }
    $('#ref-go').disabled = false;
    const last = r.last || {};
    if (last.ok && last.profile) { applyReference(last.id, last.profile); loadRefs(); return; }
    if (last.reason === 'needs_ok') {                    // the free look step failed: the user chooses, nothing is spent before
      const g = last.geminiWebError, why = g ? String(g.error || g.message || (typeof g === 'string' ? g : '')).slice(0, 90) : '';
      const usd = Number(last.estimate && last.estimate.amount), cost = usd > 0 ? (usd < 0.01 ? 'under 1 cent' : `about $${usd.toFixed(2)}`) : 'a small paid call';
      say($('#ref-line'), `Gemini could not describe this channel's look${why ? ` (${why})` : ''}. Its pace, mix and layout are measured. Use them as they are, free, or let one paid call describe the image style and captions too (${cost}, with your own key). Nothing is spent until you choose.`);
      $('#ref-paid').textContent = `Describe the look too (${cost})`;
      $('#ref-ask').hidden = false; return;
    }
    say($('#ref-line'), last.message || last.error || 'Could not study the channel.', 'err');
  }
  async function refStart(extra) {                       // {} the free study; { freeOnly } or { allowPaid } after the question
    $('#ref-ask').hidden = true; $('#ref-go').disabled = true;
    const r = await call('/api/reference/study', post({ url: state.refLink, fullVideo: $('#ref-full').checked, allowPaid: false, ...extra }));
    if (!r.ok) { $('#ref-go').disabled = false; say($('#ref-line'), r.message || 'Could not start.', 'err'); return; }
    pollRef();
  }
  $('#ref-free').addEventListener('click', () => refStart({ freeOnly: true }));
  $('#ref-paid').addEventListener('click', () => refStart({ allowPaid: true }));   // this press is the user's yes to that one call
  $('#ref-go').addEventListener('click', async () => {
    const link = $('#ref-url').value.trim();
    if (!/youtube\.com\/|youtu\.be\//i.test(link)) { say($('#ref-line'), 'Paste a YouTube channel link first.', 'err'); $('#ref-url').focus(); return; }
    state.refLink = link; refStart({});                  // free: Gemini watches with the user's own accounts
  });
  loadRefs();

  // My clips folder (the user's own licensed clips, used first by the stock part)
  // Any folder can be chosen. "Index now": an AI looks at each clip once and writes what it shows, so a clip is found
  // even when its file name says nothing (src/stock/library-index.js). Free checkers first; paid only with the paid switch.
  let clipsT = null;
  async function loadMyClips() {
    clearTimeout(clipsT);
    const r = await call('/api/my-clips');
    if (!r.ok || !r.dir) return;
    state.myClips = r.dir;
    const n = r.count || 0, ix = r.indexed || 0, run = r.indexing, name = r.dir.split(/[\\/]/).filter(Boolean).pop();
    $('#my-clips-line').textContent = `My clips: folder "${name}", ${n ? `${fmt(n)} clip${n === 1 ? '' : 's'}${typeof r.indexed === 'number' ? `, ${fmt(ix)} described by the AI` : ''}` : 'empty'}. Your own clips are used first. A clip is found by its file name, or by what the AI saw in it.`;
    const b = $('#my-clips-index');
    b.textContent = run ? 'Stop' : 'Index now'; b.disabled = false;
    b.hidden = typeof r.indexed !== 'number' || (!run && (!n || ix >= n));   // nothing left to describe, or an older server
    say($('#my-clips-msg'), run ? `The AI is looking at your clips: ${fmt(run.done)} of ${fmt(run.of)} done. You can go on working.` : (r.last ? r.last.message : ''), !run && r.last && r.last.ok === false ? 'err' : '');
    if (run) clipsT = setTimeout(loadMyClips, 4000);
  }
  async function chooseClips(dir) {
    const r = await call('/api/my-clips/choose', dir ? post({ dir }) : { method: 'POST' });
    if (r.needPath) $('#my-clips-path-row').hidden = false;   // no folder window on this computer: the path is pasted
    if (r.ok) { $('#my-clips-path-row').hidden = true; $('#my-clips-path').value = ''; }
    await loadMyClips();
    if (!r.ok && !r.cancelled) say($('#my-clips-msg'), r.missing ? 'Choosing a folder is not in this copy of the tool yet.' : (r.message || 'The folder could not be chosen.'), r.needPath && !dir ? '' : 'err');
  }
  $('#my-clips-choose').addEventListener('click', async () => { $('#my-clips-choose').disabled = true; await chooseClips(''); $('#my-clips-choose').disabled = false; });
  $('#my-clips-path-go').addEventListener('click', () => { const d = $('#my-clips-path').value.trim(); if (d) chooseClips(d); else $('#my-clips-path').focus(); });
  $('#my-clips-index').addEventListener('click', async () => {
    const b = $('#my-clips-index'), stop = b.textContent === 'Stop'; b.disabled = true;
    const r = await call(stop ? '/api/my-clips/index/stop' : '/api/my-clips/index', stop ? { method: 'POST' } : post({ verifyPaid: $('#stock-verify').checked && $('#stock-verify-paid').checked }));
    if (!r.ok) say($('#my-clips-msg'), r.message || 'That did not work. Try again.', 'err');
    setTimeout(loadMyClips, stop ? 1500 : 600);
  });
  $('#my-clips-open').addEventListener('click', async () => { await call('/api/my-clips/open', { method: 'POST' }); setTimeout(loadMyClips, 3000); });

  // Finished videos (Settings): a folder of the user's choice, kept by the server and sent with every video as output.folder
  state.outFolder = '';
  function paintOut(r) {
    if (!r.ok) { $('#out-line').textContent = r.missing ? 'Not available in this copy of the tool.' : 'Could not read the folder.'; return; }
    state.outFolder = r.dir || '';
    const name = state.outFolder.split(/[\\/]/).filter(Boolean).pop();
    $('#out-line').textContent = state.outFolder ? `Saved in the folder "${name}", and in the Videos list.` : 'Saved in the Videos list only.';
    $('#out-line').title = state.outFolder;
    $('#out-clear').hidden = !state.outFolder;
    $('#s-out').textContent = state.outFolder ? `folder "${name}"` : 'Videos list';
  }
  async function chooseOut(body) {
    const r = await call('/api/output-folder', body ? post(body) : { method: 'POST' });
    if (r.needPath) $('#out-path-row').hidden = false;       // no folder window on this computer: the path is pasted
    if (r.ok) { $('#out-path-row').hidden = true; $('#out-path').value = ''; say($('#out-msg'), ''); return paintOut(r); }
    if (!r.cancelled) say($('#out-msg'), r.missing ? 'Choosing a folder is not in this copy of the tool yet.' : (r.message || 'The folder could not be chosen.'), r.needPath && !(body && body.dir) ? '' : 'err');
  }
  $('#out-choose').addEventListener('click', async () => { $('#out-choose').disabled = true; await chooseOut(null); $('#out-choose').disabled = false; });
  $('#out-path-go').addEventListener('click', () => { const d = $('#out-path').value.trim(); if (d) chooseOut({ dir: d }); else $('#out-path').focus(); });
  $('#out-clear').addEventListener('click', () => chooseOut({ clear: true }));
  call('/api/output-folder').then(paintOut);
  loadMyClips();

  // ---------- Make video ----------
  function buildJob() {
    const [a, i, k] = ranges.map(r => Number(r.value));
    const [w, h] = $('#shape').value.split('x').map(Number);
    const SIZES = { corner: { small: 30, medium: 40, large: 50 }, circle: { small: 26, medium: 34, large: 42 } };
    const srcs = $$('input[name="src"]:checked').map(c => c.value);
    const script = state.mode === 'script' ? $('#script').value.trim() : $('#rec-script').value.trim();
    return {
      mode: state.mode,
      script,
      recording: state.mode === 'recording' ? state.recordingPath : '',
      voice: state.mode === 'script'
        ? { provider: state.voice, voiceId: state.voice === 'heygen' ? $('#voice-heygen').value : $('#voice-id').value.trim(), speed: Number($('#speed').value) }
        : {},
      avatar: { name: $('#avatar').value, resolution: $('#shape').value, engine: $('#engine').value, mode: $('#heygen-mode').value },
      ratio: { avatar: a, images: i, stock: k },
      images: { mode: $('#img-mode').value === 'single' ? 'single' : 'multiple', style: $('#img-style').value.trim(),
                ...(state.character ? { character: state.character.path } : {}) },   // the same person in every image (src/images)
      plan: (() => {
        const p = aiProvider(), m = aiModel(p), every = pace();
        const base = p ? { provider: p.id, ...(m && m.id ? { model: m.id } : {}) } : { provider: state.plan.provider };   // Automatic has no model of its own
        return every === 'single' ? base : { ...base, subSeconds: Number(every) };   // a new picture about every N seconds
      })(),
      stock: { sources: srcs.filter(s => s === 'pexels' || s === 'pixabay'), youtube: srcs.includes('youtube'), dailymotion: srcs.includes('dailymotion'),
               proxies: $('#stock-proxies').checked, verify: $('#stock-verify').checked,
               verifyPaid: $('#stock-verify').checked && $('#stock-verify-paid').checked,   // the check may use the paid OpenLux / OpenRouter key after the free ones
               apify: srcs.includes('apify'), apifyDownload: srcs.includes('apify'), apifyBudgetUsd: stockBudget(),   // the Apify chip = its search and its download
               serper: $('#stock-serper').checked, envato: srcs.includes('envato'),
               engine: $('#stock-ego').checked ? 'ego' : 'auto',   // 'ego': YouTube and Dailymotion searches are read through ego lite (src/ego)
               ...(state.myClips ? { libraryDir: state.myClips } : {}) },
      layout: { avatar: state.lay, corner: $('#lay-corner').value, side: $('#lay-side').value,
                background: $('#lay-bg').checked ? 'auto' : 'none', border: $('#lay-border').checked ? '#FFFFFF' : '',
                ...(SIZES[state.lay] ? { size: SIZES[state.lay][$('#lay-size').value] } : {}) },
      captions: { on: $('#cap-on').checked, font: $('#cap-font').value, size: Number($('#cap-size').value), color: state.color, highlight: hlColor(),
                  position: $('#cap-pos').value, style: $('#cap-style').value, uppercase: $('#cap-upper').checked,
                  outline: $('#cap-outline').checked ? 'thin' : 'none', shadow: $('#cap-shadow').checked },
      canvas: { width: w, height: h, fps: 30 },
      render: { motion: Number($('#motion').value), crf: Number($('#quality').value) },
      settings: { hideWindows: $('#hide-windows').checked, keepOld: $('#keep-old').checked },
      ...(state.outFolder ? { output: { folder: state.outFolder } } : {}),   // the finished video is also saved in this folder (src/job)
    };
  }
  $('#make').addEventListener('click', async () => {
    const msg = $('#make-msg'), btn = $('#make');
    let bad = null;
    if (state.mode === 'script' && !words($('#script').value)) bad = ['#script', 'Write the script first.'];
    else if (state.mode === 'recording' && !state.recording) bad = ['#recording', 'Choose a recording first.'];
    // without a real avatar the video would pay for the voice and then fail at the avatar step
    else if (Number(ranges[0].value) > 0 && !loadAvatars.ok) bad = ['#avatar', 'Choose your HeyGen avatar first: log in to HeyGen on the Accounts page, then press Refresh. Or choose the "No avatar" mix.'];
    if (bad) { const f = $(bad[0]); f.setAttribute('aria-invalid', 'true'); say(msg, bad[1], 'err'); (f.type === 'file' ? $('#drop') : f).scrollIntoView({ block: 'center' }); if (f.type !== 'file') f.focus(); return; }
    btn.disabled = true; btn.setAttribute('aria-busy', 'true'); say(msg, 'Sending…');
    $('#make-confirm').hidden = true;
    const r = await call('/api/make', post({ ...withReference(buildJob()), allowPaid: true }));   // owner, 15 Nov 2026: pressing Make video is the one yes; no stops between steps
    btn.disabled = false; btn.removeAttribute('aria-busy');
    if (r.ok && (r.needsOk || r.state === 'needs_ok')) {               // a paid step: show the cost and wait for the yes
      pendingJob = r.jobId; $('#confirm-text').textContent = (r.needsOk && r.needsOk.note) || r.message || 'This video uses paid credits.';
      $('#make-confirm').hidden = false; say(msg, ''); return;
    }
    // Paid steps ask on the Videos page when the job reaches them ("Waiting for your OK" with Go ahead).
    if (r.ok) { say(msg, r.message || 'Started.', 'ok'); goVideos(); return; }
    say(msg, r.missing ? (r.message || NOT_YET) : (r.message || 'That did not work. Try again in a minute.'), r.missing ? '' : 'err');
  });
  let pendingJob = null;
  const goVideos = () => { history.replaceState(null, '', '#videos'); show('videos'); };
  $('#confirm-go').addEventListener('click', async () => {
    if (!pendingJob) return;
    $('#confirm-go').disabled = true;
    const r = await call(`/api/jobs/${encodeURIComponent(pendingJob)}/approve`, post({ all: true }));
    $('#confirm-go').disabled = false;
    if (!r.ok) { say($('#make-msg'), r.message || 'Could not start. Try again.', 'err'); return; }
    $('#make-confirm').hidden = true; say($('#make-msg'), 'Started with your OK.', 'ok'); pendingJob = null; goVideos();
  });
  $('#confirm-no').addEventListener('click', () => {
    $('#make-confirm').hidden = true;
    say($('#make-msg'), 'Not started. The job waits on the Videos page with a Go ahead button.');
  });

  // ---------- Videos: jobs being made (live) and finished videos ----------
  let jobsT = null;
  const ACTIVE = ['new', 'waiting', 'running'];
  const STEP_ORDER = ['voice', 'plan', 'images', 'stock', 'avatar', 'render'];
  // How far a video is, in percent. Every step counts the same; a step that is skipped (no avatar in the mix) is left out, so the bar
  // does not start in front; a running step counts as far as it says. Never 100 until the video is done: the last piece is still
  // being joined. An estimate, because the steps are not equally long (owner, 30 Nov 2026: "neeche ek patti si aaye").
  const barSeen = {};
  function jobPercent(st) {
    if (st.state === 'done') return 100;
    let n = 0, sum = 0;
    for (const s of STEP_ORDER) {
      const i = st.steps && st.steps[s]; if (!i || ['skipped', 'not_built'].includes(i.state)) continue;
      n++; sum += ['done', 'warning'].includes(i.state) ? 1 : i.state === 'running' ? Math.min(99, i.pct || 0) / 100 : 0;
    }
    return n ? Math.min(99, Math.round((sum / n) * 100)) : 0;
  }
  const STATE_TXT = { new: 'Starting', waiting: 'Waiting', running: 'Working', needs_ok: 'Waiting for your OK', done: 'Done', failed: 'Stopped by a problem', stopped: 'Stopped' };
  const jobTitle = id => { const t = String(id).replace(/^\d{8}-\d{4,6}-/, '').replace(/-[0-9a-f]{4}$/, '').replace(/-/g, ' '); return t ? t[0].toUpperCase() + t.slice(1) : String(id); };
  async function refreshVideosPage() { await loadJobs(); await loadVideos(); }
  function jobCard(st) {
    const card = el('article', 'job'), top = el('div', 'job__top');
    top.append(el('h3', '', jobTitle(st.id)), el('span', 'job__st', STATE_TXT[st.state] || st.state));
    const ol = el('ol', 'stages');
    for (const s of STEP_ORDER) {
      const info = st.steps && st.steps[s]; if (!info) continue;
      const cls = { done: 'done', skipped: 'skip', not_built: 'warn', stopped: 'skip', running: 'now', warning: 'warn', failed: 'fail' }[info.state] || '';
      const li = el('li', cls, info.label + (info.state === 'running' && info.pct ? ` ${info.pct}%` : ''));
      if (info.note) li.title = info.note;
      ol.append(li);
    }
    const pct = jobPercent(st), was = barSeen[st.id];
    barSeen[st.id] = pct;
    const bar = el('div', `bar${st.state === 'running' ? ' is-live' : ''}`), fill = el('span');
    bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-valuenow', String(pct)); bar.setAttribute('aria-label', `${jobTitle(st.id)}: ${pct}% made`);
    fill.style.width = `${was === undefined ? pct : Math.min(was, pct)}%`;     // starts where the last look left it, then grows (the card is drawn again every 2 s)
    if (was !== undefined && was < pct) requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = `${pct}%`; }));
    bar.append(fill);
    const row = el('div', 'progress'); row.append(bar, el('b', 'progress__pct', `${pct}%`));
    card.append(top, ol, row);
    if (st.message) card.append(el('p', 'job__note', st.message));
    // a step that ended with a note keeps it on the card (it used to be a hover text only)
    for (const s of STEP_ORDER) {
      const info = st.steps && st.steps[s];
      if (info && info.note && ['warning', 'not_built'].includes(info.state) && !(st.message || '').includes(info.note)) card.append(el('p', 'job__note job__note--warn', `${info.label}: ${info.note}`));
    }
    if (st.state === 'needs_ok' && st.needsOk && st.needsOk.note && !(st.message || '').includes(st.needsOk.note)) card.append(el('p', 'job__note', st.needsOk.note));
    if (st.state === 'running') {                      // steps run side by side: every running step says what it is doing
      const live = STEP_ORDER.map(s => st.steps && st.steps[s]).filter(i => i && i.state === 'running' && i.note);
      for (const i of live) card.append(el('p', 'job__note', live.length > 1 ? `${i.label}: ${i.note}` : i.note));
    }
    const act = el('div', 'job__act');
    const action = (label, what, cls = 'btn btn--ghost') => {
      const b = el('button', cls, label); b.type = 'button';
      b.onclick = async () => {
        b.disabled = true;
        const r = await call(`/api/jobs/${encodeURIComponent(st.id)}/${what}`, what === 'approve' ? post({ all: true }) : { method: 'POST' });
        say($('#jobs-msg'), r.ok ? '' : (r.message || 'That did not work. Try again.'), r.ok ? '' : 'err');
        refreshVideosPage();
      };
      return b;
    };
    if (ACTIVE.includes(st.state)) act.append(action('Stop', 'stop'));
    if (['stopped', 'failed'].includes(st.state)) act.append(action('Continue', 'resume'));
    if (st.state === 'needs_ok') act.append(action('Go ahead', 'approve', 'btn btn--main'));
    if (act.children.length) card.append(act);
    return card;
  }
  async function loadJobs() {
    clearTimeout(jobsT);
    const box = $('#jobs'), r = await call('/api/jobs');
    if (!r.ok || !Array.isArray(r.jobs)) { box.replaceChildren(); return; }
    const open = r.jobs.filter(j => j.state !== 'done').slice(0, 5);
    const details = await Promise.all(open.map(j => call(`/api/jobs/${encodeURIComponent(j.id)}`)));
    box.replaceChildren(...(open.length ? [el('h2', 'list-head', 'Being made')] : []), ...details.filter(d => d.ok).map(jobCard));
    if (open.some(j => ACTIVE.includes(j.state)) && !$('#page-videos').hidden) jobsT = setTimeout(refreshVideosPage, 2000);
  }
  async function loadVideos() {
    const box = $('#videos');
    if (!box.children.length) box.replaceChildren(el('p', 'msg', 'Loading your videos…'));
    const [r, jl] = await Promise.all([call('/api/videos'), call('/api/jobs')]);
    // a finished job's notes (for example avatar parts that show a picture instead) stay visible under its video
    const notes = {};
    for (const j of (jl.ok && Array.isArray(jl.jobs) ? jl.jobs : [])) if (j.state === 'done' && j.video && j.video.name) notes[j.video.name] = String(j.message || '').replace(/^Your video is ready\.\s*/, '');
    box.replaceChildren();
    // where the files are: the tool's own videos folder on this computer, and the user's own folder when one is chosen
    $('#videos-where').hidden = !(r.ok && r.folder);
    if (r.ok && r.folder) $('#videos-folder').textContent = `On this computer: ${r.folder}${state.outFolder ? `. Each new video is also saved in ${state.outFolder}` : ''}`;
    if (!r.ok) {
      const e = el('div', 'empty'); const again = el('button', 'btn btn--ghost', 'Try again'); again.type = 'button'; again.onclick = loadVideos;
      e.append(el('p', '', r.message || 'Could not load your videos.'), again); box.append(e); return;
    }
    if (!r.videos.length) {
      const e = el('div', 'empty'); const go = el('a', 'link', 'Make your first video'); go.href = '#new';
      e.append(el('p', '', 'No videos yet. Every video you make shows up here, with its progress while it is being made.'), go); box.append(e); return;
    }
    for (const v of r.videos) {
      const job = el('article', 'job'), top = el('div', 'job__top'), act = el('div', 'job__act');
      top.append(el('h3', '', jobTitle(v.name.replace(/\.mp4$/i, ''))), el('span', 'job__st job__st--ok', `${notes[v.name] ? 'Ready, with notes' : 'Ready'}, ${(v.bytes / 1048576).toFixed(1)} MB, ${new Date(v.made).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`));
      const play = el('a', 'btn btn--ghost', 'Play'); play.href = v.url; play.target = '_blank'; play.rel = 'noopener';
      const dl = el('a', 'btn btn--ghost', 'Download'); dl.href = v.url; dl.download = v.name;
      // where it is on this computer, and the owner's "cut": out of the tool, into his own folder
      const show = el('button', 'btn btn--ghost', 'Show in folder'), move = el('button', 'btn btn--ghost', 'Move to folder'); show.type = move.type = 'button';
      show.onclick = async () => { const o = await call('/api/videos/reveal', post({ name: v.name })); say($('#jobs-msg'), o.ok ? '' : (o.missing ? NOT_YET : (o.message || 'Could not open the folder.')), o.ok ? '' : 'err'); };
      move.onclick = async () => {
        const to = state.outFolder ? `to "${state.outFolder}"` : 'to a folder you choose';
        if (!confirm(`Move "${jobTitle(v.name.replace(/\.mp4$/i, ''))}" ${to}?\n\nThe tool then keeps nothing of this video: it leaves this list, and its working files (images, clips, voice) are deleted from this computer.`)) return;
        move.disabled = true; say($('#jobs-msg'), 'Moving…');
        const o = await call('/api/videos/move', post({ name: v.name }));
        move.disabled = false;
        if (o.cancelled) return say($('#jobs-msg'), '');
        const mb = Math.round((o.freedBytes || 0) / 1048576);
        say($('#jobs-msg'), o.ok ? `Moved to ${o.movedTo}.${mb ? ` ${fmt(mb)} MB of working files freed.` : ''}` : (o.missing ? NOT_YET : (o.message || 'The video could not be moved.')), o.ok ? 'ok' : 'err');
        if (o.ok) await refreshVideosPage();
      };
      act.append(play, dl, show, move); job.append(top, act);
      if (notes[v.name]) job.append(el('p', 'job__note job__note--warn', notes[v.name]));
      box.append(job);
    }
  }

  $('#videos-open').addEventListener('click', async () => { const o = await call('/api/videos/reveal', { method: 'POST' }); say($('#jobs-msg'), o.ok ? '' : (o.missing ? NOT_YET : (o.message || 'Could not open the folder.')), o.ok ? '' : 'err'); });

  // ---------- live: what is being made, on every page ----------
  // Every 3 s the job list is read, whatever page is open. The side menu says what is being made; a video that finishes,
  // stops or fails says so at once and says where it is (owner, 29 Nov 2026: a video "disappeared": its card left
  // "Being made" without a word and came back lower down with a new time).
  const BUSY = ['new', 'waiting', 'running'], lastState = {};
  let liveFirst = true;
  function toast(text, actions = [], bad = false) {
    const t = el('div', `toast${bad ? ' toast--bad' : ''}`), act = el('div', 'toast__act');
    const x = el('button', '', 'Close'); x.type = 'button'; x.onclick = () => t.remove();
    act.append(...actions, x); t.append(el('span', '', text), act); $('#toasts').append(t);
    if (!bad) setTimeout(() => t.remove(), 60000);      // a problem stays until it is closed
  }
  const link = (text, href, blank) => { const a = el('a', '', text); a.href = href; if (blank) { a.target = '_blank'; a.rel = 'noopener'; } return a; };
  // ---------- Sound (Settings) ----------
  // The tool's server rings when a video is ready, fails or waits for a yes (server.js playSound), so it also rings with this
  // page closed or hidden. This page only holds the switch and the "Play the sound" test.
  call('/api/sound').then(r => { $('#sound-on').checked = !(r.ok && r.on === false); });
  $('#sound-on').addEventListener('change', async () => {
    const r = await call('/api/sound', post({ on: $('#sound-on').checked }));
    say($('#sound-msg'), r.ok ? '' : (r.message || 'This could not be saved.'), r.ok ? '' : 'err');
  });
  $('#sound-test').addEventListener('click', async () => {
    const r = await call('/api/sound/test', { method: 'POST' });
    say($('#sound-msg'), r.ok ? '' : (r.message || 'The sound could not be played.'), r.ok ? '' : 'err');
  });
  async function watchJobs() {
    const r = await call('/api/jobs'), nav = $('#nav-live');
    if (r.offline) { nav.hidden = false; nav.classList.add('is-wait'); nav.textContent = 'The tool is not running'; return; }
    if (!r.ok || !Array.isArray(r.jobs)) return;
    let changed = false;
    for (const j of r.jobs.slice(0, 12)) {
      const was = lastState[j.id]; lastState[j.id] = j.state;
      if (liveFirst || !was || was === j.state) continue;
      changed = true;
      const name = jobTitle(j.id);
      if (j.state === 'done') {
        const acts = [];
        if (j.video && j.video.url) {
          const f = el('button', '', 'Show in folder'); f.type = 'button'; f.onclick = () => call('/api/videos/reveal', post({ name: j.video.name }));
          acts.push(link('Play', j.video.url, true), f);
        }
        toast(`Your video "${name}" is ready.${/note/.test(j.message || '') ? ' It has notes: see the Videos page.' : ''}`, acts);
      } else if (j.state === 'failed') toast(`"${name}" stopped by a problem: ${String(j.message || '').slice(0, 140)}`, [link('Open Videos', '#videos')], true);
      else if (j.state === 'stopped') toast(`"${name}" stopped. Open Videos and press Continue.`, [link('Open Videos', '#videos')]);
      else if (j.state === 'needs_ok') toast(`"${name}" is waiting for your OK.`, [link('Open Videos', '#videos')], true);
    }
    liveFirst = false;
    const busy = r.jobs.filter(j => BUSY.includes(j.state)), wait = r.jobs.filter(j => j.state === 'needs_ok');
    nav.hidden = !(busy.length || wait.length); nav.classList.toggle('is-wait', !busy.length);
    if (busy.length) nav.textContent = `${busy.length === 1 ? 'Making' : `Making ${busy.length} videos, first`}: ${jobTitle(busy[0].id)}${busy[0].message ? ` · ${String(busy[0].message).replace(/…$/, '')}` : ''}`;
    else if (wait.length) nav.textContent = `Waiting for your OK: ${jobTitle(wait[0].id)}`;
    // a thin line under that text shows how far the first video is (the same percent as on its card)
    if (busy.length) call(`/api/jobs/${encodeURIComponent(busy[0].id)}`).then(d => { if (d.ok) { const p = jobPercent(d); nav.style.setProperty('--p', `${p}%`); nav.title = `${p}% made`; } });
    else { nav.style.removeProperty('--p'); nav.removeAttribute('title'); }
    if (changed && !$('#page-videos').hidden) refreshVideosPage();
  }
  watchJobs(); setInterval(watchJobs, 3000);

  // ---------- Insights: what was made, how long it took and what it cost (GET /api/insights, owner 30 Nov 2026) ----------
  // The server adds it up from what each video wrote and keeps a record of every video, so a video moved out of the tool
  // still counts. A number that was not written is shown as a dash, never as 0: 0 means "measured, and free".
  let insT = null, insBusy = false, insAgain = false, insKey = '', insLast = null, insLimKey = '';
  state.insRange = '30'; state.insAll = false;
  const DASH = '–';
  const NO_HEYGEN = 'Not known: an avatar step stopped halfway, so credits may have been used.';
  const NO_VOICE = 'Not known: the voice part writes no exact number, and no price was shown before the video started.';
  const INS_LABEL = { voice: 'Voice and timing', plan: 'Plan, prompts and keywords', images: 'Images', stock: 'Stock data', avatar: 'Avatar (HeyGen)', render: 'Final video' };
  const LEN_HEAD = ['Video length', 'Videos', 'Average length', 'Average time to make', 'Fastest to slowest'];
  // where the clips came from (src/stock bySource): shown in the owner's order, pictures last
  const SRC = [['envato', 'Envato'], ['youtube', 'YouTube'], ['dailymotion', 'Dailymotion'], ['serper', 'Web search'], ['apify', 'Apify'], ['pexels', 'Pexels'], ['pixabay', 'Pixabay'], ['library', 'Your own clips']];
  const insNum = v => (v == null ? null : fmt(v));
  const insUsd = v => (v == null ? null : `$${v > 0 && v < 0.01 ? v.toFixed(3) : v.toFixed(2)}`);
  const insWhen = iso => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : null);
  const insDay = d => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const insMix = m => (m ? `${m.avatar} / ${m.images} / ${m.stock}` : null);
  const insPlural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  // The price of one HeyGen credit, set in Settings (owner, 30 Nov 2026): Insights then shows the avatar step in dollars.
  // Kept in this browser only; with no storage it lasts for the visit. Anything but a plain number above 0 = not set.
  const PRICE_KEY = 'avatarStudio.heygenCreditUsd';
  const priceOf = v => { const s = String(v == null ? '' : v).trim().replace(/^\$/, '').replace(',', '.'); return /^(\d+(\.\d+)?|\.\d+)$/.test(s) && Number(s) > 0 ? Number(s) : null; };
  try { state.heygenUsd = priceOf(localStorage.getItem(PRICE_KEY)); } catch { state.heygenUsd = null; }
  const insPrice = p => `$${p.toFixed(Math.min(4, Math.max(2, (String(p).split('.')[1] || '').length)))}`;   // $0.15, $0.125, $2.00
  const insPriced = (credits, p) => (credits == null || p == null ? null : insUsd(credits * p));              // never a made-up 0 for unknown credits
  $('#heygen-credit-usd').value = state.heygenUsd == null ? '' : String(state.heygenUsd);
  $('#heygen-credit-usd').addEventListener('input', e => {
    state.heygenUsd = priceOf(e.target.value);
    try { if (state.heygenUsd == null) localStorage.removeItem(PRICE_KEY); else localStorage.setItem(PRICE_KEY, String(state.heygenUsd)); } catch { /* no storage: the price lasts for this visit */ }
    if (insLast) insDraw(insLast);                           // Insights follows at once, without a reload
  });
  function insVal(tag, cls, value, none) {                  // value null = not recorded: a dash with a plain tooltip
    const n = el(tag, cls, value == null ? DASH : value);
    if (value == null) { n.classList.add('is-none'); n.title = none || 'Not recorded'; }
    return n;
  }
  function insCard(k, label, value, sub, none) {
    const c = el('div', 'ins-card'); c.dataset.k = k;
    c.append(el('div', 'ins-card__k', label), insVal('div', 'ins-card__v', value, none));
    if (sub) c.append(el('div', 'ins-card__s', sub));
    return c;
  }
  const insSec = (title, ...kids) => { const s = el('section', 'sec'); s.append(el('h2', 'sec__title', title), ...kids); return s; };
  const insRow = (label, value, none) => { const d = el('div'); d.append(el('dt', '', label), insVal('dd', '', value, none)); return d; };
  function insVideo(v) {
    const card = el('article', 'ins-vid'), top = el('div', 'ins-vid__top');
    card.dataset.id = v.id;
    top.append(el('h3', '', v.title || jobTitle(v.id)), el('span', `job__st${v.state === 'done' ? ' job__st--ok' : ''}`, STATE_TXT[v.state] || v.state));
    if (v.redone) top.append(el('span', 'tag', 'Made again'));
    if (v.gone) { const g = el('span', 'tag', 'Files moved: record kept'); g.title = 'The working files of this video were moved out of the tool. Its numbers are kept here.'; top.append(g); }
    const when = [insWhen(v.made) || 'Not finished', v.videoSeconds == null ? null : `${clock(v.videoSeconds)} long`, v.makeSeconds == null ? null : `took ${clock(v.makeSeconds)}`].filter(Boolean).join(' · ');
    const nums = el('dl', 'ins-vid__nums'), hg = insNum(v.heygenCredits), hgUsd = insPriced(v.heygenCredits, state.heygenUsd);
    nums.append(
      insRow('HeyGen credits', hg == null || !hgUsd ? hg : `${hg} (about ${hgUsd})`, NO_HEYGEN),
      insRow('Voice credits', insNum(v.voiceCredits), NO_VOICE),
      insRow('Prompt AI', insUsd(v.planUsd)),
      insRow('Paid stock', insUsd(v.stockUsd)),
      insRow('Pictures', insNum(v.images)),
      insRow('Stock clips', v.clipsMade == null || v.clipsWanted == null ? null : `${v.clipsMade} of ${v.clipsWanted}`),
      insRow('Mix asked', insMix(v.asked)));
    if (v.cameOut) nums.append(insRow('Mix came out', insMix(v.cameOut)));
    nums.append(insRow('Notes', insNum(v.notes)));
    card.append(top, el('p', 'ins-vid__when', when));
    // the part that was ready last (the final video always comes after all of them, so it is not counted): where the time went
    const ready = v.stepsReady || {}, last = Object.keys(ready).filter(k => k !== 'render' && ready[k] != null).sort((a, b) => ready[b] - ready[a])[0];
    if (last && v.makeSeconds != null) card.append(el('p', 'ins-vid__slow', `Slowest part: ${INS_LABEL[last] || last}, ready after ${clock(ready[last])} of ${clock(v.makeSeconds)}`));
    // where this video's clips came from (src/stock bySource), skipping sources with none; pictures counted too
    if (v.bySource) {
      const parts = SRC.filter(([k]) => v.bySource[k] > 0).map(([k, label]) => `${label} ${fmt(v.bySource[k])}`);
      if (v.pictureSlots > 0) parts.push(`${fmt(v.pictureSlots)} picture${v.pictureSlots === 1 ? '' : 's'}`);
      if (parts.length) card.append(el('p', 'ins-vid__src', `Clips: ${parts.join(' · ')}`));
    }
    card.append(nums);
    return card;
  }
  // "Time by video length": the average time is not "length times something", so it is shown for short, medium and long videos
  function insLengths(rows) {
    const list = (rows || []).filter(g => g && g.videos).sort((a, b) => ['short', 'medium', 'long'].indexOf(a.key) - ['short', 'medium', 'long'].indexOf(b.key));
    if (!list.length) return null;
    const head = el('tr'), body = el('tbody'), table = el('table', 'ins-len'), thead = el('thead');
    LEN_HEAD.forEach(h => { const c = el('th', '', h); c.scope = 'col'; head.append(c); });
    thead.append(head);
    for (const g of list) {
      const tr = el('tr'), s = n => (n == null ? null : clock(n));
      tr.dataset.k = g.key;
      [g.label, insNum(g.videos), s(g.avgVideoSeconds), s(g.avgMakeSeconds), g.fastestSeconds == null || g.slowestSeconds == null ? null : `${s(g.fastestSeconds)} to ${s(g.slowestSeconds)}`].forEach((c, i) => {
        const td = insVal('td', i ? '' : 'ins-len__k', c); if (i) td.dataset.label = LEN_HEAD[i]; tr.append(td);
      });
      body.append(tr);
    }
    table.append(thead, body);
    return insSec('Time by video length', table, el('p', 'hint', 'A short video has waits that do not get shorter with it (the avatar on HeyGen, the AI answer for the prompts, stock searches), so the time is not the length times something. A 10-minute video does not take ten times as long as a 1-minute video.'));
  }
  function paintInsights(r) {
    const t = r.totals || {}, body = $('#ins-body'), videos = r.videos || [], days = r.days || [];
    if (!videos.length && !t.videos) {
      const e = el('div', 'empty'), go = el('a', 'link', 'Make a video'); go.href = '#new';
      e.append(el('p', '', 'No videos in this period yet.'), go); body.replaceChildren(e); return;
    }
    const usd = state.heygenUsd, hgUsd = insPriced(t.heygenCredits, usd), cards = el('div', 'ins-cards');
    cards.append(
      insCard('videos', 'Videos made', insNum(t.videos), t.running ? `${t.running} being made now` : 'finished in this period'),
      insCard('minutes', 'Minutes of video', t.videoSeconds == null ? null : (t.videoSeconds / 60).toFixed(1), t.videoSeconds == null ? '' : `${clock(t.videoSeconds)} in all`),
      insCard('avg', 'Average time to make one', t.avgMakeSeconds == null ? null : clock(t.avgMakeSeconds), 'all lengths together, see Time by video length'),
      insCard('work', 'Work per video minute', t.workPerVideoMinute == null ? null : `${t.workPerVideoMinute.toFixed(1)} min`, 'of work for each minute of video'),
      insCard('heygen', 'HeyGen credits', insNum(t.heygenCredits), hgUsd ? `about ${hgUsd} at ${insPrice(usd)} a credit` : 'credits used by the avatar step', NO_HEYGEN),
      insCard('voice', 'Voice credits', insNum(t.voiceCredits), 'credits, as priced before the start', NO_VOICE),
      insCard('plan', 'Prompt AI cost', insUsd(t.planUsd), 'dollars, the AI that writes the prompts'),
      insCard('stock', 'Paid stock cost', insUsd(t.stockUsd), 'dollars, only the AI check of stock clips'),
      insCard('problems', 'Problems / stopped', `${t.problems || 0} / ${t.stopped || 0}`, 'failed or waiting for a yes / stopped by you'));
    // the money in dollars, when the price of a HeyGen credit is set (HeyGen + prompt AI + AI check of stock clips; never voice)
    let money;
    if (usd == null) {
      money = el('p', 'hint ins-ask'); const go = el('a', 'link', 'Settings'); go.href = '#settings';
      money.append('Add the price of a HeyGen credit in ', go, ' to see this in dollars.');
    } else {
      const known = t.heygenCredits != null, sum = (known ? t.heygenCredits * usd : 0) + (t.planUsd || 0) + (t.stockUsd || 0);
      money = el('div', 'ins-money'); money.dataset.k = 'money';
      money.append(el('b', '', `Money in dollars: about ${insUsd(sum)}${known ? '' : ', HeyGen not known'}`),
        el('span', 'hint', `${known ? 'HeyGen at your price' : 'HeyGen is not known, so it is not counted. The rest is'}${known ? ', ' : ' '}the prompt AI and the AI check of stock clips. Voice credits are not included (their price is not known).`));
    }
    // videos per day: the minutes are in each bar's tooltip
    const most =days.reduce((a, d) => ((d.videos || 0) > (a.videos || 0) ? d : a), { videos: 0 }), top = Math.max(1, most.videos || 0);
    const bars = el('div', 'ins-bars'); bars.setAttribute('role', 'group'); bars.setAttribute('aria-label', 'Videos per day');
    for (const d of days) {
      const col = el('div', 'ins-col'), bar = el('div', `ins-col__bar${d.videos ? '' : ' is-zero'}`);
      bar.style.height = d.videos ? `${Math.max(4, Math.round((d.videos / top) * 100))}%` : '2px';
      col.title = `${insDay(d.day)}: ${insPlural(d.videos || 0, 'video')}${d.videoSeconds ? `, ${clock(d.videoSeconds)} of video` : ''}`;
      col.setAttribute('aria-label', col.title);
      col.append(bar); bars.append(col);
    }
    const axis = el('div', 'ins-axis'); if (days.length) axis.append(el('span', '', insDay(days[0].day)), el('span', '', insDay(days[days.length - 1].day)));
    const mostLine = el('p', 'hint', most.videos ? `Most in one day: ${insPlural(most.videos, 'video')} on ${insDay(most.day)}. Hold the mouse on a bar to see its day.` : 'No video was finished on these days.');
    // when each part was ready, counted from the start of the video (they run side by side, so the bars do not add up)
    const steps = (r.steps || []).filter(s => s.avgSeconds != null), long = Math.max(1, ...steps.map(s => s.avgSeconds));
    const time = el('div', 'ins-time');
    for (const s of steps) {
      const row = el('div', 'ins-time__row'), track = el('div', 'ins-time__track'), fill = el('span');
      fill.style.width = `${Math.max(2, Math.round((s.avgSeconds / long) * 100))}%`; track.append(fill);
      row.append(el('span', '', s.label), track, el('span', 'ins-time__t', `${clock(s.avgSeconds)}${s.videos == null ? '' : ` · ${insPlural(s.videos, 'video')}`}`));
      time.append(row);
    }
    time.append(el('p', 'hint', steps.length ? 'Average time from the start of a video until that part was ready. The parts run side by side, so the bars are not added up.' : 'No timing was written yet.'));
    const res = el('dl', 'sum');
    res.append(insRow('Pictures made', insNum(t.images)));
    for (const a of r.accounts || []) res.append(insRow(`Pictures by ${a.account}`, insNum(a.images)));
    res.append(
      insRow('Stock clips found', t.clipsWanted && t.clipsMade != null ? `${t.clipsMade} of ${t.clipsWanted} (${Math.round((t.clipsMade / t.clipsWanted) * 100)}%)` : null, 'No stock clip was asked for in this period.'),
      insRow('Envato downloads', insNum(t.envatoDownloads)), insRow('Avatar clips', insNum(t.avatarClips)), insRow('AI calls for the prompts', insNum(t.aiCalls)));
    // where all the clips of the period came from (src/stock), and how many slots became a picture instead (hidden when not recorded)
    const extras = r.stockSources ? [insSec('Stock clips by source', (() => {
      const dl = el('dl', 'sum ins-src');
      for (const [k, label] of SRC) dl.append(insRow(label, insNum(r.stockSources[k])));
      dl.append(insRow('Pictures instead of a clip', insNum(r.stockSources.pictures)));
      return dl;
    })())] : [];
    const list = el('div', 'list'), kids = [list];
    list.append(...(state.insAll ? videos : videos.slice(0, 15)).map(insVideo));
    if (videos.length > 15) {
      const more = el('button', 'btn btn--ghost', state.insAll ? 'Show fewer' : `Show all (${videos.length})`); more.type = 'button'; more.id = 'ins-more';
      more.onclick = () => { state.insAll = !state.insAll; insDraw(insLast); };
      kids.push(more);
    }
    kids.push(el('p', 'hint', 'Mix is avatar / images / stock in percent: what you asked for, and what came out when the video wrote a note about it.'));
    body.replaceChildren(cards, money, ...[insLengths(r.lengths)].filter(Boolean), insSec('Production by day', bars, axis, mostLine), insSec('Where the time goes', time), insSec('Pictures and clips', res), ...extras, insSec(`Every video (${videos.length})`, ...kids));
  }
  function insDraw(r) {                                      // the page is rebuilt only when something in the answer changed
    const { generated, ...rest } = r, key = JSON.stringify([rest, state.insAll, state.heygenUsd]);
    if (key === insKey) return;
    insKey = key; paintInsights(r);
  }
  // "Today's limits": what each Gmail account and each Envato account has used today, read with the same fields as the
  // Accounts page. A call that fails, or no account, shows nothing (no error text on this page for it).
  function paintLimits(g, e) {
    const lines = [];
    if (g.ok && Array.isArray(g.accounts)) for (const a of g.accounts) {
      const li = el('li'), used = fmt(a.today || 0);
      li.append(el('span', '', a.status === 'logged_out' ? `${a.name}: not signed in`
        : a.limit == null ? `${a.name}: ${used} pictures used today (limit still being learned)`
        : `${a.name}: ${used} of ${a.limitSource === 'google' ? 'about ' : ''}${fmt(a.limit)}${a.limitSource === 'at_least' ? '+' : ''} pictures used today`));
      if (a.status !== 'logged_out' && a.left != null) li.append(' ', el('span', `ins-lim__left${a.left === 0 ? ' is-out' : ''}`, a.left === 0 ? 'none left today' : `${fmt(a.left)} left`));
      if (a.email) li.title = a.email;
      lines.push(li);
    }
    if (e.ok && Array.isArray(e.accounts)) for (const a of e.accounts) {
      const flags = [a.limitedToday ? 'Envato limit reached today, back tomorrow' : '', a.disabled ? 'paused' : '', a.loggedIn === false ? 'not signed in' : ''].filter(Boolean);
      lines.push(el('li', '', `${a.name}: ${fmt(a.usedToday || 0)} of ${fmt(a.dailyCap || 500)} downloads today${flags.map(f => ` · ${f}`).join('')}`));
    }
    const key = lines.map(l => `${l.textContent}|${l.title}`).join('\n');
    if (key === insLimKey) return;                           // nothing changed: no rebuild
    insLimKey = key;
    const box = $('#ins-limits'), list = el('ul', 'ins-lim__list'); list.append(...lines);
    box.hidden = !lines.length;
    box.replaceChildren(...(lines.length ? [el('h2', '', 'Today\'s limits'), list] : []));
  }
  async function loadInsights() {
    clearTimeout(insT);
    if (insBusy) { insAgain = true; return; }               // one request at a time; a newer wish is served when it ends
    insBusy = true;
    const asked = state.insRange;
    const [r, g, e] = await Promise.all([call(`/api/insights?range=${encodeURIComponent(asked)}`), call('/api/gemini/accounts'), call('/api/envato/accounts')]);
    insBusy = false;
    if (asked !== state.insRange || insAgain) { insAgain = false; return loadInsights(); }
    paintLimits(g, e);
    if (r.ok && r.totals) { insLast = r; insDraw(r); }
    else {
      const text = r.offline ? 'The tool is not running.' : r.missing ? 'This copy of the tool cannot show insights yet. Update the tool.' : (r.message || 'Insights could not be loaded.');
      if (insKey !== `x:${text}`) {
        insKey = `x:${text}`;
        const e = el('div', 'empty'), again = el('button', 'btn btn--ghost', 'Try again'); again.type = 'button'; again.onclick = loadInsights;
        e.append(el('p', '', text), again); $('#ins-body').replaceChildren(e);
      }
    }
    if (!$('#page-insights').hidden && !document.hidden) insT = setTimeout(loadInsights, 5000);
  }
  $$('#ins-range .seg__b').forEach(b => b.addEventListener('click', () => {
    state.insRange = b.dataset.range; state.insAll = false;
    $$('#ins-range .seg__b').forEach(x => { x.classList.toggle('is-on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
    loadInsights();
  }));
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('#page-insights').hidden) loadInsights(); });

  // ---------- Accounts ----------
  let pollT = null;
  // HeyGen accounts: one row each (Log in / Sign out / Use this), and Add account below for one more.
  async function refreshStatus() {
    clearTimeout(pollT);
    const [st, r] = await Promise.all([call('/api/status'), call('/api/heygen/accounts')]), nav = $('#nav-status'), list = $('#hg-list');
    if (!st.ok) { nav.textContent = st.offline ? 'Tool not running' : 'HeyGen: not checked'; return; }
    nav.textContent = st.loggedIn ? 'HeyGen: logged in' : r.loginRunning ? 'HeyGen: waiting for login' : 'HeyGen: not logged in';
    if (!r.ok || !Array.isArray(r.accounts)) { list.replaceChildren(el('p', 'hint', r.message || 'Could not read the HeyGen accounts.')); return; }
    list.replaceChildren();
    const btn = (label, cls, fn) => { const b = el('button', cls, label); b.type = 'button'; b.onclick = async () => { b.disabled = true; await fn(); refreshStatus(); }; return b; };
    for (const a of r.accounts) {
      const waiting = r.loginRunning && r.loginAccount === a.account;
      const row = el('div', 'line hg-row'), who = el('span');
      who.append(el('b', '', a.label), ` · ${waiting ? 'waiting for you to log in, in the Chrome window that opened' : a.loggedIn ? 'logged in' : 'not logged in'}${a.active && a.loggedIn ? ' · in use' : ''}`);
      const act = el('span', 'line__act');
      if (a.loggedIn && !a.active) act.append(btn('Use this', 'link', () => call('/api/heygen/use', post({ account: a.account }))));
      if (a.loggedIn) act.append(btn('Sign out', 'link', async () => {
        if (!confirm(`Sign out of ${a.label} on this computer?`)) return;
        const o = await call('/api/logout', post({ account: a.account }));
        if (!o.ok) alert(o.message || 'Could not sign out. Try again.');
      }));
      else if (!waiting) {
        act.append(btn('Log in', 'btn btn--ghost', () => call('/api/login', post({ account: a.account }))));
        // an extra account that is not logged in can leave the list (Account 1 is the tool's own first row)
        if (a.account !== 'default') act.append(btn('Remove', 'link', async () => {
          if (!confirm(`Remove ${a.label} from the list? What it saved on this computer is put aside, not deleted.`)) return;
          const o = await call('/api/logout', post({ account: a.account }));
          if (!o.ok) alert(o.message || 'Could not remove it. Try again.');
        }));
      }
      row.append(who, act); list.append(row);
    }
    if (r.lastLogin && !r.lastLogin.ok && !r.loginRunning) list.append(el('p', 'hint', r.lastLogin.message || ''));
    $('#hg-add').disabled = !!r.loginRunning;
    $('#hg-close').hidden = !(r.loginRunning || r.accounts.some(a => a.windowOpen));
    if (r.loginRunning || r.accounts.some(a => a.windowOpen)) pollT = setTimeout(refreshStatus, 3000);
  }
  $('#hg-add').addEventListener('click', async () => { $('#hg-add').disabled = true; await call('/api/heygen/add', { method: 'POST' }); refreshStatus(); });
  $('#hg-close').addEventListener('click', async () => { await call('/api/close', { method: 'POST' }); refreshStatus(); });

  // ---------- Google accounts for pictures (src/images) ----------
  let gT = null;
  const STATE_WORDS = { waiting: 'Waiting for login', logged_in: 'Logged in', skipped: 'Skipped', not_logged_in: 'Not logged in', not_opened: 'Not opened yet', ready: 'Ready', unknown: 'Not checked yet', logged_out: 'Logged out', limited: 'Limit reached today', busy: 'Busy' };
  const words2 = s => STATE_WORDS[s] || String(s || '').replace(/_/g, ' ');
  function quotaText(cap) {
    if (!cap || !cap.readyAccounts) return 'no Gmail account ready yet';
    const acc = `${cap.readyAccounts} account${cap.readyAccounts === 1 ? '' : 's'} ready`;
    // the same number as the Accounts page: every ready account, each within the tool's daily limit
    // shortcut: an account already past every limit seen so far counts as 0 on both pages (capacity.accountsStillGoing), say "or more" there if users ask
    return `${acc}, about ${fmt(cap.leftTodayEstimate || 0)} images left today`;
  }
  async function loadQuota() {
    const r = await call('/api/gemini/accounts'), p = $('#img-quota');
    if (!r.ok) return;
    const go = el('a', 'link', 'Accounts'); go.href = '#accounts';
    const q = quotaText(r.capacity);                       // a sentence of its own: it starts with a capital
    p.replaceChildren(`Free: images are made in Gemini with your own Gmail accounts. ${q[0].toUpperCase()}${q.slice(1)}. `, go);
    state.gmailReady = (r.capacity && r.capacity.readyAccounts) || 0; summary();   // Automatic AI: its first step needs a ready account
  }
  async function loadGoogle() {
    clearTimeout(gT);
    const r = await call('/api/gemini/accounts'), box = $('#g-list'), msg = $('#g-msg'), live = $('#g-live');
    box.replaceChildren(); live.replaceChildren();
    if (r.missing) { say(msg, NOT_YET); return; }
    if (!r.ok) { say(msg, r.message || 'Could not read the accounts.', 'err'); return; }
    if (Array.isArray(r.adding) && r.adding.length) {                    // login windows open one after another: one short line
      const all = r.adding.length, done = r.adding.filter(s => s.state === 'logged_in').length;
      const now = r.adding.findIndex(s => s.state === 'waiting' || s.state === 'opening');
      const line = now >= 0 ? `Sign in to account ${now + 1} of ${all} in the window that opened.` : 'Opening the next login window…';
      const p = el('p', 'live-line'); p.append(el('b', '', line), ` ${done} of ${all} signed in.`);
      live.append(p);
    }
    $('#g-ctl').hidden = !r.adding;
    say(msg, r.lastAdd && !r.adding ? (r.lastAdd.message || '') : '');
    if (!r.accounts || !r.accounts.length) box.append(el('p', 'hint', 'No Gmail accounts yet. Choose how many above and press Start.'));
    else {
      const t = el('table', 'tbl'), head = el('tr');
      ['#', 'Account', 'Status', 'Daily limit', 'Left', ''].forEach((h, k) => { const th = el('th', k === 0 ? 'sn' : k > 2 ? 'num' : '', h); th.scope = 'col'; if (!h) th.setAttribute('aria-label', 'Remove'); head.append(th); });
      const body = el('tbody');
      r.accounts.forEach((a, n) => {
        const tr = el('tr');
        const out = a.status === 'logged_out';                           // not signed in: no numbers to show, and its own Log in
        const limit = out ? '-' : a.limit == null ? 'learning' : a.limitSource === 'google' ? `about ${a.limit}` : a.limitSource === 'at_least' ? `${a.limit}+` : a.limit;
        [n + 1, a.email || 'Not signed in yet', words2(a.status), limit, out ? '-' : a.left ?? '?'].forEach((c, k) => {
          const td = el('td', k === 0 ? 'sn' : k > 2 ? 'num' : '', String(c));
          if (k === 3 && a.limitNote && !out) td.title = a.limitNote;    // why this limit: tool limit, learned, or Google's number
          if (k === 2 && out) {                                          // the login window for THIS account, never a new one
            const b = el('button', 'link', 'Log in'); b.type = 'button'; b.disabled = !!r.adding;
            b.onclick = async () => {
              b.disabled = true;
              const o = await call('/api/gemini/accounts/login', post({ name: a.name }));
              say(msg, o.missing ? NOT_YET : (o.message || (o.ok ? 'A login window is opening.' : 'Could not open the login window.')), o.ok ? 'ok' : 'err');
              if (o.ok) loadGoogle(); else b.disabled = false;
            };
            td.append(' · ', b);
          }
          tr.append(td);
        });
        // takes this account off the list; its saved login is put aside on this computer by src/images, never deleted
        const x = el('button', 'link', 'Remove'), last = el('td', 'num'); x.type = 'button'; x.disabled = !!r.adding;
        x.onclick = async () => {
          if (!confirm(`Remove ${a.email || `account ${n + 1}`} from the tool? Its saved login is put aside on this computer, not deleted. Your Google account itself stays.`)) return;
          x.disabled = true;
          const o = await call('/api/gemini/accounts/remove', post({ name: a.name }));
          await loadGoogle(); loadQuota();
          say($('#g-msg'), o.ok ? 'Removed.' : o.missing ? NOT_YET : (o.message || 'Could not remove this account.'), o.ok ? 'ok' : 'err');
        };
        last.append(x); tr.append(last);
        body.append(tr);
      });
      const made = r.accounts.reduce((n, a) => n + (Number(a.today) || 0), 0), left = r.capacity && r.capacity.leftTodayEstimate;
      const top = el('p', 'g-made'); top.append('Made today: ', el('b', '', fmt(made)), ' images');
      if (Number.isFinite(left)) top.append(' · ', el('b', '', fmt(left)), ' more possible today');
      const thead = el('thead'); thead.append(head); t.append(thead, body); box.append(top, t);
    }
    if (r.adding && !$('#page-accounts').hidden) gT = setTimeout(loadGoogle, 3000);
  }
  $('#g-start').addEventListener('click', async () => {
    const n = Math.max(1, Math.min(100, Math.round(Number($('#g-count').value) || 1)));
    $('#g-count').value = n;
    $('#g-start').disabled = true;
    const r = await call('/api/gemini/accounts', post({ count: n }));
    $('#g-start').disabled = false;
    if (r.missing) return say($('#g-msg'), NOT_YET);
    say($('#g-msg'), r.message || (r.ok ? 'Login windows are opening, one after another.' : 'Could not start.'), r.ok ? 'ok' : 'err');
    if (r.ok) loadGoogle();
  });
  $('#g-skip').addEventListener('click', async () => { await call('/api/gemini/accounts/skip', { method: 'POST' }); loadGoogle(); });
  $('#g-stop').addEventListener('click', async () => { await call('/api/gemini/accounts/stop', { method: 'POST' }); loadGoogle(); });

  // ---------- API keys ----------
  const KEYS = [
    ['Voice', [['AI33_API_KEY', 'ai33'], ['ELEVENLABS_API_KEY', 'ElevenLabs']]],
    ['AI for prompts', null],                            // one AI at a time: its own block below
    ['Stock', [['PEXELS_API_KEY', 'Pexels'], ['PIXABAY_API_KEY', 'Pixabay'], ['WEBSHARE_API_KEY', 'Webshare proxies'], ['APIFY_API_TOKEN', 'Apify'], ['SERPER_API_KEY', 'Serper']]],
  ];
  // AI for prompts: Automatic, or one AI with its model. Every AI key has its own row.
  // A key field holds the saved key itself, hidden as dots like any password, so it can be selected, cut and changed
  // (owner, 29 Nov 2026). The page asks the server for it when the API keys page opens (POST /api/keys/reveal, answered
  // only to the tool's own screen); the eye shows and hides what is in the field.
  const EYE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="secret__off" d="M4 4l16 16"/></svg>';
  const savedKey = {};                                   // env name → the saved key that was put in its field
  function hideKey(inp) {
    inp.type = 'password';
    const eye = inp.nextElementSibling; eye.setAttribute('aria-pressed', 'false'); eye.title = 'Show key';
  }
  function secret(inp, res) {
    const box = el('span', 'secret'), eye = el('button', 'secret__eye');
    eye.type = 'button'; eye.innerHTML = EYE; eye.setAttribute('aria-label', 'Show key');
    box.append(inp, eye); hideKey(inp);
    eye.onclick = async () => {
      if (inp.type === 'text') return hideKey(inp);
      const env = inp.dataset.env;
      if (!inp.value && keySaved(env) && !(env in savedKey)) {   // the saved key did not reach the field when the page opened: ask once more
        const r = await call('/api/keys/reveal', post({ name: env }));
        if (inp.value) return;                             // a key was typed while waiting
        if (!r.ok || !r.value) return say(res, r.missing ? 'Not connected yet' : (r.message || 'Could not show this key'), r.missing ? '' : 'err');
        inp.value = savedKey[env] = r.value;
      }
      inp.type = 'text'; eye.setAttribute('aria-pressed', 'true'); eye.title = 'Hide key';
    };
    return box;
  }
  // A Test button for one key row: the server tries the SAVED key with a call that costs nothing.
  function testButton(env, res, inp) {
    const b = el('button', 'btn btn--ghost', 'Test'); b.type = 'button';
    b.onclick = async () => {
      if (inp.value.trim() !== (savedKey[env] || '')) return say(res, 'Press Save first, then Test', 'err');   // the field was changed
      b.disabled = true; say(res, 'Testing…');
      const r = await call('/api/keys/test', post({ name: env }));
      b.disabled = false;
      say(res, r.ok ? r.message : (r.missing ? 'Not connected yet' : (r.message || 'Could not test this key')), r.ok && r.works === true ? 'ok' : r.ok && r.works === null ? '' : 'err');
    };
    return b;
  }
  function buildAiKeys() {
    const sec = el('section', 'sec');
    sec.append(el('h2', 'sec__title', 'AI for prompts'),
      el('p', 'hint', 'Writes the image prompts and the stock keywords. Automatic uses the free ones first and switches by itself when one stops: your Gmail accounts, then your Gemini key, then OpenRouter. Or choose one AI yourself; without its key, free basic prompts are used. The keys below are also used to check stock clips and to describe your own clips, free Gemini first.'));
    const two = el('div', 'row2'), lp = el('label', 'lab', 'AI'), lm = el('label', 'lab', 'Model');
    const sp = el('select', 'field'), sm = el('select', 'field');
    sp.id = 'ai-provider'; sm.id = 'ai-model';
    lp.append(sp); lm.append(sm); two.append(lp, lm);
    // every AI key has its own row, all in view: the clip check and the folder index use them too (free Gemini first)
    const rows = [['GEMINI_API_KEY', 'Google Gemini'], ['OPENLUX_API_KEY', 'OpenLux'], ['OPENROUTER_API_KEY', 'OpenRouter']].map(([env, name]) => keyRow(env, name));
    const foot = el('p', 'hint'), note = el('span'), get = el('a', 'link', 'Get a key');
    note.id = 'ai-note'; get.id = 'ai-get'; get.href = '#'; get.target = '_blank'; get.rel = 'noopener';
    foot.append(note, ' ', get);
    sp.addEventListener('change', () => choosePlan(sp.value, ''));
    sm.addEventListener('change', () => choosePlan(sp.value, sm.value));
    sec.append(two, foot, ...rows);
    return sec;
  }
  // One key row: the field with its eye, Save, Test and the status. Every key on the page is one of these.
  function keyRow(env, name) {
    const row = el('div', 'key'), inp = el('input', 'field'), save = el('button', 'btn btn--ghost', 'Save'), res = el('span', 'key__r muted', 'Not set');
    inp.type = 'password'; inp.placeholder = 'Paste key'; inp.autocomplete = 'off'; inp.spellcheck = false; inp.setAttribute('aria-label', `${name} key`); inp.dataset.env = env;
    save.type = 'button'; res.dataset.env = env;
    save.onclick = async () => {
      const value = inp.value.trim(), had = env in savedKey;      // had: the saved key was in this field
      if (!value && !had) { say(res, 'Paste a key first', 'err'); inp.focus(); return; }
      if (value === savedKey[env]) { say(res, `Saved, ends in ${value.slice(-4)}`, 'ok'); return; }   // nothing was changed
      // the field was emptied: the saved key leaves this computer only after a yes
      if (!value && !confirm(`Remove the saved ${name} key from this computer?`)) { inp.value = savedKey[env]; return; }
      save.disabled = true;
      const r = await call('/api/keys', post({ name: env, value }));
      save.disabled = false;
      if (!r.ok) return say(res, r.missing ? 'Not connected yet' : (r.message || 'Not saved'), r.missing ? '' : 'err');   // the field keeps what was typed, to correct it
      hideKey(inp);
      if (value) { savedKey[env] = value; say(res, `Saved, ends in ${r.last4}`, 'ok'); } else { delete savedKey[env]; say(res, 'Removed'); }
      state.keys[env] = { set: !!value, last4: r.last4 || '' }; paintAi();   // the AI list says "(key saved)" at once
    };
    row.append(el('span', 'key__n', name), secret(inp, res), save, testButton(env, res, inp), res);
    return row;
  }
  function buildKeys() {
    const wrap = $('#keys');
    for (const [title, list] of KEYS) {
      if (!list) { wrap.append(buildAiKeys()); continue; }
      const sec = el('section', 'sec'); sec.append(el('h2', 'sec__title', title));
      for (const [env, name] of list) sec.append(keyRow(env, name));
      wrap.append(sec);
    }
  }
  async function loadKeys() {
    document.querySelectorAll('#keys .secret .field').forEach(hideKey);   // a key shown on an earlier visit is dots again
    const r = await call('/api/keys');
    if (r.ok && r.keys) {
      state.keys = r.keys; paintAi();
      // every saved key goes into its own field (as dots); a field the user is typing in is left alone
      await Promise.all(Object.entries(r.keys).map(async ([env, k]) => {
        const res = $(`.key__r[data-env="${env}"]`), inp = $(`input[data-env="${env}"]`);
        if (!res) return;
        const untouched = () => inp.value.trim() === (savedKey[env] || '');
        say(res, k.set ? `Saved, ends in ${k.last4}` : 'Not set', k.set ? 'ok' : '');
        if (!k.set) { if (untouched()) inp.value = ''; delete savedKey[env]; return; }
        const v = await call('/api/keys/reveal', post({ name: env }));
        if (v.ok && v.value) { const put = untouched(); savedKey[env] = v.value; if (put) inp.value = v.value; }
      }));
    }
    const p = await call('/api/proxies');
    if (p.ok) say($('#proxies-msg'), p.count ? `${p.count} proxies saved` : 'No proxies saved');
  }
  $('#proxies-save').addEventListener('click', async () => {
    const r = await call('/api/proxies', post({ text: $('#proxies').value }));
    if (r.ok) { $('#proxies').value = ''; say($('#proxies-msg'), `${r.count} proxies saved`, 'ok'); }
    else say($('#proxies-msg'), r.missing ? 'Not connected yet' : (r.message || 'Not saved'), r.missing ? '' : 'err');
  });


  // ---------- start ----------
  buildKeys();
  paintMix(); paintCaption(); summary();
  show(location.hash.slice(1) || 'new');
  refreshStatus(); loadAvatars(); loadProviders(); loadQuota();
})();
