# src/job: the Make video runner

Joins all the parts into one button. It takes what the user chose on the screen (`input.json`), makes the job folder
`data/jobs/<job-id>/`, then runs every part, several at once where they can (see "Order and speed" below):

| Step | Part | Cost |
|---|---|---|
| 1. Voice and timing | `src/voice`: own recording with Whisper, ai33 / ElevenLabs, or the HeyGen voice (HeyGen speaks the script first) | recording: free; ai33 / ElevenLabs / HeyGen: credits |
| 2. Plan, prompts and keywords | `src/plan` | `auto` (the screen's default): free first, the user's Gmail accounts and Gemini key; DeepSeek V4 Pro on OpenRouter only if the free ones stop and only with the yes (at most about 2 US cents for 10 minutes); a paid AI chosen by name: under 1 US cent, with the user's key; basic: free |
| 3. Images | `src/images` (Gemini in the user's own browser) | free |
| 4. Stock data | `src/stock` (Pexels, Pixabay; optional extras) | free, including the clip check (the Gemini key's free tier, then the user's Gmail accounts). Optional, each asks first: the paid part of the clip check (`stock.verifyPaid`, the user's OpenLux / OpenRouter key when the free checks run out, about 0.05 cent per clip) and the extra search / download from the user's own Apify credit, used only when the free sources fail (up to the budget per video, default $0.50) |
| 5. Avatar | `src/heygen` (not built yet) | HeyGen credits (about 1 per 10 s of avatar) |
| 6. Final video | `src/render` | free |

When the video is ready it goes to `data/videos/<job-id>.mp4`, so the Videos page lists it: a hard link to the job's
`final/final.mp4` (one file on disk with two names, since 29 Nov 2026), or a copy only when linking fails (another disk, a
drive without hard links). An older entry with the same name is moved to `data/videos/old/` first, never overwritten. The
link is safe because the render puts a new `final.mp4` in place by rename and keeps the earlier one in `final/old/`.

A job folder may be removed from outside (for example "Move to folder" on the Videos page) when `status(id).state` is not
`running` or `waiting`; stop a waiting one first (`stop(id)` takes it out of the queue at once). The runner keeps nothing
else about a job in memory: the list and every status are read from the folders.

When `input.output.folder` (a full path, chosen on the screen) is set, the finished video is also saved in that folder
(the student's own folder): a hard link when possible, else a copy, never overwriting (`name (2).mp4`). The step note says
"saved in <folder>"; a missing or read-only folder gives a note instead, and the video stays in the Videos list.

## Order and speed (29 Nov 2026)

The owner: "isko as soon as possible full fast fast karni hai". Each step starts as soon as what it needs is ready:

| Step | Waits for |
|---|---|
| Voice and timing | nothing |
| Plan | the voice. The plan part's `onTimeline` hook says when plan/timeline.json is on disk and final, before its first AI call |
| Avatar (HeyGen) | the voice and the plan's **timeline**, so HeyGen starts while the AI is still writing |
| Images | the plan |
| Stock data | the plan, side by side with the images (30 Nov 2026) when the computer can carry it; else the images (see below) |
| Final video | the images, the stock data and the avatar |

**Images and stock side by side** (owner's yes, 30 Nov 2026) is **off by default** since a live job failed with it the
same day: the images step started while the stock step's backup-prompt AI held one of the two Gmail accounts, and it
made 0 of 7 pictures. `HG_TOGETHER=on` switches it on. `HG_TOGETHER=auto` decides by the computer: at least 6 logical
cores and 8 GB free memory, or 16 GB in all (macOS reports most free memory as cache: 0.3 GB "free" on the owner's 24 GB
Mac), plus a Gemini key or at least 2 ready Gmail accounts. When it is on:
- the images get the first claim on the Gmail accounts: they wait (every 3 s, at most 2 minutes) while another part holds
  one, and they keep one spare for the stock part's clip check;
- the stock step's backup prompts and backup pictures, and its new pictures for holes, start only after the images step
  (one images run per job at a time);
- images that still come out under half are made again as soon as the stock clip search is over, without a Continue, the
  way they would have been one after the other;
- a failed images or stock step ends the other one (the stock search stops right after its current work: `fillStock`
  gets `signal` but has no Stop of its own yet), Stop ends both, and Continue and the cost gates work as before.

**Render prebuilder (optional).** When the render part has `startPrebuilder(jobDir, { log, signal })` → `{ stop() }`, the
runner starts it with the run and awaits `stop()` right before the final render, or at the end when the job stops early.
Its errors are one log line and never fail the job.

Status saves: at most one per 400 ms, and the last change is saved when the 400 ms are up, so a note followed by a long
wait reaches the screen.

Backup pictures (speed round 2): when the stock step starts, the plan part's `backupPrompts` writes picture prompts for
every stock slot (backup rows in plan/prompts.json, the timeline unchanged), and `generateImages` makes them with
`spare: 1` (one Gmail account stays free for the stock part's clip check), all while the clips are searched. Then:
- a stock part without a clip flips to its backup pictures at once through `fillHoles` (no AI, no picture run);
- a part that got a clip drops its backups (`fillHoles` with the other slots, also `slots: []`);
- when every clip is found, the backup run is stopped instead of waited for.
So the job ends about one render (15-20 s) after the slower of avatar and stock. Without `backupPrompts` in the plan part,
the holes are filled after the search as before.

The avatar (about 7 minutes of HeyGen for a 1-minute video) now runs next to the plan's AI, the images and the stock clips.
For the 22:07 video (13 min 26 s, one after the other) that makes about 7 min 50 s. A step that fails or waits for a yes
holds back only the steps after it. Steps already running finish their work (nothing paid is thrown away), then the job
ends `failed` or `needs_ok`. Stop aborts every running step. Continue runs only the unfinished ones.

Status while several steps run: `steps.<name>.state` is `running` for each of them. `running` lists them in step order
(`["images", "avatar"]`), `step` is the first of them, and `message` names them all ("Images, Avatar (HeyGen)…").
When the job ends, `running` is `[]`, and `step` is the step that failed or waits for a yes (`null` when done or stopped).

## Rules it keeps

- **No spending without a yes.** When a step would use paid credits, the job stops at state `needs_ok` and `status.json`
  holds `needsOk: { step, note, estimate }`, for example `{ "step": "voice", "note": "About 2,400 ai33 credits for 1,850
  characters (1 chunk).", "estimate": {...} }`. Nothing is spent until the user approves that step
  (`POST /api/jobs/<id>/approve { "step": "voice" }`); then the job continues. Each yes is remembered in `status.approved`, so
  Continue never asks twice for the same step. `allowPaid: true` with Make video (or `{ "all": true }` on approve) says yes to
  every paid step at once.
  Stock asks when `input.stock.apify` / `apifyDownload` would really run with an `APIFY_API_TOKEN` (note: "Extra search and
  download for stock clips can cost up to $0.50 from your own Apify credit (used only when the free sources fail).", estimate
  `{ paid, usd: budget, amount: "up to $0.50" }`) or when the paid part of the clip check is on (`stock.verifyPaid` with an OpenLux or OpenRouter key; the check itself is free); after the step the note shows the real spend
  ("6 of 6 clips, extras cost $0.08").
  The plan with `auto` follows the plan part's own free-first order (`src/plan/llm.js` `CHAIN`, 29 Nov 2026), asked through
  its `createClient` (no call is made): when a Gmail account is ready or a Gemini key is saved, the plan step is free and
  the cost line shows DeepSeek V4 Pro only as "at most, if the free ones stop" ("Plan, prompts and keywords: free first;
  only if the free ones stop, DeepSeek V4 Pro with your own OpenRouter key, at most about $0.01."). The plan part gets
  `allowPaid` only with the yes, so only then can it hand over to DeepSeek V4 Pro; afterwards the note shows what that
  cost ("…, the paid AI cost under 1 US cent"). With no free AI ready and an OpenRouter key saved, the plan step asks first.
- **Free work never waits.** Your own recording (Whisper), the basic plan, the free AI plan (Gmail accounts, Gemini key),
  Gemini images, Pexels and Pixabay clips and the render run without asking.
- **Neutral words on the screen.** Stock notes never name scrapers or sites; the stock part's own lines and the reasons per
  clip go to `log.txt` only.
- **Nothing half-done is lost.** Every part skips the work it already finished, so Continue picks up where a job stopped,
  failed or was closed. A finished step is never run again (that could pay twice).
- **Honest results.** Images or stock coming up short is a note, not a fake success: the video is still made (the render
  borrows a nearby image) and the message says what is missing and why.
- **Stock parts without a clip become short new pictures** (owner, 29 Nov 2026: one borrowed picture stood for 16 s).
  Right after the stock clips, the runner hands the stock slots that got no `stock/stk_<i>.mp4` to the plan part's
  `fillHoles(jobDir, { slots, onLog, allowPaid, signal })`. That turns each slot into image parts of about `plan.subSeconds`
  (`kind: 'image'`, `wasStock: true`) with new prompts. Then `generateImages` runs again (it makes only the missing
  pictures, free) and the render shows them. The clip check stays as strict as it was. The step note says it plainly,
  with the mix that came out: "1 of 4 clips. 3 stock parts had no matching clip: 5 new pictures, about 3.2 s each. The mix
  came out as avatar 26% / images 67% / stock 7% (asked avatar 24% / images 35% / stock 41%)." Under half of the new
  pictures made: the job stops at Stock data, and Continue makes the rest. If `fillHoles` fails, or the plan part has none,
  the render borrows a picture as before and the note says so. Voice, plan and render are needed: if one fails,
  the job fails with a plain sentence. The avatar is needed too: "HeyGen is not logged in. Log in on the Accounts page, then
  press Continue."
- **Every video checks its own avatar and mix** (after two paid videos on 27 Nov 2026 came out with 0 s of avatar and said
  "ready"):
  - a mix with avatar is refused at Make video when this copy cannot make avatar clips (409 `NO_AVATAR_PART`), before
    anything is paid;
  - an avatar clip counts only when its file is bigger than 0 bytes;
  - when the render shows an image in some avatar slots, the job message says "3 of 15 avatar parts show an image instead of
    the avatar."; when no avatar slot could be shown, the job fails instead of saying ready, the video is not published,
    unusable clips move to `avatar/_unusable/`, and Continue makes them again (asking again before HeyGen credits);
  - when the plan's split is more than 2 points off the asked one, the message gives both ("The mix came out as …
    (asked …)").
  - when fewer than half of the images could be made, the job stops at Images instead of rendering one frozen image
    over most of the video (29 Nov 2026: 0 of 8); Continue starts again at Images and keeps the ones already made.
- **One job at a time.** More Make video clicks wait in a queue.
- **One runner per job, across every window of the tool** (29 Nov 2026: a second runner in the same folder overwrote the
  first one's stock clips and video). `jobs/<id>/run.lock` `{ pid, host, startedAt, beat }` is written when a job is
  queued or run, its beat is refreshed every 5 s, and it is removed at the end. In another tool process (VidStudio's
  server, the CLI) `status()` then shows the job as running instead of "stopped", and start, Continue, redo and Go ahead
  answer 409 `BUSY`. A lock whose process is gone, or whose beat is older than 30 s, is stale: it is ignored and replaced.
  Stop reaches only a runner in the same process.
- **After a restart the job goes on by itself.** `resumeInterrupted()` (server.js calls it when it starts) continues jobs
  that a closed or killed tool left `running` or `waiting`. It takes the newest first, each at most once per start, and
  only when status.json changed in the last 24 hours. It uses the yes answers stored in the job, like Continue, and logs
  "[job] resumed after the tool was restarted". HeyGen never pays twice: its part writes avatar/heygen_state.json before it
  presses Generate, and on a resume it waits for that same video.
- **Keys never go into the job folder.** Any field that looks like a key is dropped from `input.json`.

## Use it from code

```js
const job = require('./src/job');

const r = job.make(input, { allowPaid: false });   // new folder + start (or queue); returns at once
// r = { id, dir, state: 'waiting', message, ... }
job.status(r.id);         // { state, message, step, running, steps: { voice: { label, state, note, pct }, ... }, needsOk, approved,
                          //   cost (the whole job's estimate), warnings, video, log: [last 30 lines] }
job.approve(r.id, { step: 'voice' });   // yes to that step (default: the step that waits); { all: true } = every step
job.resume(r.id);         // continue a stopped or failed job
job.stop(r.id);           // stops after the step in progress
job.redo(r.id, { steps: ['stock'] });  // make those steps and the final video again, keep the rest (409 BUSY while it runs)
job.resumeInterrupted();  // at tool start: continue the jobs a closed or killed tool left running; returns their ids
job.list();               // newest jobs first
await job.estimate(r.id); // { paid, items: [{ step, paid, amount, note }], note }  spends nothing
await job.run(dir, opts); // run in this process and wait for the end (CLI, tests)
```

Job states: `new`, `waiting` (queued or starting), `running`, `needs_ok`, `done`, `failed`, `stopped`.
Step states: `waiting`, `running`, `done`, `skipped` (nothing to do in this mix), `warning`, `failed`, `stopped`.

Progress lives in `<job>/status.json` and the `[job]` lines of `<job>/log.txt` (every part also writes its own lines there).

## Server routes (one line in server.js)

```js
const job = require('./src/job');
// inside api(), before anything else answers /api/make:
if (await job.handle(req, res, url, { send, readBody })) return;
```

| Route | What it does |
|---|---|
| `POST /api/make` | body = the input.json fields, plus `"allowPaid": true` only if the user already said yes to every cost. Answers `{ ok, jobId, state, needsOk, cost, message }`; it waits up to 0.8 s, so a paid first step (ai33, ElevenLabs, HeyGen voice) already comes back as `needs_ok` with its cost. |
| `GET /api/jobs` | newest jobs: `{ ok, jobs: [{ id, state, message, step, needsOk, video, created, finished }] }` |
| `GET /api/jobs/<id>` | `{ ok, ...status, log: [last 30 lines] }` |
| `POST /api/jobs/<id>/approve` | body `{ "step": "voice" }` (or empty: the waiting step; `{ "all": true }`: every paid step). Continues the job. |
| `POST /api/jobs/<id>/resume` | continue a stopped or failed job |
| `POST /api/jobs/<id>/stop` | stop after the step in progress |
| `POST /api/jobs/<id>/redo` | body `{ "steps": ["stock"] }` (plus `"allowPaid": true` only with the user's yes): makes those steps and the final video again and keeps the rest. Voice, plan, images and avatar clips stay, so no new HeyGen credits. A redone paid step asks for its yes again. 409 `BUSY` while the job runs or waits, 400 `BAD_STEP` |

Errors answer `{ ok: false, code, message }`: 400 for missing input (`NO_SCRIPT`, `NO_RECORDING`, `BAD_INPUT`,
`NOTHING_TO_APPROVE`, and `NO_AVATAR`: the HeyGen part is connected, the mix has avatar parts, but no avatar is chosen, so
the job stops before the voice is paid for), 409 `NEEDS_HEYGEN` (HeyGen voice chosen while the HeyGen part is not
connected) and 409 `NO_AVATAR_PART` (a mix with avatar while this copy cannot make avatar clips), 404 `NO_JOB`.

## CLI

```bash
node src/job/cli.js job-input.json                 # new job from a file, then run it (stops at the first paid step)
node src/job/cli.js --job <id> --yes               # continue, yes to every paid step
node src/job/cli.js --redo <id> --steps stock      # stock, new pictures for its holes, final video again; the rest kept
node src/job/cli.js --estimate <id>                # cost only
node src/job/cli.js --status <id>                  # where it is
node src/job/cli.js --list
```

`--fake-images` uses coloured test images (no browser), `--json` prints one line at the end. Ctrl+C stops after the step in
progress. The CLI reads keys from the environment and the git-ignored `heygen-tool/.env` (never printed).

## Test (free)

```bash
node src/job/test.js            # 52 checks with fake parts: order, the per-step yes (needsOk, approve { step } / { all }),
                                # backup pictures during the clip search (a hole flips at once; all clips = stopped, dropped),
                                # run.lock (a child process holding it = live + 409 BUSY; a dead or hung one = replaced),
                                # resumeInterrupted (only running / waiting jobs of the last 24 h, once, not live elsewhere),
                                # steps side by side (the avatar next to images and stock, the status shape, a failure next
                                # to a running avatar, Stop aborting every running step),
                                # stock holes as new pictures (too few = stop, Continue; fillHoles failing), redo + its route,
                                # the Videos entry as a hard link (a copy when linking fails; the older entry keeps its video),
                                # the plan's free-first cost line (free, "at most" for DeepSeek V4 Pro, allowPaid only with the yes),
                                # warnings, failure + Continue, stop, queue, the HeyGen part (its cost gate, not logged in,
                                # HeyGen voice first, no avatar-clips part = refused, 0-byte clips, avatar slots the render
                                # could not show, the plan's mix check, under half the images = stop), the stock extras gate (budget, spend in the note,
                                # no token = no stop, neutral notes), closed-tool jobs, old copies kept, all routes
node src/job/test.js --real     # also one real free run on a 40 s sample recording (Whisper, basic plan, test images,
                                # stock, render), in a temporary data folder
```

Result on 30 Nov 2026: 53 of 53 passed (keys saved on this computer are ignored by the tests; the real run uses a mix
without avatar, so it never needs HeyGen). In the real run the stock step has no source. The real `backupPrompts` wrote 7
backup pictures for its 3 stock slots while the step started, the images part made them (`spare 1` logged), and
`fillHoles` flipped all 3 slots "from the backup" with no AI (about 2.9 s a picture). The render then borrowed nothing. With the real plan part on this computer (Gmail accounts ready, an OpenRouter
key saved, no Gemini key) an 8-minute script's cost line reads "free first: Gmail accounts" with DeepSeek V4 Pro at most
about $0.01. The real run made a 40.0 s, 1920x1080 video in 21 s: voice 0:40 with 11 caption
lines, 7 parts (3 avatar, 2 images, 2 stock), 2 test images, stock noted as "no Pexels or Pixabay key", avatar noted as
"not connected yet", word-by-word captions in sync. Copy: `data/tests/2026-11-14-make-video-runner-test.mp4`.

## The HeyGen part: what the runner calls

For `src/heygen/index.js`, as settled with the main chat on 14 Nov 2026. The runner works without it and picks it up as soon
as the functions exist. (It also accepts the earlier names, `makeVoice` and an estimate shaped `{ paid, amount, note }`.)

| Function | When the runner calls it | What the runner expects |
|---|---|---|
| `estimate(jobDir)` | before the first step, for the whole-job summary | `{ ok, seconds, renders, credits, note }` (`ok: false` before the plan exists is fine) |
| `makeHeygenVoice(jobDir, { allowPaid, log, signal })` | step 1, only when `input.voice.provider` is `heygen` and `voice/voiceover.mp3` is not there yet | writes `voice/voiceover.mp3` (and keeps `avatar/_heygen_full.mp4`); then the runner calls the voice part, which times it with Whisper |
| `makeAvatarClips(jobDir, { allowPaid, log, signal, onProgress })` | step 5, when the timeline has avatar slots | writes `avatar/avatar_<i>.mp4` for every avatar slot, each exactly `dur` long |

Both make-functions answer `{ ok, made, skipped, credits, message }`, or `{ ok: false, reason, estimate, message }`:
- `needs_ok`: without `allowPaid` they spend nothing and say so; the job waits with
  `needsOk: { step, note: estimate.note, estimate }`. Throwing an Error with `code: 'NEEDS_OK'` and `.estimate` works too.
- `stopped`: the job stops.
- `needs_login`, `heygen_changed`, `timeout`: the job fails with a plain sentence, and Continue tries again.

Any other thrown error also fails the job: once HeyGen is connected, a video is not made without its avatar or voice. So does
an avatar clip still missing after `ok: true` ("2 of 3 avatar clips were made… Press Continue to make the rest").

Until `makeHeygenVoice` exists, choosing the HeyGen voice answers 409 `NEEDS_HEYGEN` with a plain message. Without
`makeAvatarClips`, a mix with avatar is refused at Make video (409 `NO_AVATAR_PART`); a mix without avatar still runs.

## Needs from main chat

1. Add the one `job.handle(...)` line above to `server.js`, in place of the current `notWired` answer for `/api/make`.
2. Screen:
   - when a job is `needs_ok`, show `needsOk.note` with a **Go ahead** button → `POST /api/jobs/<id>/approve { step }`;
   - a progress view (for example on the Videos page) that reads `GET /api/jobs` / `GET /api/jobs/<id>` every 2 seconds and
     shows each step's `label`, `state`, `note` and `pct`, with **Stop** (`/stop`) and **Continue** (`/resume`) buttons;
   - when `state` is `done`, the video is already in `data/videos/` (Play and Download work as today).
3. The HeyGen part: the three functions in the table above.
4. Stock part (optional): a `signal` option in `fillStock`, so Stop can end it mid-way. Today Stop waits for the clips in
   progress.
5. `docs/CONTRACT.md` (shared file): add `src/job/` to the "Who owns what" table (interface chat).
