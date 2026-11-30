#!/usr/bin/env node
'use strict';
// Free tests for the voice module: no paid call is ever made (all keys are removed from this process and the paid
// APIs are pointed at a dead local address).
//
//   node src/voice/test.js            unit tests + (if the sample files exist on this computer):
//     1. recording path on the sample voiceover (local Whisper) compared with the sample's own SRT
//     2. HeyGen path (audio placed in voice/, script known) -> captions use the script's exact words
//     3. ai33 path rebuilt from ai33 chunks that were paid for earlier (no new call)
//     4. ElevenLabs path with a fake saved chunk (no call)
//     5. the paid-call guard: a new ai33 script stops with NEEDS_OK and the cost estimate
//
// Sample files: VOICE_TEST_SAMPLE=<job folder with voice/voiceover.mp3, voice/voiceover.srt, script.txt>,
// VOICE_TEST_AI33_CACHE=<folder with chunk_01.mp3/.json, chunk_02.mp3/.json>, VOICE_TEST_URDU=<Urdu speech audio file>.
// Without them (for example in a copy of the tool outside the Remotion folder) those tests are skipped, not failed.
for (const k of ['AI33_API_KEY', 'AI33_KEY', 'ELEVENLABS_API_KEY']) delete process.env[k];
process.env.AI33_BASE_URL = 'http://127.0.0.1:9';
process.env.ELEVENLABS_BASE_URL = 'http://127.0.0.1:9';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const voice = require('./index.js');
const audio = require('./audio.js');
const ai33 = require('./ai33.js');
const elevenlabs = require('./elevenlabs.js');
const { parseSrt, buildSrt, wordsToLines, toTs } = require('./srt.js');
const { alignToScript } = require('./align.js');
const { splitScript, tokenizeScript, norm, countWords } = require('./text.js');
const U = require('./util.js');

const TOOL_ROOT = path.resolve(__dirname, '..', '..');
const REMOTION = path.resolve(TOOL_ROOT, '..');
const SAMPLE = process.env.VOICE_TEST_SAMPLE
  || path.join(REMOTION, 'heygen-studio/data/jobs/20261111-120810-test-forced-into-an-amish-marriage-2-min-016a');
const AI33_CACHE = process.env.VOICE_TEST_AI33_CACHE || path.join(REMOTION, 'Voiceovers/01_Forced_Into_An_Amish_Marriage_At');
const RUN = `voice-test-${U.stamp()}`;
const results = [];
const say = (...a) => console.log(...a);

async function test(name, fn) {
  const t0 = Date.now();
  try {
    const note = await fn();
    results.push({ name, ok: true });
    say(`  ✓ ${name}${note ? `: ${note}` : ''} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  } catch (e) {
    results.push({ name, ok: false });
    say(`  ✗ ${name}: ${e.message}`);
    if (process.env.VOICE_TEST_DEBUG) console.error(e);
  }
}
const skip = (name, why) => { results.push({ name, ok: true, skipped: true }); say(`  - ${name}: skipped (${why})`); };

// A fake API server on 127.0.0.1 (random port). handler(req, res, bodyBuffer, baseUrl)
function fakeServer(handler) {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const parts = [];
      req.on('data', d => parts.push(d));
      req.on('end', () => Promise.resolve(handler(req, res, Buffer.concat(parts), server.base)).catch(e => { res.writeHead(500); res.end(String(e.message)); }));
    });
    server.listen(0, '127.0.0.1', () => { server.base = `http://127.0.0.1:${server.address().port}`; resolve(server); });
  });
}
const sendJson = (res, obj) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

function newJob(tag, input) {
  const dir = path.join(TOOL_ROOT, 'data', 'jobs', `${RUN}-${tag}`);
  fs.mkdirSync(path.join(dir, 'voice'), { recursive: true });
  U.writeJson(path.join(dir, 'input.json'), input);
  return dir;
}
const readWordsJson = dir => JSON.parse(fs.readFileSync(path.join(dir, 'voice', 'words.json'), 'utf8'));
const quant = (arr, q) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : NaN; };

// Word error rate of heard words against reference text (both normalised).
function wer(refText, words) {
  const ref = tokenizeScript(refText).map(norm).filter(Boolean);
  const hyp = words.map(w => norm(w.w)).filter(Boolean);
  const d = Array.from({ length: ref.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= hyp.length; j++) d[0][j] = j;
  for (let i = 1; i <= ref.length; i++) {
    for (let j = 1; j <= hyp.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1));
    }
  }
  return d[ref.length][hyp.length] / ref.length;
}

