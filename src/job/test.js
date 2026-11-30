#!/usr/bin/env node
// Free tests for src/job (no paid calls, no network, no browser).
//   node src/job/test.js           runner checks with fake parts (a few seconds)
//   node src/job/test.js --real    also one real free run on a sample recording: Whisper, basic plan, test images,
//                                  stock (fails without Pexels/Pixabay keys, which is fine), the real render
//   --keep                         keep the temporary data folder to look at
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');
const { execFileSync, spawn } = require('child_process');

const KEEP = process.argv.includes('--keep');
const REAL = process.argv.includes('--real');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-job-test-'));
process.env.HG_DATA_DIR = TMP;                    // jobs and videos of this test stay out of the real data folder
process.env.HG_ENV_FILE = path.join(TMP, 'none.env');   // keys saved on this computer must not change the results
for (const k of ['APIFY_API_TOKEN', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'OPENLUX_API_KEY', 'OPENAI_API_KEY', 'AI33_API_KEY', 'AI33_KEY', 'ELEVENLABS_API_KEY']) delete process.env[k];
process.env.HG_TOGETHER = 'off';                  // images, then stock, whatever this computer is; the "together" checks switch it on
const job = require('./index.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const ENDS = ['done', 'failed', 'stopped', 'needs_ok'];
async function settle(id, states = ENDS, ms = 8000) {
  const end = Date.now() + ms;
  await sleep(5);
  for (;;) {
    const st = job.status(id, { log: false });
    if (states.includes(st.state)) return st;
    if (Date.now() > end) throw new Error(`job ${id} still "${st.state}" after ${ms} ms`);
    await sleep(15);
  }
}
// waits until the job's status matches (several steps run at once now)
async function settleWhen(id, ok, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const st = job.status(id, { log: false });
    if (ok(st)) return st;
    if (Date.now() > end) throw new Error(`job ${id}: "${st.state}", ${JSON.stringify(Object.fromEntries(Object.entries(st.steps).map(([k, v]) => [k, v.state])))}`);
    await sleep(10);
  }
}
const writeJson = (f, d) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(d)); };
const readJsonFile = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const touch = f => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'fake'); };

let renders = 0;                                  // the fake render's videos get different contents
// Fake parts that record what was called and write the files the real ones would.
// The HeyGen fake follows the main chat's planned API (14 Nov 2026): estimate, makeAvatarClips, makeHeygenVoice.
function fakeParts(calls, o = {}) {
  const busyUntil = o.accountsBusyFor ? Date.now() + o.accountsBusyFor : 0;
  const voiceEstimate = () => (o.paidVoice ? { paid: true, credits: 1234, unit: 'ai33 credits', note: 'About 1,234 ai33 credits for 950 characters (1 chunk).' } : { paid: false, note: 'Free.' });
  return {
    voice: {
      estimate: voiceEstimate,
      async makeVoice(dir, opts) {
        calls.push(['voice', opts.allowPaid]);
        if (o.paidVoice && !opts.allowPaid) throw Object.assign(new Error('paid'), { code: 'NEEDS_OK', estimate: voiceEstimate() });
        writeJson(path.join(dir, 'voice', 'meta.json'), { seconds: 12.3 });
        touch(path.join(dir, 'voice', 'voiceover.mp3'));
        return { ok: true, skipped: false, seconds: 12.3, lines: 4 };
      },
    },
    plan: {
      providers: () => (o.planKey ? [{ id: 'openrouter', name: 'OpenRouter', keyName: o.planKey, defaultModel: 'm',
        models: [{ id: 'm', label: 'Model M', usdPer10Min: 0.003 }, { id: 'ds-pro', label: 'DeepSeek V4 Pro', usdPer10Min: 0.0178 }] }] : []),
      // o.auto: the real part's free-first order for 'auto'; o.auto.free = the free steps that are ready ('' = none)
      ...(o.auto ? {
        CHAIN: [{ provider: 'gemini-web' }, { provider: 'gemini' }, { provider: 'openrouter', model: 'ds-pro', paid: true }],
        createClient: () => (o.auto.free ? { name: 'auto', label: `free first: ${o.auto.free}` } : null),
      } : {}),
      async plan(dir, opts) {
        calls.push(['plan', opts.provider, opts.allowPaid]);
        if (o.planFails && o.planFails-- > 0) throw new Error('the plan broke on purpose');
        // like the real plan: no avatar slot when the mix has no avatar; o.avatarSlots avatar slots otherwise
        const input = JSON.parse(fs.readFileSync(path.join(dir, 'input.json'), 'utf8'));
        const slots = [];
        let t = 0;
        const add = (kind, dur) => { slots.push({ i: slots.length, kind, start: t, end: t + dur, dur, text: kind }); t += dur; };
        for (let k = Number((input.ratio || {}).avatar ?? 30) > 0 ? (o.avatarSlots || 1) : 0; k > 0; k--) add('avatar', 4);
        add('image', 4); const img = slots.length - 1;
        add('stock', 4.3);
        writeJson(path.join(dir, 'plan', 'timeline.json'), slots);
        if (opts.onTimeline) opts.onTimeline(slots);          // like the real part: once the timeline is on disk, before the AI
        writeJson(path.join(dir, 'plan', 'prompts.json'), [{ i: img, prompt: 'a barn at dawn' }]);
        return o.planSummary || {};
      },
      // o.holes: the plan chat's fillHoles (29 Nov 2026): a stock slot without a clip becomes 3 picture parts
      ...(o.holes ? {
        async fillHoles(dir, opts) {
          calls.push(['holes', opts.slots, opts.allowPaid]);
          if (o.holesThrow) throw new Error(o.holesThrow);
          const tl = readJsonFile(path.join(dir, 'plan', 'timeline.json')), prompts = readJsonFile(path.join(dir, 'plan', 'prompts.json'));
          const added = [];
          for (const s of tl.filter(x => x.kind === 'stock' && opts.slots.includes(x.i))) {
            Object.assign(s, { kind: 'image', wasStock: true });
            const mine = prompts.filter(p => p.i === s.i && p.backup);
            if (mine.length) { mine.forEach(p => { delete p.backup; }); continue; }   // its backup pictures, no AI
            for (let sub = 0; sub < 3; sub++) {
              prompts.push({ i: s.i, sub, start: s.start + (sub * s.dur) / 3, end: s.start + ((sub + 1) * s.dur) / 3, dur: s.dur / 3, prompt: `new picture ${s.i}_${sub}` });
              added.push({ id: `${s.i}_${sub}`, slot: s.i, text: s.text, prompt: `new picture ${s.i}_${sub}` });
            }
          }
          writeJson(path.join(dir, 'plan', 'timeline.json'), tl);
          // backups of stock slots that got a clip are dropped
          writeJson(path.join(dir, 'plan', 'prompts.json'), prompts.filter(p => !(p.backup && tl.some(s => s.i === p.i && s.kind === 'stock'))));
          return { added };
        },
      } : {}),
      // o.backups: the plan chat's backupPrompts (speed round 2): 3 backup rows for every stock slot, timeline unchanged
      ...(o.backups ? {
        async backupPrompts(dir, opts) {
          calls.push(['backups', opts.allowPaid]);
          const tl = readJsonFile(path.join(dir, 'plan', 'timeline.json')), prompts = readJsonFile(path.join(dir, 'plan', 'prompts.json'));
          for (const s of tl.filter(x => x.kind === 'stock' && !prompts.some(p => p.i === x.i))) {
            for (let sub = 0; sub < 3; sub++) prompts.push({ i: s.i, sub, dur: s.dur / 3, prompt: `backup picture ${s.i}_${sub}`, backup: true });
          }
          writeJson(path.join(dir, 'plan', 'prompts.json'), prompts);
          return { added: prompts.filter(p => p.backup) };
        },
      } : {}),
    },
    images: {
      ...(o.accountsBusyFor ? {
        listAccounts: async () => [{ name: 'acc1', status: 'ready' }, { name: 'acc2', status: Date.now() < busyUntil ? 'busy' : 'ready' }],
        capacity: list => ({ readyAccounts: list.filter(a => a.status === 'ready').length }),
      } : {}),
      async generateImages(dir, opts) {
        calls.push(['images', opts.engine || 'gemini']);
        if (o.imagesGate) await o.imagesGate;                 // o.imagesGate: a promise the test opens
        if (o.imagesWait) {
          await new Promise(resolve => { if (opts.signal.aborted) resolve(); else opts.signal.addEventListener('abort', resolve); });
          return { ok: false, reason: 'stopped', done: 0, total: 1 };
        }
        if (o.imagesShort) return { ok: false, reason: 'all_accounts_limited', message: 'Every account reached its limit for today.', done: o.imagesDone || 0, total: o.imagesTotal || 1 };
        if (o.imagesThrow) throw new Error(o.imagesThrow);
        // like the real part: a file for every prompt (img_<i>.png or img_<i>_<sub>.png); o.newPicturesFail: the new
        // pictures for stock holes fail that many times
        const prompts = readJsonFile(path.join(dir, 'plan', 'prompts.json')) || [];
        // o.accountsBusyFor: another part holds a Gmail account; a run started meanwhile makes nothing (the 30 Nov live bug)
        // o.imagesZeroOnce: the first run(s) make nothing at all
        if ((busyUntil && Date.now() < busyUntil) || (o.imagesZeroOnce && o.imagesZeroOnce-- > 0)) {
          return { ok: false, reason: 'incomplete', message: 'Some images are still missing.', done: 0, total: prompts.length };
        }
        if (o.backupImagesWait && prompts.some(p => p.backup)) {   // slow backup pictures: they end only when stopped
          await new Promise(resolve => { if (opts.signal.aborted) resolve(); else opts.signal.addEventListener('abort', resolve); });
          return { ok: false, reason: 'stopped', done: 0, total: prompts.length };
        }
        const fresh = prompts.filter(p => /^new picture/.test(p.prompt));
        if (fresh.length && o.newPicturesFail && o.newPicturesFail-- > 0) {
          return { ok: false, reason: 'all_accounts_limited', message: 'Every account reached its limit for today.', done: prompts.length - fresh.length, total: prompts.length };
        }
        for (const p of prompts) touch(path.join(dir, 'images', p.sub == null ? `img_${p.i}.png` : `img_${p.i}_${p.sub}.png`));
        opts.onProgress({ done: prompts.length, total: prompts.length });
        return { ok: true, reason: 'complete', done: prompts.length, total: prompts.length };
      },
    },
    stock: {
      async fillStock(dir, opts) {
        calls.push(['stock', opts.verify]);
        // o.stockGate: the clip search runs until the test opens it, or the step is stopped
        if (o.stockGate) await Promise.race([o.stockGate, new Promise(r => opts.signal && opts.signal.addEventListener('abort', r))]);
        if (o.stockThrow) throw new Error(o.stockThrow);
        // like the real part: stock/stk_<i>.mp4 for every stock slot that got a clip; o.noClips: none passed the check
        const slots = readJsonFile(path.join(dir, 'plan', 'timeline.json')).filter(s => s.kind === 'stock');
        const r = o.noClips ? { total: slots.length, made: 0, skipped: 0, failed: slots.map(s => ({ i: s.i, reason: 'no clip passed the check' })) }
          : o.stockResult || { total: 1, made: 1, skipped: 0, failed: [] };
        const failed = new Set((r.failed || []).map(f => f.i));
        for (const s of slots) if (!failed.has(s.i)) touch(path.join(dir, 'stock', `stk_${s.i}.mp4`));
        return r;
      },
      ...(o.stockResolve ? { resolveOptions: o.stockResolve } : {}),
    },
    heygen: o.heygen ? {
      estimate: () => ({ ok: true, seconds: 4, renders: 1, credits: 1, note: 'About 1 HeyGen credit for 4 s of avatar.' }),
      async makeAvatarClips(dir, opts) {
        calls.push(['avatar', opts.allowPaid]);
        if (!opts.allowPaid) return { ok: false, reason: 'needs_ok', estimate: { credits: 1, note: 'About 1 HeyGen credit for 4 s of avatar.' } };
        // o.avatarNotes: HeyGen's live notes while it makes the video (about one a minute for real; 600 ms apart here)
        for (const message of o.avatarNotes || []) { opts.onProgress({ done: 0, total: 1, message }); await sleep(600); }
        if (o.avatarGate) {                                   // o.avatarGate: HeyGen "generating" until the test opens it, or Stop
          const stopped = await Promise.race([o.avatarGate.then(() => false),
            new Promise(resolve => opts.signal.addEventListener('abort', () => resolve(true)))]);
          if (stopped) return { ok: false, reason: 'stopped' };
        }
        if (o.heygenLogin && o.heygenLogin-- > 0) return { ok: false, reason: 'needs_login', message: 'not logged in' };
        const avatarSlots = JSON.parse(fs.readFileSync(path.join(dir, 'plan', 'timeline.json'), 'utf8')).filter(s => s.kind === 'avatar');
        for (const s of avatarSlots) {
          const f = path.join(dir, 'avatar', `avatar_${s.i}.mp4`);
          fs.mkdirSync(path.dirname(f), { recursive: true });
          fs.writeFileSync(f, o.emptyClip ? '' : 'fake');
        }
        return { ok: true, made: avatarSlots.length, skipped: 0, credits: 1 };
      },
      async makeHeygenVoice(dir, opts) {
        calls.push(['heygenVoice', opts.allowPaid]);
        if (!opts.allowPaid) return { ok: false, reason: 'needs_ok', estimate: { credits: 2, note: 'About 2 HeyGen credits for the whole script.' } };
        touch(path.join(dir, 'voice', 'voiceover.mp3'));
        return { ok: true, credits: 2 };
      },
    } : null,
    render: async (dir, opts) => {
      calls.push(['render']);
      if (opts.signal.aborted) throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
      // like the real render: the new video is renamed into place and an earlier one moves to final/old (never written in place)
      const file = path.join(dir, 'final', 'final.mp4');
      fs.mkdirSync(path.join(dir, 'final', 'old'), { recursive: true });
      if (fs.existsSync(file)) fs.renameSync(file, path.join(dir, 'final', 'old', `final-${renders}.mp4`));
      fs.writeFileSync(`${file}.part`, `fake video ${++renders}`);
      fs.renameSync(`${file}.part`, file);
      opts.onProgress({ step: 'final', pct: 100 });
      return { ok: true, file, seconds: 12.3, width: 1920, height: 1080, warnings: o.renderWarnings || [] };
    },
  };
}

