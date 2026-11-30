# Plugging Avatar Studio into another tool

This folder is the engine. The screen in `public/` is only one way to drive it, so the other tool can bring its own layout and
interface. Every part runs on the user's own computer, with the user's own accounts and keys. No assistant or AI model is
needed at runtime except the optional prompt writer, which uses the user's own key.

## What is inside

| Part | Folder | Main function | Readme |
|---|---|---|---|
| Make video runner (order, cost gate, Stop/Continue) | `src/job` | `make(input, { allowPaid })` | `src/job/README.md` |
| Voiceover and captions (own recording + Whisper, ai33, ElevenLabs) | `src/voice` | `makeVoice(jobDir, opts)` | `src/voice/README.md` |
| Plan: mix, picture prompts, stock keywords | `src/plan` | `plan(jobDir, opts)` | `src/plan/README.md` |
| Pictures with Gemini in the user's own Google accounts | `src/images` | `generateImages(jobDir, opts)` | `src/images/README.md` |
| Stock clips (Pexels, Pixabay, YouTube, Dailymotion, optional paid extras) | `src/stock` | `fillStock(jobDir, opts)` | `src/stock/README.md` |
| Final video: layouts, captions, fonts | `src/render` | `render(jobDir, opts)` | `src/render/README.md` |
| HeyGen login (plain Chrome window, saved profile), several accounts | `src/login.js`, `src/chrome.js`, `heygen.js` | `login(account)`, `logout(account)`, `status()` | `README.md` |
| HeyGen avatar list (free) and avatar clips (HeyGen credits, after a yes), headless | `src/heygen` | `listAvatars()`, `makeAvatarClips(jobDir, opts)`, `estimate(jobDir)` | `src/heygen/README.md` |
| ego lite: search pages read in the user's own ego lite browser (optional) | `src/ego` | `egoStatus()`, `searchVideos(opts)` | `src/ego/README.md` |
| Follow a channel: measure a YouTube channel's style (cut pace, presenter/B-roll share, shape, captions) | `src/reference` | `study(url, opts)`, `list()`, `load(id)` | `src/reference/README.md` |
| Example screen ("Cream") and its local server | `public/`, `server.js` | `node server.js` | `public/README.md` |

All parts talk through one job folder, `data/jobs/<job-id>/`. Its files and `input.json` are described in `docs/CONTRACT.md`.

## Three ways to connect it

### 1. Over HTTP (easiest for any interface)

Run `node server.js` (port 4870; `HG_PORT` changes it), then call the routes from your interface:

