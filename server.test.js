'use strict';
// server.js: who may read or remove a saved key (the API keys page), the AI list, and the ego lite status route.
// Free and offline: the server runs on a spare port with an empty data folder and a made-up key.
//   node server.test.js
const { spawn } = require('child_process');
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 4896, KEY = 'made-up-key-for-this-test-7890';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-server-test-'));
fs.writeFileSync(path.join(tmp, '.env'), `PIXABAY_API_KEY=${KEY}\n`);
// two videos "left running" by a tool that was closed: one 1 minute ago, one 3 days ago (the server must go on with the first only)
for (const [id, ago] of [['20261129-000000-resume-fresh-aaaa', 60e3], ['20261126-000000-resume-old-bbbb', 3 * 86400e3]]) {
  const d = path.join(tmp, 'jobs', id); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'status.json'), JSON.stringify({ id, dir: d, state: 'running', steps: {}, approved: {}, updated: new Date(Date.now() - ago).toISOString() }));
  fs.writeFileSync(path.join(d, 'input.json'), JSON.stringify({ mode: 'recording', script: '', recording: path.join(tmp, 'no-such-recording.mp3'), voice: {}, ratio: { avatar: 0, images: 100, stock: 0 } }));
}
// HG_SOUND_CMD: the "player" is node itself, which fails on a .wav in silence, so no test ever rings this computer's speakers
const env = { ...process.env, HG_PORT: String(PORT), HG_DATA_DIR: tmp, HG_ENV_FILE: path.join(tmp, '.env'), HG_EGO: 'off', HG_NO_WINDOWS: '1', HG_SOUND_CMD: process.execPath };   // HG_EGO off: the same answer on every computer
for (const k of Object.keys(env)) if (/_API_(KEY|TOKEN)$/.test(k)) delete env[k];   // no real key of this computer reaches the test

const ask = (method, route, { body, headers = {}, port = PORT } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: route, method, headers: { 'Content-Type': 'application/json', ...headers } }, res => {
    let text = '';
    res.on('data', d => { text += d; }).on('end', () => { let json = {}; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, text, json }); });
  });
  req.on('error', reject);
  req.end(body ? JSON.stringify(body) : undefined);
});
const reveal = (name, headers) => ask('POST', '/api/keys/reveal', { body: { name }, headers });