// Most checks use a mix without avatar; the HeyGen checks pass AV (avatar 30%).
const AV = { ratio: { avatar: 30, images: 40, stock: 30 } };
const scriptJob = (extra = {}) => ({ mode: 'script', script: 'A quiet farmer found something under his barn. It changed his life.', voice: { provider: 'ai33', voiceId: 'v1' }, avatar: { name: 'Test Avatar' }, ratio: { avatar: 0, images: 50, stock: 50 }, ...extra });
const names = calls => calls.map(c => c[0]);
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ---------------------------------------------------------------- the checks
test('create: folder, input.json without keys, status new', () => {
  const { id, dir } = job.create({ ...scriptJob(), allowPaid: true, plan: { provider: 'openrouter', apiKey: 'sk-secret' }, keys: { A: 'b' } }, { parts: fakeParts([]) });
  assert.match(id, /^\d{8}-\d{6}-a-quiet-farmer-found-something-under-his-[0-9a-f]{4}$/);
  const input = JSON.parse(fs.readFileSync(path.join(dir, 'input.json'), 'utf8'));
  assert.equal(input.allowPaid, undefined);
  assert.equal(input.keys, undefined);
  assert.deepEqual(input.plan, { provider: 'openrouter' });
  assert.equal(job.status(id).state, 'new');
  assert.ok(!JSON.stringify(input).includes('sk-secret'));
});

test('create: plain messages for what is missing', () => {
  const parts = fakeParts([]);
  assert.throws(() => job.create({ mode: 'script', script: '  ' }, { parts }), e => e.code === 'NO_SCRIPT' && e.message === 'Write the script first.');
  assert.throws(() => job.create({ mode: 'recording' }, { parts }), e => e.code === 'NO_RECORDING');
  assert.throws(() => job.create({ mode: 'recording', recording: path.join(TMP, 'nope.mp3') }, { parts }), e => e.code === 'NO_RECORDING');
  assert.throws(() => job.create(scriptJob({ voice: { provider: 'heygen' } }), { parts }), e => e.code === 'NEEDS_HEYGEN' && e.status === 409);
  assert.throws(() => job.create([1, 2], { parts }), e => e.code === 'BAD_INPUT');
  // HeyGen connected + avatar parts in the mix + no avatar chosen: stopped before the voice is paid for
  const hg = fakeParts([], { heygen: true });
  assert.throws(() => job.create(scriptJob({ ...AV, avatar: { name: '' } }), { parts: hg }), e => e.code === 'NO_AVATAR' && e.status === 400);
  assert.throws(() => job.create(scriptJob({ avatar: undefined, ratio: undefined }), { parts: hg }), e => e.code === 'NO_AVATAR');
  assert.ok(job.create(scriptJob({ avatar: { name: '' } }), { parts: hg }).id, 'no avatar in the mix: no name needed');
  // no avatar-clips part + avatar in the mix: refused (27 Nov: two paid videos came out with 0 s of avatar and said "ready")
  assert.throws(() => job.create(scriptJob(AV), { parts }), e => e.code === 'NO_AVATAR_PART' && e.status === 409
    && e.message === "This copy of the tool cannot make avatar clips. Choose the 'No avatar' mix, or update the tool.");
  assert.throws(() => job.create(scriptJob({ ratio: undefined }), { parts }), e => e.code === 'NO_AVATAR_PART', 'a missing mix means 30% avatar');
  assert.ok(job.create(scriptJob(), { parts }).id, 'no avatar in the mix: fine without the HeyGen part');
});

test('a job made before the avatar check cannot pay and then skip the avatar on Continue', async () => {
  const calls = [];
  const hg = fakeParts(calls, { heygen: true });
  const { id } = job.create(scriptJob(AV), { parts: hg });          // made while the part was there
  const st = await job.run(id, { parts: fakeParts(calls) });        // continued in a copy without it
  assert.equal(st.state, 'failed');
  assert.equal(st.message, "This copy of the tool cannot make avatar clips. Choose the 'No avatar' mix, or update the tool.");
  assert.equal(calls.length, 0, 'nothing ran, nothing was paid');
});

test('run: every step in order, video copied to data/videos', async () => {
  const calls = [];
  const parts = fakeParts(calls);
  const { id, dir } = job.create(scriptJob(), { parts });
  const st = await job.run(id, { parts });
  assert.equal(st.state, 'done', st.message);
  assert.deepEqual(names(calls), ['voice', 'plan', 'images', 'stock', 'render']);
  assert.equal(calls[1][1], 'none', 'no AI key: the free basic writer');
  assert.equal(st.steps.avatar.state, 'skipped');
  assert.equal(st.needsOk, null);
  assert.equal(st.message, 'Your video is ready.');
  assert.equal(st.video.url, `/videos/${encodeURIComponent(`${id}.mp4`)}`);
  assert.ok(fs.existsSync(path.join(TMP, 'videos', `${id}.mp4`)));
  assert.match(fs.readFileSync(path.join(dir, 'log.txt'), 'utf8'), /\[job\] done: Your video is ready/);
});