// Compare our word times with reference items ({ start, end, text }: SRT lines or single words): where does each
// reference item start and end in our words? Returns absolute differences, and "late" = how much our end comes
// after the reference end (reference SRT ends are padded into the pause, so only late ends are a problem there).
function compareTimes(refItems, words) {
  const counts = refItems.map(c => tokenizeScript(c.text).length);
  const a = alignToScript(refItems.map(c => c.text).join('\n'), words, { minRatio: 0 });
  if (!a?.words || a.words.length !== counts.reduce((x, y) => x + y, 0)) throw new Error('could not line up the reference');
  const ds = [], de = [], late = [];
  let k = 0;
  refItems.forEach((c, i) => {
    if (counts[i]) {
      ds.push(Math.abs(a.words[k].start - c.start));
      const end = a.words[k + counts[i] - 1].end;
      de.push(Math.abs(end - c.end));
      late.push(end - c.end);
    }
    k += counts[i];
  });
  return {
    ratio: a.ratio, startMed: quant(ds, 0.5), startP90: quant(ds, 0.9), endMed: quant(de, 0.5), endP90: quant(de, 0.9),
    lateP90: quant(late, 0.9),
  };
}

function lineStats(srtFile) {
  const cues = parseSrt(fs.readFileSync(srtFile, 'utf8'));
  const n = cues.map(c => countWords(c.text));
  return { cues, count: cues.length, min: Math.min(...n), max: Math.max(...n), avg: n.reduce((a, b) => a + b, 0) / n.length,
    inRange: n.filter(x => x >= 4 && x <= 12).length / n.length, short: n.filter(x => x < 4).length };
}

