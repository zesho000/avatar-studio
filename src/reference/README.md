# Reference channel (`src/reference/`)

The user pastes a YouTube channel link (or 1-3 video links, or a playlist link). The tool studies it **once** and saves
its style as `data/references/<ref-id>/profile.json` (format: `docs/CONTRACT.md`, "Reference channel"). The tool's videos
then follow that style's pace, look, captions, layout and mix instead of random choices.

The look is described by **the user's own logged-in Gemini web app** (gemini.google.com, one of the Gemini accounts of
`src/images`), which watches the videos. That is free. The paid vision call is only a fallback.

## Use it

```js
const { study, list, load, inputFields } = require('./src/reference');

let r = await study('https://www.youtube.com/@NatGeo', { log: line => console.log(line) });
// r = { ok: true, id: 'natgeo', profile: {...}, dir }            Gemini web described the look (lookFrom: 'gemini-web')
// or, when Gemini web failed and a key is set:
// r = { ok: false, reason: 'needs_ok', estimate: { amount: 0.0047, note, ... }, geminiWebError: { code, error }, id, dir, free }
r = await study(url, { allowPaid: true });   // the user said yes: only the paid step runs now (the free results are kept)
r = await study(url, { freeOnly: true });    // the user said no: finish with the free measures and defaults

await study('https://youtu.be/AAA, https://youtu.be/BBB');               // exactly these 1-3 videos
await study('https://www.youtube.com/playlist?list=PL...');              // the playlist's first 3 videos
await study('@NatGeo', { pick: 'newest', count: 4, fullVideo: true });   // newest instead of most viewed; whole videos

list();            // [{ id, done, channel, title, studiedAt, videos, shotSeconds, shape, layout, lookFrom, dir }], newest first
load('natgeo');    // the saved profile.json, or null
inputFields(profile, id);  // { reference, stock: { style }, plan: { styleLine }, ratio, images: { style }, layout: { avatar }, captions }

const { analyzeWithGemini } = require('./src/reference/gemini-web.js');
await analyzeWithGemini(['https://www.youtube.com/watch?v=...'], { log, signal, account: 'acc2' });
// → { answer: { watched, look, pictureStyle, stockStyle, captions, presenter, layout, mix, shotSeconds }, raw, account, seconds }
// throws GeminiWebError with .code: no_account | not_logged_in | gemini_refused | timeout | ui_changed | stopped
```

```bash
node src/reference/cli.js study https://www.youtube.com/@NatGeo            # top 3 videos, look from Gemini web (free)
node src/reference/cli.js study https://www.youtube.com/@NatGeo --newest   # the newest videos instead
node src/reference/cli.js study --videos "https://youtu.be/AAA,https://youtu.be/BBB"
node src/reference/cli.js study "https://www.youtube.com/playlist?list=PL..." --full
node src/reference/cli.js study <link> --yes      # if Gemini web fails: the paid look step (under 1 cent)
node src/reference/cli.js study <link> --free     # never the paid step
node src/reference/cli.js study <link> --account acc2 --count 4 --no-gemini
node src/reference/cli.js list
node src/reference/cli.js show natgeo
node src/reference/test.js                         # free offline tests
```

`study(input, opts)` never throws. Answers:

| Answer | When |
|---|---|
| `{ ok: true, id, profile, dir }` | done (`cached: true` when it was already studied; `force: true` studies it again) |
| `{ ok: false, reason: 'needs_ok', estimate: { amount, note }, geminiWebError, id, dir, free }` | free steps done, Gemini web failed, a key is set and the paid step was not allowed yet |
| `{ ok: false, reason: 'look_failed', error, id, dir }` | the paid call failed (the free results are kept: call again) |
| `{ ok: false, reason: 'error' \| 'stopped', error }` | a bad link, yt-dlp refused, or the `signal` was aborted (Stop) |

