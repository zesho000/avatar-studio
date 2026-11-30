'use strict';
// Free checks of the avatar clips part (no HeyGen, no credits): estimate, the yes gate, the joined audio, the side-bar crop.
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { execFileSync } = require('child_process');
const C = require('./clips.js');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-clips-'));
  fs.mkdirSync(path.join(dir, 'plan')); fs.mkdirSync(path.join(dir, 'voice'));
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=d=10', path.join(dir, 'voice', 'voiceover.mp3')]);
  fs.writeFileSync(path.join(dir, 'input.json'), JSON.stringify({ avatar: { name: 'Test', mode: 'turbo', resolution: '1920x1080' } }));
  const tl = [{ i: 0, kind: 'avatar', start: 0, end: 3, dur: 3 }, { i: 1, kind: 'image', start: 3, end: 6, dur: 3 }, { i: 2, kind: 'avatar', start: 6, end: 10, dur: 4 }];
  fs.writeFileSync(path.join(dir, 'plan', 'timeline.json'), JSON.stringify(tl));

  assert.strictEqual(C.estimate(path.join(dir, 'nope')).note, 'counted after the plan', 'no plan yet: not called free');
  const e = C.estimate(dir);
  assert.match(e.note, /about 1 HeyGen credit from/);
  assert.deepStrictEqual([e.paid, e.seconds, e.credits], [true, 7, 1]);
  const s = C.settings(dir);
  assert.deepStrictEqual([s.name, s.mode, s.portrait], ['Test', 'turbo', false]);
  const no = await C.makeAvatarClips(dir, { allowPaid: false });
  assert.strictEqual(no.reason, 'needs_ok', 'nothing is sent to HeyGen without a yes');

  const { file, map } = await C._joinAudio(dir, tl.filter(x => x.kind === 'avatar'));
  assert.deepStrictEqual(map, [{ i: 0, from: 0, dur: 3 }, { i: 2, from: 3, dur: 4 }]);
  const secs = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]));
  assert.ok(Math.abs(secs - 7) < 0.15, `joined audio ${secs} s`);

  // a portrait picture inside a landscape frame with white bars → clips without the bars
  const out = path.join(dir, 'avatar', 'heygen_out.mp4');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=540x720:d=7', '-f', 'lavfi', '-i', 'sine=d=7',
    '-vf', 'pad=1280:720:370:0:white', '-shortest', '-pix_fmt', 'yuv420p', out]);
  await C._cutClips(dir, out, map);
  const wh = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', path.join(dir, 'avatar', 'avatar_2.mp4')]).toString().trim();
  assert.strictEqual(wh, '540,720');
  assert.ok(map.every(m => C._clipOk(dir, m)), 'both clips play at their length');
  assert.ok(!fs.readdirSync(path.join(dir, 'avatar')).some(f => f.endsWith('.part')), 'no .part file left');

  // a 0-byte clip is not "made": counted again, and cut again from the downloaded video, free (no HeyGen)
  fs.writeFileSync(path.join(dir, 'avatar', 'avatar_0.mp4'), '');
  assert.strictEqual(C.estimate(dir).seconds, 3, 'a 0-byte clip still needs making');
  fs.writeFileSync(path.join(dir, 'avatar', 'heygen_state.json'), JSON.stringify({ sentAt: Date.now(), map, url: 'x', creditsBefore: 5 }));
  const re = await C.makeAvatarClips(dir, { allowPaid: false });
  assert.ok(re.ok && C._clipOk(dir, tl[0]), 're-cut from heygen_out.mp4');

  // HeyGen's video too short for the last clip: the step fails, it never answers done
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=640x360:d=4', '-f', 'lavfi', '-i', 'sine=d=4', '-shortest', '-pix_fmt', 'yuv420p', out]);
  fs.writeFileSync(path.join(dir, 'avatar', 'avatar_2.mp4'), '');
  const short = await C.makeAvatarClips(dir, { allowPaid: false });
  assert.ok(!short.ok && /avatar clip 2/.test(short.message), short.message);
  assert.ok(!fs.existsSync(path.join(dir, 'avatar', 'avatar_2.mp4')), 'a broken clip is not left under its final name');

  // a sent video HeyGen never started: forget it only when the credits did not go down
  const est = C.estimate(dir), st = { sentAt: Date.now(), creditsBefore: 900 };
  assert.deepStrictEqual([C._notStarted(st, 900, est).clear, C._notStarted(st, 900, est).result.reason], [true, 'needs_ok']);
  assert.deepStrictEqual([C._notStarted(st, 898, est).clear, C._notStarted(st, null, est).clear], [false, false]);
  const fake = { evaluate: async () => ({ data: { items: [] } }) };
  await assert.rejects(C._waitForVideo(fake, Date.now() - 11 * 60000, () => {}), e => e.reason === 'not_started');

  // the wait grows with the footage: 20 s per second, at least 60 min, at most 6 h
  const min = m => C._waitLimitMs(m * 60) / 60000;
  assert.deepStrictEqual([min(0), min(1), min(5), min(7.5), min(15), min(30)], [60, 60, 100, 150, 300, 360]);
  assert.strictEqual(C._aliveNote(23 * 60000, 450), 'HeyGen has been making it for 23 min (7:30 of avatar footage; HeyGen usually needs 3 to 10 times that)');
  const busy = { evaluate: async () => ({ data: { items: [{ item_type: 'heygen_video', status: 'processing', created_ts: Date.now() / 1000 }] } }) };
  const notes = [];
  await assert.rejects(C._waitForVideo(busy, Date.now(), () => {}, null, { footage: 450, onNote: n => notes.push(n), timeoutMs: 60, pollMs: 10 }),
    e => e.reason === 'timeout' && /7:30 of avatar footage/.test(e.message));
  assert.ok(notes.length === 1 && /HeyGen has been making it/.test(notes[0]), 'one "still working" note, not one per poll');
  assert.match(C.estimate(dir).note, /about 1 credit per 15 s/);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('src/heygen: 20 checks passed');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
