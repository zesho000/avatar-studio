# heygen-tool: shared contract for every part

`heygen-tool/` is the **avatar part** of a bigger video tool. The finished code goes, as open source, to the owner's friend, who
plugs it into the main tool. Several chats build it in parallel, one part each. Read this file before you write any code.

## Rules for every chat

1. **No Claude or other assistant at runtime.** The code runs on its own. Each end user brings **their own** HeyGen account,
   Gemini (Google) accounts and API keys. We never ship our keys.
2. **Money:** before any call that can cost money or credits (TTS, LLM, paid APIs, HeyGen renders), tell the owner the expected
   cost and wait for a clear yes. Free and read-only checks need no permission. Never try to get around a block or guard.
3. **Secrets:** never print, log or commit a key, token or password. Keys come from environment variables (below).
4. **Language:** code, comments, docs and UI labels in plain English. Talk to the owner in **Roman Urdu**, short and simple.
   The owner is a beginner, so explain each step simply and ask one thing at a time.
5. **Stay in your folder.** Each part owns one folder (table below). Do not edit another part's folder or the shared files
   (`server.js`, `heygen.js`, `src/index.js`, `src/chrome.js`, `src/login.js`, `src/cookies.js`, this file). The **main chat**
   wires every module into `server.js` and the screen later. If you need a change outside your folder, write it down in your
   README under "Needs from main chat".
6. **No git, no GitHub,** until the owner says so.
7. Each part ships: a module with one main function, a small CLI to test it, a short `README.md` (what it does, inputs, outputs,
   keys, a cost note), and a test that runs **without paid calls** (use the sample job below).
8. Node 22+ with no npm install where possible. If a package is really needed, add it to the module's own `package.json` and
   say why. Python is fine where it is the better tool (Whisper); use `<your-workspace>/.venv`
   while testing here and document the install for other computers.
9. Do not delete or overwrite old versions of anything. Make a copy first.

## Owner's hard rules for the tool (do not change them)

1. **Pictures use every ready Google account at the same time (29 Nov 2026; replaces the 15 Nov "at most 5").**
   Ten ready accounts → ten headless browsers in the background, sharing the prompts. When one account stops (its daily
   limit, the 1,000-a-day cap, a logout or an error), its pictures go to the other accounts at once; nothing waits for a
   turn. Only a weak or busy computer holds some accounts back (about 0.4 GB free memory and half a CPU core per browser;
   one headless picture browser was measured at 0.21 GB), and the log says so; those accounts take over as soon as one
   stops. Nothing opens on the screen while pictures are made (only login windows show, because Google needs them). This
   is the default; the runner does not need to ask for it.
2. **Each Google account makes at most 1,000 pictures a day (15 Nov 2026).** In the owner's test a Gemini Pro account
   ran fine to about 1,020 and Google stopped it at 1,147, so the tool stops each account at 1,000, or earlier if Google
   stops it first. Then the next waiting account takes its place.
