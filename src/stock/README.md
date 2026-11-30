# Stock clips (`src/stock/`)

Fills every **stock** slot of a job with a matching video clip. For each entry in `plan/keywords.json` it finds a clip,
picks a lively part of it, and cuts it to exactly that slot's `dur` from `plan/timeline.json`, at the `input.json` canvas
size and with no audio: `stock/stk_<i>.mp4`.

## Use it

```js
const { fillStock } = require('./src/stock');

const result = await fillStock('/path/to/data/jobs/<job-id>', {
  onProgress: ev => console.log(ev.stage, ev.i, ev.status),   // optional, for the screen
});
// result = { total, made, skipped, failed: [{ i, query, reason }], clips: [...], seconds, apifyUsd }
```

"Test" button of the API keys page (one call that costs nothing; Pexels/Pixabay count it as 1 free request):

```js
const { checkKey } = require('./src/stock');
await checkKey('PEXELS_API_KEY', { env: process.env });
// { ok: true, message: 'Pexels key works (8000 videos for "nature").' }
// { ok: false, message: 'The key was refused: ...' }  or  { ok: false, message: 'PEXELS_API_KEY is not set.' }
// SERPER_API_KEY → { ok: null, message: 'This key cannot be checked for free.' }  (every Serper call is a paid search)
// a name that is not a stock key (OPENROUTER_API_KEY...) → null
```

Stock keys: `PEXELS_API_KEY` (GET /v1/videos/search), `PIXABAY_API_KEY` (GET /api/videos/), `WEBSHARE_API_KEY` (the proxy
list, as a job reads it), `APIFY_API_TOKEN` (GET /v2/users/me, shows the plan tier, never the account email),
`SERPER_API_KEY`. Messages never contain the key.

```bash
node src/stock/cli.js data/jobs/<job-id>                     # Pexels, then Pixabay
node src/stock/cli.js data/jobs/<job-id> --youtube --verify  # add YouTube (searched after Envato), check clips with Gemini
node src/stock/cli.js data/jobs/<job-id> --dailymotion --verify   # add Dailymotion (searched with YouTube)
node src/stock/cli.js data/jobs/<job-id> --only 2,4 --force  # make slots 2 and 4 again
node src/stock/cli.js --help                                 # every option
```

Run it again at any time: finished slots are skipped (resume). A stopped run leaves no half-written clip.

## Inputs (from the job folder)

| File | What is used |
|---|---|
| `input.json` | `canvas` `{ width, height, fps }` (default 1920x1080 at 30). Optional `stock` settings, see below |
| `plan/timeline.json` | slots with `kind: "stock"`: `i`, `dur` (or `end - start`), `text` |
| `plan/keywords.json` | `[{ "i": 3, "query": "...", "alt": ["...", "..."] }]`. The old `q` field also works. A slot without a keyword gets a query made from its `text` |

## Outputs (in the job folder)

| File | What it is |
|---|---|
| `stock/stk_<i>.mp4` | H.264, yuv420p, canvas size, canvas fps, no audio, exactly `round(end * fps) - round(start * fps)` frames (the plan and render parts count frames this way), or `round(dur * fps)` when start/end are missing. Resume accepts a clip that is 1 frame off |
| `stock/stock.json` | which source clip went into which slot (source, id, author, page URL, time used, speed), failed slots and rejected clips. Used for resume |
| `stock/CREDITS.txt` | one line per clip: source, title, author, link and license. Keep it with the video |
| `stock/_old/` | an older `stk_<i>.mp4` is moved here (with a time stamp) instead of being overwritten |
| `stock/_cache/search.json` | search results, kept for 24 hours (Pixabay asks for this, and it saves requests) |
| `log.txt` | plain progress lines, `[stock]` prefix, newest last |

A slot that cannot be filled is listed in `result.failed` and in `stock/stock.json` (`failed`), and it has no `stk_<i>.mp4`.
The render part should then show an image or the avatar there.

## Sources