test('cost: each paid step waits for its own yes (needsOk), nothing paid before it', async () => {
  const calls = [];
  const parts = fakeParts(calls, { paidVoice: true, planKey: 'JOB_TEST_FAKE_KEY' });
  process.env.JOB_TEST_FAKE_KEY = 'x';
  try {
    const r = job.make(scriptJob(), { parts });
    let st = await settle(r.id);
    assert.equal(st.state, 'needs_ok');
    assert.deepEqual(Object.keys(st.needsOk), ['step', 'note', 'estimate']);
    assert.equal(st.needsOk.step, 'voice');
    assert.equal(st.needsOk.note, 'About 1,234 ai33 credits for 950 characters (1 chunk).');
    assert.equal(st.needsOk.estimate.credits, 1234);
    assert.match(st.message, /Press Go ahead to continue\.$/);
    assert.match(st.cost.note, /voice and timing about 1,234 ai33 credits; plan, prompts and keywords under 1 US cent/);
    assert.ok(!calls.some(c => c[0] === 'voice' && c[1] === true) && !names(calls).includes('plan'), 'nothing paid before the yes');

    job.approve(r.id, { parts });                       // yes to the waiting step: voice
    st = await settle(r.id);
    assert.equal(st.state, 'needs_ok');
    assert.equal(st.needsOk.step, 'plan');
    assert.match(st.needsOk.note, /\(OpenRouter, Model M\) costs under 1 US cent for this video, with your own key\.$/);
    assert.deepEqual(calls.filter(c => c[0] === 'voice').pop(), ['voice', true]);
    assert.ok(!names(calls).includes('plan'));

    job.approve(r.id, { parts, step: 'plan' });
    st = await settle(r.id);
    assert.equal(st.state, 'done', st.message);
    assert.equal(calls.filter(c => c[0] === 'voice').length, 2, 'the voice was not made again');
    assert.equal(calls.find(c => c[0] === 'plan')[1], undefined, 'after the yes the plan uses the chosen AI');
    assert.deepEqual(st.approved, { voice: true, plan: true });
    assert.equal(st.needsOk, null);
  } finally { delete process.env.JOB_TEST_FAKE_KEY; }
});

test('cost: allowPaid at Make, or approve { all }, means no more stops', async () => {
  let calls = [];
  let parts = fakeParts(calls, { paidVoice: true });
  const a = job.make(scriptJob(), { parts, allowPaid: true });
  assert.equal((await settle(a.id)).state, 'done');
  assert.deepEqual(calls[0], ['voice', true]);

  calls = []; parts = fakeParts(calls, { paidVoice: true, planKey: 'JOB_TEST_FAKE_KEY' });
  process.env.JOB_TEST_FAKE_KEY = 'x';
  try {
    const b = job.make(scriptJob(), { parts });
    assert.equal((await settle(b.id)).needsOk.step, 'voice');
    job.approve(b.id, { parts, all: true });
    assert.equal((await settle(b.id)).state, 'done');
  } finally { delete process.env.JOB_TEST_FAKE_KEY; }
});

test('plan cost: auto is free first; the paid AI shows only as "at most" and runs only with the yes', async () => {
  const planCall = calls => calls.find(c => c[0] === 'plan');
  process.env.JOB_TEST_FAKE_KEY = 'x';                        // the OpenRouter key is saved
  try {
    // a free AI is ready: no stop, the price only as "at most", and the paid step stays off without the yes
    let calls = [];
    const a = job.make(scriptJob(), { parts: fakeParts(calls, { planKey: 'JOB_TEST_FAKE_KEY', auto: { free: 'Gmail accounts, then Gemini key' } }) });
    let st = await settle(a.id);
    assert.equal(st.state, 'done', st.message);
    assert.deepEqual(st.cost.items.find(i => i.step === 'plan'), { step: 'plan', paid: false, amount: 'free',
      note: 'free first: Gmail accounts, then Gemini key', atMost: 'DeepSeek V4 Pro with your own OpenRouter key, at most 1 US cent' });
    assert.equal(st.cost.paid, false);
    assert.equal(st.cost.note, 'Plan, prompts and keywords: free first; only if the free ones stop, DeepSeek V4 Pro with your own OpenRouter key, at most 1 US cent. Everything else is free.');
    assert.deepEqual(planCall(calls), ['plan', undefined, false], 'free steps only, and never switched to the basic plan');
    // Make video's yes (the screen sends allowPaid): the paid step may take over, and what it cost shows
    calls = [];
    const b = job.make(scriptJob(), { allowPaid: true, parts: fakeParts(calls, { planKey: 'JOB_TEST_FAKE_KEY', auto: { free: 'Gmail accounts' },
      planSummary: { ai: { provider: 'auto', costUsd: 0.004 } } }) });
    st = await settle(b.id);
    assert.equal(st.state, 'done', st.message);
    assert.deepEqual(planCall(calls), ['plan', undefined, true]);
    assert.equal(st.steps.plan.note, '2 parts: 0 avatar, 1 images, 1 stock, the paid AI cost under 1 US cent');
    // no free AI ready: the paid one would write the plan, so it asks first
    calls = [];
    const parts = fakeParts(calls, { planKey: 'JOB_TEST_FAKE_KEY', auto: { free: '' } });
    const c = job.make(scriptJob(), { parts });
    st = await settle(c.id);
    assert.equal(st.needsOk.step, 'plan');
    assert.equal(st.needsOk.note, 'The AI that writes the image prompts and stock keywords (OpenRouter, DeepSeek V4 Pro) costs under 1 US cent for this video, with your own key. No free AI is ready: no Gmail account on the Accounts page is ready and no Gemini key is saved.');
    assert.equal(planCall(calls), undefined, 'nothing paid before the yes');
    job.approve(c.id, { parts, step: 'plan' });
    assert.equal((await settle(c.id)).state, 'done');
    assert.deepEqual(planCall(calls), ['plan', undefined, true]);
  } finally { delete process.env.JOB_TEST_FAKE_KEY; }
  // a free AI ready and no OpenRouter key: plainly free
  let calls = [];
  let st = await settle(job.make(scriptJob(), { parts: fakeParts(calls, { auto: { free: 'Gmail accounts' } }) }).id);
  assert.equal(st.cost.note, 'Free: nothing in this video is paid for.');
  assert.deepEqual(planCall(calls), ['plan', undefined, false]);
  // nothing set up: the basic plan
  calls = [];
  st = await settle(job.make(scriptJob(), { parts: fakeParts(calls, { auto: { free: '' } }) }).id);
  assert.equal(st.cost.items.find(i => i.step === 'plan').note, 'basic prompts and keywords (no AI set up)');
  assert.equal(planCall(calls)[1], 'none');
});

test('cost: run() without a yes stops at the first paid step', async () => {
  const calls = [];
  const parts = fakeParts(calls, { paidVoice: true });
  const { id } = job.create(scriptJob(), { parts });
  const st = await job.run(id, { parts });
  assert.equal(st.state, 'needs_ok');
  assert.equal(st.needsOk.step, 'voice');
  assert.throws(() => job.approve(id, { parts, step: 'nonsense' }), e => e.code === 'NOTHING_TO_APPROVE');
});

test('some images short (half or more made): a note, and the video is still made', async () => {
  const calls = [];
  const parts = fakeParts(calls, { imagesShort: true, imagesDone: 6, imagesTotal: 8 });
  const { id } = job.create(scriptJob(), { parts });
  const st = await job.run(id, { parts });
  assert.equal(st.state, 'done');
  assert.equal(st.steps.images.state, 'warning');
  assert.match(st.message, /6 of 8 images\. Every account reached its limit for today\. The missing ones borrow a nearby image\./);
  assert.ok(names(calls).includes('render'));
});

test('under half the images made: the job stops before the render; Continue starts at Images', async () => {
  const calls = [];
  const parts = fakeParts(calls, { imagesShort: true, imagesDone: 3, imagesTotal: 8 });
  const { id } = job.create(scriptJob(), { parts });
  let st = await job.run(id, { parts });
  assert.equal(st.state, 'failed');
  assert.equal(st.message, 'Images did not work: 3 of 8 images. Every account reached its limit for today. Press Continue to try again later; the images already made are kept.');
  assert.ok(!names(calls).includes('stock') && !names(calls).includes('render'), 'nothing after Images');
  calls.length = 0;
  st = await job.run(id, { parts: fakeParts(calls) });
  assert.equal(st.state, 'done', st.message);
  assert.deepEqual(names(calls), ['images', 'stock', 'render'], 'Continue starts at Images');
  // a crash in the images part counts the images on disk (none here) and stops too
  const p3 = fakeParts([], { imagesThrow: 'Chrome is not installed' });
  const j3 = job.create(scriptJob(), { parts: p3 });
  assert.match((await job.run(j3.id, { parts: p3 })).message, /^Images did not work: 0 of 1 images\. Chrome is not installed\./);
});

test('a broken plan fails the job; Continue picks up at the plan, not the voice', async () => {
  const calls = [];
  const parts = fakeParts(calls, { planFails: 1 });
  const { id } = job.create(scriptJob(), { parts });
  let st = await job.run(id, { parts });
  assert.equal(st.state, 'failed');
  assert.match(st.message, /Plan, prompts and keywords did not work: the plan broke on purpose/);
  assert.deepEqual(names(calls), ['voice', 'plan']);
  calls.length = 0;
  st = await job.run(id, { parts });
  assert.equal(st.state, 'done', st.message);
  assert.deepEqual(names(calls), ['plan', 'images', 'stock', 'render']);
});

