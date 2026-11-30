// ============================================================
//  Offline test of the images module: no browser, no account, no internet.
//  Uses the FAKE engine on prompts taken from the sample job's image slots.
//    node src/images/test.js
// ============================================================
'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const images = require('./index.js');
const { classify, chooseAspect } = require('./gemini.js');

// The sample job's timeline (copied from the contract's 2-minute test job, so the test runs on any computer).
const SAMPLE = path.join(__dirname, 'test-data', 'timeline.json');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'images-test-'));
const quiet = { log: () => {}, pauseSec: [0, 0], cooldownSec: 0, engine: 'fake' };
let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`ok ${n} - ${name}`); };

// Sample prompts: the image slots of the sample job (or 9 stand-ins if it is not on this computer).
function samplePrompts() {
  try {
    const t = JSON.parse(fs.readFileSync(SAMPLE, 'utf8')).filter(s => s.kind === 'image');
    if (t.length) return t.map(s => ({ i: s.i, prompt: s.prompt || s.text }));
  } catch {}
  return Array.from({ length: 9 }, (_, k) => ({ i: k * 2 + 1, prompt: `test scene number ${k + 1}, cinematic photo` }));
}

function makeJob(name, prompts, input = {}) {
  const dir = path.join(ROOT, name);
  fs.mkdirSync(path.join(dir, 'plan'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plan', 'prompts.json'), JSON.stringify(prompts, null, 1));
  if (input) fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify(input));
  return dir;
}
const pngSize = f => { const b = fs.readFileSync(f); assert.equal(b.readUInt32BE(0), 0x89504E47, `${f} is a PNG`); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; };

(async () => {
  const prompts = samplePrompts();

  await test('error messages are sorted into the right kind', () => {
    assert.equal(classify('API call failed after all retries. Permission denied on the service.'), 'signin');
    assert.equal(classify('API call failed after all retries. Resource has been exhausted (e.g. check quota).'), 'limit');
    assert.equal(classify('You exceeded your current quota, please check your plan and billing details.'), 'limit');
    assert.equal(classify('API call failed after all retries. No image data returned. Safety filter or invalid prompt.'), 'blocked');
    assert.equal(classify('The model is overloaded. Please try again later.'), 'temporary');
    assert.equal(classify('API call failed after all retries. Failed to fetch'), 'temporary');
    assert.equal(classify('User location is not supported for the API use.'), 'region');
    assert.equal(classify('Stopped by user'), 'stopped');
    assert.equal(classify('a design in blue'), 'other');
  });

  await test('aspect ratio follows the canvas', () => {
    const opts = [{ value: 'square', text: 'Square (1:1) - 1536x1536' }, { value: 'portrait', text: 'Portrait (9:16) - 1024x1792' }, { value: 'landscape', text: 'Landscape (16:9) - 1792x1024' }];
    assert.equal(chooseAspect(opts, { width: 1920, height: 1080 }).value, 'landscape');
    assert.equal(chooseAspect(opts, { width: 1080, height: 1920 }).value, 'portrait');
    assert.equal(chooseAspect(opts, { width: 1080, height: 1080 }).value, 'square');
    assert.equal(chooseAspect(opts, { width: 1440, height: 1080 }).value, 'landscape');
    assert.equal(chooseAspect(opts, null).value, 'landscape');
  });

  await test('daily limit: Google\'s number per plan until the account\'s own limit is learned', () => {
    const acc = require('./accounts.js');
    assert.equal(acc.planFromLabel('Pro'), 'pro'); assert.equal(acc.planFromLabel('Ultra'), 'ultra');
    assert.equal(acc.planFromLabel('Plus'), 'plus'); assert.equal(acc.planFromLabel(''), 'free');
    const today = { day: acc.today(), images: 30, limitAt: null };
    const base = { check: { loggedIn: true } };
    let s = acc.summary('x', { ...base, usage: today });                                     // plan not read yet → free
    assert.deepEqual([s.dailyLimitEstimate, s.leftTodayEstimate, s.limitSource], [100, 70, 'google']);
    s = acc.summary('x', { ...base, usage: today, plan: { name: 'pro', label: 'Pro' } });
    assert.deepEqual([s.plan, s.dailyLimitEstimate, s.leftTodayEstimate], ['pro', 1000, 970]);
    s = acc.summary('x', { ...base, usage: today, plan: { name: 'pro' }, limits: [{ day: '2026-11-01', images: 40 }] });   // learned wins
    assert.deepEqual([s.dailyLimitEstimate, s.leftTodayEstimate, s.limitSource, s.leftToday], [40, 10, 'learned', 10]);
    s = acc.summary('x', { ...base, usage: { ...today, limitAt: '2026-11-15T10:00:00Z' } });  // limit hit today → 0 left
    assert.equal(s.leftTodayEstimate, 0);
    const cap = acc.capacity([acc.summary('a', { ...base, usage: today }), acc.summary('b', { ...base, usage: today, limits: [{ day: '2026-11-01', images: 40 }] })]);
    assert.equal(cap.leftTodayEstimate, 80); assert.match(cap.text, /^About 80 images left today/);
    // made 1,002 today on a Pro account and Gemini did not stop it → limit "at least 1002", left unknown (null = keep going)
    const noCap = { cap: 0 };
    s = acc.summary('x', { ...base, usage: { ...today, images: 1002 }, plan: { name: 'pro' } }, noCap);
    assert.deepEqual([s.limitSource, s.dailyLimitEstimate, s.leftTodayEstimate, s.limitAtLeast], ['at_least', 1002, null, 1002]);
    s = acc.summary('x', { ...base, usage: { day: '2000-01-01', images: 0 }, plan: { name: 'pro' }, best: { day: '2026-11-15', images: 1002 } }, noCap);   // next day
    assert.deepEqual([s.limitSource, s.dailyLimitEstimate, s.leftTodayEstimate], ['at_least', 1002, 1002]);
  });

  await test('owner\'s cap: 1,000 a day is the effective limit when it is the lowest; overrides work', () => {
    const acc = require('./accounts.js');
    const base = { check: { loggedIn: true }, plan: { name: 'pro', label: 'Pro' } };
    // acc1 today: learned 1,147 → the 1,000 cap is lower, so it counts
    let s = acc.summary('acc1', { ...base, usage: { day: acc.today(), images: 300, limitAt: null }, limits: [{ day: '2026-11-15', images: 1147 }] });
    assert.deepEqual([s.dailyCap, s.dailyLimitEstimate, s.leftTodayEstimate, s.limitSource, s.limitNote], [1000, 1000, 700, 'cap', '1,000 a day (tool limit)']);
    s = acc.summary('acc1', { ...base, usage: { day: acc.today(), images: 1000, limitAt: null } });           // reached the cap
    assert.deepEqual([s.status, s.leftTodayEstimate, s.capReachedToday, s.limitReachedToday], ['limit_today', 0, true, true]);
    s = acc.summary('free1', { check: { loggedIn: true }, usage: { day: acc.today(), images: 30, limitAt: null } });   // free: Google's 100 is lower
    assert.deepEqual([s.dailyLimitEstimate, s.limitSource], [100, 'google']);
    s = acc.summary('acc1', { ...base, usage: { day: acc.today(), images: 300, limitAt: null }, limits: [{ day: '2026-11-15', images: 1147 }] }, { cap: 0 });   // 0 = no cap
    assert.deepEqual([s.dailyLimitEstimate, s.limitSource], [1147, 'learned']);
    const before = process.env.HG_IMAGES_DAILY_CAP;
    process.env.HG_IMAGES_DAILY_CAP = '50';
    try { assert.equal(acc.resolveCap(undefined), 50); assert.equal(acc.resolveCap('0'), 0); assert.equal(acc.resolveCap(700), 700); }
    finally { if (before === undefined) delete process.env.HG_IMAGES_DAILY_CAP; else process.env.HG_IMAGES_DAILY_CAP = before; }
    assert.equal(acc.resolveCap(undefined), before ? Number(before) : 1000);
  });

  await test('cap in a run: each account stops at its cap, the next waiting one takes over, never one too many', async () => {
    const dir = makeJob('cap-takeover', Array.from({ length: 12 }, (_, k) => ({ i: k + 1, prompt: `scene ${k + 1}` })));
    const r = await images.generateImages(dir, { ...quiet, dailyCap: 4, parallel: 2, chunk: 3, fakeDelayMs: 10, fakeAccounts: { a: {}, b: {}, c: {} } });
    assert.deepEqual([r.reason, r.done], ['complete', 12]);
    assert.ok(r.maxAccountsAtOnce <= 2);
    assert.deepEqual(r.accounts.map(x => x.made), [4, 4, 4], 'every account made exactly its cap');
    const dir2 = makeJob('cap-no-overshoot', Array.from({ length: 30 }, (_, k) => ({ i: k + 1, prompt: `scene ${k + 1}` })));
    const r2 = await images.generateImages(dir2, { ...quiet, dailyCap: 7, chunk: 10, fakeDelayMs: 10, fakeAccounts: { a: {}, b: {} } });
    assert.deepEqual([r2.reason, r2.done, r2.accounts.map(x => x.made)], ['all_accounts_limited', 14, [7, 7]]);
    assert.ok(r2.accounts.every(x => x.status === 'cap')); assert.match(r2.message, /tool limit 7 pictures per account a day/);
  });

  await test('character photo: read from input.json images.character, clear error when it is missing or not a picture', async () => {
    const dir = makeJob('character', [{ i: 1, prompt: 'the woman in a garden' }], { images: { character: 'face.png' } });
    assert.throws(() => images.loadJob(dir), /Character photo "face.png" was not found/);
    fs.writeFileSync(path.join(dir, 'face.png'), require('./fake.js').makePng(40, 40, 1));
    const job = images.loadJob(dir);
    assert.deepEqual([path.basename(job.character.file), job.character.mime], ['face.png', 'image/png']);
    const logs = [];
    const r = await images.generateImages(dir, { ...quiet, log: l => logs.push(l) });
    assert.equal(r.reason, 'complete'); assert.ok(logs.some(l => /Character photo: face\.png/.test(l)));
    fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify({ images: { character: 'notes.txt' } }));
    assert.throws(() => images.loadJob(dir), /not a JPG, PNG or WebP/);
    assert.equal(images.loadJob(makeJob('no-character', [{ i: 1, prompt: 'x' }])).character, null);
  });

  await test('job reading: names, style, defaults, bad rows', () => {
    const dir = makeJob('read', [{ i: 1, prompt: 'a barn\nat dawn' }, { i: 2, sub: 0, prompt: 'two' }, { i: 2, sub: 1, prompt: 'Two, Cinematic Photo' }, { i: 'x', prompt: 'bad' }, { i: 4, prompt: '' }, { i: 1, prompt: 'dup' }],
      { images: { mode: 'multiple', style: 'cinematic photo' } });
    const job = images.loadJob(dir);
    assert.deepEqual(job.items.map(x => x.file), ['img_1.png', 'img_2_0.png', 'img_2_1.png']);
    assert.equal(job.items[0].prompt, 'a barn at dawn. Style: cinematic photo');
    assert.equal(job.items[2].prompt, 'Two, Cinematic Photo');          // already has the style
    assert.deepEqual(job.canvas, { width: 1920, height: 1080 });         // no canvas → 16:9 default
    assert.equal(job.warnings.length, 3);
  });

  let full;
  await test('fake run makes every image as a 16:9 PNG, with state and log', async () => {
    full = makeJob('full', prompts, { canvas: { width: 1920, height: 1080 } });
    const r = await images.generateImages(full, quiet);
    assert.equal(r.ok, true); assert.equal(r.reason, 'complete'); assert.equal(r.made, prompts.length);
    for (const p of prompts) { const s = pngSize(path.join(full, 'images', `img_${p.i}.png`)); assert.ok(s.w > s.h, 'landscape'); }
    const st = JSON.parse(fs.readFileSync(path.join(full, 'images', 'state.json'), 'utf8'));
    assert.equal(Object.keys(st.done).length, prompts.length);
    assert.match(fs.readFileSync(path.join(full, 'log.txt'), 'utf8'), /\[images\] Made img_/);
    assert.ok(!fs.existsSync(path.join(full, 'images', '.lock')), 'lock released');
  });

  await test('resume: only missing images are made again', async () => {
    fs.rmSync(path.join(full, 'images', `img_${prompts[0].i}.png`));
    fs.rmSync(path.join(full, 'images', `img_${prompts[1].i}.png`));
    fs.writeFileSync(path.join(full, 'images', `img_${prompts[2].i}.png.part`), 'half a file');   // crash leftover
    const r = await images.generateImages(full, quiet);
    assert.equal(r.reason, 'complete'); assert.equal(r.made, 2); assert.equal(r.skipped, prompts.length - 2);
  });

  await test('redo keeps the old file in images/old/', async () => {
    const r = await images.generateImages(full, { ...quiet, redo: [String(prompts[3].i)] });
    assert.equal(r.made, 1);
    assert.equal(fs.readdirSync(path.join(full, 'images', 'old')).length, 1);
  });

  await test('rotation: next account on a daily limit, clear report when all are used up', async () => {
    const dir = makeJob('limits', prompts.slice(0, 9));
    const r = await images.generateImages(dir, { ...quiet, fakeAccounts: { a: { limit: 3 }, b: { limit: 2 } } });
    assert.equal(r.ok, false); assert.equal(r.reason, 'all_accounts_limited');
    assert.equal(r.done, 5); assert.equal(r.missing.length, 4);
    assert.deepEqual(r.accounts.map(a => [a.name, a.made, a.status]), [['a', 3, 'limit'], ['b', 2, 'limit']]);
    assert.match(r.message, /today's image limit/);
    const r2 = await images.generateImages(dir, { ...quiet, fakeAccounts: { c: {} } });     // a new account finishes it
    assert.equal(r2.reason, 'complete'); assert.equal(r2.made, 4);
  });

  await test('turns (one account at a time, --parallel 1): work is shared between accounts', async () => {
    const dir = makeJob('turns', prompts.slice(0, 8));
    const r = await images.generateImages(dir, { ...quiet, parallel: 1, chunk: 2, turn: 2, fakeAccounts: { a: {}, b: {} } });
    assert.equal(r.reason, 'complete');
    assert.deepEqual(r.accounts.map(a => a.made), [4, 4]);
  });

  await test('owner\'s rule (29 Nov): ALL 10 ready accounts at the same time; a stopped account\'s prompts go to the others at once', async () => {
    const many = Array.from({ length: 60 }, (_, k) => ({ i: k + 1, prompt: `scene ${k + 1}` }));
    const dir = makeJob('all-ten', many);
    const accs = Object.fromEntries(Array.from({ length: 10 }, (_, k) => [`acc${k + 1}`, k === 0 ? { limit: 2 } : {}]));
    const r = await images.generateImages(dir, { ...quiet, chunk: 3, fakeDelayMs: 25, fakeAccounts: accs });
    assert.equal(r.maxAccountsAtOnce, 10, 'all 10 accounts were making pictures at the same moment');
    assert.deepEqual([r.reason, r.done], ['complete', 60]);
    assert.deepEqual([r.accounts[0].made, r.accounts[0].status], [2, 'limit']);
    const s = images.browserSlots();
    assert.ok(s.n >= 1 && s.n <= 100 && s.cores > 0, 'this computer gets 1 to 100 picture browsers');
  });

  await test('spare: N ready accounts stay free during the run; with one account it still works', async () => {
    const many = Array.from({ length: 24 }, (_, k) => ({ i: k + 1, prompt: `scene ${k + 1}` }));
    const r = await images.generateImages(makeJob('spare', many), { ...quiet, spare: 1, chunk: 2, fakeDelayMs: 20, fakeAccounts: { a: {}, b: {}, c: {}, d: {} } });
    assert.deepEqual([r.reason, r.done, r.maxAccountsAtOnce], ['complete', 24, 3]);
    const r1 = await images.generateImages(makeJob('spare-one', many.slice(0, 4)), { ...quiet, spare: 1, fakeAccounts: { solo: {} } });
    assert.deepEqual([r1.reason, r1.done], ['complete', 4]);
  });

  await test('a weak computer holds some accounts back; each takes over as soon as one stops', async () => {
    const many = Array.from({ length: 40 }, (_, k) => ({ i: k + 1, prompt: `scene ${k + 1}` }));
    const dir = makeJob('weak-computer', many);
    const accs = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(n => [n, { limit: 4 }]));
    const r = await images.generateImages(dir, { ...quiet, chunk: 2, fakeDelayMs: 25, fakeSlots: 3, fakeAccounts: accs });
    assert.equal(r.maxAccountsAtOnce, 3, 'never more than the computer can run');
    assert.deepEqual([r.reason, r.done], ['all_accounts_limited', 32]);
    assert.ok(r.accounts.every(a => a.made === 4 && a.status === 'limit'), 'all 8 accounts got their turn');
  });

  await test('account lock is exclusive inside one process too (pictures vs Gemini-web questions)', () => {
    const acc = require('./accounts.js');
    const before = process.env.HG_DATA_DIR;
    process.env.HG_DATA_DIR = path.join(ROOT, 'data-lock');
    try {
      fs.mkdirSync(path.join(process.env.HG_DATA_DIR, 'profiles', 'gemini-x1'), { recursive: true });
      assert.equal(acc.lockAccount('x1'), true);
      assert.equal(acc.isBusy('x1'), true, 'busy for the rest of this process');
      assert.equal(acc.lockAccount('x1'), false, 'a second part of the same process cannot take it');
      acc.unlockAccount('x1');
      assert.equal(acc.isBusy('x1'), false);
      assert.equal(acc.lockAccount('x1'), true); acc.unlockAccount('x1');
    } finally { if (before === undefined) delete process.env.HG_DATA_DIR; else process.env.HG_DATA_DIR = before; }
  });

  await test('removeAccount moves the folder aside (never deletes) and refuses while the account is busy', async () => {
    const acc = require('./accounts.js');
    const before = process.env.HG_DATA_DIR;
    const data = path.join(ROOT, 'data-remove');
    process.env.HG_DATA_DIR = data;
    try {
      fs.mkdirSync(path.join(data, 'profiles', 'gemini-old1'), { recursive: true });
      fs.writeFileSync(path.join(data, 'profiles', 'gemini-old1', 'heygen-account.json'), '{"email":null}');
      fs.mkdirSync(path.join(data, 'profiles', 'gemini-busy1'), { recursive: true });
      fs.writeFileSync(path.join(data, 'profiles', 'gemini-busy1', 'heygen-images.lock'), JSON.stringify({ pid: process.pid }));
      assert.deepEqual(acc.accountNames(), ['busy1', 'old1']);
      const r = await images.removeAccount('old1');
      assert.equal(r.ok, true);
      assert.ok(fs.existsSync(path.join(r.movedTo, 'heygen-account.json')), 'moved, not deleted');
      assert.ok(r.movedTo.includes(path.join('profiles', '_removed')));
      assert.deepEqual(acc.accountNames(), ['busy1'], 'gone from the list');
      assert.equal((await images.removeAccount('busy1')).reason, 'busy');
      assert.equal((await images.removeAccount('nobody')).reason, 'not_found');
    } finally { if (before === undefined) delete process.env.HG_DATA_DIR; else process.env.HG_DATA_DIR = before; }
  });

  await test('owner\'s rule: by default the ready accounts work at the same time (5 accounts → 5 at once)', async () => {
    const many = Array.from({ length: 60 }, (_, k) => ({ i: k + 1, prompt: `scene ${k + 1}` }));
    const dir = makeJob('parallel', many);
    const accs = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map(n => [n, {}]));
    const r = await images.generateImages(dir, { ...quiet, chunk: 3, fakeDelayMs: 25, fakeAccounts: accs });
    assert.equal(r.reason, 'complete'); assert.equal(r.done, 60);
    assert.equal(r.maxAccountsAtOnce, 5, 'all 5 accounts were busy at the same moment');
    assert.ok(r.accounts.every(a => a.made > 0), 'every account made some images');
  });

  await test('parallel: one account hits its limit mid-way, the others take over its prompts', async () => {
    const many = Array.from({ length: 40 }, (_, k) => ({ i: k + 1, prompt: `scene ${k + 1}` }));
    const dir = makeJob('parallel-limit', many);
    const r = await images.generateImages(dir, { ...quiet, chunk: 5, fakeDelayMs: 20, fakeAccounts: { a: { limit: 2 }, b: {}, c: {} } });
    assert.equal(r.reason, 'complete'); assert.equal(r.done, 40);
    const a = r.accounts.find(x => x.name === 'a');
    assert.deepEqual([a.made, a.status], [2, 'limit']);
  });

  await test('parallel: every account reaches its limit → clear "all used up" report, no hang', async () => {
    const many = Array.from({ length: 30 }, (_, k) => ({ i: k + 1, prompt: `scene ${k + 1}` }));
    const dir = makeJob('parallel-all-limited', many);
    const r = await images.generateImages(dir, { ...quiet, chunk: 4, fakeDelayMs: 10, fakeAccounts: { a: { limit: 5 }, b: { limit: 7 }, c: { limit: 3 } } });
    assert.equal(r.reason, 'all_accounts_limited'); assert.equal(r.done, 15); assert.equal(r.missing.length, 15);
  });

  await test('"Permission denied" once on a working account = a hiccup: reload, retry, carry on', async () => {
    const dir = makeJob('signin-hiccup', Array.from({ length: 12 }, (_, k) => ({ i: k + 1, prompt: `scene ${k + 1}` })));
    const r = await images.generateImages(dir, { ...quiet, chunk: 3, fakeAccounts: { a: { signinAfter: 3, signinTimes: 1 } } });
    assert.deepEqual([r.reason, r.done, r.accounts[0].status], ['complete', 12, 'used']);
  });

  await test('"Permission denied" keeps coming but Google login is fine = stopped for today; the others go on', async () => {
    const dir = makeJob('signin-block', Array.from({ length: 20 }, (_, k) => ({ i: k + 1, prompt: `scene ${k + 1}` })));
    const r = await images.generateImages(dir, { ...quiet, chunk: 3, fakeDelayMs: 5, fakeAccounts: { a: { signinAfter: 3, signinTimes: 99 }, b: {} } });
    assert.deepEqual([r.reason, r.done], ['complete', 20]);
    assert.equal(r.accounts.find(x => x.name === 'a').status, 'limit');
  });

  await test('401 every few images (3 times in 10 minutes) = throttled for today; the others go on', async () => {
    const dir = makeJob('signin-throttle', Array.from({ length: 30 }, (_, k) => ({ i: k + 1, prompt: `scene ${k + 1}` })));
    const r = await images.generateImages(dir, { ...quiet, chunk: 2, fakeDelayMs: 5, fakeAccounts: { a: { signinAfter: 4, signinTimes: 99, signinAlternate: true }, b: {} } });
    assert.deepEqual([r.reason, r.done], ['complete', 30]);
    const a = r.accounts.find(x => x.name === 'a');
    assert.equal(a.status, 'limit'); assert.ok(a.made >= 4 && a.made <= 8, `a stopped soon after the refusals began (made ${a.made})`);
  });

  await test('"Permission denied" and the Google login is really gone = logged out', async () => {
    const dir = makeJob('signin-gone', Array.from({ length: 9 }, (_, k) => ({ i: k + 1, prompt: `scene ${k + 1}` })));
    const r = await images.generateImages(dir, { ...quiet, chunk: 3, fakeAccounts: { a: { signinAfter: 3, signinTimes: 99, goneAfterSignin: true } } });
    assert.deepEqual([r.reason, r.done, r.accounts[0].status], ['needs_login', 3, 'logged_out']);
  });

  await test('Google "unusual traffic" page = the whole run stops at once, no other account is tried', async () => {
    assert.ok(require('./browser.js').isBlockedUrl('https://www.google.com/sorry/index?continue=https://gemini.google.com/app'));
    assert.ok(require('./browser.js').isBlockedUrl('https://www.google.com.pk/sorry/index?q=1'));
    assert.ok(!require('./browser.js').isBlockedUrl('https://gemini.google.com/share/5d7cb64e5809'));
    const dir = makeJob('blocked', Array.from({ length: 40 }, (_, k) => ({ i: k + 1, prompt: `scene ${k + 1}` })));
    const r = await images.generateImages(dir, { ...quiet, parallel: 1, fakeAccounts: { a: { blocked: true }, b: {} } });
    assert.deepEqual([r.reason, r.done], ['blocked', 0]);
    assert.match(r.message, /unusual traffic/);
    assert.equal(r.accounts.find(x => x.name === 'b').made, 0, 'b was not tried after the block');
  });

  await test('a logged-out account is skipped, the other one does the work', async () => {
    const dir = makeJob('loggedout', prompts.slice(0, 3));
    const r = await images.generateImages(dir, { ...quiet, fakeAccounts: { gone: { loggedOut: true }, ok: {} } });
    assert.equal(r.reason, 'complete');
    assert.equal(r.accounts.find(a => a.name === 'gone').status, 'logged_out');
  });

  await test('a refused prompt is given up after 2 tries and skipped next time', async () => {
    const dir = makeJob('refused', [{ i: 1, prompt: 'fine one' }, { i: 2, prompt: 'bad one [fail:blocked]' }, { i: 3, prompt: 'fine two' }]);
    const r = await images.generateImages(dir, quiet);
    assert.equal(r.reason, 'prompts_failed'); assert.equal(r.done, 2);
    assert.deepEqual(r.failed.map(f => [f.file, f.reason]), [['img_2.png', 'blocked']]);
    const r2 = await images.generateImages(dir, quiet);                 // not tried again
    assert.equal(r2.made, 0); assert.equal(r2.reason, 'prompts_failed');
    const st = JSON.parse(fs.readFileSync(path.join(dir, 'images', 'state.json'), 'utf8'));
    assert.equal(st.failed['2'].tries, 2);
  });

  await test('multiple mode names and a vertical canvas', async () => {
    const dir = makeJob('multi', [{ i: 3, sub: 0, prompt: 'a' }, { i: 3, sub: 1, prompt: 'b' }, { i: 5, sub: 0, prompt: 'c' }], { canvas: { width: 1080, height: 1920 }, images: { mode: 'multiple' } });
    const r = await images.generateImages(dir, quiet);
    assert.equal(r.reason, 'complete');
    for (const f of ['img_3_0.png', 'img_3_1.png', 'img_5_0.png']) { const s = pngSize(path.join(dir, 'images', f)); assert.ok(s.h > s.w, 'portrait'); }
  });

  await test('one run per job: a second run at the same time is refused', async () => {
    const dir = makeJob('busy', prompts.slice(0, 2));
    fs.mkdirSync(path.join(dir, 'images'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'images', '.lock'), JSON.stringify({ pid: process.ppid }));   // a live process
    const r = await images.generateImages(dir, quiet);
    assert.equal(r.reason, 'busy');
  });

  await test('accounts only busy with other work of the tool are waited for; logged-out ones are not', async () => {
    // 30 Nov 2026: the plan part held both accounts for a moment and the images part stopped at once with 0 images.
    const lines = [];
    const t0 = Date.now();
    const r = await images.generateImages(makeJob('busywait', prompts.slice(0, 3)), { ...quiet, log: l => lines.push(l), busyWaitSec: 4, fakeAccounts: { a: { busyFor: 500 }, b: { busyFor: 500 } } });
    assert.equal(r.reason, 'complete'); assert.equal(r.made, 3);
    assert.ok(Date.now() - t0 >= 400, 'waited for the busy accounts');
    assert.ok(lines.some(l => /busy with other work/.test(l)));
    const r2 = await images.generateImages(makeJob('busytimeout', prompts.slice(0, 2)), { ...quiet, busyWaitSec: 1, fakeAccounts: { a: { busyFor: 60000 } } });
    assert.equal(r2.reason, 'incomplete'); assert.equal(r2.made, 0); assert.match(r2.message, /stayed busy/);
    const t1 = Date.now();
    const r3 = await images.generateImages(makeJob('busygone', prompts.slice(0, 2)), { ...quiet, fakeAccounts: { a: { busyFor: 60000, loggedOut: true } } });
    assert.equal(r3.reason, 'needs_login'); assert.ok(Date.now() - t1 < 1000, 'no waiting for a logged-out account');
  });

  await test('missing prompts file and missing job give clear errors', async () => {
    const dir = path.join(ROOT, 'empty'); fs.mkdirSync(dir);
    await assert.rejects(images.generateImages(dir, quiet), /plan\/prompts\.json is missing/);
    await assert.rejects(images.generateImages(path.join(ROOT, 'nope'), quiet), /Job folder not found/);
  });

  fs.rmSync(ROOT, { recursive: true, force: true });
  console.log(`\nPASS: ${n} tests (fake engine, no browser, no account, no cost)`);
})().catch(e => { console.error('FAIL:', e.stack || e.message); console.error(`(test files kept in ${ROOT})`); process.exit(1); });
