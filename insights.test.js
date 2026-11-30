'use strict';
// insights.js: what the logs and status files say, counted per video and per period. Free and offline: it only reads
// made-up job folders in a temp folder (log lines in the real format) and writes made-up ledger files there.
//   node insights.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ins = require('./insights.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-insights-test-'));
const jobs = path.join(tmp, 'jobs'), ledger = path.join(tmp, 'insights');
const NOW = new Date(2026, 10, 30, 12, 0, 0).getTime();                       // 30 Nov 2026, 12:00 (local, like the logs)
const T = (d, h, m, s) => `2026-11-${String(d).padStart(2, '0')} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
const iso = (y, mo, d, h, mi, s) => new Date(y, mo - 1, d, h, mi, s).toISOString();

function job(id, { status, input = {}, log = [] }) {
  const dir = path.join(jobs, id); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ id, dir, steps: {}, warnings: [], ...status }));
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify(input));
  fs.writeFileSync(path.join(dir, 'log.txt'), log.join('\n') + '\n');
  return dir;
}
const step = (state, note) => ({ label: state, state, note, pct: 100 });

// alpha: 29 Nov, a full run (avatar + pictures + stock), then a "redo" of the render 15 minutes later
const alpha = job('20261129-100000-alpha-aaaa', {
  status: {
    state: 'done', created: iso(2026, 11, 29, 10, 0, 0), finished: iso(2026, 11, 29, 10, 20, 9), video: { name: '20261129-100000-alpha-aaaa.mp4' },
    steps: { avatar: step('done', '5 of 5 avatar clips, 2 HeyGen credits'), render: step('done', '0:57 video, 1920x1080, 4 small notes in log.txt') },
    warnings: ['Stock data: 1 of 3 clips. The mix came out as avatar 49% / images 51% / stock 0% (asked avatar 50% / images 25% / stock 25%).'],
    cost: { items: [{ step: 'voice', paid: false, amount: 'free' }] },
  },
  input: { title: 'Alpha video', ratio: { avatar: 50, images: 25, stock: 25 } },
  log: [
    `${T(29, 10, 0, 0)} [job] new job: own recording, mix avatar 50 / images 25 / stock 25`,
    `${T(29, 10, 0, 0)} [job] started (yes given for: voice, plan, images, stock, avatar, render)`,
    `${T(29, 10, 0, 8)} [job] voice: done, 0:57 of voice, 19 caption lines`,
    `${T(29, 10, 0, 10)} [plan] ai: 4 calls, 617 tokens in, 244 out, about $0.02 (the Gmail accounts and the Gemini key are free)`,
    `${T(29, 10, 0, 34)} [job] plan: done, 12 parts: 5 avatar, 4 images, 3 stock`,
    ...['acc1', 'acc1', 'acc1', 'acc2', 'acc2'].map((a, i) => `${T(29, 10, 0, 40 + i)} [images] Made img_${i}.png (1376x768) with account "${a}"  [${i + 1}/5]`),
    `${T(29, 10, 1, 4)} [job] images: done, 5 of 5 images`,
    ...[1, 2, 3].map(i => `${T(29, 10, 1, 10 + i)} [stock] Envato: licensing to the active workspace`),
    `${T(29, 10, 1, 20)} [stock] AI check: 15 looked at, 7 BAD, 5 slot(s) made again, 2 without a clip, $0.01`,
    `${T(29, 10, 2, 18)} [job] avatar: done, 5 of 5 avatar clips, 2 HeyGen credits`,
    `${T(29, 10, 5, 17)} [stock] clips by source: Envato 1, YouTube 0, Dailymotion 0, Apify 0, Pexels 0, Pixabay 0; pictures used for 2 slot(s)`,
    `${T(29, 10, 5, 18)} [job] stock: warning, 1 of 3 clips. 2 stock parts had no matching clip.`,
    `${T(29, 10, 5, 35)} [job] render: done, 0:57 video, 1920x1080, 4 small notes in log.txt`,
    `${T(29, 10, 5, 35)} [job] done: Your video is ready. 1 note`,
    `${T(29, 10, 20, 0)} [job] redo: render again; the other steps are kept`,
    `${T(29, 10, 20, 0)} [job] started (yes given for: voice, plan, images, stock, avatar)`,
    `${T(29, 10, 20, 9)} [job] render: done, 0:57 video, 1920x1080, 4 small notes in log.txt`,
    `${T(29, 10, 20, 9)} [job] done: Your video is ready. 1 note`,
  ],
});
// beta: today, no avatar, 10 minutes of video, no title (the folder name is prettified)
job('20261130-090000-beta-test-bbbb', {
  status: {
    state: 'done', created: iso(2026, 11, 30, 9, 0, 0), finished: iso(2026, 11, 30, 9, 8, 23), video: { name: '20261130-090000-beta-test-bbbb.mp4' },
    steps: { avatar: step('skipped', 'no avatar parts in this mix'), stock: step('done', '44 of 48 clips'), render: step('done', '10:00 video, 1920x1080') },
    cost: { items: [{ step: 'voice', paid: true, amount: 'about 1,151 credits' }] },
  },
  input: { ratio: { avatar: 0, images: 50, stock: 50 } },
  log: [`${T(30, 9, 0, 0)} [job] started (yes given for: voice)`, `${T(30, 9, 8, 23)} [job] done: Your video is ready.`],
});
// gamma: 28 Nov, failed in the avatar step: the credits it may have used are NOT known (null, never 0)
job('20261128-120000-gamma-cccc', {
  status: { state: 'failed', created: iso(2026, 11, 28, 12, 0, 0), finished: iso(2026, 11, 28, 12, 3, 0), steps: { avatar: step('failed', '') } },
  input: { title: 'Gamma', ratio: { avatar: 50, images: 50, stock: 0 } },
  log: [`${T(28, 12, 0, 0)} [job] started (yes given for: voice)`, `${T(28, 12, 3, 0)} [job] failed: HeyGen did not answer`],
});
// delta: being made now (a status file that says running)
job('20261130-110000-delta-dddd', { status: { state: 'running', created: iso(2026, 11, 30, 11, 0, 0) }, log: [`${T(30, 11, 0, 0)} [job] started (yes given for: voice)`] });
// old: 41 days ago
job('20261020-100000-old-eeee', {
  status: { state: 'done', created: iso(2026, 10, 20, 10, 0, 0), finished: iso(2026, 10, 20, 10, 1, 0), steps: { render: step('done', '1:02:15 video, 1920x1080') } },
  input: { ratio: { avatar: 0, images: 100, stock: 0 } },
  log: [`2026-10-20 10:00:00 [job] started (yes given for: voice)`, `2026-10-20 10:01:00 [job] done: Your video is ready.`],
});
// a folder that is not a video, and a file
fs.mkdirSync(path.join(jobs, 'junk')); fs.writeFileSync(path.join(jobs, 'junk', 'status.json'), '{{{ not json'); fs.writeFileSync(path.join(jobs, 'readme.txt'), 'hello');

const listing = dir => fs.readdirSync(dir, { recursive: true }).map(f => `${f}:${fs.statSync(path.join(dir, f)).mtimeMs}:${fs.statSync(path.join(dir, f)).size}`).sort();
let pass = 0;
const ok = (name, fn) => { try { fn(); pass++; console.log(`ok   ${name}`); } catch (e) { console.log(`FAIL ${name}: ${e.message.split('\n').slice(0, 6).join(' / ')}`); process.exitCode = 1; } };
const live = states => id => states[id];

try {
  const before = listing(jobs);
  const n = ins.sync(jobs, ledger);
  ok('sync: one record per video, the junk folder and the file are skipped, and no job folder is changed', () => {
    assert.strictEqual(n, 5); assert.deepStrictEqual(fs.readdirSync(ledger).sort(), ['20261020-100000-old-eeee.json', '20261128-120000-gamma-cccc.json', '20261129-100000-alpha-aaaa.json', '20261130-090000-beta-test-bbbb.json', '20261130-110000-delta-dddd.json']);
    assert.deepStrictEqual(listing(jobs), before);
  });
  ok('sync: a second look with nothing changed does nothing; a changed log is taken again', () => {
    assert.strictEqual(ins.sync(jobs, ledger), 0);
    fs.appendFileSync(path.join(alpha, 'log.txt'), `${T(29, 10, 21, 0)} [stock] Envato: licensing to the active workspace\n`);
    assert.strictEqual(ins.sync(jobs, ledger), 1);
  });
  const rec = JSON.parse(fs.readFileSync(path.join(ledger, '20261129-100000-alpha-aaaa.json'), 'utf8'));
  ok('a video is counted from its log: time to make from the last start to ready, step by step', () => {
    assert.strictEqual(rec.makeSeconds, 335);                                                    // the redo 15 minutes later changes nothing
    assert.deepStrictEqual(rec.stepsReady, { voice: 8, plan: 34, images: 64, avatar: 138, stock: 318, render: 335 });
    assert.strictEqual(rec.made, iso(2026, 11, 29, 10, 5, 35)); assert.strictEqual(rec.redone, true);
    assert.strictEqual(rec.videoSeconds, 57);
  });
  ok('a video is counted from its log: credits, dollars, pictures per account, clips, downloads, mix', () => {
    assert.strictEqual(rec.heygenCredits, 2); assert.strictEqual(rec.planUsd, 0.02); assert.strictEqual(rec.stockUsd, 0.01); assert.strictEqual(rec.aiCalls, 4);
    assert.deepStrictEqual([rec.images, rec.imagesByAccount], [5, { acc1: 3, acc2: 2 }]);
    assert.deepStrictEqual([rec.clipsMade, rec.clipsWanted, rec.avatarClips, rec.envatoDownloads], [1, 3, 5, 4]);
    assert.deepStrictEqual([rec.asked, rec.cameOut, rec.notes, rec.title, rec.name], [{ avatar: 50, images: 25, stock: 25 }, { avatar: 49, images: 51, stock: 0 }, 1, 'Alpha video', '20261129-100000-alpha-aaaa.mp4']);
    assert.strictEqual(rec.voiceCredits, 0);                                                      // a free voice
    assert.deepStrictEqual([rec.bySource.envato, rec.bySource.youtube, rec.pictureSlots], [1, 0, 2]);   // clips by source
  });
  const beta = JSON.parse(fs.readFileSync(path.join(ledger, '20261130-090000-beta-test-bbbb.json'), 'utf8'));
  const gamma = JSON.parse(fs.readFileSync(path.join(ledger, '20261128-120000-gamma-cccc.json'), 'utf8'));
  ok('credits: no avatar in the mix is 0; a failed avatar step is not known (null); a paid voice shows the price shown before; the title is made from the folder', () => {
    assert.strictEqual(beta.heygenCredits, 0); assert.strictEqual(gamma.heygenCredits, null); assert.strictEqual(beta.voiceCredits, 1151);
    assert.strictEqual(beta.title, 'beta test'); assert.strictEqual(beta.videoSeconds, 600); assert.strictEqual(beta.makeSeconds, 503);
    assert.deepStrictEqual([beta.clipsMade, beta.clipsWanted], [44, 48]);
  });

  const week = ins.report(jobs, ledger, { range: '7', now: NOW, state: live({ '20261130-110000-delta-dddd': 'stopped' }) });
  ok('7 days: two videos, one problem, one stopped; the old video and nothing else is left out; money stays apart', () => {
    assert.deepStrictEqual([week.range, week.totals.videos, week.totals.problems, week.totals.stopped, week.totals.running], ['7', 2, 1, 1, 0]);
    assert.deepStrictEqual([week.totals.heygenCredits, week.totals.voiceCredits, week.totals.planUsd, week.totals.stockUsd], [2, 1151, 0.02, 0.01]);
    assert.deepStrictEqual([week.totals.videoSeconds, week.totals.makeSeconds, week.totals.avgMakeSeconds], [657, 838, 419]);
    assert.strictEqual(week.totals.workPerVideoMinute, Math.round((838 / 657) * 10) / 10);
    assert.deepStrictEqual([week.totals.images, week.totals.avatarClips, week.totals.clipsMade, week.totals.clipsWanted, week.totals.envatoDownloads], [5, 5, 45, 51, 4]);
  });
  ok('7 days: one row per day with zeros, oldest first, today last; the day of each video is its own', () => {
    assert.deepStrictEqual(week.days.map(d => d.day), ['2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30']);
    assert.deepStrictEqual(week.days.map(d => d.videos), [0, 0, 0, 0, 0, 1, 1]);
    assert.deepStrictEqual(week.days[5], { day: '2026-11-29', videos: 1, videoSeconds: 57, heygenCredits: 2 });
  });
  ok('7 days: time per step, pictures per account, and the videos newest first with their own numbers', () => {
    assert.deepStrictEqual(week.steps.map(s => `${s.step}:${s.avgSeconds}:${s.videos}`), ['voice:8:1', 'plan:34:1', 'images:64:1', 'avatar:138:1', 'stock:318:1', 'render:335:1']);
    assert.deepStrictEqual(week.accounts, [{ account: 'acc1', images: 3 }, { account: 'acc2', images: 2 }]);
    assert.deepStrictEqual(week.videos.map(v => [v.title, v.state]), [['delta', 'stopped'], ['beta test', 'done'], ['Alpha video', 'done'], ['Gamma', 'failed']]);
    assert.strictEqual(week.videos.find(v => v.title === 'Gamma').heygenCredits, null);
  });
  ok('time by video length: a short and a medium video are never averaged together, and each video carries when its steps were ready', () => {
    assert.deepStrictEqual(week.lengths, [
      { key: 'short', label: 'Under 3 minutes', videos: 1, avgVideoSeconds: 57, avgMakeSeconds: 335, fastestSeconds: 335, slowestSeconds: 335 },
      { key: 'medium', label: '3 to 20 minutes', videos: 1, avgVideoSeconds: 600, avgMakeSeconds: 503, fastestSeconds: 503, slowestSeconds: 503 }]);
    assert.deepStrictEqual(week.videos.find(v => v.title === 'Alpha video').stepsReady, { voice: 8, plan: 34, images: 64, avatar: 138, stock: 318, render: 335 });
    assert.deepStrictEqual(week.videos.find(v => v.title === 'beta test').stepsReady, {});
  });
  const today = ins.report(jobs, ledger, { range: 'today', now: NOW, state: live({ '20261130-110000-delta-dddd': 'running' }) });
  ok('today: only the video made today, and the one being made now is running', () => {
    assert.deepStrictEqual([today.totals.videos, today.totals.problems, today.totals.running, today.days.length], [1, 0, 1, 1]);
    assert.strictEqual(today.totals.heygenCredits, 0);
  });
  const all = ins.report(jobs, ledger, { range: 'all', now: NOW });
  const month = ins.report(jobs, ledger, { range: '30', now: NOW });
  const odd = ins.report(jobs, ledger, { range: 'banana', now: NOW });
  ok('30 days leaves the 41-day-old video out, "all" has it (with its 1:02:15 length); an unknown range is 30 days', () => {
    assert.strictEqual(month.totals.videos, 2); assert.strictEqual(all.totals.videos, 3); assert.strictEqual(odd.range, '30');
    assert.strictEqual(all.videos.find(v => v.title === 'old').videoSeconds, 3735);
    assert.strictEqual(all.days[0].day, '2026-10-20'); assert.strictEqual(all.days.at(-1).day, '2026-11-30');
    assert.deepStrictEqual(all.lengths.map(g => [g.key, g.videos, g.avgMakeSeconds]), [['short', 1, 335], ['medium', 1, 503], ['long', 1, 60]]);
  });
  ok('a running video whose folder is gone reads stopped, not running', () => {
    fs.rmSync(path.join(jobs, '20261130-110000-delta-dddd'), { recursive: true });
    const r = ins.report(jobs, ledger, { range: '7', now: NOW, state: live({}) });
    assert.deepStrictEqual([r.totals.running, r.totals.stopped], [0, 1]);
  });
  ok('a video whose working folder was deleted still counts, marked gone, and a video with a folder is not', () => {
    ins.snapshotJob(alpha, ledger);                                  // what "Move to folder" does just before it deletes the folder
    fs.rmSync(alpha, { recursive: true });
    const r = ins.report(jobs, ledger, { range: '7', now: NOW });
    const a = r.videos.find(v => v.title === 'Alpha video'), b = r.videos.find(v => v.title === 'beta test');
    assert.deepStrictEqual([r.totals.videos, a.gone, a.heygenCredits, b.gone], [2, true, 2, false]);
  });
  ok('no ledger and no jobs at all: an empty, well-formed answer, with nothing made up', () => {
    const r = ins.report(path.join(tmp, 'none'), path.join(tmp, 'none2'), { range: 'all', now: NOW });
    assert.deepStrictEqual([r.ok, r.totals.videos, r.totals.heygenCredits, r.totals.voiceCredits, r.totals.avgMakeSeconds, r.totals.workPerVideoMinute, r.videos, r.accounts, r.steps], [true, 0, null, null, null, null, [], [], []]);
    assert.ok(r.days.length >= 1); assert.deepStrictEqual(r.lengths, []);
  });
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(`insights: ${pass} checks passed${process.exitCode ? ', some FAILED' : ''}`);
