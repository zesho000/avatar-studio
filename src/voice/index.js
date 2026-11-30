'use strict';
// Voiceover + SRT + word times for one job folder. See README.md.
//
//   makeVoice(jobDir, opts)             main function: reads input.json, writes voice/voiceover.mp3, voiceover.srt,
//                                       words.json and meta.json
//   fromAudio(audioPath, outDir, opts)  only the SRT + word times (+ meta.json) for any audio, with free local Whisper
//                                       (for the HeyGen voice, which the HeyGen part makes)
//   estimate(jobDir)                    what makeVoice would spend, without spending anything
//   check(opts)                         free: is ffmpeg / Whisper installed, are the keys set (never shown)
const fs = require('fs');
const path = require('path');
const audio = require('./audio.js');
const whisper = require('./whisper.js');
const ai33 = require('./ai33.js');
const elevenlabs = require('./elevenlabs.js');
const { wordsToLines, buildSrt } = require('./srt.js');
const { alignToScript } = require('./align.js');
const { cleanScript, countWords } = require('./text.js');
const { fixTimes, shift } = require('./words.js');
const U = require('./util.js');

const OUTPUTS = ['voiceover.mp3', 'voiceover.srt', 'words.json', 'meta.json'];
const TEXT_OUTPUTS = ['voiceover.srt', 'words.json', 'meta.json'];
const NO_SPACE_LANGS = new Set(['zh', 'ja', 'th', 'lo', 'km', 'my', 'yue', 'bo']);
const TTS = { ai33, elevenlabs };

// input.json with defaults for every missing field.
function readInput(jobDir) {
  const input = U.readJson(path.join(jobDir, 'input.json'), {}) || {};
  const voice = input.voice && typeof input.voice === 'object' ? input.voice : {};
  let mode = String(input.mode || '').toLowerCase();
  if (mode !== 'script' && mode !== 'recording') mode = input.recording && !input.script ? 'recording' : 'script';
  let provider = String(voice.provider || '').toLowerCase();
  if (!['heygen', 'ai33', 'elevenlabs'].includes(provider)) provider = 'ai33';
  const speed = Number(voice.speed) > 0 ? Number(voice.speed) : 1;
  return {
    mode,
    provider: mode === 'recording' ? 'recording' : provider,
    voiceId: String(voice.voiceId || '').trim(),
    model: voice.model ? String(voice.model) : '',
    language: String(voice.language || '').trim().toLowerCase(),   // Whisper language, e.g. "en", "ur"; empty = detect
    speed,
    script: cleanScript(input.script),
    recording: input.recording ? path.resolve(jobDir, String(input.recording)) : '',
  };
}

function keyFor(provider, opts) {
  const k = opts.keys || {};
  if (provider === 'ai33') return k.AI33_API_KEY || process.env.AI33_API_KEY || process.env.AI33_KEY || '';
  if (provider === 'elevenlabs') return k.ELEVENLABS_API_KEY || process.env.ELEVENLABS_API_KEY || '';
  return '';
}

function ttsPlan(j, voiceDir) {
  const tts = TTS[j.provider];
  const voiceId = tts.voiceIdOf(j.voiceId);
  return { tts, voiceId, chunks: tts.planChunks({ script: j.script, voiceId, speed: j.speed, model: j.model, voiceDir }) };
}

// What a run would cost. Never calls a paid API.
function estimate(jobDir) {
  jobDir = path.resolve(String(jobDir || ''));
  const j = readInput(jobDir);
  const base = { mode: j.mode, provider: j.provider, paid: false, credits: 0, chars: j.script.length, words: countWords(j.script) };
  if (j.mode === 'recording') return { ...base, note: 'Free: your own recording, timed by Whisper on this computer.' };
  if (j.provider === 'heygen') {
    return { ...base, note: 'The voice is made inside HeyGen (counted by the HeyGen part). The SRT and word times are free (Whisper on this computer).' };
  }
  const { tts, chunks } = ttsPlan(j, path.join(jobDir, 'voice'));
  const todo = chunks.filter(c => !tts.isDone(c));
  const chars = todo.reduce((a, c) => a + c.text.length, 0);
  const credits = Math.ceil(chars * tts.creditsPerChar(j.model));
  return {
    ...base, paid: credits > 0, credits, unit: `${tts.NAME} credits`, chunks: chunks.length, chunksToMake: todo.length, charsToPay: chars,
    note: credits
      ? `About ${credits.toLocaleString('en-US')} ${tts.NAME} credits for ${chars.toLocaleString('en-US')} characters (${todo.length} chunk${todo.length === 1 ? '' : 's'}).`
      : `Already made: no new ${tts.NAME} cost.`,
  };
}