| Source | Key (environment variable) | Default | Notes |
|---|---|---|---|
| Pexels | `PEXELS_API_KEY` (free: https://www.pexels.com/api/) | on, searched last | 200 requests per hour on a free key |
| Pixabay | `PIXABAY_API_KEY` (free: https://pixabay.com/api/docs/, shown after you log in) | on, searched last | 100 requests per minute |
| YouTube | none (needs `yt-dlp`) | **off** | copyright risk, see below. Searched right after Envato, together with Dailymotion |
| Dailymotion | none (public search API, download with `yt-dlp`) | **off** | copyright risk, like YouTube, and searched together with it. Mostly news and TV clips: use the Gemini check |
| Envato Elements | none: the user's own logged-in Envato accounts | **off** | search + license + download in headless Chrome, nothing on screen. **Against Envato's terms (account risk)**: the owner chose it. See "Envato Elements (background)" below |
| My clips | none: a folder (`libraryDir`) | on when a folder is set | the user's own licensed files (e.g. Envato Elements downloads), matched by file name and used **first**. See "My clips (Envato)" below |
| Serper | `SERPER_API_KEY` (https://serper.dev: 2,500 free queries, then **paid**) | **off** | Google video search, after YouTube/Dailymotion and before Apify and Pexels/Pixabay, main and alternative queries only, at most 20 searches per job. YouTube/Vimeo/Dailymotion links only, downloaded the free way. See "Serper" below |
| Apify | `APIFY_API_TOKEN` (**paid**: https://apify.com, small free monthly credit) | **off** | YouTube search run on Apify's computers, after YouTube, Dailymotion and Serper and before Pexels/Pixabay, Creative Commons only by default; plus an optional download fallback. See "Apify (paid)" below |

**Search order (fixed in code, `ORDER` in index.js; owner, 29 Nov 2026):** My clips → Envato → YouTube + Dailymotion
(searched together) → Serper → Apify (the paid helpers, only when ticked, each with its own budget) → Pexels + Pixabay
last ("in ka stock data itna mazay ka nahi hai"). A later group is searched only when the earlier ones found nothing
usable for the slot. The `sources` list only says which sources are on; its order breaks ties. A source's own `tier`
is its match rule (stock sites with rich tags vs video sites), not its place in the order.

A source without its key is skipped with a log line. If no source can run, `fillStock` stops with a clear error.
Keys are read from `process.env` (or `options.env`). The CLI also reads `heygen-tool/.env`. Keys are never printed or logged.

## How a clip is chosen

1. **Your own clips, then free stock sites:** the "My clips" folder (if set) first, then Pexels and Pixabay. YouTube and
   Dailymotion (only if switched on) only when no free clip matched, then Serper, then Apify (both paid).
2. **Search, from exact to wide:** the main query and the `alt` queries of every source are gathered together; the
   shorter forms (first three words, first two words, the last two words, one main word) come only when those found
   nothing usable. A strong match stops further searching (saves API calls).
3. **Rank by match, not by "first that works":** every result is scored on how many words of the slot's queries (main
   and alternatives, never the shorter forms) are in its title and tags (a description adds at most one more). The best
   match is tried first. A clip with the main query's subject ranks above any clip that only matches an alternative.
   Weak matches are left out:
   - Pexels/Pixabay/Envato/My clips: the query's **subject word** and at least one query word. The subject is the
     first word that names a thing, not a describing word ("old"), a generic one ("man", "light", "morning") or an
     -ing word: "man climbing old lighthouse stairs" → lighthouse. 27 Nov 2026 (lighthouse story): this dropped a
     plasma-ball toy, city legs and aerial hills that had matched on "lamp", "walking", "climbing". Also (29 Nov 2026,
     1-hour Amish test): a query counts only with 2+ content words (camera words like "close up" do not count) and a
     subject, and a 3+ word query needs 2 of its words, or the subject alone when it is a long, specific word (8+
     letters: "lighthouse", "typewriter"). This dropped a VU meter for "loud", a Shanghai skyline for "night", a purple
     lava swirl for "fabric" and a dragon temple for "door". Pixabay is asked for `video_type=film` (Pixabay's values:
     all, film, animation), and tags such as abstract, texture, swirl, 3d, cgi, render, vector, illustration, motion
     graphics, animation, cartoon leave a clip out on every source (unless the query asks for that word);
   - YouTube/Dailymotion/Apify: most of the query (60% and at least 2 words), or at least 2 words (1 for a short
     query) in a footage-like title ("free stock footage", "close up", "b-roll", "royalty free", "timelapse"...), or at
     least that much when the Gemini check is on.
   On the owner's real job of 15 Nov 2026 (Pexels/Pixabay keys were missing, so every clip came from YouTube or
   Dailymotion) this keeps the 15 good picks and leaves out the 9 wrong ones ("UK woman's flat ... clothes" for
   "casual clothes flat lay bed", a darts player for "identical mannequin heads", a studio lamp ad...).
4. **No talking heads or text (free check):** titles and tags with talking, interview, vlog, podcast, presenter, lecture,
   reaction, tutorial, lyrics, intro/outro, logo, text, typography, animation, cartoon, infographic, slideshow, green
   screen... are left out on every source, unless that word is in the slot's own query. The paid Gemini check stays
   optional.
5. **Size and length:** HD that fills the canvas and enough length. The smallest file that fills the canvas is
   downloaded (no 4K download for a 1080p video). Clips that need more than 1.6x zoom, or that would lose more than half
   of the picture when cropped (portrait clips on a landscape canvas), are skipped. Among clips that match equally well,
   the one whose length is closest to what the slot (or sentence part) needs is tried first: a few seconds more than the
   slot is right, a long clip for a short slot and a too-short one come later (owner, 29 Nov 2026: "jitna to the point";
   `lengthMiss` in index.js). The match always comes first: length never beats a better match.
6. **Never twice:** the same source clip (Pexels id, Pixabay id or YouTube video) is never used for two slots of one video,
   also across runs.
7. **Lively part:** ffmpeg measures movement, brightness and hard cuts in a small copy of the clip (15 frames per second,
   160 px wide). The part with the most movement (movement that holds for at least 3/4 of the part, so one flash does not
   count) that has no hard cut, is not black, and stays away from the fade at both ends is used. A cut is a strong scene change, or a weaker one that jumps far above the frames around it (this catches
   a cut between two similar moving shots). A clip whose every usable part has a cut is skipped. A clip that is a bit too
   short is slowed down (at most to 67% speed).
8. **Cut:** scaled to fill the canvas (center crop), exact frame count, no audio.
8a. **Clean clips only** (owner, 30 Nov 2026, a hard rule: copyright strike risk, and the video adds its own captions).
   The AI check rejects, before anything else and even when the subject fits, any watermark, logo or channel bug
   (corner or middle, even small), news lower-third / ticker / banner / TV mark, burned-in subtitle or caption, stock
   preview stamp, screen recording or app interface, split screen or slideshow; also politics/news footage unless the
   line is about exactly that. Its frames are 640x360 now, so small corner logos stay visible. Every YouTube /
   Dailymotion / Serper / Apify clip is checked by the free check whatever the screen's switch says; with no free
   checker available such a clip is not used at all. Before any download, titles and uploaders of news channels
   (euronews, RT, ABC/NBC/CBS/Fox/CNN, Reuters, AP, C-SPAN, the White House...), politics words (Trump, Biden, rally,
   press conference...) and watermarked preview sites (CriticalPast, Motion Array, Videezy, Videvo, Creative Stock
   Videos, Storyblocks, Pond5...) are dropped; a word of the query itself is still allowed. (Ego lite gives the uploader
   name as `uploader` since 30 Nov 2026: the YouTube channel, the Dailymotion owner; a result whose length ego could
   not read is kept with length 0 = unknown.) A clean still picture beats a dirty or
   off-topic clip: such a slot says "no clean, relevant clip: all N checked had a watermark/caption/logo/banner (D) or
   were off-topic (O)". The end of the step logs "clips by source: Envato N, YouTube N, ...; pictures used for M
   slots", and the result carries `bySource` { library, envato, youtube, dailymotion, serper, apify, pexels, pixabay }
   (parts counted one by one) and `pictureSlots`.
8b. **Stop** (`options.signal`, 30 Nov 2026): fillStock returns within about 2 s with `{ stopped: true, reason: 'stopped' }`.
   Every ffmpeg / yt-dlp child it started is killed and its fetches and AI calls are cancelled (`stop.js`: the job's
   signal travels with AsyncLocalStorage); a slot in the Envato line leaves it, an Envato download not clicked yet is
   called off (no licence) and the account's Chrome is closed. Finished slots stay in stock.json: Continue keeps them,
   checks any unchecked one and makes only the rest. (A Gemini web check already running ends in the background.)
9. **Hit rate with relevance (owner, 30 Nov 2026: the slider mix must be the video's mix; order and relevance beat
   speed).** With `verify` on, every usable clip is judged by the AI check *inside the search*, at once (`queueJudge`:
   up to 8 clips of all slots share one call). A BAD clip is never used and the slot goes on at once: the next
   candidates, the next queries (the plan's query and alternatives, the spoken sentence's own words, then shorter,
   broader forms; up to 16), then the next source group of the order. Pexels/Pixabay only for a slot where Envato,
   YouTube/Dailymotion (and Serper/Apify when ticked) gave nothing relevant. Patience: `slotSeconds` 180 s of real
   looking per slot (Envato line time not counted), up to `maxTriesPerSlot` 30 clips and `envatoTriesPerSlot` 4
   licences, the whole step at most 120 s + `stepSecondsPerSlot` (30 s) per slot. A slot without a clip says why:
   "nothing relevant on <sources> after N queries: M clips tried, K judged BAD (last: ...)".
   Envato first: a slot waits up to `envatoFairWaitSec` (60 s) in its account's line; only when the line is longer is
   YouTube + Dailymotion searched meanwhile (never Pexels/Pixabay, never a paid source), and the first GOOD clip wins.
   A remake searches wider but keeps the order (no mixed pools).
10. **AI check of every clip** (`verify: true`, owner 29 Nov 2026: no wrong clip at all, lowest cost, weak student PCs so no
   local model). After all slots are filled, every clip (every sentence part) becomes one small picture of 3 frames, and
   an AI judges 8 of them per call (`verify-batch.js`). Free first: the Gemini API key (`GEMINI_API_KEY`, Google's free
   tier), then the user's own logged-in Gemini web accounts (headless, the same accounts as the pictures). Only with
   `verifyPaid: true` (the user's yes at the cost gate): OpenLux (`OPENLUX_API_KEY`), then OpenRouter
   (`OPENROUTER_API_KEY`), Gemini 3.1 Flash-Lite, about $0.25 / $1.50 per 1M tokens. A checker that hits its limit,
   quota or a refused key is off for the rest of the job (one log line) and the next one takes over.
   The question gives the story's topic and setting (plan/style.json), the narrator's line and the plan's search words
   as a hint. The AI first names the line's MAIN SUBJECT (a concrete thing, in the narrator's words) and judges only
   whether it is clearly shown: B-roll may show it doing something else, somewhere else or from another angle (owner,
   29 Nov 2026: a red mower mowing grass was BAD for "the lawn mower parked 8 inches from the whole stack", "not parked
   near water"). BAD when the subject is missing or another kind of thing (a tractor for a lawn mower, a lake for a
   water jug); the hint's extra words never decide. Checked on that job's 8 real pictures (gemini-web, free): the
   mower and the fuel can pouring into a water bottle now pass; an attic hatch, a desert, a lake and a talking man
   are still BAD. Still BAD: a clip outside the setting, era or culture
   (a modern city in an Amish story), a talking head, burned-in text, a split screen, a slideshow or a cartoon. A
   sentence part is judged by its own spoken words (voice/words.json, by the word times). Only an explicit GOOD
   passes. A BAD clip moves to `stock/_old/` and its slot is made again without it (up to `verifyRounds`, 2); a slot
   still BAD keeps no clip (the render shows a nearby picture). With no checker at all, `requireVerify` (default true)
   removes the unchecked clips; `result.verify` = { checked, bad, remade, removed, unchecked, spareUsed, used, costUsd }.
   A remake searches wider and brings more (29 Nov 2026: a job had 13 of 14 clips BAD because the first, specific
   query kept offering the same weak matches): every query of the ladder at once, the specific ones and the shorter
   ones ("water jugs", "lawn mower"), over every free source at once (the paid ones stay last), ranked match first as
   always, the source order breaking ties; it brings up to `verifyCandidates` (3) clips, judged in the
   same AI call, and the first GOOD one is used. Spares never come from Envato or a paid source. The BAD slots are
   made again at the same time (as many as the first pass).

### Extra rules for YouTube and Dailymotion

Their own ranking is not enough for B-roll, so `sources/ytdlp.js` (shared by both) also:
- YouTube: searches twice at the same time (`<query> footage` and `<query> b roll stock footage no copyright`), and
  at the same time as Dailymotion (each search step asks every source of its group at once). Dailymotion: one search
  with its public API, HD only (720p or better) and a shape that fits the canvas;
- software demos and screen recordings are left out by their title before any download ("screen recorder", "record
  your laptop screen", "software", "included with", "kaise kare", "experts discuss"...): in the 30 Nov 2026 logs they
  all ended as "still picture" after ~9 s each (a word of the query itself is still allowed);
- the download asks yt-dlp only for a shape that keeps `minVisible` of the picture (`[aspect_ratio>?0.89]` for 16:9):
  a vertical video is refused at once ("no HD version of the right shape") instead of being downloaded first (9 s);
- keeps only titles that share words with the query (two words when the query has three or more: one common word like
  "light" brought a night-light ad);
- skips vlogs and tours, tutorials, news channels, newspapers and news agencies (most Dailymotion results), news stories
  ("injured", "killed"), product ads ("buy now"), explainers and lists ("how", "why", "top 10"), montages, music and
  ambience channels (their videos are mostly AI still pictures, sometimes with a timer), and paid stock-site or archive
  previews (big watermark);
- without the Gemini check, uses only videos up to 3 minutes (footage uploads are short; longer ones were mostly people
  talking); prefers "free / no copyright" wording;
- skips nearly still parts (movement below 1.2; in tests AI pictures measured 0.07 to 0.99 and real footage 1.9 to 18.6)
  and videos without a 720p or better version;
- downloads only 12 to 30 seconds from about 30% into the video.

Even so, a title cannot show burned-in text, a logo or a small watermark. In the free tests (below) 5 of 7 YouTube clips
were usable without the Gemini check, and the Dailymotion clips mostly carried a news logo or a caption. Use
`verify: true` with YouTube and Dailymotion.

### Proxies (YouTube and Dailymotion)

Many requests from one address make YouTube answer "Sign in to confirm you're not a bot" or HTTP 429, and Dailymotion
answers 429. With proxies set, the stock part switches by itself (same setting names as Frontier):

| Environment variable | What it does |
|---|---|
| `YTDLP_PROXY_FALLBACK` | start on the computer's own address; after the first refusal, use these proxies for 6 hours (`STOCK_PROXY_HOLD_HOURS`) |
| `WEBSHARE_API_KEY` | load your Webshare proxy list (a free, read-only call) and use it the same way. Datacenter/ISP plans are read in `direct` mode; a residential plan is read in `backbone` mode (Webshare requires it) and every proxy connects through `p.webshare.io`. The default plan of the account is used |
| `YTDLP_PROXY_FILE` | a text file with one proxy per line, used the same way |
| `YTDLP_PROXY` | always go through these proxies |
| `YTDLP_PROXY_FIRST=1` | use the fallback proxies from the start |

When a proxy is refused too, or does not answer, the next one is used (the refused one rests for 10 minutes). Several
proxies can be given, comma or new line separated. Formats: `http://user:pass@host:port`, `socks5://user:pass@host:port`,
`host:port`, `user:pass@host:port`, `host:port:user:pass` (Webshare's list). `{session}` in a residential proxy address
(e.g. Evomi) gets a new random id on every call, which means a new exit address.

How it works: every yt-dlp call (and every Dailymotion search) goes through a small local relay on `127.0.0.1` that adds
the proxy's password itself. This is needed because ffmpeg, which yt-dlp uses to download a part of a video, does not send
the password the way some providers want (Frontier found this with Evomi: HTTP 400). One call keeps one session, because
YouTube ties its video links to the address that asked for them. Browser cookies (`YTDLP_COOKIES_FROM_BROWSER`) are only
sent from the computer's own address, never through a proxy (an account seen from many addresses gets locked). Proxy
addresses and passwords are never logged: the log says "proxy 2 of 10".

Proxies do not help with the Pexels and Pixabay limits: those count per API key, not per address.

### Serper (Google video search)

`serper: true` (env `STOCK_SERPER=1`, key `SERPER_API_KEY`) adds a Google video search through serper.dev:
- order: after Pexels, Pixabay, YouTube and Dailymotion, before Apify; only the main and alternative queries; the same
  match ranking and talking/text filter as every source;
- the results are links; only YouTube, Vimeo and Dailymotion links are kept (yt-dlp downloads a short part of them,
  through the proxies; a refused YouTube download may go to Apify if that is on). The same video found twice counts once;
- cost: 2,500 free queries when the account is made, then $1.00 per 1,000 queries ($50 for 50,000), down to $0.30 per
  1,000 on bigger plans; credits last 6 months (serper.dev, Nov 2026). One search = one query. At most
  `serperMaxQueries` (default 20) per job; a refused key or no credit switches Serper off for the job;
- copyright: Google results are NOT free to use like Pexels/Pixabay. Every clip is listed in `stock/CREDITS.txt`;
- Google images are not used: the pictures of the video are made by the tool (Gemini).

### My clips (Envato)

`libraryDir` (input.json `"stock": { "libraryDir": "..." }`, env `STOCK_LIBRARY_DIR`, CLI `--library DIR`) is a folder of
video files the user downloaded and licensed themself: Envato Elements, Storyblocks, their own camera. It is searched
first. File and folder names are the words that are matched (Envato's names work well:
`businessman-typing-on-laptop-2023-11-27-05-12-34-utc.mov` → "businessman typing on laptop"). Files are never moved,
changed or deleted; each file is used once per video.

**AI index (29 Nov 2026):** names like `IMG_4821.mp4` say nothing, so an AI looks at each clip ONCE (3 frames side by
side, 8 clips per call) and writes search words ("ambulance, night, city street, flashing lights"). The words are
matched like file names. Same free-first chain as the clip check (`verify-batch.js`): Gemini API key → Gemini web
accounts → OpenLux → OpenRouter, the paid two only with `verifyPaid`. Saved in the folder as `.heygen-clips-index.json`
(it travels with the folder; the tool's `data/clip-index/` when the folder is read-only). New or changed clips are
indexed on the next run. A job indexes at most `libraryIndexMax` (120) new clips, the rest on later runs; a whole folder
at once: `node src/stock/cli.js --index-folder <folder>` (add `--verify-paid` for the paid fallback), or
`indexFolder(dir, { env, verifyPaid, onProgress })` from `library-index.js`. `libraryIndex: false` turns it off.
Cost when it is paid: about 0.05 cent per clip (1,000 clips ≈ $0.50), once.

The risk-free way to use Envato. The background way is below. Envato Elements User Terms (revised 10 Nov 2026) forbid accessing
Elements "through scripts, bots, automated tools, APIs not authorised or made available by Envato, or other automated or
programmatic means", "data mining, robots", and "scripts or bots to mass download"; an individual seat may not be
shared; Envato may suspend or end the account (and its licenses). Envato has no public API. So: download on the Envato
website as usual (that also registers the license for the project), put the files in the folder, and the tool does
the rest.

### Envato Elements (background)

Built on the owner's explicit choice (15 Nov 2026), knowing the risk above: the account (and its licenses) can be
suspended. Off unless `envato: true` (env `STOCK_ENVATO=1`).

How it works:
1. Add an account once: `node src/stock/envato/cli.js add <name>` opens a plain Chrome window on the Envato sign-in page
   (profile `data/profiles/envato-<name>`). The person logs in to their own account and closes the window. The tool never
   sees or stores the password; the login lives in that Chrome profile.
2. During a job, everything runs in headless Chrome (no window): the stock-video search page, the same match ranking and
   talking/text filter as every source, the item page (length, resolution, file size, encoding), "Download", the license
   box (project name `envatoProject`, default "HeyGen tool videos"), then "License & download". The file is cut like any
   other clip.

Every account at once (owner, 29 Nov 2026: "dus accounts login hain to dus ke dus accounts se", "switch karta rahe"):
- every usable account (enabled, logged in, under its daily cap, not at Envato's limit today) works at the same time,
  each on its own clip: the job works on `lanes` (8) slots at once, or one per usable account when there are more
  (at most 10; ffmpeg still runs at most `concurrency` at a time, for weak PCs);
- a slot whose Envato item must stand in a long line (`waitAhead`, over 5 s: the downloads asked before it, shared over
  the accounts, and the pause) searches and tries the next groups of the order meanwhile (YouTube/Dailymotion, then
  Pexels/Pixabay); the first usable clip wins, and an Envato download not yet clicked is called off (no licence). In a
  remake's mixed pool such an Envato item goes after the others. Time a slot stands in the line or the pause does not
  count against `slotSeconds` (30 Nov 2026: with one account 4 of 5 slots had run out of time while waiting, so the
  video had 1 stock clip of 5). The item's own size page is read before the line, in a tab of its own. Offline (5 slots,
  1.5 s pause): 1 account → 5/5 clips, 1 from Envato; 2 → 2; 3 → 3; one licence per Envato clip, about 1 s;
- a download goes to the account with the fewest downloads running whose pause is over, so every account is its own
  download lane: 1 account ≈ one Envato clip per 15-22 s pause, 2 accounts twice that, 3 three times (each account
  keeps its own pause; tested with 1, 2 and 3 accounts);
- one headless Chrome per account while the job uses it (it used to start and quit for every search, 4-9 s, one
  search after another): every search opens its own tab, so all slots search at the same time; downloads stay one at
  a time per account; the Chrome rests 20 s for the next call and quits at the end of the job (`closeSessions()`);
- each search or download takes the account with the least work running right now, then one whose pause is over,
  then the least used today, so the work keeps moving and no account does it all (`accounts.pick`, `onSomeAccount` in
  sources/envato.js);
- an account that is signed out, has no active subscription, reaches Envato's download limit, has its login window
  open or whose Chrome does not start hands over to the next account at once (for the rest of the run; Envato's limit: until tomorrow, `limitedToday` in `listAccounts()`), and one
  that reaches `envatoDailyCap` is simply not picked again today. Only when no account is left is Envato off for the run,
  with every account's reason in one log line. shortcut: the words of Envato's limit message are a guess (not seen yet);
- a Cloudflare/captcha "human check" still stops Envato for the run at once: it is never got around, also not by
  moving to another account.

Limits per account (to look like one person and keep the risk down):
- one download at a time per account (also across programs; an account busy in another program is passed over for that
  clip), and a pause of `envatoGapSec` (15 s, plus up to half again at random; 45 s until 29 Nov 2026, the owner wants speed)
  between two downloads of one account;
- `envatoDailyCap` downloads per account per day (500, Envato's own limit; it was 25 until 29 Nov 2026, a cautious
  start the stock part chose itself);
- small, 1080p, 16:9 only (owner, 15 Nov 2026): at most `envatoMaxMB` (20 MB), never above `envatoMaxHeight` (1080p),
  only `envatoAspect` (16:9). Before any click (a click licenses the item) a card is left out when it is not 16:9, too
  short, or so long that it would pass 20 MB (length x 0.7 MB/s); then the item's own page is read (1.5-4 s, no click):
  an item with one file shows its size there ("Download 211MB ... 1920 x 1080 px ... ProRes") and is left out when it
  is above 20 MB (29 Nov 2026: 211, 101, 72 and 43 MB items had been licensed and then dropped); an item with a size
  menu shows "Download 4K" and goes on to the menu. In the size menu the 1080p file comes first (owner,
  29 Nov 2026), also when a smaller 720p one is offered; a lower size only when no 1080p file is under the limit (then
  the sharpest of those), never 4K. A file without a menu is cancelled when it is too big, and checked after the
  download (above 1080p or not 16:9: thrown away). Many Envato clips are 4K ProRes of about 1 GB (a 16 s clip, 1.07 GB);
- Signed out by Envato (the page shows "Sign in"; checked before every download click, so nothing is clicked): the
  account is marked logged out and the log says "Envato signed out the account "<name>". Log in again (Accounts page →
  Envato → Log in again ...); its saved profile is kept". Hard rule 3 (docs/CONTRACT.md): no part deletes a saved login
  on its own, and a failed check (no internet, busy profile, human check) keeps the last known state, it is not a logout.
- Remove (Accounts page, `removeAccount(name)`): the account leaves the list, and its profile folder (the login) moves to
  `data/profiles/_removed/envato-<name>-<time>/`, never deleted (refused while that account downloads). Adding the same
  name again starts a fresh login; the kept copy stays where it is and `addAccount` returns `kept` + a `note` naming it.
  Tests only ever remove, add or finish accounts in a temporary `HG_DATA_DIR`, never in the owner's data folder.
- Nothing on screen (checked 29 Nov 2026 on the real site): the work Chrome runs with `--headless=new`; macOS's window
  list (CoreGraphics) showed its windows as off-screen buffers only (0 on screen) for the whole run.
  The tool never gets around a human check: open the login window, pass it by hand, close it;
- each account is one person's own (an Envato seat may not be shared). Searched first after My clips (`ORDER`).
- No fingerprint masking or "anti-detect" tricks: each account is a plain Chrome profile of its own.

The new Envato app (measured on the owner's account, 15 Nov 2026): logged-in users land on `app.envato.com`. There a
click on a card's download icon **licenses the item at once** ("Automatically licensed") to the workspace that is
active in the account (the owner's: "EP05_CT"), and some items then show a size menu ("4K (3840 x 2160 / 67.4 MB)",
"1080P (1920 x 1080 / 11.3 MB)"). The tool picks the 1080P one (2-60 MB instead of a 1 GB 4K file) and cancels a download that is bigger than `envatoMaxMB`. Because every try licenses an
item even when the file then turns out too big, at most `envatoTriesPerSlot` (2) Envato items are tried per slot.
To license into a different project, make that workspace the active one in Envato.

Real test on the owner's account (15 Nov 2026): 4 clips made (night farm, aerial Amish farm, bedroom window 11.3 MB,
woman walking in a field 18.8 MB), each 1080P, about 10-60 s per clip plus the pause. Found on the way and fixed: the
app's own search page and cards, its size menu (the button inside the list row must be clicked), and cards that are
drawn only after scrolling. The test also licensed about 20 extra items to "EP05_CT" (before the size menu and the
2-tries limit were in place). Envato also showed "Your subscription payment failed and is now overdue" on that
account; downloads still worked that day.

Accounts (CLI): `node src/stock/envato/cli.js add <name> | status [name] | list | disable <name> | enable <name> | search <name> <query>`.

### Apify (paid)

Apify runs ready-made scrapers ("actors") on its own computers and addresses. With the user's own `APIFY_API_TOKEN`
it does two things here, both off by default:

| Switch | What it does | Actor (Apify store) | Price on the free plan (Nov 2026) |
|---|---|---|---|
| `apify: true` | YouTube search, after YouTube, Dailymotion and Serper, before Pexels/Pixabay: only when those found nothing usable for the main and the alternative queries (never for the shorter, wider ones). Creative Commons, HD, under 4 minutes by default. The clip is then downloaded the free way (yt-dlp, a short part, proxies) | `streamers/youtube-scraper` | $0.004 per video in the results: one search of 10 results = $0.04 |
| `apifyDownload: true` | When YouTube refuses the free download on every route (own address and every proxy), the whole video is downloaded on Apify's side. Videos up to 5 minutes only (`apifyMaxDownloadSeconds`) | `epctex/youtube-video-downloader` | per second of video: $0.00045 at 720p, $0.00075 at 1080p (a 60 s video at 1080p = $0.045) |

Money guards:
- every run is started with Apify's own cost cap (`maxTotalChargeUsd`) and a result limit;
- the whole job has a budget (`apifyBudgetUsd`, default $0.50); when it is reached, Apify stops for that job (log line);
- "no credit left" (HTTP 402) or a refused token switches Apify off for the job; the search cache keeps a paid search
  for 24 hours, so a resumed job does not pay again;
- the log shows every run and its cost ("Apify YouTube search: 3 item(s), about $0.012 (this job: $0.012 of $0.50)"),
  and `result.apifyUsd` gives the job's total (an estimate from Apify's charged events at free-plan prices).

The same video found by Apify and by the free YouTube source counts as one clip ("never twice" still holds).
Creative Commons (CC BY) videos may be reused with credit to the channel: `stock/CREDITS.txt` lists the channel and link.

Not used through Apify: TikTok and Instagram (vertical videos, mostly people talking with captions; only a 9:16 canvas
could use them), Dailymotion (its free API already works), Pexels/Pixabay (free APIs).

For the screen: the owner wants the students to see neutral wording, not where clips come from. Show "Extra search
(paid)" / "Extra download (paid)" and the budget, not the actor or site names. This README and `log.txt` stay detailed.

Up to 8 clips are tried per slot, best match first, before the slot is marked failed. A failed slot is better than a
wrong clip: the render part then shows a nearby picture. Every clip's match is saved in `stock/stock.json` (`match`:
"3/5 words of ...") and the log says how many weak and talking/text results were left out.

## Options

Function options win over `input.json` → `"stock": { ... }`, which win over environment variables.

| Option | Default | Meaning |
|---|---|---|
| `sources` | `["pexels", "pixabay"]` | sources in order (env `STOCK_SOURCES=pexels,pixabay`) |
| `youtube` | `false` | add YouTube, searched right after Envato (env `STOCK_YOUTUBE=1`) |
| `dailymotion` | `false` | add Dailymotion, searched together with YouTube (env `STOCK_DAILYMOTION=1`) |
| `style` | `[]` | style words from the reference channel (input.json `"stock": { "style": ["drone", "close up"] }`, see CONTRACT "Reference channel"): one extra query (the spoken words + two style words, only when the main query found no strong match, never on paid sources) and a small ranking bonus that only breaks near-ties |
| `engine` | `'auto'` | `'ego'` (input.json `"stock": { "engine": "ego" }`, or `STOCK_ENGINE=ego`): the YouTube and Dailymotion searches read their pages through the user's ego lite browser (`src/ego` `egoPool`): several searches at the same time, spread over every ego lite profile in turn, each in its own minimized window (ego lite has no hidden mode), with src/ego's pause between the pages of one window; downloads stay with yt-dlp. If ego lite is not installed, not running, too old, has no profile, is at its page limit or timed out, one line goes to log.txt and `result.warnings`, and the rest of the job searches the usual way. Pexels/Pixabay/Serper/Apify are APIs and stay as they are; Envato keeps its own headless Chrome (it needs the saved Envato login) |
| `libraryDir` | `''` | a folder of the user's own licensed clips, searched first (env `STOCK_LIBRARY_DIR`) |
| `envato` | `false` | Envato Elements in the background with the user's own accounts (env `STOCK_ENVATO=1`; RISK, see above) |
| `envatoAccounts` | all added | which Envato accounts to use (env `STOCK_ENVATO_ACCOUNTS=a,b`) |
| `envatoDailyCap` | `500` | downloads per Envato account per day (`listAccounts()` rows carry it as `dailyCap`) |
| `envatoGapSec` | `15` | pause between two downloads of one account (plus up to half again at random) |
| `envatoMaxMB` | `20` | Envato files bigger than this are skipped (env `STOCK_ENVATO_MAX_MB`; the owner wants 10-20 MB) |
| `envatoMaxHeight` | `1080` | never download above 1080p (the short side of the picture) |
| `envatoAspect` | `16:9` | only clips of this shape (env `STOCK_ENVATO_ASPECT`; `any` = every shape that fits the canvas) |
| `envatoProject` | `HeyGen tool videos` | the project name for the old license box (the new app licenses to the active workspace) |
| `envatoTriesPerSlot` | `2` | Envato items tried per slot (each try licenses an item) |
| `serper` | `false` | Serper Google video search after the free sources (env `STOCK_SERPER=1`, key `SERPER_API_KEY`) |
| `serperMaxQueries` | `20` | the most Serper searches in one job (env `STOCK_SERPER_MAX`) |
| `apify` | `false` | PAID: Apify YouTube search as the last resort (env `STOCK_APIFY=1`, key `APIFY_API_TOKEN`) |
| `apifyDownload` | `false` | PAID: Apify downloads a YouTube video when YouTube refuses every route (env `STOCK_APIFY_DOWNLOAD=1`) |
| `apifyBudgetUsd` | `0.5` | the most Apify may cost in one job, US dollars (env `STOCK_APIFY_BUDGET`) |
| `apifyCreativeCommons` | `true` | Apify search: Creative Commons videos only (env `STOCK_APIFY_CC=0` turns it off) |
| `apifyResults` | `10` | videos per Apify search (3-30; each one costs) |
| `apifyMaxDownloadSeconds` | `300` | longer videos are never downloaded through Apify |
| `verify` | `false` | AI check of every clip, free checkers first (env `STOCK_VERIFY=1`; see step 9) |
| `verifyPaid` | `false` | after the free checkers: OpenLux, then OpenRouter (env `STOCK_VERIFY_PAID=1`; the user's yes first) |
| `verifyRounds` | `2` | check → make the BAD slots again → check again, at most this many times |
| `verifyBatch` | `8` | clips per AI call (1-8) |
| `verifyCandidates` | `3` | clips a remake brings to the next check (1-5); the first GOOD one is used |
| `requireVerify` | `true` | with the Gemini check on, drop a clip that could not be checked (set false to keep it unchecked) |
| `geminiModels` | `["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-2.5-flash"]` | model(s) for the check, tried in order (env `STOCK_GEMINI_MODEL`). When a model answers 404 (on 12 Nov 2026 new free keys got "no longer available to new users" for gemini-2.5-flash), the models named in that answer are tried next |
| `concurrency` | `2` | ffmpeg work (motion check, cut) at the same time (1-6), light on weak PCs |
| `tryAtOnce` | `3` | after a slot's best candidate missed, this many are downloaded and checked at the same time (a wave); the best-ranked usable one wins. Envato is always tried alone |
| `slotSeconds` | `45` | time for all the looking of one slot, its first try and the remakes together (env `STOCK_SLOT_SECONDS`); after that no new search or clip (a download already running finishes) and the slot shows a picture |
| `lanes` | `8` | slots searched and downloaded at the same time (1-10; env `STOCK_LANES`); with more usable Envato accounts, one per account (at most 10) |
| `only` | all | slot numbers to work on, e.g. `[2, 4]` |
| `limit` | `0` (all) | make at most this many clips in this run |
| `force` | `false` | make finished slots again (old files go to `stock/_old/`) |
| `maxStretch` | `1.5` | how much a short clip may be slowed down |
| `maxUpscale` | `1.6` | the most zoom allowed to fill the canvas |
| `keepDownloads` | `false` | keep the original downloads in `stock/_tmp/` |
| `quiet` | `false` | do not print log lines (they still go to `log.txt`) |
| `env` | `process.env` | where the keys are read from |
| `onProgress` | none | `ev => {}`: `{ stage: 'start' }`, `{ stage: 'slot', i, status }` with status `searching`, `downloading`, `cutting`, `checking`, `done` or `failed`, then `{ stage: 'end', ...result }` |
| `onLog` | none | `line => {}`: every log line |

Other environment variables: `FFMPEG_PATH`, `FFPROBE_PATH`, `YTDLP_PATH` (when the programs are not on PATH),
`YTDLP_COOKIES_FROM_BROWSER=chrome` (only if YouTube asks for a sign-in and there is no proxy), and the proxy settings
above.

## Copyright note (read this)

- **Pexels and Pixabay** clips are free to use, also commercially, without attribution, under the
  [Pexels License](https://www.pexels.com/license/) and the [Pixabay Content License](https://pixabay.com/service/license-summary/).
  Their API rules ask apps to show where the clips come from (for example "Videos from Pexels / Pixabay") and to credit the
  authors when possible: `stock/CREDITS.txt` has every author and link. Some things are still not allowed: selling the
  clips unchanged, or using recognizable people or brands in a way that suggests they endorse something.
- **YouTube** is **off by default**. Most YouTube videos are copyrighted, even when the title says "no copyright" or
  "free footage". Using them can get a channel a copyright strike or demonetized. Turn YouTube on only if you accept that
  risk, check each video in `stock/CREDITS.txt` (license, description, channel) or ask its owner, and use the Gemini check.
  Only a short part (12 to 30 seconds) of each video is downloaded, and every clip comes from a different video, but this
  does **not** make a clip legal to use.
- **Dailymotion** is **off by default** for the same reason. Its results are mostly news agencies, newspapers and TV
  clips, which are copyrighted and often carry a logo or a caption.
- The person who publishes the video is responsible for the rights. This module only records where every clip came from.

## Cost

Pexels, Pixabay, YouTube and Dailymotion cost nothing. Proxies use the bandwidth of the user's own proxy plan (a 12 to 30
second part of an HD video is about 3 to 15 MB). Serper: 2,500 free queries, then about $0.001 per search (at most 20 per job). Apify is paid (free plan: a small monthly credit, then billed): about
$0.04 per paid search and $0.03-0.14 per downloaded video, capped per run and by `apifyBudgetUsd` per job (see above). The optional Gemini check uses the user's own `GEMINI_API_KEY`: a 3 to 8 second
preview is about 1,000 to 2,500 input tokens, which is well under 0.1 US cent per clip with a Flash or Flash-Lite model (and usually
inside Google's free tier). It is off unless `verify` is turned on.

## Tests (free)

```bash
node src/stock/test.js                                   # offline: no network, no keys (needs ffmpeg)
node src/stock/test.js --make-job                        # copy the sample job to data/jobs/stock-test-amish
node src/stock/cli.js data/jobs/stock-test-amish --sources youtube --limit 4      # free, no key
node src/stock/cli.js data/jobs/stock-test-amish --limit 4                        # with free Pexels/Pixabay keys
```

The sample job (`fixtures/`) is the 2-minute "Amish marriage" test from heygen-studio: 23 slots, 7 of them stock.

Free YouTube test on 12 Nov 2026 (all 7 stock slots of the sample job, no Gemini check, about 15 seconds per slot): every
clip had the exact frame count, 1920x1080, no audio, no cut inside, and came from a different video; resume skipped the
finished slots. Quality: 4 good (drone footage of Amish farms, an Amish clothesline found with a shorter query, a woman
walking through flowers), 1 OK (a soft dissolve at the end), 1 weak (off-topic, small watermark), 1 not usable (explainer
graphic with text). Earlier runs found a vlog, a TV news report, AI ambience stills, a stock-site watermark, talking heads,
a hidden cut and a dip to black; the rules above now skip those. Preview: `data/jobs/stock-test-amish/_preview/`.
Pexels and Pixabay have not been tested live yet (they need the free keys); the offline test runs their whole path against
a fake local server.

Dailymotion test (same day, no proxy, about 5 seconds per slot): search, HD filter, download and cut all worked. Quality
without the Gemini check was poor: a stock-site watermark, a product ad, news clips with a logo or a place/date caption,
a 3D news animation. The filters above now skip each of those, but more of the same kind will come: use `verify: true`.

Proxy tests: the offline tests run yt-dlp + ffmpeg through the relay to a local proxy that answers 400 without a password
(like Evomi), a SOCKS5 proxy, the switch after "not a bot" and after 429, and the Webshare list. A live run sent every
Dailymotion search and download through a local password proxy (`YTDLP_PROXY_FIRST=1`): 21 tunnels, none without the
password, the password never in the output. No paid proxy was used in the tests.

Apify tests (offline, a fake Apify API, nothing paid): the search input (Creative Commons, HD, under 4 minutes), Shorts
and long videos dropped, the cost cap on every run, the job budget, "no credit" (402) switching Apify off, the download
fallback only after a refusal and only for short videos, the token sent to the Apify host only and never logged, and a
full CLI run (Apify search → YouTube refuses the free download → Apify download → clip and credits). No live Apify run
yet: it needs the owner's token and a yes for the cost.

## Install on another computer

- Node 22 or newer. No npm packages.
- `ffmpeg` and `ffprobe` on PATH (Mac: `brew install ffmpeg`, Windows: `winget install Gyan.FFmpeg`). Any build with
  libx264 works; no subtitle or drawtext filter is needed.
- Only for YouTube and Dailymotion: `yt-dlp` on PATH (Mac: `brew install yt-dlp`, Windows: `winget install yt-dlp`).
  Recent yt-dlp versions also need a JavaScript runtime for YouTube; Node (already installed) is enough. Keep yt-dlp up to
  date (`yt-dlp -U`), because YouTube changes often.

## Other places to get clips (not built)

- yt-dlp can download from about 1,800 sites (Vimeo, Facebook, Instagram, TikTok, X, Reddit, Bilibili, Internet Archive
  and more), but a stock source also needs a search. Free searches exist for Vimeo (free API token), Internet Archive,
  Wikimedia Commons and NASA. The last three hold many public-domain or Creative Commons videos, so they are the safest
  next sources to add.
- Apify is built in as a paid extra (see "Apify (paid)"); its TikTok and Instagram scrapers are not used (vertical videos).

## Files

`index.js` (main function), `cli.js`, `job.js` (job files, log, credits), `queries.js` (search ladder), `media.js`
(ffmpeg: probe, lively part, cut), `verify.js` (Gemini check), `net.js` (HTTP), `proxy.js` (proxy list, local relay,
switching), `sources/pexels.js`, `sources/pixabay.js`, `sources/ytdlp.js` (shared by YouTube and Dailymotion),
`sources/youtube.js`, `sources/dailymotion.js`, `sources/apify.js` (paid search and download fallback), `sources/serper.js` (Google video search),
`sources/library.js` (My clips), `sources/envato.js` + `envato/` (accounts, headless Chrome, the Envato pages, CLI), `test.js`,
`fixtures/` (sample job).

## Needs from main chat

- `server.js`: a route such as `POST /api/stock { jobId }` that calls `fillStock(jobDir, { onProgress })` and streams the
  progress to the screen. Run it once per job at a time.
- Screen (settings): fields for `PEXELS_API_KEY` and `PIXABAY_API_KEY` (with the two free sign-up links), YouTube and
  Dailymotion switches with the copyright warning above, and a "Check clips with Gemini" switch. Save the switches in
  `input.json` as `"stock": { "sources": ["pexels", "pixabay"], "youtube": false, "dailymotion": false, "verify": false }`.
- Screen (settings): proxy fields, saved as environment variables like the keys: `YTDLP_PROXY_FALLBACK` (one or more
  proxies, used after a refusal), `WEBSHARE_API_KEY` (optional), and a "Proxy always on" switch (`YTDLP_PROXY_FIRST=1`).
  These names are new: please add them to the key list in `docs/CONTRACT.md`. Never show a saved proxy address again
  (it holds the password).
- Screen (API keys page): `SERPER_API_KEY` (confirmed name), with a switch saved as `"stock": { "serper": true }`.
- Screen: "My clips folder" setting saved as `"stock": { "libraryDir": "/path" }`, and if possible a button that opens it.
- Screen: Envato accounts (the owner chose the background way). Functions in `src/stock/envato/index.js`:
  `addAccount(name)` (opens the plain login window) then `await waitForLogin(name)` → `{ loggedIn }`; `listAccounts()`;
  `await status(name)`; `setDisabled(name, true|false)`. `listAccounts({ cap })` rows carry `limitedToday` (Envato's own limit) and `dailyCap` (`cap`, else 500). Suggested routes: `POST /api/stock/envato/add {name}`,
  `GET /api/stock/envato/accounts`, `POST /api/stock/envato/check {name}`, `POST /api/stock/envato/disable {name, on}`.
  Settings: `"stock": { "envato": true, "envatoDailyCap": 500 }`. Show the risk sentence next to the switch.
- Screen (API keys page): `APIFY_API_TOKEN` (confirmed name). Settings: two paid switches saved in `input.json`
  `"stock": { "apify": false, "apifyDownload": false, "apifyBudgetUsd": 0.5 }`, shown with neutral wording
  ("Extra search (paid)", "Extra download (paid)", "Budget per video"), and `result.apifyUsd` after a run.
- Screen: show "Videos from Pexels / Pixabay" where stock results are shown (their API rules), and offer `stock/CREDITS.txt`.
- Render part: when `stock/stk_<i>.mp4` is missing (a failed slot), use an image or the avatar for that slot.