(async () => {
  const server = spawn(process.execPath, [path.join(__dirname, 'server.js')], { env, stdio: 'ignore' });
  let pass = 0;
  const extraServers = [], extraDirs = [];       // the sound checks start their own servers
  const ok = (name, fn) => { try { fn(); pass++; console.log(`ok   ${name}`); } catch (e) { console.log(`FAIL ${name}: ${e.message.split('\n')[0]}`); process.exitCode = 1; } };
  try {
    let list = null;
    for (let i = 0; i < 50 && !list; i++) { list = await ask('GET', '/api/keys').catch(() => null); if (!list) await new Promise(r => setTimeout(r, 200)); }
    assert.ok(list, 'the server did not start');
    const OWN = `http://127.0.0.1:${PORT}`;

    ok('the key list says a key is saved, with its last 4 characters and never the key', () => {
      assert.deepStrictEqual(list.json.keys.PIXABAY_API_KEY, { set: true, last4: KEY.slice(-4) });
      assert.ok(!list.text.includes(KEY));
    });
    const own = await reveal('PIXABAY_API_KEY', { Origin: OWN });
    ok('the tool\'s own screen gets the saved key', () => { assert.strictEqual(own.status, 200); assert.deepStrictEqual(own.json, { ok: true, value: KEY }); });
    const local = await reveal('PIXABAY_API_KEY', { Host: `localhost:${PORT}`, Origin: `http://localhost:${PORT}` });
    ok('the screen opened as localhost gets it too', () => assert.strictEqual(local.json.value, KEY));
    const node = await reveal('PIXABAY_API_KEY');
    ok('a program on this computer (no Origin) gets it', () => assert.strictEqual(node.json.value, KEY));
    for (const [who, headers] of [
      ['a web site', { Origin: 'https://example.com' }],
      ['another page on this computer', { Origin: 'http://127.0.0.1:3000' }],
      ['a page with no origin of its own', { Origin: 'null' }],
      ['a web site that points its own name at 127.0.0.1', { Host: `example.com:${PORT}`, Origin: `http://example.com:${PORT}` }],
      ['the same trick without an Origin', { Host: `example.com:${PORT}` }],
    ]) {
      const r = await reveal('PIXABAY_API_KEY', headers);
      ok(`${who} is refused and gets no key`, () => { assert.strictEqual(r.status, 403); assert.strictEqual(r.json.ok, false); assert.ok(!r.text.includes(KEY)); });
    }
    const none = await reveal('PEXELS_API_KEY', { Origin: OWN });
    ok('a key that is not saved says so', () => assert.deepStrictEqual(none.json, { ok: false, message: 'No key saved yet.' }));
    const bad = await reveal('PATH', { Origin: OWN });
    ok('only the tool\'s own key names can be asked for', () => { assert.strictEqual(bad.status, 400); assert.ok(!('value' in bad.json)); });
    const ego = await ask('GET', '/api/ego/status');
    ok('ego lite: the status answers, and never sends a file path of this computer', () => { assert.strictEqual(ego.status, 200); assert.deepStrictEqual([ego.json.ok, ego.json.installed, ego.json.ready], [true, false, false]); assert.ok(!('path' in ego.json)); assert.ok(ego.json.note && ego.json.site); });
    // A finished video is sent in parts when the player asks, so it can jump forward
    fs.mkdirSync(path.join(tmp, 'videos'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'videos', 'clip.mp4'), '0123456789');
    const part = (range) => new Promise((resolve, reject) => { const r = http.request({ host: '127.0.0.1', port: PORT, path: '/videos/clip.mp4', headers: range ? { Range: range } : {} }, res => { let t = ''; res.on('data', d => { t += d; }).on('end', () => resolve({ status: res.statusCode, text: t, h: res.headers })); }); r.on('error', reject); r.end(); });
    const whole = await part(''), two = await part('bytes=0-1'), rest = await part('bytes=7-'), tail3 = await part('bytes=-3'), past = await part('bytes=50-60'), junk = await part('bytes=abc');
    ok('a video: the whole file says its size and that parts can be asked for', () => { assert.strictEqual(whole.status, 200); assert.strictEqual(whole.text, '0123456789'); assert.deepStrictEqual([whole.h['accept-ranges'], whole.h['content-length']], ['bytes', '10']); });
    ok('a video: a part is answered as a part (the player can jump forward)', () => { assert.deepStrictEqual([two.status, two.text, two.h['content-range'], two.h['content-length']], [206, '01', 'bytes 0-1/10', '2']); assert.deepStrictEqual([rest.status, rest.text, rest.h['content-range']], [206, '789', 'bytes 7-9/10']); assert.deepStrictEqual([tail3.status, tail3.text], [206, '789']); });
    ok('a video: a part outside the file, or a broken request, is refused with the file size', () => { assert.deepStrictEqual([past.status, past.h['content-range'], junk.status], [416, 'bytes */10', 416]); });
    // My clips: any folder can be chosen, by the tool's own screen only (the folder window itself is never opened here)
    const mine = path.join(tmp, 'holiday clips'); fs.mkdirSync(mine);
    const first = await ask('GET', '/api/my-clips');
    ok('my clips: the folder starts as the tool\'s own, empty', () => { assert.strictEqual(first.json.dir, path.join(tmp, 'my-clips')); assert.deepStrictEqual([first.json.count, first.json.indexed, first.json.indexing], [0, 0, null]); });
    const chosen = await ask('POST', '/api/my-clips/choose', { body: { dir: mine }, headers: { Origin: OWN } });
    ok('my clips: a folder sent by the screen is taken and remembered', () => { assert.strictEqual(chosen.json.ok, true); assert.strictEqual(chosen.json.dir, mine); assert.strictEqual(JSON.parse(fs.readFileSync(path.join(tmp, 'my-clips.json'), 'utf8')).dir, mine); });
    const gone = await ask('POST', '/api/my-clips/choose', { body: { dir: path.join(tmp, 'no such folder') }, headers: { Origin: OWN } });
    ok('my clips: a folder that does not exist is refused, and the path is asked for', () => { assert.strictEqual(gone.status, 400); assert.strictEqual(gone.json.needPath, true); });
    const outside = await ask('POST', '/api/my-clips/choose', { body: { dir: tmp }, headers: { Origin: 'https://example.com' } });
    const outside2 = await ask('POST', '/api/my-clips/index', { body: {}, headers: { Origin: 'https://example.com' } });
    ok('my clips: a web site can neither choose the folder nor start the AI on it', () => { assert.deepStrictEqual([outside.status, outside2.status], [403, 403]); assert.strictEqual((JSON.parse(fs.readFileSync(path.join(tmp, 'my-clips.json'), 'utf8'))).dir, mine); });
    const start = await ask('POST', '/api/my-clips/index', { body: {}, headers: { Origin: OWN } });
    let after = null;
    for (let i = 0; i < 40; i++) { after = await ask('GET', '/api/my-clips'); if (!after.json.indexing) break; await new Promise(r => setTimeout(r, 150)); }
    ok('my clips: an empty folder is done at once, with a plain sentence', () => { assert.strictEqual(start.json.started, true); assert.strictEqual(after.json.indexing, null); assert.deepStrictEqual(after.json.last, { ok: true, message: '0 of 0 clips are described.' }); });
    // The folder for finished videos: chosen by the tool's own screen only, and it can be taken away again
    const out0 = await ask('GET', '/api/output-folder');
    const outSet = await ask('POST', '/api/output-folder', { body: { dir: mine }, headers: { Origin: OWN } });
    const outWeb = await ask('POST', '/api/output-folder', { body: { dir: tmp }, headers: { Origin: 'https://example.com' } });
    const outBad = await ask('POST', '/api/output-folder', { body: { dir: path.join(tmp, 'no such folder') }, headers: { Origin: OWN } });
    const out1 = await ask('GET', '/api/output-folder');
    const outClear = await ask('POST', '/api/output-folder', { body: { clear: true }, headers: { Origin: OWN } });
    ok('videos folder: none at first; the screen\'s choice is kept; a web site or a missing folder changes nothing', () => { assert.strictEqual(out0.json.dir, ''); assert.strictEqual(outSet.json.dir, mine); assert.deepStrictEqual([outWeb.status, outBad.status], [403, 400]); assert.strictEqual(out1.json.dir, mine); });
    ok('videos folder: it can be taken away again', () => assert.deepStrictEqual(outClear.json, { ok: true, dir: '' }));
    // A video left running by a closed tool goes on by itself when the server starts, once, and only a recent one
    let fresh = '', old = '';
    for (let i = 0; i < 40 && !/resumed after the tool was restarted/.test(fresh); i++) {
      try { fresh = fs.readFileSync(path.join(tmp, 'jobs', '20261129-000000-resume-fresh-aaaa', 'log.txt'), 'utf8'); } catch { /* not yet */ }
      await new Promise(r => setTimeout(r, 150));
    }
    try { old = fs.readFileSync(path.join(tmp, 'jobs', '20261126-000000-resume-old-bbbb', 'log.txt'), 'utf8'); } catch { /* never started: no log */ }
    ok('resume: a video left running a minute ago goes on by itself when the server starts', () => assert.match(fresh, /resumed after the tool was restarted/));
    ok('resume: a video left running 3 days ago is not started again', () => assert.ok(!/resumed after/.test(old) && !/\[job\] started/.test(old), old.slice(0, 200)));
    // Finished videos: where they are on this computer, and "Move to folder" (the video leaves the tool)
    const vdir = path.join(tmp, 'videos'), jobs = path.join(tmp, 'jobs');
    const mine2 = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-my-videos-'));   // the user's own folder: outside the tool's data folder
    const mk = (id, state) => {
      fs.writeFileSync(path.join(vdir, `${id}.mp4`), `video of ${id}`);
      fs.mkdirSync(path.join(jobs, id, 'images'), { recursive: true });
      fs.writeFileSync(path.join(jobs, id, 'status.json'), JSON.stringify({ id, state }));
      fs.writeFileSync(path.join(jobs, id, 'images', 'img_0.png'), 'x'.repeat(5000));
    };
    mk('20261129-test-one', 'done'); mk('20261129-test-busy', 'running'); mk('20261129-test-two', 'done');
    fs.mkdirSync(path.join(vdir, 'old'), { recursive: true });   // an earlier version of video one, and one of another video
    fs.writeFileSync(path.join(vdir, 'old', '20261129-test-one-20261129T100000.mp4'), 'older one'); fs.writeFileSync(path.join(vdir, 'old', '20261129-test-two-20261129T100000.mp4'), 'older two');
    const vlist = await ask('GET', '/api/videos');
    ok('videos: the list says in which folder on this computer the videos are', () => assert.strictEqual(vlist.json.folder, vdir));
    const rev = await ask('POST', '/api/videos/reveal', { body: { name: '20261129-test-one.mp4' }, headers: { Origin: OWN } });
    const revAll = await ask('POST', '/api/videos/reveal', { headers: { Origin: OWN } });
    const revWeb = await ask('POST', '/api/videos/reveal', { body: {}, headers: { Origin: 'https://example.com' } });
    const revNo = await ask('POST', '/api/videos/reveal', { body: { name: 'nothing.mp4' }, headers: { Origin: OWN } });
    const revBad = await ask('POST', '/api/videos/reveal', { body: { name: '../.env' }, headers: { Origin: OWN } });
    ok('videos: "Show in folder" answers for the folder or a video of the list, and never for a web site', () => {
      assert.deepStrictEqual([rev.json.ok, rev.json.file], [true, path.join(vdir, '20261129-test-one.mp4')]);
      assert.deepStrictEqual([revAll.json.ok, revAll.json.folder, revAll.json.file], [true, vdir, '']);
      assert.strictEqual(revWeb.status, 403); assert.deepStrictEqual([revNo.json.ok, revBad.json.ok], [false, false]);
    });
    const one = { name: '20261129-test-one.mp4', dir: mine2 };
    const mvWeb = await ask('POST', '/api/videos/move', { body: one, headers: { Origin: 'https://example.com' } });
    const mvBusy = await ask('POST', '/api/videos/move', { body: { name: '20261129-test-busy.mp4', dir: mine2 }, headers: { Origin: OWN } });
    const mvInside = await ask('POST', '/api/videos/move', { body: { name: one.name, dir: path.join(tmp, 'jobs') }, headers: { Origin: OWN } });
    const mvBad = await ask('POST', '/api/videos/move', { body: { name: '../jobs/20261129-test-one/status.json', dir: mine2 }, headers: { Origin: OWN } });
    ok('videos: a web site, a video still being made, the tool\'s own folders and a path instead of a name move nothing', () => {
      assert.deepStrictEqual([mvWeb.status, mvBusy.status, mvInside.status, mvBad.json.ok], [403, 409, 400, false]);
      assert.ok(fs.existsSync(path.join(vdir, one.name)) && fs.existsSync(path.join(jobs, '20261129-test-one', 'images', 'img_0.png')) && fs.existsSync(path.join(jobs, '20261129-test-busy', 'status.json')));
      assert.deepStrictEqual(fs.readdirSync(mine2), []);
    });
    const mv = await ask('POST', '/api/videos/move', { body: one, headers: { Origin: OWN } });
    ok('videos: "Move to folder" puts the video in the user\'s folder, and the tool keeps nothing of it', () => {
      assert.deepStrictEqual([mv.json.ok, mv.json.movedTo], [true, path.join(mine2, one.name)]);
      assert.strictEqual(fs.readFileSync(mv.json.movedTo, 'utf8'), 'video of 20261129-test-one');
      assert.ok(!fs.existsSync(path.join(vdir, one.name)) && !fs.existsSync(path.join(jobs, '20261129-test-one')));
      assert.ok(mv.json.freedBytes >= 5000, String(mv.json.freedBytes));
      assert.ok(fs.existsSync(path.join(jobs, '20261129-test-two', 'status.json')));   // another video's files are not touched
      assert.deepStrictEqual(fs.readdirSync(path.join(vdir, 'old')), ['20261129-test-two-20261129T100000.mp4']);   // its own earlier version went too, the other video's stayed
    });
    fs.writeFileSync(path.join(mine2, '20261129-test-two.mp4'), 'another file of that name, with a different size');
    const mv2 = await ask('POST', '/api/videos/move', { body: { name: '20261129-test-two.mp4', dir: mine2 }, headers: { Origin: OWN } });
    ok('videos: a file that is already in the folder is never written over', () => {
      assert.strictEqual(mv2.json.movedTo, path.join(mine2, '20261129-test-two (2).mp4'));
      assert.strictEqual(fs.readFileSync(path.join(mine2, '20261129-test-two.mp4'), 'utf8'), 'another file of that name, with a different size');
      assert.strictEqual(fs.readFileSync(mv2.json.movedTo, 'utf8'), 'video of 20261129-test-two');
    });
    // the chosen "Finished videos" folder already has the video (saved there when it was made): no window, no second copy
    mk('20261129-test-three', 'done'); fs.writeFileSync(path.join(mine2, '20261129-test-three.mp4'), 'video of 20261129-test-three');
    await ask('POST', '/api/output-folder', { body: { dir: mine2 }, headers: { Origin: OWN } });
    const mv3 = await ask('POST', '/api/videos/move', { body: { name: '20261129-test-three.mp4' }, headers: { Origin: OWN } });
    await ask('POST', '/api/output-folder', { body: { clear: true }, headers: { Origin: OWN } });
    ok('videos: with a chosen folder no window is needed, and a video already saved there is not copied again', () => {
      assert.deepStrictEqual([mv3.json.ok, mv3.json.movedTo], [true, path.join(mine2, '20261129-test-three.mp4')]);
      assert.deepStrictEqual(fs.readdirSync(mine2).filter(f => f.includes('three')), ['20261129-test-three.mp4']);
      assert.ok(!fs.existsSync(path.join(vdir, '20261129-test-three.mp4')) && !fs.existsSync(path.join(jobs, '20261129-test-three')));
    });
    fs.rmSync(mine2, { recursive: true, force: true });
    // Insights (insights.js has its own test): the videos moved out of the tool above must still count
    const ins = await ask('GET', '/api/insights?range=all'), insOdd = await ask('GET', '/api/insights?range=banana');
    ok('insights: the answer has every part of the contract, and a video moved out of the tool still counts, marked gone', () => {
      assert.strictEqual(ins.json.ok, true);
      assert.deepStrictEqual(Object.keys(ins.json).sort(), ['accounts', 'days', 'from', 'generated', 'lengths', 'ok', 'range', 'steps', 'stockSources', 'totals', 'videos']);
      const v = ins.json.videos.find(x => x.id === '20261129-test-two');
      assert.ok(v && v.gone === true && v.state === 'done', JSON.stringify(v));
      assert.ok(fs.existsSync(path.join(tmp, 'insights', '20261129-test-two.json')));
    });
    ok('insights: an unknown range answers the 30 days', () => assert.strictEqual(insOdd.json.range, '30'));
    // A saved key can be taken out again (API keys page: the field emptied, then Save), by the tool's own screen only
    const KEY2 = 'made-up-second-key-4321';
    const put = await ask('POST', '/api/keys', { body: { name: 'PEXELS_API_KEY', value: KEY2 }, headers: { Origin: OWN } });
    const web = await ask('POST', '/api/keys', { body: { name: 'PEXELS_API_KEY', value: '' }, headers: { Origin: 'https://example.com' } });
    const still = await ask('GET', '/api/keys');
    const off = await ask('POST', '/api/keys', { body: { name: 'PEXELS_API_KEY', value: '  ' }, headers: { Origin: OWN } });
    const now = await ask('GET', '/api/keys'), envFile = fs.readFileSync(path.join(tmp, '.env'), 'utf8');
    ok('keys: a web site cannot take a saved key out', () => { assert.strictEqual(put.json.last4, '4321'); assert.strictEqual(web.status, 403); assert.strictEqual(still.json.keys.PEXELS_API_KEY.set, true); });
    ok('keys: the tool\'s own screen takes it out of the file, and the other keys stay', () => { assert.deepStrictEqual(off.json, { ok: true, removed: true, last4: '' }); assert.deepStrictEqual(now.json.keys.PEXELS_API_KEY, { set: false, last4: '' }); assert.ok(!envFile.includes('PEXELS') && envFile.includes(`PIXABAY_API_KEY=${KEY}`)); });
    const gone2 = await reveal('PEXELS_API_KEY', { Origin: OWN });
    ok('keys: a key that was taken out is not shown any more', () => assert.deepStrictEqual(gone2.json, { ok: false, message: 'No key saved yet.' }));
    // AI for prompts: Automatic (free first) is the first choice of the list
    const ai = await ask('GET', '/api/plan/providers');
    ok('AI list: Automatic first, then the four single ones; it names its order and the price of its paid last step', () => {
      assert.deepStrictEqual(ai.json.providers.map(p => p.id), ['auto', 'gemini-web', 'gemini', 'openlux', 'openrouter']);
      const first = ai.json.providers[0];
      assert.deepStrictEqual([first.keyName, first.models.length, first.models[0].id, first.models[0].label], ['', 1, '', 'Gmail accounts, then Gemini key, then OpenRouter']);
      assert.ok(first.paidUsdPer10Min > 0);
    });
    // Gmail accounts: one can be taken off the list, by the tool's own screen only
    const rmWeb = await ask('POST', '/api/gemini/accounts/remove', { body: { name: 'acc1' }, headers: { Origin: 'https://example.com' } });
    const rmNone = await ask('POST', '/api/gemini/accounts/remove', { body: { name: 'no-such-account' }, headers: { Origin: OWN } });
    ok('Gmail accounts: a web site cannot remove one, and an unknown name removes nothing', () => { assert.strictEqual(rmWeb.status, 403); assert.strictEqual(rmNone.json.ok, false); });
    const get = await ask('GET', '/api/keys/reveal?name=PIXABAY_API_KEY');
    ok('a plain link (GET) never shows a key', () => { assert.strictEqual(get.status, 404); assert.ok(!get.text.includes(KEY)); });

    // A sound when a video is ready (owner, 30 Nov 2026). The server rings with the computer's own player; here the player is a
    // script that notes the file it is given, on a second server whose videos this test changes by hand.
    const wavs = ['done', 'problem'].map(n => fs.readFileSync(path.join(__dirname, 'public', 'sounds', `${n}.wav`)).subarray(0, 4).toString());
    ok('sound: both sound files are in the tool', () => assert.deepStrictEqual(wavs, ['RIFF', 'RIFF']));
    if (process.platform === 'win32') console.log('skip the other sound checks: they use a shell script as the player');
    else {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-sound-test-')); extraDirs.push(dir2);
      const logFile = path.join(dir2, 'played.log'), player = path.join(dir2, 'player.sh');
      fs.writeFileSync(player, `#!/bin/sh\necho "$1" >> "${logFile}"\n`, { mode: 0o755 });
      const put = (id, state) => { const d = path.join(dir2, 'jobs', id); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'status.json'), JSON.stringify({ id, dir: d, state, steps: {}, approved: {}, updated: new Date().toISOString() })); };
      const played = () => { try { return fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map(f => path.basename(f)); } catch { return []; } };
      put('20261130-t1-quiet', 'done');                                                         // already finished before the tool started
      for (const n of ['t2-ready', 't3-fails', 't4-asks', 't5-stopped', 't6-while-off']) put(`20261130-${n}`, 'new');
      const P2 = PORT + 10, own2 = { Origin: `http://127.0.0.1:${P2}` }, web = { Origin: 'https://example.com' };
      const s2 = spawn(process.execPath, [path.join(__dirname, 'server.js')], { env: { ...env, HG_PORT: String(P2), HG_DATA_DIR: dir2, HG_ENV_FILE: path.join(dir2, '.env'), HG_SOUND_CMD: player, HG_SOUND_EVERY_MS: '100' }, stdio: 'ignore' });
      extraServers.push(s2);
      let up = null; for (let i = 0; i < 50 && !up; i++) { up = await ask('GET', '/api/sound', { port: P2 }).catch(() => null); if (!up) await sleep(200); }
      assert.ok(up, 'the second server did not start');
      await sleep(600);
      ok('sound: it is on at the start, and nothing rings for a video that was already finished', () => { assert.deepStrictEqual(up.json, { ok: true, on: true }); assert.deepStrictEqual(played(), []); });
      const until = async (cond, ms = 5000) => { for (let t = 0; t < ms && !cond(); t += 50) await sleep(50); };   // a busy computer starts the player late
      put('20261130-t2-ready', 'done'); await until(() => played().length >= 1); await sleep(500);
      ok('sound: a video that becomes ready rings the "ready" chime, once', () => assert.deepStrictEqual(played(), ['done.wav']));
      put('20261130-t3-fails', 'failed'); await until(() => played().length >= 2); put('20261130-t4-asks', 'needs_ok'); await until(() => played().length >= 3); await sleep(300);
      ok('sound: a video that fails, or waits for your OK, rings the lower "problem" sound', () => assert.deepStrictEqual(played(), ['done.wav', 'problem.wav', 'problem.wav']));
      put('20261130-t5-stopped', 'stopped'); await sleep(700);
      ok('sound: a video you stop yourself rings nothing', () => assert.strictEqual(played().length, 3));
      const webSet = await ask('POST', '/api/sound', { body: { on: false }, headers: web, port: P2 });
      const webTest = await ask('POST', '/api/sound/test', { headers: web, port: P2 });
      const stillOn = await ask('GET', '/api/sound', { port: P2 }); await sleep(300);
      ok('sound: a web site can neither switch it off nor make this computer ring', () => { assert.deepStrictEqual([webSet.status, webTest.status, stillOn.json.on], [403, 403, true]); assert.strictEqual(played().length, 3); });
      const off = await ask('POST', '/api/sound', { body: { on: false }, headers: own2, port: P2 });
      put('20261130-t6-while-off', 'done'); await sleep(700);
      ok('sound: switched off (kept in sound.json), a finished video rings nothing', () => {
        assert.deepStrictEqual(off.json, { ok: true, on: false });
        assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir2, 'sound.json'), 'utf8')), { on: false });
        assert.strictEqual(played().length, 3);
      });
      const on = await ask('POST', '/api/sound', { body: { on: true }, headers: own2, port: P2 }); await sleep(500);
      ok('sound: switched on again, it does not ring for what finished while it was off', () => { assert.deepStrictEqual(on.json, { ok: true, on: true }); assert.strictEqual(played().length, 3); });
      const test = await ask('POST', '/api/sound/test', { headers: own2, port: P2 }); await until(() => played().length >= 4);
      ok('sound: "Play the sound" rings the ready chime at once', () => { assert.deepStrictEqual(test.json, { ok: true }); assert.deepStrictEqual(played().slice(3), ['done.wav']); });
      const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-sound-test-')); extraDirs.push(dir3);
      const P3 = PORT + 11;
      extraServers.push(spawn(process.execPath, [path.join(__dirname, 'server.js')], { env: { ...env, HG_PORT: String(P3), HG_DATA_DIR: dir3, HG_ENV_FILE: path.join(dir3, '.env'), HG_SOUND_CMD: path.join(dir3, 'no-such-player') }, stdio: 'ignore' }));
      let up3 = null; for (let i = 0; i < 50 && !up3; i++) { up3 = await ask('GET', '/api/sound', { port: P3 }).catch(() => null); if (!up3) await sleep(200); }
      const missing = await ask('POST', '/api/sound/test', { headers: { Origin: `http://127.0.0.1:${P3}` }, port: P3 });
      ok('sound: on a computer with no player, "Play the sound" says so instead of staying silent', () => { assert.strictEqual(missing.json.ok, false); assert.match(missing.json.message, /no sound player/); });
    }
  } finally {
    for (const s of extraServers) s.kill();
    for (const d of extraDirs) fs.rmSync(d, { recursive: true, force: true });
    server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`server: ${pass} checks passed${process.exitCode ? ', some FAILED' : ''}`);
})().catch(e => { console.error(e); process.exit(1); });