function inputHash(j, extra = '') {
  // language is added only when set, so jobs made before it existed keep their hash
  const parts = [j.mode, j.provider, j.voiceId, j.model, j.speed, j.script, j.recording, extra];
  return U.sha1(JSON.stringify(j.language ? [...parts, j.language] : parts)).slice(0, 16);
}

const filesOf = dir => ({
  mp3: path.join(dir, 'voiceover.mp3'), srt: path.join(dir, 'voiceover.srt'),
  words: path.join(dir, 'words.json'), meta: path.join(dir, 'meta.json'),
});
const result = (dir, meta, skipped = false) => ({ ok: true, skipped, dir, files: filesOf(dir), ...meta });

// ---------- main function ----------
// opts: allowPaid (default false: a paid TTS call throws NEEDS_OK with the estimate instead of spending),
//       force (make it again even if it is already made), keys ({ AI33_API_KEY, ELEVENLABS_API_KEY }, else env),
//       model / language (Whisper), audio (HeyGen audio file), onLog(msg)
async function makeVoice(jobDir, opts = {}) {
  jobDir = path.resolve(String(jobDir || ''));
  if (!fs.existsSync(path.join(jobDir, 'input.json'))) throw new U.VoiceError('NO_INPUT', `input.json not found in ${jobDir}`);
  const log = U.makeLog(jobDir, opts.onLog);
  const voiceDir = path.join(jobDir, 'voice');
  fs.mkdirSync(voiceDir, { recursive: true });
  const j = readInput(jobDir);
  const mp3 = path.join(voiceDir, 'voiceover.mp3');
  const heygenAudio = j.provider === 'heygen' ? (opts.audio ? path.resolve(opts.audio) : mp3) : '';
  const hash = inputHash(j, j.mode === 'recording' ? U.fileSig(j.recording) : heygenAudio ? U.fileSig(heygenAudio) : '');

  const old = U.readJson(path.join(voiceDir, 'meta.json'));
  if (!opts.force && old && old.inputHash === hash && OUTPUTS.every(f => fs.existsSync(path.join(voiceDir, f)))) {
    log('already made for this input, nothing to do');
    return result(voiceDir, old, true);
  }
  const language = opts.language || j.language;
  const whisperOpts = { model: opts.model, language, log, inputHash: hash };

  // 1. The user's own recording -> mp3 -> Whisper.
  if (j.mode === 'recording') {
    if (!j.recording) throw new U.VoiceError('NO_RECORDING', 'input.json has mode "recording" but no "recording" file');
    if (!fs.existsSync(j.recording)) throw new U.VoiceError('NO_RECORDING', `recording not found: ${j.recording}`);
    let src = j.recording;
    if (path.resolve(src) === mp3) {               // the upload was saved as voiceover.mp3 itself: keep it as the source
      const keep = path.join(voiceDir, 'recording-original.mp3');
      if (!fs.existsSync(keep)) fs.copyFileSync(src, keep);
      src = keep;
    }
    U.backup(voiceDir, OUTPUTS, log);
    log(`converting the recording (${path.basename(src)}) to mp3`);
    await audio.toMp3(src, mp3);
    return result(voiceDir, await fromAudio(mp3, voiceDir, { ...whisperOpts, script: j.script, source: 'recording' }));
  }

  if (!j.script) throw new U.VoiceError('NO_SCRIPT', 'input.json has mode "script" but the script is empty');

  // 2. HeyGen voice: the HeyGen part makes the audio; here only the SRT and word times.
  if (j.provider === 'heygen') {
    if (!fs.existsSync(heygenAudio)) {
      throw new U.VoiceError('NEEDS_HEYGEN_AUDIO', 'voice.provider is "heygen": the voice is made inside HeyGen. Put that audio at '
        + 'voice/voiceover.mp3 (or pass opts.audio, or call fromAudio(audio, voiceDir)), then run this again.');
    }
    U.backup(voiceDir, TEXT_OUTPUTS, log);
    if (heygenAudio !== mp3) { U.backup(voiceDir, ['voiceover.mp3'], log); await audio.toMp3(heygenAudio, mp3); }
    return result(voiceDir, await fromAudio(mp3, voiceDir, { ...whisperOpts, script: j.script, source: 'heygen' }));
  }

  // 3. Paid TTS (ai33 or ElevenLabs), in chunks that are kept and never paid for twice.
  const { tts, voiceId, chunks } = ttsPlan(j, voiceDir);
  const todo = chunks.filter(c => !tts.isDone(c));
  const key = keyFor(j.provider, opts);
  if (todo.length) {
    const est = estimate(jobDir);
    if (!opts.allowPaid) {
      throw new U.VoiceError('NEEDS_OK', `This uses paid ${tts.NAME} credits. ${est.note} Nothing was spent. `
        + 'Ask the user first, then run again with allowPaid: true (CLI: --yes).', { estimate: est });
    }
    if (!key) throw new U.VoiceError('NO_KEY', `${tts.KEY_NAME} is not set (each user adds their own ${tts.NAME} key).`);
    log(`${tts.NAME}: ${est.note}`);
  }
  await tts.makeChunks({ chunks, key, voiceId, speed: j.speed, log });
  U.backup(voiceDir, OUTPUTS, log);
  log(`joining ${chunks.length} chunk${chunks.length === 1 ? '' : 's'} into voiceover.mp3`);
  const lens = await audio.joinToMp3(chunks.map(c => c.mp3), mp3);
  const seconds = lens.reduce((a, b) => a + b, 0);

  let words = [], missing = false, offset = 0;
  chunks.forEach((c, i) => {
    const w = tts.readWords(c);
    if (!w) missing = true; else words.push(...shift(w, offset));
    offset += lens[i];
  });
  const info = { seconds, source: j.provider, timing: j.provider, text: j.provider === 'elevenlabs' ? 'script' : 'speech',
    voiceId, chunks: chunks.length, chars: j.script.length, inputHash: hash };
  if (missing) {
    log(`${tts.NAME} sent no word times for some chunks, so Whisper on this computer listens instead (free)`);
    const rec = await whisper.transcribe(mp3, { model: opts.model, language, log });
    Object.assign(info, { timing: 'whisper', text: 'speech', whisperModel: rec.model, language: rec.language });
    words = rec.words;
  }
  if (info.text !== 'script') {
    const a = alignToScript(j.script, words);
    if (a?.words) { words = a.words; info.text = 'script'; }
  }
  return result(voiceDir, writeOutputs(voiceDir, words, info, log));
}

