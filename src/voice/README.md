# src/voice: voiceover and SRT

Makes the narration and its timing for one job folder: `voice/voiceover.mp3`, `voice/voiceover.srt`,
`voice/words.json` and `voice/meta.json`. Three sources:

| `input.json` | What happens | Cost |
|---|---|---|
| `"mode": "recording"` | the user's own audio (mp3, wav, m4a, or any file ffmpeg reads) becomes `voiceover.mp3`; Whisper on this computer finds every word's time | free |
| `"mode": "script"`, `voice.provider: "ai33"` | ai33.pro TTS with its own word times (`with_transcript=true`) | paid, ai33 credits |
| `"mode": "script"`, `voice.provider: "elevenlabs"` | ElevenLabs TTS "with timestamps" (a time for every character) | paid, ElevenLabs credits |
| `"mode": "script"`, `voice.provider: "heygen"` | HeyGen makes the voice (the HeyGen part does that); here Whisper only times the audio it gives us | free here |

When the script is known, the captions always use the script's exact words (Whisper's "16" becomes "sixteen" again,
"lap" becomes "Lapp"), with the times that were heard.

## Use it from code

```js
const voice = require('./src/voice');

const cost = voice.estimate(jobDir);              // { paid, credits, unit, note, ... }  never spends anything
// show cost.note to the user; only after they say OK:
const r = await voice.makeVoice(jobDir, { allowPaid: true, onLog: line => console.log(line) });
// r = { ok, skipped, files: { mp3, srt, words, meta }, seconds, source, words, lines, ... }

// HeyGen voice (or any audio): only the SRT + word times, free
await voice.fromAudio('/path/heygen-voice.mp4', `${jobDir}/voice`, { script, source: 'heygen' });

await voice.check({ online: true });             // ffmpeg / Whisper installed? keys set? credits left? (free)
```

- `makeVoice` without `allowPaid: true` never pays: a paid job throws an error with `code: 'NEEDS_OK'` and
  `error.estimate`. Running it again later reuses everything already made: a chunk that was paid for is never paid
  for again, and a finished job returns `skipped: true` at once (`force: true` makes it again).
- Old files are never deleted: anything replaced is moved to `voice/_old/<time>/`.
- Progress lines go to the job's `log.txt` (and to `onLog`).
- Missing fields in `input.json` get defaults: provider `ai33`, voice "Sarah" (`elevenlabs_EXAVITQu4vr4xnSDxMaL` on
  ai33, `EXAVITQu4vr4xnSDxMaL` on ElevenLabs), speed `1.0`. Optional extra fields: `voice.model` (ElevenLabs model,
  default `eleven_v4`) and `voice.language` (Whisper language such as `"en"`, `"ur"`, `"hi"`; default:
  detect). A relative `recording` path is read from the job folder.
- Urdu: Whisper usually hears Urdu as Hindi. When no language is chosen, that speech is written in Urdu script
  (`meta.json` says `"language": "ur"`); choose `"hi"` to get Hindi script. Roman Urdu is not possible offline.

## Outputs (in `<job>/voice/`)

- `voiceover.mp3`: 44.1 kHz, 192 kb/s constant bitrate (so every part reads the same exact length).
- `voiceover.srt`: standard SRT. Each line is a short phrase of about 5 to 12 words that ends at a natural pause
  (sentence end, comma, breath); never more than 15 words. A line starts when its first word starts and ends when
  its last word ends, so there are small gaps in pauses.
- `words.json`: `[{ "w": "floor,", "start": 3.39, "end": 3.86 }, ...]`, seconds, one entry per word. `w` keeps its
  punctuation; strip it if you show bare words.
- `meta.json`: `{ "seconds", "source": "recording|ai33|elevenlabs|heygen|audio", "timing": "whisper|ai33|elevenlabs",
  "text": "script|speech", "words", "lines", "made", ... }`. `text: "script"` means the words are the script's exact
  words.
- `chunks/` (paid TTS only): every paid chunk (`ai33-<hash>.mp3/.json/.srt`, `el-<hash>.mp3/.json`), kept so it is
  never paid for twice.

## Keys

Each user's own, from environment variables: `AI33_API_KEY` (`AI33_KEY` also works) and `ELEVENLABS_API_KEY`.
No key is needed for recordings or the HeyGen voice. Keys are never printed or logged. The CLI also reads
`heygen-tool/.env` if it exists (git-ignored).

## Cost note

- Whisper (recordings, HeyGen voice, timing): free, runs on the user's computer.
- ai33: about **1.3 ai33 credits per character** of script, with the word times included (measured 12 Nov 2026:
  180 characters cost 231 credits). A 2-minute script (about 1,850 characters) is about 2,400 credits.
- ElevenLabs: **1 credit per character** (v4, v3, multilingual v2), 0.5 on flash/turbo models. 2 minutes is about
  1,850 credits.
- `estimate(jobDir)` gives the number before anything is spent; chunks already paid for count as 0.

## Install (on another computer)

1. **Node 22+** and **ffmpeg** (with ffprobe) on the PATH, or set `FFMPEG` / `FFPROBE` to their full paths.
2. **Python 3.9+ with faster-whisper**, once, inside `heygen-tool/`:
   ```bash
   python3 -m venv .venv
   .venv/bin/pip install -r src/voice/requirements.txt
   ```
   Windows: `py -3 -m venv .venv` then `.venv\Scripts\pip install -r src\voice\requirements.txt`.
   The module finds `.venv` in `src/voice/`, `heygen-tool/` or up to 3 folders above it, else `python3` / `python`;
   set `WHISPER_PYTHON` to use a specific Python.
3. The first Whisper run downloads the model once (free, from Hugging Face): `small` is about 470 MB. Set
   `WHISPER_MODEL_DIR` to keep it in a chosen folder. After that it works offline.