test('stop: finishes the step in progress, then stops; Continue finishes it', async () => {
  const calls = [];
  const parts = fakeParts(calls, { imagesWait: true });
  const { id } = job.create(scriptJob(), { parts });
  job.start(id, { parts });
  const end = Date.now() + 5000;
  while (!names(calls).includes('images')) { if (Date.now() > end) throw new Error('images never started'); await sleep(10); }
  assert.equal(job.status(id).state, 'running');
  job.stop(id, { parts });
  const st = await settle(id, ['stopped', 'done', 'failed']);
  assert.equal(st.state, 'stopped');
  assert.ok(!names(calls).includes('render'), 'nothing after the stop');
  job.resume(id, { parts: fakeParts(calls) });
  assert.equal((await settle(id, ['done', 'failed'])).state, 'done');
});

test('queue: a second job waits for the first; stop while waiting', async () => {
  const calls = [];
  const slow = fakeParts(calls, { imagesWait: true });
  const a = job.create(scriptJob(), { parts: slow });
  const b = job.create(scriptJob(), { parts: fakeParts(calls) });
  const c = job.create(scriptJob(), { parts: fakeParts(calls) });
  job.start(a.id, { parts: slow });
  assert.equal(job.start(b.id, { parts: fakeParts(calls) }).state, 'waiting');
  job.start(c.id, { parts: fakeParts(calls) });
  assert.equal(job.stop(c.id).state, 'stopped');
  const end = Date.now() + 5000;
  while (!names(calls).includes('images')) { if (Date.now() > end) throw new Error('first job never reached images'); await sleep(10); }
  assert.equal(job.status(b.id).state, 'waiting');
  job.stop(a.id);
  await settle(a.id, ['stopped']);
  assert.equal((await settle(b.id, ['done', 'failed'])).state, 'done');
  assert.equal(job.status(c.id).state, 'stopped');
});

test('HeyGen part connected: its own cost gate, then the avatar clips', async () => {
  const calls = [];
  const parts = fakeParts(calls, { heygen: true });
  const r = job.make(scriptJob(AV), { parts });
  let st = await settle(r.id);
  assert.equal(st.state, 'needs_ok');
  assert.deepEqual(st.needsOk, { step: 'avatar', note: 'About 1 HeyGen credit for 4 s of avatar.', estimate: { credits: 1, note: 'About 1 HeyGen credit for 4 s of avatar.' } });
  assert.match(st.cost.note, /avatar \(heygen\) about 1 HeyGen credit(?!s)/);
  assert.ok(!names(calls).includes('render'), 'no render before the avatar');
  job.approve(r.id, { parts, step: 'avatar' });
  st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
  assert.equal(st.steps.avatar.state, 'done');
  assert.match(st.steps.avatar.note, /1 of 1 avatar clips, 1 HeyGen credit$/);
  assert.deepEqual(calls.filter(c => c[0] === 'avatar'), [['avatar', false], ['avatar', true]]);
});

test('cost note never says Free while the avatar is counted after the plan', async () => {
  const parts = fakeParts([], { heygen: true });
  parts.heygen.estimate = () => ({ ok: false, note: 'no timeline yet' });
  const { id } = job.create(scriptJob(AV), { parts });
  const e = await job.estimate(id, { parts });
  assert.equal(e.paid, false);
  assert.equal(e.note, "The avatar's HeyGen credits are counted after the plan. Everything else is free.");
  process.env.JOB_TEST_FAKE_KEY = 'x';
  try {
    const p2 = fakeParts([], { heygen: true, planKey: 'JOB_TEST_FAKE_KEY' });
    p2.heygen.estimate = () => ({ ok: false });
    const j2 = job.create(scriptJob(AV), { parts: p2 });
    assert.equal((await job.estimate(j2.id, { parts: p2 })).note,
      "This video uses paid credits: plan, prompts and keywords under 1 US cent. The avatar's HeyGen credits are counted after the plan.");
  } finally { delete process.env.JOB_TEST_FAKE_KEY; }
});

test('HeyGen not logged in: the job fails with a plain message; Continue finishes it', async () => {
  const calls = [];
  const parts = fakeParts(calls, { heygen: true, heygenLogin: 1 });
  const r = job.make(scriptJob(AV), { parts, allowPaid: true });
  let st = await settle(r.id);
  assert.equal(st.state, 'failed');
  assert.equal(st.message, 'Avatar (HeyGen) did not work: HeyGen is not logged in. Log in on the Accounts page, then press Continue.');
  assert.ok(!names(calls).includes('render'), 'no video without its avatar');
  job.resume(r.id, { parts });
  st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
});

test('HeyGen voice: HeyGen speaks the script first (with its own yes), then Whisper times it', async () => {
  const calls = [];
  const parts = fakeParts(calls, { heygen: true });
  const r = job.make(scriptJob({ ...AV, voice: { provider: 'heygen', voiceId: '' } }), { parts });
  let st = await settle(r.id);
  assert.equal(st.state, 'needs_ok');
  assert.equal(st.needsOk.step, 'voice');
  assert.equal(st.needsOk.note, 'About 2 HeyGen credits for the whole script.');
  assert.deepEqual(names(calls), ['heygenVoice'], 'nothing else before the yes');
  job.approve(r.id, { parts, all: true });
  st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
  assert.deepEqual(names(calls), ['heygenVoice', 'heygenVoice', 'voice', 'plan', 'avatar', 'images', 'stock', 'render'], 'the avatar starts right after the timeline');
});

test('HeyGen part with the other agreed names: makeVoice + estimate { paid, amount, note }', async () => {
  const calls = [];
  const parts = fakeParts(calls, { heygen: true });
  const h = parts.heygen;
  parts.heygen = {
    estimate: () => ({ paid: true, amount: 'about 3 HeyGen credits', note: 'fake' }),
    makeVoice: h.makeHeygenVoice,
    makeAvatarClips: h.makeAvatarClips,
  };
  const r = job.make(scriptJob({ ...AV, voice: { provider: 'heygen' } }), { parts, allowPaid: true });
  const st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
  assert.match(st.cost.note, /avatar \(heygen\) about 3 HeyGen credits/);
  assert.deepEqual(names(calls), ['heygenVoice', 'voice', 'plan', 'avatar', 'images', 'stock', 'render']);
});

test('HeyGen part throws: the job fails instead of making a video without the avatar', async () => {
  const calls = [];
  const parts = fakeParts(calls, { heygen: true });
  parts.heygen.makeAvatarClips = async () => { throw new Error('the Render Scene button was not found'); };
  const r = job.make(scriptJob(AV), { parts, allowPaid: true });
  const st = await settle(r.id);
  assert.equal(st.state, 'failed');
  assert.equal(st.message, 'Avatar (HeyGen) did not work: HeyGen: the Render Scene button was not found');
  assert.ok(!names(calls).includes('render'));
});

test('an empty (0-byte) avatar clip does not count as made', async () => {
  const calls = [];
  const parts = fakeParts(calls, { heygen: true, emptyClip: true });
  const r = job.make(scriptJob(AV), { parts, allowPaid: true });
  const st = await settle(r.id);
  assert.equal(st.state, 'failed');
  assert.match(st.message, /^Avatar \(HeyGen\) did not work: 0 of 1 avatar clips were made\./);
  assert.ok(!names(calls).includes('render'));
});

test('avatar parts the render could not show reach the job message', async () => {
  const parts = fakeParts([], { heygen: true, avatarSlots: 3, renderWarnings: [
    'avatar slot 1: no avatar/avatar_1.mp4, showing a picture instead', 'stock slot 4: no stock/stk_4.mp4, borrowing a nearby picture'] });
  const r = job.make(scriptJob(AV), { parts, allowPaid: true });
  const st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
  assert.equal(st.steps.render.state, 'warning');
  assert.match(st.steps.render.note, /1 small note in log\.txt\. 1 of 3 avatar parts shows an image instead of the avatar\.$/);
  assert.match(st.message, /Final video: 1 of 3 avatar parts shows an image instead of the avatar\./);
  assert.ok(fs.existsSync(path.join(TMP, 'videos', `${r.id}.mp4`)));
});

test('when no avatar part could be shown, the video is not called ready', async () => {
  const calls = [];
  const parts = fakeParts(calls, { heygen: true, avatarSlots: 2, renderWarnings: [
    'clip 1 (slot 0, avatar) failed, a still picture is used instead: bad data', 'clip 2 (slot 1, avatar) failed, a still picture is used instead: bad data'] });
  const r = job.make(scriptJob(AV), { parts, allowPaid: true });
  const st = await settle(r.id);
  assert.equal(st.state, 'failed');
  assert.equal(st.message, 'Final video did not work: none of the 2 avatar parts could be shown, so the video was not finished. Press Continue to make the avatar clips again (it asks before it uses HeyGen credits).');
  assert.ok(!fs.existsSync(path.join(TMP, 'videos', `${r.id}.mp4`)), 'not published');
  assert.equal(st.steps.avatar.state, 'waiting');
  assert.equal(st.approved.avatar, undefined, 'the avatar step asks again before spending');
  assert.equal(fs.readdirSync(path.join(r.dir, 'avatar', '_unusable')).length, 2, 'unusable clips moved aside, not deleted');
  job.resume(r.id, { parts: fakeParts(calls, { heygen: true, avatarSlots: 2 }) });
  assert.equal((await settle(r.id)).needsOk.step, 'avatar');
});

test('the plan says so when the mix came out far from the one asked for', async () => {
  const parts = fakeParts([], { planSummary: { timeline: { maxDiff: 5.2, asked: { avatar: 0, images: 50, stock: 50 }, got: { avatar: 0, images: 44.8, stock: 55.2 } } } });
  const { id } = job.create(scriptJob(), { parts });
  const st = await job.run(id, { parts });
  assert.equal(st.state, 'done');
  assert.equal(st.steps.plan.state, 'warning');
  assert.match(st.message, /The mix came out as avatar 0% \/ images 44\.8% \/ stock 55\.2% \(asked avatar 0% \/ images 50% \/ stock 50%\)\./);
  const p2 = fakeParts([], { planSummary: { timeline: { maxDiff: 1.5, asked: {}, got: {} } } });
  const j2 = job.create(scriptJob(), { parts: p2 });
  assert.equal((await job.run(j2.id, { parts: p2 })).steps.plan.state, 'done');
});