| Route | What it does |
|---|---|
| `GET /api/status`, `POST /api/login`, `POST /api/close` | HeyGen login state, open the login window, close the window |
| `GET/POST /api/keys` | Read which keys are set (last 4 characters only), save a key `{ name, value }`. An empty `value` takes the saved key out again and answers `{ ok, removed: true }`; only the tool's own screen may do that (403 otherwise) |
| `POST /api/keys/test` | Try a saved key `{ name }` with a call that costs nothing; answers `{ works: true, false or null, message }` (null = cannot be checked for free) |
| `POST /api/keys/reveal` | The saved key itself `{ name }`, for the key fields on the API keys page (a saved key is in its field as dots, so it can be selected, cut and changed); answers `{ ok, value }`. Only the tool's own screen gets it: a request with another page's `Origin`, or with a `Host` that is not this computer, gets 403. Never log the answer |
| `GET/POST /api/proxies` | Proxy list for stock clips |
| `POST /api/upload` | Raw file body + `X-File-Name`, for a voiceover or a photo |
| `GET /api/plan/providers` | The AI list of the API keys page: `auto` first (Automatic: Gmail accounts, then the Gemini key, then OpenRouter; its `paidUsdPer10Min` is the price of that paid last step), then the free `gemini-web` writer (the user's Google accounts, no key) and the writers with a key, each with its models and prices |
| `GET /api/heygen/accounts`, `POST /api/heygen/add`, `POST /api/heygen/use`, `POST /api/logout` | HeyGen accounts: list, add one more, choose the one in use, sign out `{ account }` |
| `GET /api/avatars` (`?public=1`, `?fresh=1`) | The avatars of the HeyGen account in use, each with its looks count and whether it is usable |
| `POST /api/avatars/from-image` | Make a new avatar from an uploaded photo `{ image, name }` in the user's own HeyGen (see "New avatar from a photo") |
| `GET /api/heygen/voices` | The account's own HeyGen voices (free) |
| `GET /api/reference/list`, `GET /api/reference/status`, `POST /api/reference/study` | Studied channels, study progress, study a channel `{ url, fullVideo, allowPaid, freeOnly }`. When the free look step fails the status says `needs_ok` with the cost: send the same link again with `freeOnly: true` (measured parts only) or, after the user's yes, `allowPaid: true` (one call under 1 cent) |
| `GET /api/envato/accounts`, `POST /api/envato/add`, `…/finish`, `…/pause`, `…/remove` | Envato Elements accounts for stock clips (a row with `limitedToday` has reached Envato's own limit for today) |
| `GET /api/ego/status` (`?probe=1`), `POST /api/ego/open` | ego lite on this computer: `{ installed, ready, version, profiles, message, site, note }` (`profiles`: ego lite's own accounts, `[{ id, name, isDefault }]`; they are added and removed inside ego lite); with `probe=1` ego lite itself is asked (`ready` true or false, else null). `open` starts the app (macOS only for now) |
| `GET /api/my-clips`, `POST /api/my-clips/open` | The user's own clip folder, searched first: `{ dir, count, indexed, indexing: { done, of } or null, last }` |
| `POST /api/my-clips/choose` | Choose any folder: with `{ dir }` that path is taken, without a body the computer's own folder window opens (macOS; written for Windows but not tried there). `needPath: true` means "ask the user for the path". Own screen only (403 otherwise) |
| `POST /api/my-clips/index`, `POST /api/my-clips/index/stop` | An AI describes each clip once (`src/stock/library-index.js`), in the background; `{ verifyPaid: true }` lets it use the paid OpenLux / OpenRouter key after the free checkers. Progress is in `GET /api/my-clips`. Own screen only |
| `GET /api/output-folder`, `POST /api/output-folder` | The folder where finished videos are also saved: `{ dir }`. POST with `{ dir }` takes that path, with no body opens the computer's folder window, with `{ clear: true }` takes it away. Own screen only. The example screen sends it with every video as `output.folder` |
| `GET /videos/<file>` | A finished video. `Range` requests are answered with 206, so a player can jump forward and back |
| `GET /api/tools` | Chrome, ffmpeg, Whisper, Pillow, yt-dlp on this computer |
| `GET/POST /api/gemini/accounts`, `POST …/skip`, `POST …/stop` | Gmail accounts for images: list with today's numbers, add N (login windows one after another) |
| `POST /api/gemini/accounts/login` | Open the login window again for ONE account already in the list `{ name }` (a row that is not signed in); no new account is made |
| `POST /api/gemini/accounts/remove` | Take ONE account off the list `{ name }`. Its saved login is put aside by `src/images`, never deleted. Only the tool's own screen may do that (403 otherwise) |
| `POST /api/make` | Start a video from the `input.json` fields; answers `{ ok, jobId, state, needsOk, cost, message }` |
| `GET /api/jobs`, `GET /api/jobs/<id>` | Every job, or one job's live steps: `steps{}` (each `state`, `pct`, `note`), `running: ['images','avatar']` (the steps running right now, in step order: several run at once since 29 Nov 2026, the avatar next to the plan's AI, images and stock), `step` (the first of them), `message` |
| `POST /api/jobs/<id>/approve`, `…/resume`, `…/stop` | Yes to a paid step, continue, stop |
| (at server start) | `job.resumeInterrupted()`: videos left 'running' or 'waiting' by a closed or killed tool go on by themselves, newest first, once per start, only when `status.json` changed in the last 24 h, with the stored yes answers (HeyGen is never paid twice). Each running job holds `jobs/<id>/run.lock` { pid, host, startedAt, beat }; another process that finds it live gets 409 `BUSY` and the screen shows the job as working |
| `POST /api/jobs/<id>/redo` | `{ steps: ['stock'] }` makes those steps again (stock, the new pictures for stock parts without a clip, and the render) and keeps voice, plan, images and the avatar clips, so no new HeyGen credits. Redone steps ask for their yes again. 409 `BUSY` while the job runs or waits. CLI: `node src/job/cli.js --redo <id> --steps stock` |
| `GET /api/videos` | Finished videos, and `folder`: where they are on this computer |
| `POST /api/videos/reveal` | `{ name? }` shows the videos folder, or that one video in it, in Finder / Explorer. Own screen only |
| `GET /api/sound`, `POST /api/sound`, `POST /api/sound/test` | `{ on }`: does the tool ring when a video is ready, fails or waits for a yes. `POST { on }` switches it (kept in `data/sound.json`); `…/test` plays the ready chime now. Both POSTs: own screen only. The SERVER plays the files in `public/sounds/` (made by `docs/make-sounds.js`) with `afplay` (macOS), PowerShell (Windows) or `paplay` (Linux), so it rings with the page hidden and while the host app shows another screen: the host app has nothing to add. `HG_SOUND_CMD` replaces the player (tests), `HG_SOUND_EVERY_MS` (default 2000) is how often the server looks at the job folders |
| `GET /api/insights` | `?range=` `today`, `7`, `30` (default; an unknown range is 30) or `all`: what the videos cost and how fast they are made, as `totals`, `days[]` (one row per day, zeros included), `steps[]` (average seconds until each step was ready), `lengths[]` (the time to make, per length group: under 3 minutes, 3 to 20, over 20: a short and a long video are never averaged together, because time does not grow with length), `accounts[]` (pictures per Gmail account) and `videos[]` (newest first, at most 200; each with `stepsReady`: seconds after the start when each step was ready). Read-only and free: counted from each job's `status.json`, `input.json` and `log.txt` by `insights.js` (test: `insights.test.js`), and kept as one small record per video in `data/insights/<id>.json`, so a video whose folder was deleted by "Move to folder" still counts (`gone: true`). HeyGen credits come from the avatar step; `voiceCredits` is the price shown before the video started; dollars are the prompt AI and the stock AI check (paid web search writes no cost line yet). Credits and dollars are never added together, and a number the logs do not hold is `null`, never 0 |
| `POST /api/videos/move` | `{ name, dir? }` the video leaves the tool: the mp4 goes to `dir`, else to the chosen "Finished videos" folder, else to a folder the user picks in a folder window; then its entry in the list and the whole `jobs/<id>` folder are deleted. Answers `{ ok, movedTo, freedBytes }`; refused (409) while that video is being made; a file already in the folder is never written over. Own screen only |

### 2. From Node

```js
const job = require('./src/job');
const r = job.make(input, { allowPaid: false });  // returns at once; paid steps stop at state "needs_ok"
job.status(r.id);                                 // live steps, needsOk, cost, warnings, video path
job.approve(r.id, { step: 'voice' });             // the user's yes to one paid step ({ all: true } = every step)
job.resume(r.id); job.stop(r.id); job.list();
```

### 3. One part at a time

Call a part's main function on a job folder that holds what it needs (each readme lists its inputs and outputs). For
example, `generateImages(jobDir, { log, signal, onProgress })` reads `plan/prompts.json` and writes `images/img_<i>.png`.

## Keys (each user's own)

The parts read keys from environment variables: `AI33_API_KEY`, `ELEVENLABS_API_KEY`, `OPENROUTER_API_KEY`,
`OPENLUX_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `PEXELS_API_KEY`, `PIXABAY_API_KEY`, `WEBSHARE_API_KEY`,
`APIFY_API_TOKEN` and `SERPER_API_KEY`. The prompt writer `gemini-web` needs no key: it uses the Google accounts of the
pictures part. `server.js` saves the keys typed on the API keys page in `heygen-tool/.env`, which is git-ignored.
`HG_ENV_FILE` moves that file, for example into your own data folder when the tool folder is read-only.
Never ship a key with the tool.

## Where data is kept

`data/` holds the job folders, the finished videos (`data/videos/`), uploads, the proxy list, and one Chrome profile per
account (`data/profiles/`, which holds the logins). Move it with `HG_DATA_DIR`. Never share `data/profiles`.

## Install on a new computer

See "Install" in `README.md`. In short: Node 22+, Google Chrome, ffmpeg, and Python 3 with the packages of
`requirements.txt` (faster-whisper and Pillow) in the tool's own `.venv` folder; optionally yt-dlp. There are no npm
packages to install. `GET /api/tools` says what is found on the computer.

The voice and the captions look for Python in `heygen-tool/.venv` first. `WHISPER_PYTHON` and `HG_PYTHON` point them at
another Python. This matters when you call the parts from your own Node process and keep the venv somewhere else.

## Rules to keep

- **No spending without a yes.** Every paid step stops at `needs_ok` with the cost first. `allowPaid: true` on
  `POST /api/make` is the one yes for the whole video; the example screen's Make video button sends it.
- **A video with avatar parts needs `avatar.name`.** Without it `POST /api/make` answers 400 `NO_AVATAR` before
  anything runs, so the voice is not paid for a video that cannot be finished.
- **Pictures:** every ready Google account works at the same time, each in its own hidden browser. A weak or busy
  computer holds some back (logged). An account that stops hands its pictures to the others at once. Nothing opens on
  the screen except login windows.
- **Envato:** every signed-in account downloads at the same time (up to 10), each on its own clip; the 1080p file
  first, never 4K. An account at its limit or signed out hands over at once.
- **ego lite:** a few searches at the same time (`HG_EGO_LANES`, default 3), going round every ego lite profile, in
  minimized windows (ego lite has no hidden mode).
- **At most 1,000 pictures per Google account per day,** or fewer if Google stops it earlier (`HG_IMAGES_DAILY_CAP`
  changes it).
- **Google and HeyGen logins happen only in a plain Chrome window,** with no debugging port, because Google refuses
  sign-in in automated browsers.
- **Neutral words on the screen** for stock sources. The details stay in `log.txt`.

## Newer input fields (27 Nov 2026)

- `plan.provider: "auto"` (the screen's default since 29 Nov 2026, sent without a `model`): the plan part's own free-first
  order, switching by itself when a step stops: the user's Gmail accounts, then the Gemini API key, then OpenRouter
  (DeepSeek V4 Pro, paid, only with `allowPaid`). A step that is not set up is skipped.
- `plan.provider: "gemini-web"`: picture prompts and stock keywords written free by the user's logged-in Gemini accounts
  (headless). If Google shows its "unusual traffic" page (error code `blocked`) or no account is logged in, the plan
  falls back to its free basic prompts. Keep VPNs off: Google blocks traffic it finds unusual.
- `images.character` (29 Nov 2026): the path of one photo (JPG, PNG or WebP; the screen saves it through
  `POST /api/upload`). Every picture then shows that same person: `src/images` puts the photo into the Gemini tool's
  own character option, in every account's headless browser. Leave the field out for pictures without a fixed person.
- `plan.subSeconds`: any number of seconds per picture (1 to 30), not only 3, 4 or 5.
- `captions.color` / `captions.highlight`: any hex colour. For one colour only (no highlight), send the same colour twice.
- `captions.uppercase`, `captions.outline` (`thin` | `none`), `captions.shadow` (true/false).
- `settings.hideWindows`: on by default; everything except login windows runs headless.
- `reference`, `stock.style`, `plan.styleLine`: filled from a studied channel (see "Reference channel" in `CONTRACT.md`).
  Since 29 Nov 2026 the example screen also sends the channel's pace: `plan.subSeconds` (its exact seconds per shot),
  `plan.hook` (`cutSeconds`, `avatarOpenSeconds`) and `plan.shot` (0.8 to 1.2 times its shot length for images and
  stock, its presenter's visit length for the avatar, never under 2 s). A profile whose look is only defaults
  (`lookFrom: "defaults"`) gives the pace and shape only.
- `output.folder` (29 Nov 2026): an absolute folder path. After the render the video is also saved there (a hard link
  when possible, else a copy, never over another file); `status.video.saved` holds the path. A missing or read-only
  folder gives a note and the job still finishes.
- `stock.verifyPaid`, `stock.libraryDir` (29 Nov 2026): the clip check and the folder index use the free checkers
  first (Gemini key's free tier, then the Gmail accounts); `verifyPaid: true` lets them go on with the paid OpenLux or
  OpenRouter key. `libraryDir` is the user's own clip folder (`GET /api/my-clips`).
- `stock.engine` (29 Nov 2026): `"ego"` reads the YouTube and Dailymotion search pages through the user's own ego lite
  browser (`src/ego`; downloads stay with yt-dlp); `"auto"` or nothing is the usual search. The example screen sends
  `"ego"` from the start when ego lite is installed. ego lite's terms are for personal use and limit automated
  scraping, so `src/ego` reads one page at a time with a pause, at most 60 pages per job.

## HeyGen avatar clips (28 Nov 2026)

`src/heygen/clips.js`, run by the job runner's avatar step:
- The avatar parts of the voiceover are joined into one audio, and ONE HeyGen video is made in the user's own logged-in
  account (headless): Apps → Single scene, the avatar from `input.avatar.name` (its first look), the mode from
  `input.avatar.mode` (`pro` | `turbo` | `lipsync` = HeyGen's Pro / Turbo / Lip sync), Landscape or Portrait from
  `input.avatar.resolution`, 1080p, Generate.
- It waits for HeyGen, downloads the video, cuts off plain side bars and cuts it into `avatar/avatar_<i>.mp4`.
- Credits: from the user's own HeyGen plan, read from HeyGen's balance before and after (`avatar/heygen_state.json`).
  First real test: 8 s in Lip sync mode = 1 credit, about 80 s. A whole 20 s video through `POST /api/make` passed
  the same day (1 credit, 1080p avatar, about 2 minutes for the avatar step). Only Wide 16:9 with Lip sync has been
  run for real; Tall 9:16, Turbo and Pro have not.
- Never twice for the same audio: once Generate is pressed the state file is written, and a re-run only downloads.
- Without a yes it answers `needs_ok` with `estimate(jobDir)` (about 1 credit per 10 s until more runs are measured).

Still not built: the HeyGen voice (HeyGen speaking the script), and choosing a look other than the first.

## New avatar from a photo (29 Nov 2026)

`src/heygen/create.js`, used by `POST /api/avatars/from-image { image, name, voiceId, allowPaid }`:
- `createAvatar({ image, name, voiceId, account, allowPaid, log, signal })` drives HeyGen's own steps headless in the
  user's logged-in account: Avatars → New Avatar → A new character → upload the photo → the name → Continue.
- It answers `{ ok: true, avatar: { id, name }, credits }`, or `{ ok: false, reason, message, estimate }` with reason
  `needs_ok` (HeyGen shows a price and there is no yes), `name_taken`, `photo_refused`, `not_logged_in`,
  `heygen_changed` or `timeout`.
- In the test it took about 30 seconds and cost 0 credits. The same photo and name never make a second avatar.
- `image` must be a file uploaded through `POST /api/upload`; the name is 1 to 40 characters.
- `voiceId` is accepted but not used yet: HeyGen makes the avatar without a voice, and the video uses the tool's own
  voiceover. `GET /api/heygen/voices` lists the account's own voices for when that step is added.

## Tests (all free, no paid calls)

```bash
node src/voice/test.js --clean
node --test src/plan/test/plan.test.js
node src/images/test.js
node src/stock/test.js
node src/job/test.js --real     # includes one real free run: recording → Whisper → plan → test pictures → render
node src/reference/test.js
node src/heygen/test.js        # avatar clips part, free (no HeyGen call)
node src/ego/test.js           # ego lite part, free (needs nothing installed)
node server.test.js            # who may read a saved key (own port, empty data folder, made-up key)
for f in src/plan/test/*.test.js; do node --test "$f"; done
```