async function main() {
  say(`\nvoice module tests (free, no paid calls) — job folders: data/jobs/${RUN}-*\n`);

  // ---------- unit tests ----------
  await test('checkKey: free key test for the API keys page', async () => {
    assert.strictEqual(await voice.checkKey('PIXABAY_API_KEY', { env: {} }), null);
    const none = await voice.checkKey('AI33_API_KEY', { env: {} });
    assert.ok(!none.ok && /no key/.test(none.message));
    const down = await voice.checkKey('ELEVENLABS_API_KEY', { env: { ELEVENLABS_API_KEY: 'x' } });   // 127.0.0.1:9
    assert.ok(!down.ok && down.message, 'an unreachable service must give ok:false with a message');
    const server = require('http').createServer((q, s) => {
      s.setHeader('content-type', 'application/json');
      const k = q.headers['xi-api-key'];
      if (q.url === '/v1/credits' && (k === 'good' || k === 'empty')) s.end(`{"success":true,"credits":${k === 'good' ? 1234 : 3}}`);
      else { s.statusCode = 401; s.end('{"success":false,"message":"Unauthorized or not enough credits"}'); }
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    process.env.AI33_BASE_URL = `http://127.0.0.1:${server.address().port}`;
    try {
      const good = await voice.checkKey('AI33_API_KEY', { env: { AI33_API_KEY: 'good' } });
      assert.ok(good.ok && /1,234 credits left/.test(good.message), good.message);
      const bad = await voice.checkKey('AI33_API_KEY', { env: { AI33_KEY: 'wrong' } });
      assert.ok(!bad.ok && /refused/.test(bad.message) && !bad.message.includes('wrong'), bad.message);
      // a TTS 401 "Unauthorized or not enough credits": empty account -> NO_CREDITS, wrong key -> KEY_BAD
      const job = newJob('ai33-401', { mode: 'script', script: 'A short test line for the empty account.', voice: { provider: 'ai33' } });
      await assert.rejects(voice.makeVoice(job, { allowPaid: true, keys: { AI33_API_KEY: 'empty' } }), e => e.code === 'AI33_NO_CREDITS' && /3 credits/.test(e.message));
      await assert.rejects(voice.makeVoice(job, { allowPaid: true, keys: { AI33_API_KEY: 'wrong' } }), e => e.code === 'AI33_KEY_BAD');
      return good.message;
    } finally { server.close(); process.env.AI33_BASE_URL = 'http://127.0.0.1:9'; }
  });

  await test('eachLimit: chunks a few at a time, nothing new after an error', async () => {
    let running = 0, most = 0; const started = [];
    const work = fail => async i => {
      started.push(i); most = Math.max(most, ++running);
      await U.sleep(20); running--;
      if (i === fail) throw new Error(`chunk ${i} failed`);
    };
    await U.eachLimit([0, 1, 2, 3, 4, 5, 6, 7, 8], 4, work(-1));
    assert.strictEqual(most, 4, 'at most 4 at once'); assert.deepStrictEqual(started, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
    started.length = 0;
    await assert.rejects(U.eachLimit([0, 1, 2, 3, 4, 5, 6, 7, 8], 2, work(1)), /chunk 1 failed/);
    assert.ok(started.length <= 3, `started ${started.length} chunks, after an error none may start`);
    return `max ${most} at once; after an error ${started.length} started`;
  });

  await test('SRT write/read round trip', () => {
    const cues = [{ start: 0.24, end: 3.32, text: 'The door closed.' }, { start: 3599.9995, end: 3661.5, text: 'Later, "she said."' }];
    const back = parseSrt(buildSrt(cues));
    assert.strictEqual(back.length, 2);
    assert.strictEqual(toTs(3599.9995), '01:00:00,000');
    assert.ok(Math.abs(back[1].end - 3661.5) < 0.001 && back[1].text === cues[1].text);
  });

  await test('script split into TTS chunks', () => {
    const para = 'This is one sentence of the story, with a comma. '.repeat(40).trim();   // 400 words, no blank lines
    const script = [para, 'Short tail paragraph here.', para].join('\n\n');
    const chunks = splitScript(script, { minWords: 200, maxWords: 380, maxChars: 3500 });
    assert.ok(chunks.every(c => countWords(c) <= 380 && c.length <= 3500), 'a chunk is too big');
    assert.strictEqual(chunks.join(' ').split(/\s+/).length, script.split(/\s+/).length, 'words lost or added');
    return `${chunks.length} chunks of ${chunks.map(countWords).join(', ')} words`;
  });

  await test('script words keep punctuation, em dash splits', () => {
    assert.deepStrictEqual(tokenizeScript('Our life was simple—hard work, plain clothes — and silence.'),
      ['Our', 'life', 'was', 'simple—', 'hard', 'work,', 'plain', 'clothes—', 'and', 'silence.']);
  });

  await test('caption lines: 5-12 words, end at pauses', () => {
    const text = 'I stood frozen on the wooden floor, my new husband just inches away. I nodded. My throat was too tight for words. '
      + 'I didn’t know it yet, but that night would plant a cold seed in my chest that grows even now, thirty years later.';
    const words = text.split(' ').map((w, i) => ({ w, start: i * 0.3, end: i * 0.3 + 0.25 }));
    const lines = wordsToLines(words);
    const n = lines.map(l => l.last - l.first + 1);
    assert.ok(Math.max(...n) <= 12, `a line has ${Math.max(...n)} words`);
    assert.ok(lines.every(l => /[.,!?]$/.test(l.text) || /chest$/.test(l.text)), `odd line end: ${lines.map(l => l.text).join(' | ')}`);
    return lines.map(l => `"${l.text}"`).join(' ');
  });

  await test('script alignment fixes numbers and names', () => {
    const heard = ['I', 'was', '16,', 'and', 'Samuel', 'lap', 'would', 'be', 'my', 'husband.'].map((w, i) => ({ w, start: i, end: i + 0.5 }));
    const a = alignToScript('I was sixteen, and Samuel Lapp would be my husband.', heard);
    assert.deepStrictEqual(a.words.map(w => w.w), ['I', 'was', 'sixteen,', 'and', 'Samuel', 'Lapp', 'would', 'be', 'my', 'husband.']);
    assert.strictEqual(a.words[2].start, 2);
    const off = alignToScript('Something completely different was said here today.', heard);
    assert.ok(!off.words, 'should refuse a script that does not match');
  });

  await test('ElevenLabs characters -> words', () => {
    const text = 'Hi there — "you" ok.';
    const al = { characters: [...text], character_start_times_seconds: [...text].map((_, i) => i * 0.1), character_end_times_seconds: [...text].map((_, i) => i * 0.1 + 0.1) };
    const w = elevenlabs.alignmentToWords(al);
    assert.deepStrictEqual(w.map(x => x.w), ['Hi', 'there—', '"you"', 'ok.']);
    assert.ok(Math.abs(w[3].start - 1.7) < 1e-9 && Math.abs(w[3].end - 2.0) < 1e-9);
  });

  // ---------- sample-based tests ----------
  const sampleMp3 = path.join(SAMPLE, 'voice', 'voiceover.mp3');
  const sampleSrt = path.join(SAMPLE, 'voice', 'voiceover.srt');
  const sampleScript = path.join(SAMPLE, 'script.txt');
  const haveSample = fs.existsSync(sampleMp3) && fs.existsSync(sampleSrt);
  const whisperOk = await require('./whisper.js').check();

  if (!haveSample) skip('recording path vs sample SRT', `no sample voice; set VOICE_TEST_SAMPLE (looked in ${SAMPLE})`);
  else if (!whisperOk) skip('recording path vs sample SRT', 'faster-whisper not installed (README, Install)');
  else {
    await test('1. recording path (Whisper) vs the sample SRT', async () => {
      const job = newJob('recording', { mode: 'recording', recording: '', voice: { provider: 'heygen' } });
      const rec = path.join(job, 'source', 'my-recording.mp3');
      fs.mkdirSync(path.dirname(rec), { recursive: true });
      fs.copyFileSync(sampleMp3, rec);
      U.writeJson(path.join(job, 'input.json'), { mode: 'recording', recording: rec, voice: { provider: 'heygen' } });
      const r = await voice.makeVoice(job, { onLog: m => say(`      ${m}`) });
      for (const f of Object.values(r.files)) assert.ok(fs.existsSync(f), `missing ${path.basename(f)}`);
      const srcLen = await audio.duration(sampleMp3);
      assert.ok(Math.abs(r.seconds - srcLen) < 0.1, `length ${r.seconds} vs source ${srcLen}`);
      const refCues = parseSrt(fs.readFileSync(sampleSrt, 'utf8'));
      const words = readWordsJson(job);
      const e = wer(refCues.map(c => c.text).join(' '), words);
      const t = compareTimes(refCues, words);
      const s = lineStats(r.files.srt);
      say(`      text: ${words.length} words, word error rate ${(e * 100).toFixed(1)}% vs the sample SRT`);
      say(`      vs sample lines: start Δ median ${t.startMed.toFixed(2)}s (90%: ${t.startP90.toFixed(2)}s); end Δ median ${t.endMed.toFixed(2)}s `
        + `(the sample's ends run on into the pause; ours end with the voice, 90% end no later than the sample +${Math.max(0, t.lateP90).toFixed(2)}s)`);
      say(`      our SRT: ${s.count} lines (sample: ${refCues.length}), ${s.min}-${s.max} words, avg ${s.avg.toFixed(1)}, ${(s.inRange * 100).toFixed(0)}% have 4-12 words`);
      say(`      first lines: ${s.cues.slice(0, 4).map(c => `[${toTs(c.start)}-${toTs(c.end).slice(6)}] ${c.text}`).join('  /  ')}`);
      assert.ok(e <= 0.05, `word error rate ${(e * 100).toFixed(1)}% is above 5%`);
      assert.ok(t.startMed <= 0.15 && t.startP90 <= 0.3, 'line start times are too far from the sample');
      assert.ok(t.lateP90 <= 0.15, 'line ends come later than the sample');
      assert.ok(s.max <= 15 && s.inRange >= 0.75, 'lines are not short phrases');
      const again = await voice.makeVoice(job, {});
      assert.ok(again.skipped, 'a second run should reuse the finished files');
      return `${r.lines} lines, WER ${(e * 100).toFixed(1)}%, start Δ median ${t.startMed.toFixed(2)}s`;
    });

    await test('1c. Whisper in 3 pieces at once (long audio) vs the sample SRT', async () => {
      const r = await require('./whisper.js').transcribe(sampleMp3, { jobs: 3 });
      const refCues = parseSrt(fs.readFileSync(sampleSrt, 'utf8'));
      const e = wer(refCues.map(c => c.text).join(' '), r.words);
      const t = compareTimes(refCues, r.words);
      assert.ok(r.words.every((w, i) => !i || w.start >= r.words[i - 1].start), 'word times must run in order across the joins');
      assert.ok(e <= 0.05, `word error rate ${(e * 100).toFixed(1)}% is above 5%`);
      assert.ok(t.startMed <= 0.15 && t.startP90 <= 0.3, 'line start times are too far from the sample');
      return `${r.words.length} words, WER ${(e * 100).toFixed(1)}%, start Δ median ${t.startMed.toFixed(2)}s`;
    });

    if (fs.existsSync(sampleScript)) {
      await test('2. HeyGen path: audio given, script known -> exact script words', async () => {
        const script = fs.readFileSync(sampleScript, 'utf8');
        const job = newJob('heygen', { mode: 'script', script, voice: { provider: 'heygen' } });
        await assert.rejects(voice.makeVoice(job), e => e.code === 'NEEDS_HEYGEN_AUDIO');
        fs.copyFileSync(sampleMp3, path.join(job, 'voice', 'voiceover.mp3'));      // what the HeyGen part will do
        const r = await voice.makeVoice(job, { onLog: m => say(`      ${m}`) });
        assert.strictEqual(r.text, 'script');
        const got = readWordsJson(job).map(w => w.w);
        assert.deepStrictEqual(got, tokenizeScript(script), 'words.json is not the script word for word');
        const t = compareTimes(parseSrt(fs.readFileSync(sampleSrt, 'utf8')), readWordsJson(job));
        assert.ok(t.startMed <= 0.15 && t.lateP90 <= 0.15, 'timing drifted after using the script words');
        assert.ok(fs.existsSync(path.join(job, 'voice', 'voiceover.mp3')), 'the HeyGen audio must stay in place');
        return `${got.length} words = script, start Δ median ${t.startMed.toFixed(2)}s`;
      });
    } else skip('2. HeyGen path', `no script.txt in the sample folder (${SAMPLE})`);
  }

  const c1 = path.join(AI33_CACHE, 'chunk_01.json'), c2 = path.join(AI33_CACHE, 'chunk_02.json');
  if (!fs.existsSync(c1) || !whisperOk) skip('1b. Whisper word times vs ai33 word times', whisperOk ? `no saved ai33 chunks; set VOICE_TEST_AI33_CACHE (looked in ${AI33_CACHE})` : 'faster-whisper not installed');
  else {
    await test('1b. Whisper word times vs ai33\'s own word times (same audio)', async () => {
      const ref = ai33.readWords({ json: c1 });            // ElevenLabs speech-to-text times, sent by ai33
      const rec = await require('./whisper.js').transcribe(path.join(AI33_CACHE, 'chunk_01.mp3'), {});
      const t = compareTimes(ref.map(w => ({ start: w.start, end: w.end, text: w.w })), rec.words);
      say(`      ${ref.length} words: start Δ median ${t.startMed.toFixed(3)}s (90%: ${t.startP90.toFixed(3)}s), `
        + `end Δ median ${t.endMed.toFixed(3)}s (90%: ${t.endP90.toFixed(3)}s)`);
      // Whisper starts words ~0.1 s before ai33/ElevenLabs does; ai33's own starts are ~0.05 s after the sound begins
      // (measured on the audio's loudness). A slightly early caption is fine; a late one is not.
      assert.ok(t.startMed <= 0.12 && t.startP90 <= 0.2, 'word starts are too far from ai33\'s');
      assert.ok(t.endMed <= 0.08 && t.endP90 <= 0.2, 'word ends are too far from ai33\'s');
      return `start Δ median ${t.startMed.toFixed(3)}s, end Δ median ${t.endMed.toFixed(3)}s`;
    });
  }
  if (!fs.existsSync(c1) || !fs.existsSync(c2)) skip('3. ai33 path from saved chunks', `no saved ai33 chunks; set VOICE_TEST_AI33_CACHE (looked in ${AI33_CACHE})`);
  else {
    await test('3. ai33 path rebuilt from chunks paid for earlier (no call)', async () => {
      const texts = [c1, c2].map(f => U.readJson(f)[0].text.trim());
      const script = texts.join('\n\n');
      const job = newJob('ai33-saved', { mode: 'script', script, voice: { provider: 'ai33', voiceId: 'elevenlabs_EXAVITQu4vr4xnSDxMaL', speed: 1 } });
      const j = voice.readInput(job);
      const plan = ai33.planChunks({ script: j.script, voiceId: ai33.voiceIdOf(j.voiceId), speed: j.speed, voiceDir: path.join(job, 'voice') });
      assert.strictEqual(plan.length, 2, `expected 2 chunks, got ${plan.length}`);
      fs.mkdirSync(plan[0].dir, { recursive: true });
      plan.forEach((c, i) => {
        const src = path.join(AI33_CACHE, `chunk_0${i + 1}`);
        fs.copyFileSync(`${src}.mp3`, c.mp3); fs.copyFileSync(`${src}.json`, c.json);
        U.writeJson(c.state, { taskId: 'saved-earlier', done: true, hasWords: true });
      });
      const est = voice.estimate(job);
      assert.strictEqual(est.paid, false, 'saved chunks must cost nothing');
      const r = await voice.makeVoice(job, { onLog: m => say(`      ${m}`) });     // allowPaid is off: must not need it
      const lens = await Promise.all(plan.map(c => audio.duration(c.mp3)));
      assert.ok(Math.abs(r.seconds - (lens[0] + lens[1])) < 0.05, 'joined length is wrong');
      assert.ok(Math.abs((await audio.duration(r.files.mp3)) - r.seconds) < 0.06, 'voiceover.mp3 length is wrong');
      const words = readWordsJson(job);
      const firstOf2 = ai33.readWords(plan[1])[0];
      const n1 = tokenizeScript(texts[0]).length;              // script words in chunk 1
      // lens are mp3 header lengths; the module shifts by the decoded length, which is ~10-25 ms shorter
      assert.ok(Math.abs(words[n1].start - (lens[0] + firstOf2.start)) < 0.03, 'chunk 2 word times are not shifted by chunk 1 length');
      assert.strictEqual(r.text, 'script');
      const s = lineStats(r.files.srt);
      return `${U.fmtSec(r.seconds)}, ${words.length} words, ${s.count} lines (${s.min}-${s.max} words)`;
    });
  }

  await test('4. ElevenLabs path with a fake saved chunk (no call)', async () => {
    const script = 'The door closed with a sound I will never forget. I stood frozen on the wooden floor.';
    const job = newJob('elevenlabs-fake', { mode: 'script', script, voice: { provider: 'elevenlabs', voiceId: 'EXAVITQu4vr4xnSDxMaL' } });
    const j = voice.readInput(job);
    const [c] = elevenlabs.planChunks({ script: j.script, voiceId: elevenlabs.voiceIdOf(j.voiceId), speed: j.speed, model: j.model, voiceDir: path.join(job, 'voice') });
    fs.mkdirSync(c.dir, { recursive: true });
    await audio.run(process.env.FFMPEG || 'ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=4.5', '-c:a', 'libmp3lame', '-b:a', '128k', c.mp3]);
    const chars = [...script];
    U.writeJson(c.json, { alignment: { characters: chars, character_start_times_seconds: chars.map((_, i) => i * 0.05), character_end_times_seconds: chars.map((_, i) => i * 0.05 + 0.05) } });
    const r = await voice.makeVoice(job, {});
    const words = readWordsJson(job);
    assert.deepStrictEqual(words.map(w => w.w), script.split(' '));
    assert.strictEqual(r.source, 'elevenlabs');
    return `${words.length} words, ${r.lines} lines`;
  });

  await test('5. paid-call guard: new ai33 script stops with the cost, spends nothing', async () => {
    const script = 'This is a brand new script that nobody has paid for yet. '.repeat(30);
    const job = newJob('guard', { mode: 'script', script, voice: { provider: 'ai33' } });
    let err;
    try { await voice.makeVoice(job); } catch (e) { err = e; }
    assert.ok(err && err.code === 'NEEDS_OK', `expected NEEDS_OK, got ${err ? err.code : 'no error'}`);
    assert.ok(err.estimate.credits > 0 && err.estimate.paid);
    assert.ok(!fs.existsSync(path.join(job, 'voice', 'chunks')), 'nothing may be started without the OK');
    return err.estimate.note;
  });

  const urdu = process.env.VOICE_TEST_URDU || path.join(TOOL_ROOT, 'data/uploads/1794713770978/converted-audio-29s.mp3');
  if (!fs.existsSync(urdu) || !whisperOk) skip('8. Urdu speech -> Urdu script', whisperOk ? `no Urdu sample; set VOICE_TEST_URDU (looked for ${urdu})` : 'faster-whisper not installed');
  else {
    await test('8. Urdu speech -> Urdu script; voice.language "hi" -> Hindi script', async () => {
      const job = newJob('urdu', { mode: 'recording', recording: urdu });
      const r = await voice.makeVoice(job, { onLog: m => say(`      ${m}`) });
      const text = readWordsJson(job).map(w => w.w).join(' ');
      say(`      first line: ${parseSrt(fs.readFileSync(r.files.srt, 'utf8'))[0].text}`);
      assert.strictEqual(r.language, 'ur');
      assert.ok(/[؀-ۿ]/.test(text) && !/[ऀ-ॿ]/.test(text), 'not Urdu script');
      U.writeJson(path.join(job, 'input.json'), { mode: 'recording', recording: urdu, voice: { language: 'hi' } });
      const h = await voice.makeVoice(job, {});
      assert.ok(!h.skipped && h.language === 'hi' && /[ऀ-ॿ]/.test(readWordsJson(job).map(w => w.w).join(' ')),
        'voice.language "hi" was not used');
      return `${r.words} words in Urdu script; "hi" gives Hindi script`;
    });
  }

  // ---------- the live API flows, against fake servers on this computer (free) ----------
  if (!fs.existsSync(c2)) skip('6. ai33 request/poll/download flow (fake local server)', `no saved ai33 chunks; set VOICE_TEST_AI33_CACHE (looked in ${AI33_CACHE})`);
  else {
    await test('6. ai33 request/poll/download flow against a fake local ai33', async () => {
      const seen = { submit: 0, polls: 0, files: 0, fields: '', key: '', ua: '' };
      const server = await fakeServer((req, res, body, base) => {
        if (req.method === 'POST' && req.url === '/v3/text-to-speech') {
          seen.submit++; seen.fields = body.toString('utf8'); seen.key = req.headers['xi-api-key']; seen.ua = req.headers['user-agent'];
          return sendJson(res, { success: true, task_id: 'task-1' });
        }
        if (req.url === '/v3/task/task-1') {
          seen.polls++;
          if (seen.polls === 1) { res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0' }); return res.end('{"success":false,"message":"Too many requests"}'); }
          if (seen.polls === 2) return sendJson(res, { data: { status: 'doing' } });
          return sendJson(res, { data: { status: 'done', metadata: { audio_url: `${base}/f/a.mp3`, json_url: `${base}/f/a.json`, srt_url: `${base}/f/a.srt` } } });
        }
        const files = { '/f/a.mp3': 'chunk_02.mp3', '/f/a.json': 'chunk_02.json', '/f/a.srt': 'chunk_02.srt' };
        if (files[req.url]) { seen.files++; res.writeHead(200); return res.end(fs.readFileSync(path.join(AI33_CACHE, files[req.url]))); }
        res.writeHead(404); res.end('{}');
      });
      try {
        process.env.AI33_BASE_URL = server.base; process.env.AI33_POLL_MS = '50';
        const script = U.readJson(c2)[0].text.trim();
        const job = newJob('ai33-fake-server', { mode: 'script', script, voice: { provider: 'ai33', voiceId: 'EXAVITQu4vr4xnSDxMaL', speed: 1 } });
        await assert.rejects(voice.makeVoice(job, { keys: { AI33_API_KEY: 'fake-test-key' } }), e => e.code === 'NEEDS_OK');
        assert.strictEqual(seen.submit, 0, 'nothing may be sent without allowPaid');
        const r = await voice.makeVoice(job, { allowPaid: true, keys: { AI33_API_KEY: 'fake-test-key' }, onLog: m => say(`      ${m}`) });
        assert.strictEqual(seen.submit, 1, 'exactly one TTS request');
        assert.ok(/name="with_transcript"\r\n\r\ntrue/.test(seen.fields), 'with_transcript=true missing');
        assert.ok(/name="voice_id"\r\n\r\nelevenlabs_EXAVITQu4vr4xnSDxMaL/.test(seen.fields), 'voice id not sent with its elevenlabs_ prefix');
        assert.ok(seen.key === 'fake-test-key' && /Mozilla/.test(seen.ua), 'key header or browser User-Agent missing');
        assert.strictEqual(seen.files, 3, 'mp3 + json + srt should be downloaded');
        assert.ok(seen.polls >= 3, 'a 429 while polling must wait and poll again');
        assert.strictEqual(r.timing, 'ai33');
        const again = await voice.makeVoice(job, { allowPaid: true, force: true, keys: { AI33_API_KEY: 'fake-test-key' } });
        assert.strictEqual(seen.submit, 1, 'a chunk already paid for was sent again');
        assert.ok(fs.readdirSync(path.join(job, 'voice', '_old')).length >= 1, 'old files were not kept');
        return `1 request, ${seen.polls} polls, ${r.words} words, ${r.lines} lines; re-run sent nothing (${again.lines} lines)`;
      } finally { server.close(); process.env.AI33_BASE_URL = 'http://127.0.0.1:9'; }
    });
  }

  await test('7. ElevenLabs request flow, 3 chunks, against a fake local ElevenLabs', async () => {
    const sentence = 'The wind came down from the hills and the old barn creaked through the long night. ';
    const parts = ['one', 'two', 'three', 'four', 'five'];       // every paragraph different, ~5,000 characters
    const script = parts.map(p => `Part ${p}. ${sentence.repeat(12).trim()}`).join('\n\n');
    const seen = { tts: 0, settings: 0, bodies: [] };
    const server = await fakeServer(async (req, res, body) => {
      if (req.method === 'GET' && /\/v1\/voices\/[^/]+\/settings$/.test(req.url)) { seen.settings++; return sendJson(res, { stability: 0.4, similarity_boost: 0.8 }); }
      if (req.method === 'POST' && /\/with-timestamps\?output_format=mp3_44100_128$/.test(req.url)) {
        seen.tts++;
        const b = JSON.parse(body.toString('utf8'));
        seen.bodies.push(b);
        const chars = [...b.text];
        const mp3 = path.join(os.tmpdir(), `voice-test-el-${process.pid}-${seen.tts}.mp3`);
        await audio.run(process.env.FFMPEG || 'ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=200:duration=${(chars.length * 0.05 + 0.3).toFixed(2)}`, '-c:a', 'libmp3lame', '-b:a', '128k', mp3]);
        const out = { audio_base64: fs.readFileSync(mp3).toString('base64'),
          alignment: { characters: chars, character_start_times_seconds: chars.map((_, i) => 0.1 + i * 0.05), character_end_times_seconds: chars.map((_, i) => 0.15 + i * 0.05) } };
        fs.rmSync(mp3, { force: true });
        return sendJson(res, out);
      }
      res.writeHead(404); res.end('{}');
    });
    try {
      process.env.ELEVENLABS_BASE_URL = server.base;
      const job = newJob('elevenlabs-fake-server', { mode: 'script', script, voice: { provider: 'elevenlabs', voiceId: 'elevenlabs_EXAVITQu4vr4xnSDxMaL', speed: 1.1 } });
      const r = await voice.makeVoice(job, { allowPaid: true, keys: { ELEVENLABS_API_KEY: 'fake-test-key' }, onLog: m => say(`      ${m}`) });
      assert.strictEqual(seen.tts, 3, `expected 3 chunks, got ${seen.tts}`);
      assert.strictEqual(seen.settings, 1, 'voice settings should be read once (speed is not 1)');
      assert.ok(seen.bodies.every(b => b.model_id === require('./elevenlabs.js').DEFAULT_MODEL && b.voice_settings?.speed === 1.1), 'model or speed not sent');
      assert.ok(!seen.bodies[0].previous_text && seen.bodies[1].previous_text && seen.bodies[1].next_text, 'previous_text/next_text missing');
      const words = readWordsJson(job);
      assert.deepStrictEqual(words.map(w => w.w), script.split(/\s+/), 'words.json is not the script');
      for (let i = 1; i < words.length; i++) assert.ok(words[i].start >= words[i - 1].start, 'word times go backwards');
      const n1 = countWords(seen.bodies[0].text);
      const len1 = [...seen.bodies[0].text].length * 0.05 + 0.3;     // length of the fake audio of chunk 1
      assert.ok(Math.abs(words[n1].start - (len1 + 0.1)) < 0.05, `chunk 2 starts at ${words[n1].start}, expected ${(len1 + 0.1).toFixed(2)}`);
      assert.ok(Math.abs((await audio.duration(r.files.mp3)) - r.seconds) < 0.06, 'voiceover.mp3 length is wrong');
      return `3 requests, ${words.length} words = script, ${r.lines} lines, ${U.fmtSec(r.seconds)}`;
    } finally { server.close(); process.env.ELEVENLABS_BASE_URL = 'http://127.0.0.1:9'; }
  });

  const bad = results.filter(r => !r.ok);
  say(`\n${bad.length ? `✗ ${bad.length} failed` : '✓ all passed'} (${results.filter(r => r.ok && !r.skipped).length} passed, ${results.filter(r => r.skipped).length} skipped)\n`);
  if (results.some(r => r.skipped)) say('Skipped = sample files or Whisper missing on this computer, not a failure (see the reasons above).\n');
  if (process.argv.includes('--clean') && !bad.length) {        // only this run's own test folders, only when all passed
    const jobs = path.join(TOOL_ROOT, 'data', 'jobs');
    for (const d of fs.readdirSync(jobs)) if (d.startsWith(`${RUN}-`)) fs.rmSync(path.join(jobs, d), { recursive: true, force: true });
    say(`removed this run's test folders (data/jobs/${RUN}-*)\n`);
  }
  process.exitCode = bad.length ? 1 : 0;
}

main().catch(e => { console.error(e); process.exitCode = 1; });