Options: `pick` (`'top'`: a channel's most viewed long videos; `'newest'`), `count` (3; how many channel videos, 1-4),
`fullVideo` (false), `allowPaid` (false), `freeOnly` (false), `force` (false), `geminiWeb` (true; `false` skips it),
`geminiAccount` (an account name like `acc2`; default the best ready one), `log(line)`, `signal` (AbortSignal),
`model` (another vision model id for the paid step), `sampleSeconds` (75), `frames` (8), `maxVideos` (15), `subsPauseMs`
(15000; the pause before a subtitle download is tried again after a 429), `root`
(default `data/references`, or env `REFERENCE_DIR`), `env` (keys object instead of `process.env` + `.env`), `bins`
(`{ ytdlp, ffmpeg, ffprobe }`; env `YTDLP_PATH`, `FFMPEG`, `FFPROBE`), `fetchImpl` (tests).

## Links that work

| Link | What is studied | Ref id | Title |
|---|---|---|---|
| channel: `youtube.com/@name`, `@name`, `/channel/UC...`, `/c/name`, `/user/name` (a tab like `/shorts` at the end is fine) | its 3 most viewed long videos (`pick: 'newest'`: the 3 newest) | `name` (`name-newest`) | the channel name |
| 1-3 videos: `watch?v=`, `youtu.be/`, `/shorts/`, `/live/`, `/embed/`; comma, space or newline between them | exactly those videos (more than 3: the first 3) | `videos-<id1>-<id2>...` | `<first video's channel> selected videos` |
| playlist: `youtube.com/playlist?list=...` | its first 3 public videos | `playlist-<list id>` | the playlist title |

A `watch?v=...&list=...` link counts as that one video. One channel or playlist link at a time (not mixed with videos).
The ref id comes from the link alone, so the same link is found again without any download.

## Steps

Free (yt-dlp + ffmpeg, no keys):

1. **List** the videos. A channel: its "Videos" tab (`--flat-playlist`); Shorts (60 s or less, or a `/shorts/` link) and
   live streams are skipped. `pick: 'top'` sorts by the view counts on that list (the newest 300 long videos are ranked,
   about 5 s); `'newest'` keeps YouTube's order. Videos of 3+ minutes go first (short ones are often trailers). Video links:
   one `yt-dlp -j` each (title, length, channel), at the same time; a broken link is left out. A playlist: its first 3.
2. **Sample**: download about 75 s of each video at 360p, video only, from about 25% in (past the intro), all at the same
   time. With `fullVideo: true` the whole video is downloaded (still 360p, video only). A channel video that fails is
   replaced by the next one.
3. **Measure** with ffmpeg: cuts with scene detection (`select='gt(scene,0.3)',showinfo`; cuts closer than 0.4 s count
   once) → `shotSeconds` = all sampled seconds / all shots. `shape` from the width and height (`16:9` or `9:16`).
   Average brightness and colour (`signalstats`, one frame a second) → `light`.
   **Shot types** (`shots.js`, ffmpeg + plain JS): the same ffmpeg pass also gives 2 frames a second as tiny grey pictures
   (64x36). See "Shot types" below → `breakdown`, and from it `mix`, `layout` and `presenter`.
   **Words per minute**: YouTube's own auto subtitles of each sampled video (the original-language track, `.*-orig`,
   json3; words / the video's length). A "429 Too Many Requests" is tried again after a pause (twice); no subtitles or
   any error only logs a line (`wordsPerMinute: null`), the study goes on.
4. **Frames**: 8 evenly spaced small JPGs (480 px), spread over the samples (over the whole videos with `fullVideo`), in `frames/`.
5. The downloads are **deleted**. Saved: `free.json` (the free results) and `frames/`.

These free measures fill the profile on their own: `mix`, `layout`, `presenter`, `breakdown` and `wordsPerMinute` come
from them whatever the look step does (Gemini web or the paid call only add `look`, `pictureStyle`, `stockStyle`,
`captions`; their own mix / layout guesses are replaced by the measures). A `free.json` from before the shot types
(`version: 1`) is measured again.

Look (`look`, `pictureStyle`, `stockStyle`, `captions`, `layout`, `presenter`, `mix`):

6. **Gemini web (free, first)** (`gemini-web.js`): picks a ready Gemini account of `src/images` (logged in at its last
   check, its images lock free, not at its daily limit, no Chrome open on it; fewest images today first), holds its lock,
   starts Chrome **headless** on its profile (nothing on the screen), opens a new chat at gemini.google.com/app and sends
   ONE prompt with the YouTube links (a channel: the 3 sampled videos). It waits until the stop button is gone and the
   answer is unchanged over 3 reads (5 min at most), reads the last answer, parses the JSON (code fences are stripped),
   and closes Chrome. A logged-out account is skipped for the next one. The answer is cleaned like the paid one (unknown
   values fall back to the defaults, `mix` always adds up to 100). Gemini's own pace guess is kept as `shotSecondsGemini`;
   `shotSeconds` stays the ffmpeg measure. `lookFrom: 'gemini-web'`, `account`, `costUsd: 0`.
7. **Paid, only if 6 failed and `allowPaid: true`**: ONE call to a vision model with the user's own key: the frames +
   titles + the free measures. Without `allowPaid` (and with a key) the answer is `needs_ok` with the estimate and the
   Gemini web error; the follow-up call does not retry Gemini web for 30 minutes. `lookFrom: 'model'`.
8. **Otherwise defaults** (no key, or `freeOnly`): made from the free measures (look words from the pace and light,
   captions at the bottom; layout and mix from the shot types); `note` says why. `lookFrom: 'defaults'`.

Keys for step 7 (each user's own; from `process.env`, or `heygen-tool/.env` while testing; never printed or logged):
`OPENROUTER_API_KEY` first (model `google/gemini-3.1-flash-lite`, then `google/gemini-3.5-flash-lite`), else
`GEMINI_API_KEY` (`gemini-3.5-flash-lite`, then `gemini-3.1-flash-lite`; low media resolution, low thinking).

## Shot types (`shots.js`)

`shotTypes(videoPath, opts)` → `{ presenterFullPct, presenterSidePct, stillPct, movingPct, presenterVisits,
presenterSecondsEach, shotSeconds, seconds, parts: [{ seconds, cuts, visits }] }`. `videoPath` may be an array: the
videos' frames are then pooled and ONE presenter template is found over all of them (`study()` does this with the 75 s
samples, because one sample often shows the presenter only once; with `fullVideo` each whole video is measured alone and
the results are averaged by length).

1. **Presenter full** = the most repeated near-identical frame: up to 400 candidate frames, each counts the frames within
   a mean abs grey difference of **24** (0-255); the winner is averaged over its matches and matched again.
2. **Presenter side** = the most repeated LEFT half, and the most repeated RIGHT half, among the frames left over (separate
   half tests: a split screen shows the presenter cropped differently from the full shot, so the full template's half
   does not match it). A half template whose other half also repeats is a second camera angle, not a split.
3. A template only counts when it covers 2% of the frames in 2+ separate visits, its matches sit close (median distance
   at most 12), it is sharp (spread 16+), and it is alive (median distance 1.5+: a re-used still picture is not a person
   talking). Frames with little contrast (black, fades, plain colour) never become one. So a channel without a presenter
   gets 0, not a repeated b-roll shot.
4. The rest: **still** when the median change over 5 frames (0.5 s apart, cuts left out) is under 2.5, else **moving**.
5. `presenterVisits` = runs of presenter frames (full or side; a 0.5 s gap is bridged); `presenterSecondsEach` = their
   average length.

In the profile (`breakdown`, the field names of the owner's hand-checked `eliasyoderamish/profile.json`):
`presenter_full_pct`, `presenter_side_pct`, `broll_pct`, `stills_pct_of_broll`, `moving_pct_of_broll`,
`presenter_visits_per_video` and `cuts_per_video` (per 75 s sample, or per whole video with `fullVideo`; `"a-b"` when they
differ), `presenter_seconds_each`, `words_per_minute`. Not measured: `presenter_other_pct` (the presenter in another
framing, e.g. hand-held or outdoors: it counts as still or moving). Derived:
- `mix`: `avatar` = full + side; the rest split into `images` (still) and `stock` (moving); always 100.
- `layout`: `mixed` when full and side are both above 3%, else `full` or `side` (the one above 3%); neither: the look's.
- `presenter: true` when either is above 3%.

### Calibration (15 Nov 2026, @EliasYoderAmish, 4 whole videos at 640x360)

The owner's hand counts were made on contact sheets (one frame every 10 s for seU-9byk2sM, every 15 s for the others,
85-127 frames a video). "At sheet times" classifies exactly those frames (ffmpeg's `fps=1/15` takes each one 7.5 s after
its label), so it compares like with like; "whole video" uses all frames at 2 a second.

| Video | Hand: full / side | At sheet times: full / side | Whole video: full / side | Still / moving (whole) | Visits | Cuts |
|---|---|---|---|---|---|---|
| seU-9byk2sM | 15 / 8.5 | 13.7 / 9.4 | 10.5 / 10.8 | 33.3 / 45.3 | 66 | 291 |
| H8-QNBd7MIo | 6 / 8 | 6.3 / 12.7 | 10.9 / 11.3 | 31.7 / 46.1 | 110 | 496 |
| MHeLh-qgmjI | 8 / 8 | 6.8 / 8.0 | 8.0 / 8.6 | 43.7 / 39.6 | 55 | 334 |
| xl_hsynVY4s | 8 / 19 | 10.6 / 11.8 | 7.8 / 9.1 | 47.7 / 35.4 | 53 | 308 |

- At sheet times the measure is within 2 points of the hand count in 5 of 8 cells. The gaps: xl full +2.6, H8 side +4.7,
  xl side -7.2. Contact sheets of the frames each class picked (24 a class) were checked by eye: full 24/24 right (H8),
  side 23/24 (H8: one attic shot), 24/24 (MHeLh) and 23/24 (xl: one is the presenter side-on, not a split). The xl side shots it misses are the presenter in other framings (holding a lamp,
  on the right, hand-held close-ups), which this measure counts as still or moving.
- Whole video vs sheet: up to 4.6 points apart on the same video (H8 full 10.9 vs 6.3): a frame every 15 s is a small
  sample. The whole-video numbers are the better measure.
- The threshold is flat from 19 to 28 (same results); 24 sits in the middle. 14 (the first try) found no split frames
  because it compared the split's left half with the full template's left half.
- The first try's dark-frame false splits (night lamp shots matching a dark "right half") are stopped by rule 3.
- A real free study of the channel (`count: 4`, 4 pooled samples of 75 s, no Gemini web): full 8.5, side 12.2,
  b-roll 79.4 (40% stills), presenter 3.88 s each, `layout: mixed`, `mix` 21 / 32 / 47, 140 words a minute
  (134-145 per video; the hand count for seU-9byk2sM, measured the same way, is 157), 172 s in all.
- Speed: 4 whole videos (20-32 min each) at the same time, ffmpeg + classifying: 39 s on an M4 Pro.

## Cost

| Step | Cost |
|---|---|
| 1-5 (yt-dlp, ffmpeg) | free (about 1 minute; a few MB at 360p; `fullVideo`: the whole videos at 360p, roughly 2-4 MB a minute, then deleted) |
| 6, Gemini web | **free**: one chat message in the user's own Gemini account (a little of that account's normal daily Gemini use; it does not count toward the tool's 1,000 images a day) |
| 7, OpenRouter `google/gemini-3.1-flash-lite` ($0.25 / $1.50 per 1M tokens), only if 6 failed and the user said yes | at most $0.0047 (0.47 cent) for 8 frames + 15 titles |
| 7, Google `gemini-3.5-flash-lite` ($0.30 / $2.50 per 1M) | at most $0.0067 (0.67 cent); $0 on Google's free tier |

The paid estimate is a worst case worked out before the call (1,120 tokens per frame, 1,500 tokens out) and is returned
as `estimate.amount` and `estimate.note`; the real cost is saved as `costUsd`. Prices checked 15 Nov 2026. A link is
studied once: later calls return the saved profile and cost nothing.

## Outputs (`data/references/<ref-id>/`)

| File | What it is |
|---|---|
| `profile.json` | the contract fields (`channel, title, studiedAt, videos, shotSeconds, shape, look, pictureStyle, stockStyle, captions, layout, mix`) plus extras that are safe to ignore: `presenter`, `breakdown`, `wordsPerMinute`, `source` (`{ kind: channel \| videos \| playlist, input, pick }`), `fullVideo`, `light`, `samples` (cuts per video), `frames`, `lookFrom` (`gemini-web`, `model` or `defaults`), `account`, `geminiSeconds`, `watched` (the links Gemini watched), `shotSecondsGemini`, `model`, `provider`, `costUsd`, `note` |
| `free.json` | the free results (kept so the look step can run later without downloading again; also the last Gemini web failure) |
| `frames/frame_01.jpg ...` | the small frames (the screen can show them as a preview) |

## Proxies and sign-in

yt-dlp uses the same settings as the stock part (`YTDLP_PROXY_FALLBACK`, `WEBSHARE_API_KEY`, `YTDLP_PROXY_FILE`,
`YTDLP_PROXY`, `YTDLP_PROXY_FIRST`, `YTDLP_COOKIES_FROM_BROWSER`): it borrows `src/stock/proxy.js` when it is there
(read only). Without proxies it uses the computer's own address. When YouTube answers "Sign in to confirm you're not a
bot", the error says to add proxies or set `YTDLP_COOKIES_FROM_BROWSER=chrome`.

Gemini web uses only the Gemini accounts the images screen set up (`data/profiles/gemini-<name>/`). No account ready →
`no_account` (the reason per account is in the message). Nothing is clicked on Gemini's own notices (for example "Unlock
the best Gemini for you"): the prompt box and the send button work behind them.

## Tests

`node src/reference/test.js`: 26 offline tests (node:test). A fake yt-dlp (a small Node script) hands out tiny sample
videos made with ffmpeg (16:9 with 5 shots of 2 s, 9:16 with 3 shots of 3 s), a channel list (with and without view
counts), a playlist and per-video info; ffmpeg and ffprobe run for real on the samples. The real `fetch` is switched off,
the paid call is a mock, and the real Gemini web step is replaced by a mock (no Chrome starts). Covered: link parsing
(channel, 1-3 videos, playlist, mixed links, ref ids), the top / newest pick and `count` (at most 4), Shorts/live
skipping, shot length, shape, frames, deleting the downloads, whole-video downloads (`fullVideo`), a broken video link left
out, Gemini web first (no paid call, `shotSecondsGemini` kept apart), Gemini web failing → `needs_ok` → one paid call
without retrying Gemini web, → defaults without a key, the Gemini page itself on a fake page (finished answer, fenced
JSON, refusal, `watched: false`, timeout, signed out, UI changed, Stop), the account choice (busy / limit / logged out /
Chrome open skipped), `needs_ok` without a paid call, the key never in a URL or the log, a failed paid call keeping the
free results, the Gemini API path, Stop, list/load. Shot types on made-up videos (a "presenter" picture with a moving
mouth, a split with a different talking picture on the left and moving footage on the right, a second talking angle, a
re-used still picture, plain colours, panning footage): full / side / still / moving shares, visits and seconds each, no
presenter → 0, black frames, a presenter seen once per sample found only when the samples are pooled, mix / layout rules
(mixed / full / side / none), and a study with no look source filling `breakdown`, `mix`, `layout`, `presenter` and
`wordsPerMinute` from the fake subtitles, a 429 tried again, and subtitles that never come not failing the study.

Real runs on 15 Nov 2026:
- Free steps (`@NatGeo`, before Gemini web): 15 long videos, 3 samples of 75 s at 640x360, 43 cuts → `shotSeconds` 4.89,
  16:9, 8 frames, 57 s in all.
- `analyzeWithGemini` on one public NatGeo video (3 min) with account `acc2` (model shown: Flash-Lite): `watched: true`,
  a full answer in 21 s, Chrome headless and closed after, lock released.

## Install on another computer

- Node 22+ (no npm packages). Google Chrome (for Gemini web; the same as the images part).
- `yt-dlp` on PATH: Mac `brew install yt-dlp`, Windows `winget install yt-dlp`. Keep it current (`yt-dlp -U`).
- `ffmpeg` and `ffprobe` on PATH: Mac `brew install ffmpeg`, Windows `winget install Gyan.FFmpeg`.

## Needs from main chat

- **server.js:** `POST /api/reference/study` `{ url, allowPaid, freeOnly, force, fullVideo, pick }` → `study()` (stream
  the `log` lines as progress; pass a Stop signal). `url` may be a channel, 1-3 video links (comma or newline) or a
  playlist. `GET /api/reference/list` → `list()`, `GET /api/reference/:id` → `load(id)`, and serve
  `data/references/<id>/frames/*.jpg` for the preview.
- **Screen:** a "Reference" field (channel, videos or playlist) with a Study button and a "Top / Newest" choice. On
  `needs_ok` show `geminiWebError.error` and `estimate.note` and ask Yes / No: Yes → `study(url, { allowPaid: true })`,
  No → `study(url, { freeOnly: true })`. Then fill the fields from the profile; `inputFields(profile, id)` gives the
  `input.json` parts.
- **docs/CONTRACT.md:** `layout` may now be `mixed` (the renderer already takes it); the profile has the extra fields
  `breakdown` and `wordsPerMinute`. Add the optional `REFERENCE_DIR` to the environment list; note that `src/reference` may take one
  Gemini account's lock for about 30 s while Gemini web watches the videos.
- **.gitignore:** add `data/references/`: the frames are stills from someone else's channel and must not be shipped.