test('stock extras (Apify): wait for a yes with the budget; the spend shows in the note', async () => {
  process.env.APIFY_API_TOKEN = 'test-not-a-real-token';
  try {
    const calls = [];
    const parts = fakeParts(calls, { stockResult: { total: 1, made: 1, skipped: 0, failed: [], apifyUsd: 0.08 } });
    const r = job.make(scriptJob({ stock: { apify: true, apifyDownload: true, apifyBudgetUsd: 0.5 } }), { parts });
    let st = await settle(r.id);
    assert.equal(st.state, 'needs_ok');
    assert.equal(st.needsOk.step, 'stock');
    assert.equal(st.needsOk.note, 'Extra search and download for stock clips can cost up to $0.50 from your own Apify credit (used only when the free sources fail).');
    assert.equal(st.needsOk.estimate.usd, 0.5);
    assert.equal(st.needsOk.estimate.amount, 'up to $0.50');
    assert.match(st.cost.note, /stock data up to \$0\.50/);
    assert.ok(!names(calls).includes('stock'), 'no stock search before the yes');
    job.approve(r.id, { parts, step: 'stock' });
    st = await settle(r.id);
    assert.equal(st.state, 'done', st.message);
    assert.equal(st.steps.stock.note, '1 of 1 clips, extras cost $0.08');
    // only the download switch, with its own budget
    const b = job.make(scriptJob({ stock: { apifyDownload: true, apifyBudgetUsd: 1.25 } }), { parts: fakeParts([]) });
    assert.equal((await settle(b.id)).needsOk.note, 'Extra download for stock clips can cost up to $1.25 from your own Apify credit (used only when the free sources fail).');
  } finally { delete process.env.APIFY_API_TOKEN; }
});

test('clip check: free by default (no stop); only its paid part asks, and the real spend shows', async () => {
  process.env.GEMINI_API_KEY = 'test-not-a-real-key';
  process.env.OPENLUX_API_KEY = 'test-not-a-real-key';
  try {
    // verify on, paid part off: free (Gemini free tier, then the user's Gmail accounts) → no yes needed
    const a = job.make(scriptJob({ stock: { verify: true } }), { parts: fakeParts([]) });
    assert.equal((await settle(a.id)).state, 'done');
    // the paid part on, with a paid key: asks first, then shows what it really cost
    const parts = fakeParts([], { stockResult: { total: 1, made: 1, skipped: 0, failed: [], verify: { checked: 1, costUsd: 0.03 } } });
    const b = job.make(scriptJob({ stock: { verify: true, verifyPaid: true } }), { parts });
    let st = await settle(b.id);
    assert.equal(st.needsOk.step, 'stock');
    assert.equal(st.needsOk.note, 'Checking the 1 stock clip can use your own OpenLux or OpenRouter key when the free checks run out: about 0.05 US cent per clip.');
    job.approve(b.id, { parts, step: 'stock' });
    st = await settle(b.id);
    assert.equal(st.steps.stock.note, '1 of 1 clips, paid check $0.03');
  } finally { delete process.env.GEMINI_API_KEY; delete process.env.OPENLUX_API_KEY; }
  // the paid part on but no paid key: it cannot spend → no stop
  const c = job.make(scriptJob({ stock: { verify: true, verifyPaid: true } }), { parts: fakeParts([]) });
  assert.equal((await settle(c.id)).state, 'done');
});

test('stock extras without an Apify token, or a download that can never run: no stop', async () => {
  let calls = [];
  const a = job.make(scriptJob({ stock: { apify: true, apifyDownload: true } }), { parts: fakeParts(calls) });
  assert.equal((await settle(a.id)).state, 'done');
  assert.ok(names(calls).includes('stock'));
  // with the stock part's own rules: the extra download only works for YouTube clips, so with YouTube off it costs nothing
  process.env.APIFY_API_TOKEN = 'test-not-a-real-token';
  try {
    calls = [];
    const parts = fakeParts(calls, { stockResolve: require('../stock').resolveOptions });
    const b = job.make(scriptJob({ stock: { sources: ['pexels', 'pixabay'], youtube: false, apify: false, apifyDownload: true } }), { parts });
    assert.equal((await settle(b.id)).state, 'done');
    const c = job.make(scriptJob({ stock: { sources: ['pexels', 'pixabay'], youtube: true, apify: false, apifyDownload: true } }), { parts });
    assert.equal((await settle(c.id)).needsOk.step, 'stock');
  } finally { delete process.env.APIFY_API_TOKEN; }
});

test('stock notes on the screen never name scrapers or sites (log.txt keeps the details)', async () => {
  const parts = fakeParts([], { stockResult: { total: 2, made: 1, skipped: 0, failed: [{ i: 2, query: 'barn', reason: 'epctex/youtube-video-downloader: 402 on youtube.com' }] } });
  const { id, dir } = job.create(scriptJob(), { parts });
  let st = await job.run(id, { parts });
  assert.equal(st.state, 'done');
  assert.equal(st.steps.stock.note, '1 of 2 clips. The 1 part without a clip shows an image instead.');
  assert.doesNotMatch(`${st.steps.stock.note} ${st.message}`, /epctex|youtube|apify|scraper/i);
  assert.match(fs.readFileSync(path.join(dir, 'log.txt'), 'utf8'), /epctex\/youtube-video-downloader/);

  const p2 = fakeParts([], { stockThrow: 'streamers/youtube-scraper failed: ECONNRESET' });
  const j2 = job.create(scriptJob(), { parts: p2 });
  st = await job.run(j2.id, { parts: p2 });
  assert.equal(st.steps.stock.note, 'The stock clips could not be made (details in log.txt). Those parts show an image instead.');
  assert.match(fs.readFileSync(path.join(j2.dir, 'log.txt'), 'utf8'), /streamers\/youtube-scraper/);

  const p3 = fakeParts([], { stockThrow: 'no stock source can run: set PEXELS_API_KEY or PIXABAY_API_KEY (both free), or turn on YouTube' });
  const j3 = job.create(scriptJob(), { parts: p3 });
  st = await job.run(j3.id, { parts: p3 });
  assert.equal(st.steps.stock.note, 'No stock source can run yet: add a free Pexels or Pixabay key on the API keys page. Those parts show an image instead.');
});

test('a job left running by a closed tool reads as stopped', () => {
  const { id, dir } = job.create(scriptJob(), { parts: fakeParts([]) });
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8'));
  st.state = 'running';
  fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(st));
  const now = job.status(id);
  assert.equal(now.state, 'stopped');
  assert.match(now.message, /Press Continue/);
});