3. **A saved login stays saved (29 Nov 2026).** HeyGen, Envato and Google logins are kept until the user removes them
   himself (Sign out or Remove on the Accounts page, each with a confirm). No part may delete, reset or replace a saved
   profile on its own, and a failed check (no internet, a busy profile, Google's "unusual traffic" page) must never be
   treated as a logout. If a provider really ended a session, the tool only says so and offers Log in again.
   Tests and checks never press Sign out, Remove or Add account on the real data folder: they use a temporary
   `HG_DATA_DIR` or answer the call with a stub. (On 28 Nov 2026 at 23:56 the owner's Envato login was removed and an
   empty account added; nobody could say who did it.)
4. **Nothing is silent, nothing vanishes (29 Nov 2026).** What the tool is doing is shown live, on EVERY page: a video
   that is being made, stops, fails, waits for a yes or finishes says so at once and says where it is (Videos page,
   side-menu line, a notice with Play and Show in folder). A card never leaves "Being made" without a word. A video is
   never made again, replaced or moved without saying so. A job that is running must read as running, and a job that is
   not must never read as running (no second runner on a job: it has a lock). A job that was cut off by a closed tool
   goes on by itself when the tool is opened again: the user is never asked to press Continue for that. A video that is
   ready, fails or waits for a yes also rings (30 Nov 2026): the SERVER plays a sound on the computer's speakers, never
   the page, so it works with the page hidden or another screen of the host app open. What a video cost and how long it took
   (Insights, 30 Nov 2026) is kept in a small record per video (`data/insights`), so deleting its folder never erases it.
5. **Speed is a feature (29 Nov 2026).** Steps that do not depend on each other run at the same time (the avatar starts
   as soon as the timeline exists). Free sources first, in the owner's order; a source that finds nothing is given up
   quickly. A 1-minute video must not take 10 minutes.
6. **Tests and checks never touch the owner's real videos (29 Nov 2026).** To try a job again, work on a copy in a
   scratch data folder, or use the tool's own server. A run outside the server makes the owner's screen lie.

## Who owns what

| Part | Folder | Chat |
|---|---|---|
| HeyGen automation (login, avatar list, avatar from image, own recording or script, render, download, long videos) | `src/heygen/` plus the existing shared files | main chat |
| Screen (final "Cream" design, chosen 14 Nov 2026) | `public/` | main chat (the interface chat's screen is kept in `public/_backup-arzkar-v1/`) |
| Voiceover and SRT (ai33, ElevenLabs, free Whisper) | `src/voice/` | voice chat |
| Ratio plan, stock keywords, image prompts | `src/plan/` | plan chat |
| Images through Gemini in the browser | `src/images/` | images chat |
| Stock clips | `src/stock/` | stock chat |
| Final video: avatar layouts, captions, fonts | `src/render/` | render chat |
| Make video runner (job folder, step order, cost gate, progress, Stop/Continue) | `src/job/` | interface chat |
| ego lite: search pages read in the user's own ego lite browser (29 Nov 2026) | `src/ego/` | VidStudio chat |

## The job folder (how the parts talk to each other)

One video = one folder, `data/jobs/<job-id>/`. Every part reads files from it and writes its own files into it. Nothing else.

```
data/jobs/<job-id>/
  input.json            what the user chose on the screen (below)
  voice/voiceover.mp3   the narration (any source: own recording, ai33, ElevenLabs, HeyGen voice)
  voice/voiceover.srt   standard SRT, one line per sentence or short phrase
  voice/words.json      [{ "w": "Hello", "start": 0.12, "end": 0.40 }, ...]   seconds, one entry per word
  plan/timeline.json    [{ "i": 0, "kind": "avatar"|"image"|"stock", "start": 0.24, "end": 5.58, "dur": 5.34, "text": "..." }, ...]
  plan/prompts.json     [{ "i": 1, "prompt": "..." }, ...]            one per image slot ("multiple" mode: { "i", "sub": 0..n, "prompt" })
  plan/keywords.json    [{ "i": 3, "query": "...", "alt": ["...", "..."] }, ...]   one per stock slot
  avatar/avatar_<i>.mp4 one clip per avatar slot, exactly "dur" long
  images/img_<i>.png    one per image slot ("multiple" mode: img_<i>_<sub>.png)
  stock/stk_<i>.mp4     one per stock slot, exactly "dur" long, no audio needed
  final/final.mp4       the finished video
  log.txt               plain progress lines, newest last
```

`input.json`:

```json
{
  "mode": "script | recording",
  "script": "text, when mode is script",
  "recording": "absolute path to the user's audio, when mode is recording",
  "voice": { "provider": "heygen | ai33 | elevenlabs", "voiceId": "", "speed": 1.0 },
  "avatar": { "name": "avatar name in the user's HeyGen" },
  "ratio": { "avatar": 30, "images": 40, "stock": 30 },
  "images": { "mode": "single | multiple", "style": "free text, e.g. cinematic photo", "character": "optional: path of one photo (JPG, PNG, WebP); every picture shows that same person" },
  "layout": { "avatar": "full | corner | side | circle | mixed", "corner": "bottom-right" },
  "captions": { "on": true, "font": "Anton", "size": 64, "color": "#FFFFFF", "highlight": "#F7A600", "position": "bottom", "style": "word | line" },
  "canvas": { "width": 1920, "height": 1080, "fps": 30 }
}
```

The ratio numbers are percentages and add up to 100. Missing fields mean defaults; never crash on a missing field.

### Reference channel (owner, 15 Nov 2026)

The user can give a YouTube channel as the style to follow, so videos are not random. `src/reference` studies it once and
saves `data/references/<ref-id>/profile.json`:

```json
{ "channel": "https://www.youtube.com/@name", "title": "Channel name", "studiedAt": "ISO date",
  "videos": [{ "id": "...", "title": "...", "seconds": 600 }],
  "shotSeconds": 4.2,                       // average time between cuts (measured with ffmpeg, free)
  "shape": "16:9",
  "look": "one line on the visual style, e.g. 'cinematic photo-real, warm golden light, slow drone shots'",
  "pictureStyle": "style words for picture prompts",
  "stockStyle": ["drone", "close up", "warm light"],
  "captions": { "on": true, "position": "bottom", "style": "word", "uppercase": false },
  "layout": "full | corner | side | circle | mixed",   // mixed = full and side by turns
  "mix": { "avatar": 20, "images": 50, "stock": 30 } }
```

The screen fills its own fields from the profile (picture pace from `shotSeconds`, picture style, mix, layout, captions),
and `input.json` gets:
- `"reference": { "id": "<ref-id>", "channel": "...", "look": "..." }`
- `"stock": { "style": [...] }`
- `"plan": { "styleLine": "<look>" }`

The parts that read it:
- **plan:** `plan.styleLine` / `reference.look` in every prompt and keyword.
- **stock:** `stock.style`, added to its queries and ranking.
- Everything else comes in through fields they already read.

## Keys (environment variables, each user's own)

`AI33_API_KEY`, `ELEVENLABS_API_KEY`, `OPENROUTER_API_KEY`, `OPENLUX_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`,
`PEXELS_API_KEY`, `PIXABAY_API_KEY`, `WEBSHARE_API_KEY`, `APIFY_API_TOKEN` (paid stock extras, off unless the user turns them on).
Stock proxies: `YTDLP_PROXY_FILE` (the screen's proxy list), `YTDLP_PROXY_FALLBACK`, `YTDLP_PROXY_FIRST`.
Read them from `process.env` (the main tool will set them). A `.env` file in `heygen-tool/` may hold them while testing; it is
git-ignored and must never be printed.

## Sample data for free tests

A finished 2-minute test job from the older pipeline:
`<your-workspace>/heygen-studio/data/jobs/20261111-120810-test-forced-into-an-amish-marriage-2-min-016a`
It has `voice/voiceover.mp3`, `voice/voiceover.srt`, `timeline.json` (slots with kind, start, end, dur, text), `images/*.jpg`,
`stock/*.mp4`, `keywords.json` and `preview.mp4`. Copy what you need into a new job folder under `heygen-tool/data/jobs/`; do not
edit the original.

## Older code to reuse (read it, copy what helps, do not edit it)

`<your-workspace>/heygen-studio/engine/`: `stages/2-voice.js` (ai33 voice plus SRT plus word times),
`lib/ratio.js` (avatar/images/stock scheduler, tested), `stages/4-prompts.js`, `stages/5-keywords.js`, `stages/6-images.js`,
`stages/8-stock.js` (YouTube via yt-dlp plus a Gemini check), `stages/9-render.js` (ffmpeg render). The Gemini bulk image tool lives in
`<your-workspace>/bulk_image_generator/` (read its README and PROFILES.md).

Note: the ffmpeg on this Mac has no subtitle or drawtext filter, so captions are drawn as images (Pillow or canvas) and overlaid.