// ---------- SRT + word times for any audio (free, local Whisper) ----------
// opts: script (when known: captions then use its exact words), source (stored in meta.json, e.g. "heygen"),
//       mp3 (true: also write outDir/voiceover.mp3 from the audio; false: never; default: only when outDir has none),
//       model, language, onLog(msg) or log(msg)
async function fromAudio(audioPath, outDir, opts = {}) {
  audioPath = path.resolve(String(audioPath || ''));
  outDir = path.resolve(String(outDir || path.dirname(audioPath)));
  if (!fs.existsSync(audioPath)) throw new U.VoiceError('NO_AUDIO', `audio not found: ${audioPath}`);
  fs.mkdirSync(outDir, { recursive: true });
  const log = opts.log || U.makeLog(opts.jobDir || null, opts.onLog);
  let file = audioPath;
  const mp3 = path.join(outDir, 'voiceover.mp3');
  const writeMp3 = opts.mp3 === true || (opts.mp3 !== false && !fs.existsSync(mp3));
  if (writeMp3 && mp3 !== audioPath) {
    U.backup(outDir, ['voiceover.mp3'], log);
    log(`writing ${path.basename(audioPath)} as voiceover.mp3`);
    await audio.toMp3(audioPath, mp3);
    file = mp3;
  }
  const seconds = await audio.duration(file);
  const model = opts.model || process.env.WHISPER_MODEL || whisper.DEFAULT_MODEL;
  log(`Whisper (${model}, free, on this computer) is listening to ${path.basename(file)} (${U.fmtSec(seconds)})`);
  const t0 = Date.now();
  const rec = await whisper.transcribe(file, { model, language: opts.language, log, vad: opts.vad });
  log(`Whisper finished in ${Math.round((Date.now() - t0) / 1000)}s: ${rec.words.length} words, language "${rec.language}"`);
  if (!rec.words.length) throw new U.VoiceError('NO_SPEECH', 'Whisper heard no words in this audio');

  let words = rec.words, text = 'speech';
  const script = cleanScript(opts.script);
  if (script) {
    const a = alignToScript(script, words);
    if (a?.words) {
      words = a.words; text = 'script';
      log(`${Math.round(a.ratio * 100)}% of the script words were heard clearly; captions use the script's exact words`);
    } else log(`the audio does not follow the script closely (${Math.round((a?.ratio || 0) * 100)}% match), so the heard words are used`);
  }
  return writeOutputs(outDir, words, {
    seconds, source: opts.source || 'audio', timing: 'whisper', text, whisperModel: rec.model, language: rec.language,
    joiner: NO_SPACE_LANGS.has(rec.language) ? '' : ' ', inputHash: opts.inputHash,
  }, log);
}