test("the finished video also lands in the student's chosen folder, never overwriting", async () => {
  const folder = path.join(TMP, 'student videos');
  fs.mkdirSync(folder, { recursive: true });
  const parts = fakeParts([]);
  const a = job.create(scriptJob({ output: { folder } }), { parts });
  fs.writeFileSync(path.join(folder, `${a.id}.mp4`), 'the student made this one');   // same name already there
  const st = await job.run(a.id, { parts });
  assert.equal(st.state, 'done', st.message);
  assert.equal(st.video.saved, path.join(folder, `${a.id} (2).mp4`));
  assert.ok(fs.readFileSync(st.video.saved, 'utf8').startsWith('fake video'));
  assert.equal(fs.readFileSync(path.join(folder, `${a.id}.mp4`), 'utf8'), 'the student made this one', 'not overwritten');
  assert.match(st.steps.render.note, new RegExp(`, saved in ${folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
  assert.ok(fs.existsSync(path.join(TMP, 'videos', `${a.id}.mp4`)), 'still in the Videos list');
  // a folder that is not there: the video is still made, and the note says where it is
  const b = job.create(scriptJob({ output: { folder: path.join(TMP, 'gone') } }), { parts });
  const sb = await job.run(b.id, { parts });
  assert.equal(sb.state, 'done');
  assert.equal(sb.steps.render.state, 'warning');
  assert.match(sb.message, /It could not be saved in your folder \(.*gone\): that folder was not found\. It is in the Videos list\./);
});

test('a second render moves the older copy aside instead of overwriting it', async () => {
  const calls = [];
  const parts = fakeParts(calls);
  const { id, dir } = job.create(scriptJob(), { parts });
  await job.run(id, { parts });
  const entry = path.join(TMP, 'videos', `${id}.mp4`), final = path.join(dir, 'final', 'final.mp4');
  const first = fs.readFileSync(entry, 'utf8');
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8'));
  st.steps.render.state = 'waiting';                         // ask for the render again
  fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(st));
  await job.run(id, { parts });
  const old = fs.readdirSync(path.join(TMP, 'videos', 'old')).filter(f => f.startsWith(id));
  assert.equal(old.length, 1);
  assert.equal(fs.readFileSync(path.join(TMP, 'videos', 'old', old[0]), 'utf8'), first, 'the older entry keeps the first video');
  assert.notEqual(fs.readFileSync(entry, 'utf8'), first);
  assert.equal(fs.statSync(entry).ino, fs.statSync(final).ino, 'the new entry is the new final video');
});

test('the Videos entry is the same file as final/final.mp4 (no second copy); a copy only when linking fails', async () => {
  const parts = fakeParts([]);
  const a = job.create(scriptJob(), { parts });
  assert.equal((await job.run(a.id, { parts })).state, 'done');
  const entry = id => path.join(TMP, 'videos', `${id}.mp4`);
  const final = j => path.join(j.dir, 'final', 'final.mp4');
  assert.equal(fs.statSync(entry(a.id)).ino, fs.statSync(final(a)).ino, 'one file on disk with two names');
  assert.equal(fs.statSync(final(a)).nlink, 2);
  const link = fs.linkSync;                                  // another disk, or a drive without hard links
  fs.linkSync = () => { throw Object.assign(new Error('cross-device link not permitted'), { code: 'EXDEV' }); };
  try {
    const b = job.create(scriptJob(), { parts });
    const st = await job.run(b.id, { parts });
    assert.equal(st.state, 'done', st.message);
    assert.notEqual(fs.statSync(entry(b.id)).ino, fs.statSync(final(b)).ino);
    assert.equal(fs.readFileSync(entry(b.id), 'utf8'), fs.readFileSync(final(b), 'utf8'), 'a full copy instead');
  } finally { fs.linkSync = link; }
});

const NO_CLIP = { noClips: true };

test('stock parts without a clip become short new pictures, and the mix says what came out', async () => {
  const calls = [];
  const r = job.make(scriptJob(), { parts: fakeParts(calls, { holes: true, ...NO_CLIP }), allowPaid: true });
  const st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
  assert.deepEqual(names(calls), ['voice', 'plan', 'images', 'stock', 'holes', 'images', 'render']);
  assert.deepEqual(calls.find(c => c[0] === 'holes'), ['holes', [1], true], 'the stock slot without a clip, with the plan step\'s yes');
  assert.equal(st.steps.stock.state, 'warning');
  assert.equal(st.steps.stock.note, '0 of 1 clips. 1 stock part had no matching clip: 3 new pictures, about 1.4 s each. The mix came out as avatar 0% / images 100% / stock 0% (asked avatar 0% / images 50% / stock 50%).');
  assert.match(st.message, /^Your video is ready\. 1 note: Stock data: 0 of 1 clips\. 1 stock part had no matching clip/);
  for (const sub of [0, 1, 2]) assert.ok(fs.existsSync(path.join(r.dir, 'images', `img_1_${sub}.png`)));
  // every clip found: no new pictures, no note
  const calls2 = [];
  const b = await settle(job.make(scriptJob(), { parts: fakeParts(calls2, { holes: true }) }).id);
  assert.equal(b.steps.stock.note, '1 of 1 clips');
  assert.deepEqual(names(calls2), ['voice', 'plan', 'images', 'stock', 'render']);
});

test('too few new pictures: the job stops at Stock data; Continue makes them and finishes', async () => {
  const calls = [];
  const parts = fakeParts(calls, { holes: true, newPicturesFail: 1, ...NO_CLIP });
  const r = job.make(scriptJob(), { parts, allowPaid: true });
  let st = await settle(r.id);
  assert.equal(st.state, 'failed');
  assert.equal(st.message, 'Stock data did not work: 0 of 3 new pictures could be made for the stock parts without a clip. Every account reached its limit for today. Press Continue to try again later; the clips and pictures already made are kept.');
  assert.ok(!names(calls).includes('render'), 'no video with one picture over the holes');
  calls.length = 0;
  job.resume(r.id, { parts });
  st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
  assert.deepEqual(names(calls), ['images', 'render'], 'the slot is a picture slot now: only its pictures are made, then the video');
  assert.match(st.steps.stock.note, /^1 stock part had no matching clip: 3 new pictures, about 1\.4 s each\. The mix came out as/);
});

test('fillHoles fails: the old way (the render borrows a picture), said plainly', async () => {
  const r = job.make(scriptJob(), { parts: fakeParts([], { holes: true, holesThrow: 'no AI answered', ...NO_CLIP }), allowPaid: true });
  const st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
  assert.equal(st.steps.stock.note, '0 of 1 clips. The 1 part without a clip shows an image instead (no new pictures: no AI answered). The mix came out as avatar 0% / images 100% / stock 0% (asked avatar 0% / images 50% / stock 50%).');
});

test('redo (the 22:07 recreate): stock, new pictures and the final video again; voice, plan, images and avatar kept', async () => {
  const calls = [];
  const before = fakeParts(calls, { heygen: true, ...NO_CLIP });          // made before fillHoles: the render borrowed a picture
  const r = job.make(scriptJob(AV), { parts: before, allowPaid: true });
  assert.equal((await settle(r.id)).steps.stock.state, 'warning');
  assert.throws(() => job.redo(r.id, { parts: before, steps: ['nonsense'] }), e => e.code === 'BAD_STEP' && e.status === 400);
  calls.length = 0;
  const parts = fakeParts(calls, { heygen: true, holes: true, ...NO_CLIP });
  assert.equal(job.redo(r.id, { parts, steps: ['stock'] }).state, 'waiting');
  let st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
  assert.deepEqual(names(calls), ['stock', 'holes', 'images', 'render'], 'no voice, plan, first images or HeyGen again');
  assert.deepEqual(calls.find(c => c[0] === 'holes'), ['holes', [2], true]);
  assert.deepEqual(st.approved, { voice: true, plan: true, images: true, avatar: true }, 'a redone step asks for its yes again');
  assert.equal(fs.readdirSync(path.join(TMP, 'videos', 'old')).filter(f => f.startsWith(r.id)).length, 1, 'the earlier video is kept aside');
  // the route; the stock slot is a picture slot now, so only the final video is made again
  calls.length = 0;
  const res = {};
  await job.handle({ method: 'POST' }, res, new URL(`http://127.0.0.1/api/jobs/${r.id}/redo`), {
    send: (x, code, b) => { x.code = code; x.body = b; }, readBody: async () => ({ steps: ['stock'] }), options: { parts },
  });
  assert.equal(res.code, 200);
  st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
  assert.deepEqual(names(calls), ['render']);
  // a job still being made cannot be redone
  const w = job.make(scriptJob(), { parts: fakeParts([], { imagesWait: true }) });
  await settle(w.id, ['running']);
  assert.throws(() => job.redo(w.id, { steps: ['stock'] }), e => e.code === 'BUSY' && e.status === 409);
  job.stop(w.id);
  await settle(w.id);
});

test('speed: the avatar is made while the plan AI, the images and the stock clips are made; status lists every running step', async () => {
  let openImages, openAvatar;
  const imagesGate = new Promise(r => { openImages = r; }), avatarGate = new Promise(r => { openAvatar = r; });
  const calls = [];
  const r = job.make(scriptJob(AV), { parts: fakeParts(calls, { heygen: true, imagesGate, avatarGate }), allowPaid: true });
  let st = await settleWhen(r.id, s => s.steps.images.state === 'running' && s.steps.avatar.state === 'running');
  assert.deepEqual(st.running, ['images', 'avatar']);
  assert.equal(st.step, 'images', 'step = the first running step');
  assert.equal(st.message, 'Images, Avatar (HeyGen)…');
  assert.equal(st.steps.stock.state, 'waiting', 'stock waits for the images (the same Gmail accounts)');
  openImages();
  st = await settleWhen(r.id, s => s.steps.stock.state === 'done');
  assert.deepEqual(st.running, ['avatar']);
  assert.equal(st.steps.render.state, 'waiting', 'the final video waits for the avatar');
  openAvatar();
  st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
  assert.deepEqual([st.running, st.step], [[], null]);
  assert.deepEqual(names(calls), ['voice', 'plan', 'avatar', 'images', 'stock', 'render'], 'HeyGen starts right after the timeline');
});

test("the avatar step shows HeyGen's live note (the last one) while HeyGen makes the video, without log.txt lines", async () => {
  let open;
  const avatarGate = new Promise(r => { open = r; });
  const notes = ['HeyGen has been making it for 1 min (0:04 of avatar footage)', 'HeyGen has been making it for 2 min (0:04 of avatar footage)'];
  const r = job.make(scriptJob(AV), { parts: fakeParts([], { heygen: true, avatarGate, avatarNotes: notes }), allowPaid: true });
  const st = await settleWhen(r.id, s => s.steps.avatar.note === notes[1]);
  assert.equal(st.steps.avatar.state, 'running');
  open();
  const end = await settle(r.id);
  assert.equal(end.state, 'done', end.message);
  assert.match(end.steps.avatar.note, /^1 of 1 avatar clips/);
  assert.ok(!fs.readFileSync(path.join(r.dir, 'log.txt'), 'utf8').includes('HeyGen has been making it'), 'the live note is not a log line');
});

test('a failure next to the running avatar: HeyGen still finishes (nothing paid is lost), then the job fails; Continue finishes', async () => {
  let openAvatar;
  const avatarGate = new Promise(r => { openAvatar = r; });
  const calls = [];
  const parts = fakeParts(calls, { heygen: true, holes: true, newPicturesFail: 1, ...NO_CLIP, avatarGate });
  const r = job.make(scriptJob(AV), { parts, allowPaid: true });
  let st = await settleWhen(r.id, s => s.steps.stock.state === 'failed');
  assert.equal(st.state, 'running', 'the avatar is still being made');
  assert.equal(st.steps.avatar.state, 'running');
  openAvatar();
  st = await settle(r.id);
  assert.equal(st.state, 'failed');
  assert.match(st.message, /^Stock data did not work: 0 of 3 new pictures could be made/);
  assert.equal(st.steps.avatar.state, 'done');
  assert.equal(st.steps.render.state, 'waiting');
  calls.length = 0;
  job.resume(r.id, { parts });
  st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
  assert.deepEqual(names(calls), ['images', 'render'], 'no HeyGen again');
});

test('stop aborts every running step at once; Continue makes only what is unfinished', async () => {
  const calls = [];
  const r = job.make(scriptJob(AV), { parts: fakeParts(calls, { heygen: true, imagesWait: true, avatarGate: new Promise(() => {}) }), allowPaid: true });
  await settleWhen(r.id, s => s.steps.images.state === 'running' && s.steps.avatar.state === 'running');
  job.stop(r.id);
  let st = await settle(r.id);
  assert.equal(st.state, 'stopped');
  assert.deepEqual([st.steps.images.state, st.steps.avatar.state, st.steps.stock.state], ['stopped', 'stopped', 'waiting']);
  calls.length = 0;
  job.resume(r.id, { parts: fakeParts(calls, { heygen: true }) });
  st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
  assert.deepEqual(names(calls).sort(), ['avatar', 'images', 'render', 'stock'], 'voice and plan are kept');
  assert.equal(names(calls).pop(), 'render');
});