Whisper settings (environment, all optional): `WHISPER_MODEL` (default `small`), `WHISPER_LANGUAGE` (default:
detect), `WHISPER_THREADS` (default 4; more threads were slower in tests), `WHISPER_BEAM` (default 5),
`WHISPER_COMPUTE` (default `int8`).
`WHISPER_JOBS` (default auto): audio longer than 3 minutes is cut at its longest pauses into up to 6 pieces
(half the CPU cores) that Whisper hears at the same time, each in its own process (about 0.5 GB RAM each); the word
times are put back on the whole file's time line. `WHISPER_JOBS=1` turns this off.

Speed on an Apple M4 Pro (2-minute voice): `small` 19 s with 0.8% word errors against the script;
`base` 6 s but 4% errors (names like "Mam", "Dade"). Expect a typical laptop to be 2 to 4 times slower. On a slow
computer use `WHISPER_MODEL=base`; captions still use the script's words when the script is known.

## CLI

```bash
node src/voice/cli.js <jobDir or jobId>          # make the voice files (free paths run, paid ones stop with the cost)
node src/voice/cli.js <jobDir> --yes             # also allow the paid TTS
node src/voice/cli.js --estimate <jobDir>        # cost only
node src/voice/cli.js --from-audio <file> --out <dir> [--script script.txt] [--source heygen]
node src/voice/cli.js --check [--online]         # setup check; --online also shows credits left (free)
```

`--force` makes it again, `--model` / `--language` set Whisper, `--json` prints one JSON line at the end,
`--env-file <path>` reads keys from another file.

## Test (free, no paid calls)

```bash
node src/voice/test.js            # keeps the test job folders so you can look at them
node src/voice/test.js --clean    # removes this run's own test folders when everything passed
```

Unit tests, then (when the sample files exist on this computer) the recording path on the sample voiceover compared
with the sample's own SRT, the HeyGen path, Whisper word times against ai33's word times on the same audio, the ai33
path rebuilt from chunks paid for earlier, the ElevenLabs path with a fake chunk, the paid-call guard, Urdu speech
written in Urdu script (and Hindi script when `voice.language` is `"hi"`), and the full
ai33 and ElevenLabs request flows (request fields, polling, download, 3-chunk join, nothing sent twice) against fake
servers on this computer. Keys are removed from the test process and the real APIs are never called, so it cannot
spend. New test jobs are written to `data/jobs/voice-test-<time>-*`.

Paid voices are made several chunks at once: ai33 4 (`AI33_PARALLEL`), ElevenLabs 2 (`ELEVENLABS_PARALLEL`; every
plan allows 2). After an error no new chunk is started.

Money safety: a paid request is sent again automatically only when it surely never arrived (no connection, or the
service said "busy" / "too many requests"). Any other failure stops with an error; running again then picks up
the saved ai33 task or the saved chunks instead of paying again.
While waiting for an ai33 task, "too many requests" (429) or a network hiccup only makes it wait and ask again
(free GET). ai33 answers "Unauthorized or not enough credits" for both a wrong key and an empty account; the tool
then reads the free balance and reports `AI33_NO_CREDITS` (key works, N credits left) or `AI33_KEY_BAD`.

Results on 12 Nov 2026 (sample 2-minute voice): word errors 2% against the sample SRT (only "16"/"30" written as
digits and "Lapp"); line starts within 0.06 s (median) of the sample's; 45 lines of 3 to 12 words; with the script
known, `words.json` is the script word for word.

Live paid test, ai33 (12 Nov 2026, approved by the owner): 180 characters, voice "Sarah" -> 11.2 s voice, 34 words
equal to the script, 4 SRT lines, ready in about 20 s, cost 231 ai33 credits. ElevenLabs live test: not run yet.

## Error codes

`err.code`: `NEEDS_OK` (paid, see `err.estimate`), `NO_KEY`, `NO_INPUT`, `NO_RECORDING`, `NO_SCRIPT`, `NO_AUDIO`,
`NEEDS_HEYGEN_AUDIO`, `NO_WHISPER`, `WHISPER_FAILED`, `NO_SPEECH`, `NO_FFMPEG`, `BAD_AUDIO`, `AI33_KEY_BAD`,
`AI33_NO_CREDITS`, `AI33_TASK_FAILED`, `AI33_TIMEOUT`, `ELEVENLABS_KEY_BAD`, `ELEVENLABS_NO_CREDITS`,
`ELEVENLABS_VOICE`, plus `*_NETWORK` / `*_ERROR`.

## Needs from main chat

1. Wire it into `server.js` and the screen: show `estimate(jobDir).note` before a paid voice and call
   `makeVoice(jobDir, { allowPaid: true })` only after the user agrees.
2. HeyGen voice: after HeyGen has made the audio, either save it as `voice/voiceover.mp3` and call `makeVoice`, or
   call `fromAudio(audio, jobDir + '/voice', { script, source: 'heygen' })`.
3. Ship or find ffmpeg and a Python with faster-whisper on the user's computer (or set `FFMPEG`, `WHISPER_PYTHON`).
4. Set the user's keys in `process.env` (`AI33_API_KEY`, `ELEVENLABS_API_KEY`) before calling.

## Files

`index.js` (makeVoice, fromAudio, estimate, check) · `ai33.js` · `elevenlabs.js` · `whisper.js` + `whisper.py` ·
`srt.js` (SRT and the line splitter) · `align.js` (script words onto heard times) · `text.js` · `words.js` ·
`audio.js` (ffmpeg) · `util.js` · `cli.js` · `test.js` · `requirements.txt` · `_old/` (copies of files before a change;
not needed to run, can be left out when publishing)