function writeOutputs(outDir, words, info, log) {
  const { joiner = ' ', ...rest } = info;
  U.backup(outDir, TEXT_OUTPUTS, log);
  fixTimes(words, info.seconds);
  const lines = wordsToLines(words, { joiner });
  U.writeAtomic(path.join(outDir, 'voiceover.srt'), buildSrt(lines));
  U.writeAtomic(path.join(outDir, 'words.json'),
    `[\n${words.map(w => JSON.stringify({ w: w.w, start: U.r3(w.start), end: U.r3(w.end) })).join(',\n')}\n]\n`);
  const meta = { ...rest, seconds: U.r3(info.seconds), words: words.length, lines: lines.length, made: new Date().toISOString() };
  for (const k of Object.keys(meta)) if (meta[k] === undefined) delete meta[k];
  U.writeJson(path.join(outDir, 'meta.json'), meta);
  log(`voice done: ${U.fmtSec(info.seconds)}, ${words.length} words, ${lines.length} SRT lines (source ${info.source}, times from ${info.timing})`);
  return meta;
}

// ---------- free setup check ----------
// Returns { ffmpeg, whisper, keys: { AI33_API_KEY: true|false, ... }, ai33?, elevenlabs? }. With opts.online it also
// asks ai33 / ElevenLabs for the credits left (read-only, free). Key values are never returned.
async function check(opts = {}) {
  const out = {
    ffmpeg: await audio.check(),
    whisper: await whisper.check(),
    keys: { AI33_API_KEY: !!keyFor('ai33', opts), ELEVENLABS_API_KEY: !!keyFor('elevenlabs', opts) },
  };
  if (opts.online) {
    for (const p of ['ai33', 'elevenlabs']) {
      const key = keyFor(p, opts);
      if (!key) continue;
      try { out[p] = await TTS[p].check(key); } catch (e) { out[p] = { error: e.message }; }
    }
  }
  return out;
}

// Free key test for the API keys page: checkKey('AI33_API_KEY' | 'ELEVENLABS_API_KEY', { env }) reads the account's
// credits (read-only, costs nothing) and returns { ok, message }. Any other key name returns null. The key is never shown.
async function checkKey(name, { env = process.env } = {}) {
  const p = { AI33_API_KEY: 'ai33', ELEVENLABS_API_KEY: 'elevenlabs' }[name];
  if (!p) return null;
  const key = String(env[name] || (p === 'ai33' && env.AI33_KEY) || '').trim();
  if (!key) return { ok: false, message: `${TTS[p].NAME}: no key set` };
  try {
    const c = await TTS[p].check(key);
    const left = c.credits == null ? 'credits unknown' : `${Number(c.credits).toLocaleString('en-US')} ${p === 'ai33' ? 'credits' : 'characters'} left`;
    return { ok: true, message: `${TTS[p].NAME}: key works${c.tier ? ` (${c.tier})` : ''}, ${left}` };
  } catch (e) { return { ok: false, message: e.message }; }
}

module.exports = { makeVoice, fromAudio, estimate, check, checkKey, readInput };