test('speed 2: backup pictures are made while the clips are searched; a stock part without a clip flips to them at once', async () => {
  let open;
  const stockGate = new Promise(r => { open = r; });
  const calls = [];
  const r = job.make(scriptJob(), { parts: fakeParts(calls, { holes: true, backups: true, ...NO_CLIP, stockGate }), allowPaid: true });
  await settleWhen(r.id, () => fs.existsSync(path.join(r.dir, 'images', 'img_1_2.png')));
  assert.equal(job.status(r.id).steps.stock.state, 'running', 'the backup pictures are there before the search ends');
  open();
  const st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
  assert.deepEqual(names(calls), ['voice', 'plan', 'images', 'stock', 'backups', 'images', 'holes', 'render'], 'backups after the images (first claim on the accounts); no AI and no picture run after the search');
  assert.deepEqual(calls.find(c => c[0] === 'holes'), ['holes', [1], true]);
  assert.equal(st.steps.stock.note, '0 of 1 clips. 1 stock part had no matching clip: 3 new pictures, about 1.4 s each. The mix came out as avatar 0% / images 100% / stock 0% (asked avatar 0% / images 50% / stock 50%).');
  assert.ok(readJsonFile(path.join(r.dir, 'plan', 'prompts.json')).every(p => !p.backup), 'the backups are that part\'s pictures now');
});

test('speed 2: every clip found: the backup pictures are stopped, not waited for, and dropped', async () => {
  const calls = [];
  const r = job.make(scriptJob(), { parts: fakeParts(calls, { holes: true, backups: true, backupImagesWait: true }), allowPaid: true });
  const st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
  assert.equal(st.steps.stock.note, '1 of 1 clips');
  assert.deepEqual(calls.find(c => c[0] === 'holes'), ['holes', [], true], 'only the clean-up');
  assert.ok(readJsonFile(path.join(r.dir, 'plan', 'prompts.json')).every(p => !p.backup));
  assert.equal(readJsonFile(path.join(r.dir, 'plan', 'timeline.json')).find(s => s.i === 1).kind, 'stock');
});

const together = async fn => { process.env.HG_TOGETHER = 'on'; try { await fn(); } finally { process.env.HG_TOGETHER = 'off'; } };

test('together: images and stock clips run side by side; the backup pictures and the holes wait for the images', () => together(async () => {
  let openImages, openStock;
  const imagesGate = new Promise(r => { openImages = r; }), stockGate = new Promise(r => { openStock = r; });
  const calls = [];
  const r = job.make(scriptJob(), { parts: fakeParts(calls, { imagesGate, stockGate, holes: true, backups: true, ...NO_CLIP }), allowPaid: true });
  let st = await settleWhen(r.id, s => s.steps.images.state === 'running' && s.steps.stock.state === 'running');
  assert.deepEqual(st.running, ['images', 'stock']);
  await sleep(100);
  assert.deepEqual(names(calls).sort(), ['images', 'plan', 'stock', 'voice'], 'the backups wait for the images: their first claim on the Gmail accounts');
  openStock();
  st = await settleWhen(r.id, s => s.steps.stock.note === 'making the backup pictures');
  await sleep(100);
  assert.equal(job.status(r.id).steps.images.state, 'running');
  assert.ok(!names(calls).includes('holes'), 'the holes come after both');
  openImages();
  st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
  assert.deepEqual(names(calls).slice(4), ['backups', 'images', 'holes', 'render'], 'side by side first, then the backups, the holes and the render');
  assert.match(st.steps.stock.note, /^0 of 1 clips\. 1 stock part had no matching clip: 3 new pictures/);
}));

test('together: images that still fail after the stock clips end the job (no endless wait); Continue finishes', () => together(async () => {
  const calls = [];
  const r = job.make(scriptJob(), { parts: fakeParts(calls, { imagesShort: true, imagesDone: 0, imagesTotal: 4 }), allowPaid: true });
  let st = await settle(r.id);
  assert.equal(st.state, 'failed');
  assert.match(st.message, /^Images did not work: 0 of 4 images\./);
  assert.equal(names(calls).filter(n => n === 'images').length, 2, 'made again once the stock clips were found');
  assert.equal(st.steps.render.state, 'waiting');
  calls.length = 0;
  job.resume(r.id, { parts: fakeParts(calls) });
  st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
  assert.deepEqual(names(calls), ['images', 'render']);
}));

test('together: a Gmail account another part holds when the images start: they wait for it, then make every picture (30 Nov live bug)', () => together(async () => {
  process.env.HG_ACCOUNT_POLL_MS = '50';
  try {
    const calls = [];
    const r = job.make(scriptJob(), { parts: fakeParts(calls, { accountsBusyFor: 400 }), allowPaid: true });
    const st = await settle(r.id);
    assert.equal(st.state, 'done', st.message);
    assert.equal(st.steps.images.note, '1 of 1 images');
    assert.equal(names(calls).filter(n => n === 'images').length, 1, 'one run, once the account was free');
  } finally { delete process.env.HG_ACCOUNT_POLL_MS; }
}));

test('together: images that make nothing next to the stock search are made again after the clips, without a Continue', () => together(async () => {
  let openStock;
  const stockGate = new Promise(r => { openStock = r; });
  const calls = [];
  const r = job.make(scriptJob(), { parts: fakeParts(calls, { imagesZeroOnce: 1, stockGate }), allowPaid: true });
  await settleWhen(r.id, s => s.steps.images.note === 'waiting for the stock clips, then making the images again');
  assert.equal(job.status(r.id).steps.stock.state, 'running', 'the stock search goes on, it is not stopped');
  openStock();
  const st = await settle(r.id);
  assert.equal(st.state, 'done', st.message);
  assert.deepEqual([names(calls).slice(2, 4).sort(), names(calls).slice(4)], [['images', 'stock'], ['images', 'render']], 'the images again after the stock clips');
  assert.equal(st.steps.images.note, '1 of 1 images');
  assert.match(fs.readFileSync(path.join(r.dir, 'log.txt'), 'utf8'), /images: 0 of 1 next to the stock search .*again when the stock clips are found/);
}));

test('together: Stop ends the images and the stock search at once', () => together(async () => {
  const r = job.make(scriptJob(), { parts: fakeParts([], { imagesWait: true, stockGate: new Promise(() => {}) }), allowPaid: true });
  await settleWhen(r.id, s => s.steps.images.state === 'running' && s.steps.stock.state === 'running');
  job.stop(r.id);
  const st = await settle(r.id);
  assert.equal(st.state, 'stopped');
  assert.deepEqual([st.steps.images.state, st.steps.stock.state, st.steps.render.state], ['stopped', 'stopped', 'waiting']);
}));

test('the render prebuilder (when the render part has one) starts with the run and stops right before the render; it never fails the job', async () => {
  const calls = [];
  const parts = fakeParts(calls);
  parts.render.startPrebuilder = () => { calls.push(['prebuild']); return { stop: async () => { calls.push(['prebuild-stop']); } }; };
  assert.equal((await settle(job.make(scriptJob(), { parts }).id)).state, 'done');
  assert.deepEqual(names(calls), ['prebuild', 'voice', 'plan', 'images', 'stock', 'prebuild-stop', 'render']);
  // it cannot start, or its stop breaks: one log line each, the video is still made
  const p2 = fakeParts([]);
  p2.render.startPrebuilder = () => { throw new Error('nothing to build yet'); };
  const b = job.make(scriptJob(), { parts: p2 });
  assert.equal((await settle(b.id)).state, 'done');
  assert.match(fs.readFileSync(path.join(b.dir, 'log.txt'), 'utf8'), /render prebuild could not start: nothing to build yet/);
  const p3 = fakeParts([]);
  p3.render.startPrebuilder = () => ({ stop: async () => { throw new Error('ffmpeg was gone'); } });
  assert.equal((await settle(job.make(scriptJob(), { parts: p3 }).id)).state, 'done');
  // a job that ends before the render (here: the plan breaks) still stops it
  const c4 = [];
  const p4 = fakeParts(c4, { planFails: 1 });
  p4.render.startPrebuilder = () => ({ stop: async () => { c4.push(['prebuild-stop']); } });
  assert.equal((await settle(job.make(scriptJob(), { parts: p4 }).id)).state, 'failed');
  assert.ok(names(c4).includes('prebuild-stop') && !names(c4).includes('render'));
});

