# public/: the Avatar Studio screen

The owner asked the main chat to pick one of the ten design options and finish it. Chosen on 14 Nov 2026: **Cream** (warm, quiet,
like the owner's ArzKar app; the live preview stays on screen). It holds every feature asked for in every chat.
Earlier screens are kept: `_backup-arzkar-v1/` (the interface chat's ArzKar-style screen) and `_backup-midnight/` (the first one).
All ten options and their demo videos: `../design-options/`.

Serve it with `node server.js` (http://127.0.0.1:4870).

## Pages

- **New video** (steps in this order since 29 Nov 2026): 1 avatar (list with Refresh, **New avatar from a photo**, the video
  shape asked first, engine and HeyGen mode); 2 script or uploaded voiceover (plus an optional script for exact captions);
  3 voice (HeyGen voice, ai33, ElevenLabs, with the cost shown first); 4 mix (always 100, with quick mixes); 5 images (one
  or several per scene, any number of seconds per image, style, prompt writer and model choice from `src/plan`); 6 stock
  data (source chips Pexels, Pixabay, YouTube, Dailymotion, Envato and Apify; proxies, Gemini check, web search; the
  Apify chip turns on its search and its download with a budget per video, saved as `stock.apify`,
  `stock.apifyDownload`, `stock.apifyBudgetUsd`; the switch "Search YouTube and Dailymotion through ego lite" is saved as
  `stock.engine` `'ego'` or `'auto'` and starts on when ego lite is installed); 7 layout (full, corner, side, circle,
  full + side, mix and more); 8 captions (the render part's own fonts, place, style, size, colours, capitals, outline,
  shadow); a live preview and a summary of length, parts and cost; **Make video**. **Mix** (30 Nov 2026; the layout value
  stays `mix`, so the payload is unchanged) is a fixed playlist of nine looks, one per avatar part: its button shows all
  nine as a sheet, a hint under the layout buttons lists the order, the preview walks through the looks every 1.5 s
  (`data-mix` 1 to 9; it stops when another layout is chosen or the page or tab is hidden; with `prefers-reduced-motion`
  it shows the sheet and nothing moves), and the Corner and Side pickers are switched off and say "Not used in Mix".
- **Live view (every page, every 3 s)**: a side-menu line for what is being made or waits for a yes ("The tool is not running"
  when the server does not answer) and a notice when a video finishes (Play, Show in folder), stops or fails (29 Nov 2026).
- **Progress bar** (30 Nov 2026): on each "Being made" card a 10 px bar with the percent beside it (`jobPercent` in app.js: every step
  counts the same, skipped steps are left out, never 100 before done, a moving shine while it runs), and a thin line under the
  side-menu live text (`--p`). The owner asked for "a line below the percentage".
- **Sound** (Settings, 30 Nov 2026): a bright chime when a video is ready, a lower one when it fails or waits for a yes,
  never when the user stops one. The page plays nothing itself: the tool's server does (`server.js` `playSound`, the files in
  `public/sounds/` made by `docs/make-sounds.js`), because a page is gone when VidStudio shows another screen and a hidden
  window slows its timers. The page holds the switch (`GET`/`POST /api/sound`) and **Play the sound** (`POST /api/sound/test`).
- **Videos**: finished videos with Play, Download, **Show in folder** and **Move to folder**, under a line that says where
  the videos are on this computer (empty, loading and error states).
- **Insights** (30 Nov 2026, the side-menu item after Videos): cost and production added up from the videos
  (`GET /api/insights?range=today|7|30|all`, shown for Today / 7 days / 30 days / All time, refreshed every 5 s): a
  "Today's limits" block (pictures used of 1,000 per Gmail account and downloads used of 500 per Envato account, read with
  the Accounts page's own calls; a failed call or no account leaves that line out), nine cards, videos per day, when each
  step was ready, pictures and clips, and a card for every video. A number that was not written is a dash, never 0; credits
  and dollars are never added. Empty, offline and "not in this copy of the tool" states are written out.
  **Time by video length** (30 Nov 2026, from `lengths[]`: short / medium / long, hidden when empty) sits right after the
  cards, because the "Average time to make one" card is the average of all lengths together; each video card also says
  "Slowest part: <step>, ready after m:ss of m:ss" from `videos[].stepsReady` (the step ready last, never the final
  video; hidden without timing or make time). **Stock clips by source** (30 Nov 2026) comes from top-level
  `stockSources` (Envato, YouTube, Dailymotion, Web search, Apify, Pexels, Pixabay, your own clips, and pictures used
  instead of a clip) and each video card's "Clips: …" line from `videos[].bySource` + `pictureSlots`; both hidden when
  null. Step 6's free AI check now always runs on YouTube/Dailymotion (and web-search/Apify) clips; the `#stock-verify`
  switch only adds it to Envato/Pexels/Pixabay (payload field `verify` unchanged).
- **Accounts**: HeyGen login state, Log in, Close window; Gmail accounts for images (1 to 100, one window after another), in a
  numbered table (#, Account, Status, Daily limit, Left) that scrolls inside its card on a narrow window, with **Log in** on
  each row that is not signed in and **Remove** on every row (`POST /api/gemini/accounts/remove`, after a confirm); Envato Elements accounts; and **ego lite** (state from `GET /api/ego/status`, **Open ego
  lite**, **Check**, the terms note and a **Get ego lite** link).
- **API keys**: ten keys (Apify added 15 Nov 2026) saved on this computer, and a proxy list. A saved key is in its field as dots (a
  password field holding the key itself, asked from `POST /api/keys/reveal` when the page opens), with its last 4
  characters beside it: it can be selected, cut and changed, the eye shows and hides it, and an emptied field plus Save
  removes the key after a confirm. A row without a key is an empty field that says "Not set" (owner, 29 Nov 2026: a
  saved key could not be selected, and an empty-looking Save said "Paste a key first"). The AI block starts on
  **Automatic, free first** (`plan.provider: "auto"`).
- **Settings**: video quality, hidden windows, old versions, the finished-videos folder, the sound and the **HeyGen price**
  (US dollars for one credit, `#heygen-credit-usd`, kept in this browser as `localStorage` `avatarStudio.heygenCreditUsd`;
  empty or anything but a plain number above 0 means "not set"; with no storage it lasts for the visit). Insights uses it
  at once, for every video: the HeyGen card and each video get "about $x", and a strip says "Money in dollars" (HeyGen at
  that price + prompt AI + AI check of stock clips, never voice). The "Tools on this computer" list was taken off this page on
  15 Nov 2026 at the owner's request (students do not need it, and it showed which outside tools fetch the clips).
  The old page is kept in `_backup-cream-20261115-0834/index.before-tools-removal.html`.

New video, Images step: **Character photo** (optional). The chosen photo goes up through `POST /api/upload` and is sent as
`images.character`; **Remove** takes it off; it is kept for this visit only (29 Nov 2026).

`Make video` sends one `input.json` (CONTRACT.md fields, plus `plan`, `stock`, `layout`, `captions` and `render` exactly as the
plan, stock and render parts read them).

## Server routes

| Route | State |
|---|---|
| `GET /api/status`, `POST /api/login`, `POST /api/close` | working |
| `GET /api/videos`, `POST /api/videos/reveal`, `POST /api/videos/move` | working: the list with its folder; show the folder or one video in it; move a video out of the tool into the user's folder (its working files are then deleted) |
| `GET /api/keys`, `POST /api/keys` | working: keys go to `heygen-tool/.env` (git-ignored, mode 600) and into `process.env`; an empty value takes the key out again (own screen only) |
| `POST /api/keys/test` | working: `{ name }` → the part that owns the key tries it with a free call (its `checkKey`); the screen's Test button shows the answer. The key itself is never sent back |
| `GET /api/proxies`, `POST /api/proxies` | working: `data/proxies.txt`, `YTDLP_PROXY_FILE` set for the stock part |
| `POST /api/upload` | working: raw body + `X-File-Name`, streamed to `data/uploads/` |
| `GET /api/plan/providers` | working: `auto` first (the words for the plan part's free-first order), then the list from `src/plan` |
| `GET /api/tools` | working, but no longer shown on the screen (kept for the main tool) |
| `POST /api/make`, `GET /api/jobs[/<id>]`, `POST /api/jobs/<id>/approve\|resume\|stop` | working: the runner in `src/job` (one `job.handle` line in `server.js`). A paid step stops at needs_ok; the screen shows the cost with Go ahead. The Videos page shows each job's six steps live (every 2 s) with Stop, Continue and Go ahead |
| `GET /api/avatars` | working: the avatars of the HeyGen account in use (`src/heygen/avatars.js`, free, cached 10 minutes). Make video stops with a plain message when the mix has avatar parts and no avatar is loaded |
| `POST /api/avatars/from-image` | working: `{ image, name, voiceId, allowPaid }` → `src/heygen/create.js` makes the avatar in the user's own HeyGen (0 credits in the test). The screen asks for the name, shows a price first if HeyGen has one, then refreshes the list and chooses the new avatar |
| `GET /api/heygen/voices` | working: the account's own HeyGen voices (free, cached 10 minutes). Not shown on the screen yet |
| `GET/POST /api/gemini/accounts`, `…/skip`, `…/stop`, `…/remove` | working: straight from `src/images` (accounts, pictures left today, login windows one after another) |

A route that is not wired answers calmly with `notWired`, and the screen says so in plain words instead of pretending.

## Licences

Caption fonts in `fonts/captions/` are copies of the render part's fonts (SIL Open Font License 1.1, licences beside them).
`fonts/NunitoSans.ttf` belonged to the earlier screen and is kept with its licence.