// Another tool process (VidStudio's server, the CLI) that holds a job's run.lock; beat: the time of its last heartbeat.
async function holdLock(dir, beat = new Date().toISOString()) {
  const child = spawn(process.execPath, ['-e', `
    require('fs').writeFileSync(process.argv[1], JSON.stringify({ pid: process.pid, host: require('os').hostname(), startedAt: process.argv[2], beat: process.argv[2] }));
    console.log('ready'); setInterval(() => {}, 1000);`, path.join(dir, 'run.lock'), beat], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise(resolve => child.stdout.once('data', resolve));
  return { child, end: () => { const gone = new Promise(r => child.once('exit', r)); child.kill(); return gone; } };
}
const markState = (dir, state, ageMs = 0) => {
  const st = readJsonFile(path.join(dir, 'status.json'));
  writeJson(path.join(dir, 'status.json'), { ...st, state, updated: new Date(Date.now() - ageMs).toISOString() });
};

test('a job another window of the tool is making reads as running here, and nothing here starts it again (409 BUSY)', async () => {
  const parts = fakeParts([]);
  const { id, dir } = job.create(scriptJob(), { parts });
  markState(dir, 'running');
  const other = await holdLock(dir);
  try {
    assert.equal(job.status(id).state, 'running', 'not "stopped" with a Continue button: it is really running');
    for (const again of [() => job.resume(id, { parts }), () => job.redo(id, { parts, steps: ['stock'] }), () => job.approve(id, { parts, all: true })]) {
      assert.throws(again, e => e.code === 'BUSY' && e.status === 409);
    }
    await assert.rejects(job.run(id, { parts }), e => e.code === 'BUSY');
  } finally { await other.end(); }
  // that window is gone: the job reads as stopped, and Continue takes the stale lock over
  assert.equal(job.status(id).state, 'stopped');
  job.resume(id, { parts });
  assert.equal((await settle(id)).state, 'done');
  assert.ok(!fs.existsSync(path.join(dir, 'run.lock')), 'the lock goes when the job ends');
});

test('a lock left by a killed tool (dead process) or a hung one (no beat for 60 s) is replaced', async () => {
  const parts = fakeParts([]);
  const dead = spawn(process.execPath, ['-e', '0']);
  await new Promise(r => dead.once('exit', r));
  const a = job.create(scriptJob(), { parts });
  writeJson(path.join(a.dir, 'run.lock'), { pid: dead.pid, host: os.hostname(), startedAt: new Date().toISOString(), beat: new Date().toISOString() });
  const b = job.create(scriptJob(), { parts });
  const hung = await holdLock(b.dir, new Date(Date.now() - 60000).toISOString());
  try {
    for (const j of [a, b]) {
      markState(j.dir, 'running');
      assert.equal(job.status(j.id).state, 'stopped');
      job.resume(j.id, { parts });
      assert.equal((await settle(j.id)).state, 'done');
    }
  } finally { await hung.end(); }
});

test('the runner holds run.lock while it works and beats it; status lists the job as live', async () => {
  let open;
  const gate = new Promise(r => { open = r; });
  const r = job.make(scriptJob(), { parts: fakeParts([], { imagesGate: gate }) });
  await settleWhen(r.id, s => s.steps.images.state === 'running');
  const lock = readJsonFile(path.join(r.dir, 'run.lock'));
  assert.deepEqual([lock.pid, lock.host], [process.pid, os.hostname()]);
  assert.ok(Date.now() - Date.parse(lock.beat) < 30000);
  open();
  assert.equal((await settle(r.id)).state, 'done');
  assert.ok(!fs.existsSync(path.join(r.dir, 'run.lock')));
});

test('resumeInterrupted: jobs a closed tool left running or waiting go on by themselves, once, and only those', async () => {
  const jobsDir = path.join(TMP, 'restart-jobs');
  const parts = fakeParts([]);
  const make = (state, ageMs) => { const j = job.create(scriptJob(), { parts, jobsDir }); markState(j.dir, state, ageMs); return j; };
  const running = make('running'), waiting = make('waiting'), old = make('running', 2 * 86400000), stopped = make('stopped'), asking = make('needs_ok');
  const elsewhere = make('running');
  const other = await holdLock(elsewhere.dir);
  try {
    assert.deepEqual(job.resumeInterrupted({ parts, jobsDir }).sort(), [running.id, waiting.id].sort());
    assert.deepEqual(job.resumeInterrupted({ parts, jobsDir }), [], 'at most once per tool start');
    for (const j of [running, waiting]) {
      assert.equal((await settle(j.dir)).state, 'done');
      assert.match(fs.readFileSync(path.join(j.dir, 'log.txt'), 'utf8'), /\[job\] resumed after the tool was restarted/);
    }
    for (const [j, s] of [[old, 'stopped'], [stopped, 'stopped'], [asking, 'needs_ok'], [elsewhere, 'running']]) assert.equal(job.status(j.dir).state, s);
  } finally { await other.end(); }
});

test('server routes: make, status, list, approve { step }, stop, bad ids', async () => {
  const calls = [];
  const parts = fakeParts(calls, { paidVoice: true });
  // its own jobs folder: the suite makes 60+ jobs within 2 seconds, and the list (50 newest by name) orders jobs of the
  // same second by their random ending
  const jobsDir = path.join(TMP, 'route-jobs');
  fs.mkdirSync(jobsDir, { recursive: true });
  const ended = id => settle(path.join(jobsDir, id));
  const call = async (method, p, body) => {
    const res = {};
    const handled = await job.handle({ method }, res, new URL(p, 'http://127.0.0.1'), {
      send: (r, code, b) => { r.code = code; r.body = b; }, readBody: async () => body, options: { parts, jobsDir },
    });
    return { handled, ...res };
  };
  let r = await call('POST', '/api/make', scriptJob());
  assert.equal(r.code, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.state, 'needs_ok', 'a paid first step answers in the Make reply');
  assert.equal(r.body.needsOk.step, 'voice');
  assert.match(r.body.message, /^About 1,234 ai33 credits .* Press Go ahead to continue\.$/);
  assert.equal(r.body.cost.paid, true);
  const id = r.body.jobId;
  r = await call('POST', '/api/make', scriptJob({ voice: { provider: 'ai33', voiceId: 'v1' }, mode: 'script' }));
  await ended(r.body.jobId);
  r = await call('GET', `/api/jobs/${id}`);
  assert.equal(r.body.state, 'needs_ok');
  assert.equal(r.body.needsOk.step, 'voice');
  assert.ok(Array.isArray(r.body.log));
  r = await call('POST', `/api/jobs/${id}/approve`, { step: 'voice' });
  assert.equal(r.code, 200);
  assert.equal((await ended(id)).state, 'done');
  r = await call('POST', `/api/jobs/${id}/approve`, {});
  assert.equal(r.code, 400);
  assert.equal(r.body.code, 'NOTHING_TO_APPROVE');
  r = await call('GET', '/api/jobs');
  assert.ok(r.body.jobs.some(j => j.id === id && j.state === 'done'));
  r = await call('POST', '/api/make', scriptJob({ voice: { provider: 'heygen' } }));
  assert.equal(r.code, 409);
  assert.equal(r.body.code, 'NEEDS_HEYGEN');
  r = await call('POST', '/api/make', { mode: 'script', script: '' });
  assert.equal(r.code, 400);
  r = await call('GET', '/api/jobs/..%2F..%2Fetc');
  assert.equal(r.code, 404);
  r = await call('GET', '/api/jobs/no-such-job');
  assert.equal(r.code, 404);
  r = await call('GET', `/api/jobs/${id}/stop`);
  assert.equal(r.code, 405);
  r = await call('GET', '/api/other');
  assert.equal(r.handled, false);
});

// ---------------------------------------------------------------- one real free run (optional)
const SAMPLES = [
  path.resolve(__dirname, '..', '..', '..', 'faceless-studio', 'work', 'beavers-desert-river', 'voice', 'voiceover.mp3'),
  path.resolve(__dirname, '..', '..', '..', 'heygen-studio', 'data', 'jobs', '20261111-120810-test-forced-into-an-amish-marriage-2-min-016a', 'voice', 'voiceover.mp3'),
];
if (REAL) {
  test('REAL free run: own recording → Whisper → basic plan → test images → stock → render', async () => {
    const sample = SAMPLES.find(f => fs.existsSync(f));
    if (!sample) { console.log('   (no sample recording on this computer: skipped)'); return; }
    const ff = process.env.FFMPEG || process.env.FFMPEG_PATH || 'ffmpeg';
    const rec = path.join(TMP, 'uploads', 'sample-40s.mp3');
    fs.mkdirSync(path.dirname(rec), { recursive: true });
    execFileSync(ff, ['-y', '-v', 'error', '-i', sample, '-t', '40', '-c:a', 'libmp3lame', '-b:a', '192k', rec]);
    const input = {
      mode: 'recording', recording: rec, ratio: { avatar: 0, images: 50, stock: 50 }, images: { mode: 'single' },
      plan: { provider: 'none' }, layout: { avatar: 'full' }, captions: { on: true, style: 'word' }, canvas: { width: 1920, height: 1080, fps: 30 },
    };
    const noHeygen = { heygen: null };                   // the real HeyGen part costs credits: this free run leaves it out
    const { id, dir } = job.create(input, { parts: noHeygen });
    const t0 = Date.now();
    process.env.HG_TOGETHER = 'on';                     // the real parts side by side, as on the owner's Mac
    const st = await job.run(id, { fakeImages: true, parts: noHeygen }).finally(() => { process.env.HG_TOGETHER = 'off'; });
    console.log(`   ${st.state} in ${Math.round((Date.now() - t0) / 1000)} s: ${st.message}`);
    for (const s of job.STEPS) console.log(`   - ${job.LABELS[s]}: ${st.steps[s].state}${st.steps[s].note ? `, ${st.steps[s].note}` : ''}`);
    assert.equal(st.state, 'done', st.message);
    const out = path.join(TMP, 'videos', `${id}.mp4`);
    assert.ok(fs.existsSync(out));
    const probe = execFileSync(process.env.FFPROBE || process.env.FFPROBE_PATH || 'ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out]).toString().trim();
    assert.ok(Math.abs(Number(probe) - 40) < 1.5, `video length ${probe}`);
    console.log(`   video: ${out} (${Number(probe).toFixed(1)} s)`);
    console.log(`   job folder: ${dir}`);
  });
}

// ---------------------------------------------------------------- run
(async () => {
  let failed = 0;
  for (const t of tests) {
    try { await t.fn(); console.log(`ok   ${t.name}`); }
    catch (e) { failed++; console.log(`FAIL ${t.name}\n     ${e.stack.split('\n').slice(0, 5).join('\n     ')}`); }
  }
  console.log(`\n${tests.length - failed} of ${tests.length} passed${KEEP ? `, data kept in ${TMP}` : ''}`);
  if (!KEEP) fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})();
