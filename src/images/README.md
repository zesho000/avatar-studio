# images: Gemini images in the browser

Turns a job's `plan/prompts.json` into `images/img_<i>.png` (in "multiple" mode: `images/img_<i>_<sub>.png`).
The images are made by **Gemini in the user's own Chrome**, with **the user's own Google accounts**. No API key, no paid service, no Claude at runtime.

## What it does

- Uses the user's real Google Chrome, one profile folder per Google account (`data/profiles/gemini-<name>/`), **with no window at all** (Chrome's headless mode) while it makes images. Only the login window is a normal visible window.
- Opens the **"Bulk Image Generator" Gemini Canvas app** (the owner's shared Gemini app, `share/5d7cb64e5809`, model `gemini-3.1-flash-image-preview`) and gives it the prompts, a few at a time.
- Sets the app's settings by itself: the aspect ratio closest to `input.json` `canvas` (default 1920x1080, so **16:9**; the app offers 16:9, 9:16 and 1:1), character/style reference off, the Image tab (the app also has a Text-to-Speech tab). The app has no other resolution setting.
- Copies every finished image out of the page at the **full size Gemini returns** (1376x768 for 16:9, measured 15 Nov 2026) and saves it as **PNG**.
- **Skips images that already exist**, so after a crash or a stop you run the same command again and it continues.
- **All ready accounts make pictures at the same time** (owner's hard rule, 29 Nov 2026, replaces the 15 Nov "at most 5"; also in `docs/CONTRACT.md`): 10 ready accounts → 10 headless browsers in the background, sharing one queue of prompts. When one account stops (its daily limit, the 1,000 cap, a logout, an error), its unfinished prompts go back to the queue at once and the other accounts take them; nothing waits for a turn. Browsers start 1.5 s apart. Nothing shows on the screen. This is the default; the caller does not have to ask for it.
- **Only a weak or busy computer holds accounts back**: about 0.4 GB free memory and half a CPU core per browser (measured 29 Nov 2026: one headless picture browser uses about 0.21 GB; on a Mac the free memory is read from `vm_stat`, because Node's own number leaves out memory macOS frees at once). The owner's Mac (12 cores, 24 GB, 5 to 8 GB free) gets 12 to 20 browsers, so 10 accounts really run as 10. When accounts are held back the log says so, e.g. "This computer can run 4 picture browsers at once (1.7 GB memory free, 4 CPU cores), so 6 of the 10 ready accounts wait and take over as soon as one stops."
- **Tool limit: at most 1,000 pictures per account per day** (owner's rule, 15 Nov 2026: "1000 images limit set krdo"; a safe margin below the ~1,020 where Gemini started refusing a Pro account), counted across every job that day. At the cap the account stops for today and the next waiting account takes its place; the last batch is trimmed, so an account never passes the cap. Change it with `--daily-cap N`, the `dailyCap` option or the `HG_IMAGES_DAILY_CAP` environment variable (0 = no cap). The runner passes nothing, so 1,000 applies.
- When an account reaches **Gemini's daily limit** (or the cap), it stops and its unfinished prompts go back to the queue; the other accounts carry on with them. The run ends when every picture is made or every account is at its limit, and then says so clearly. The finished images are kept, and the next run (tomorrow, or after adding an account) makes only the missing ones.

## Accounts (each user brings their own)

```bash
node src/images/cli.js add main            # opens Chrome → the user logs into Google → login saved, window closes
node src/images/cli.js add --count 10      # 10 accounts: login windows ONE AFTER ANOTHER (names acc1, acc2... chosen for you)
node src/images/cli.js add acc5 acc6       # the same with your own names
node src/images/cli.js accounts            # every account + a LIVE login check (no window; about 4 s per account)
node src/images/cli.js accounts --quick    # same list from the saved state, no check
node src/images/cli.js check main          # live check of one account
node src/images/cli.js remove main         # take an account off the list (folder moved to data/profiles/_removed/, never deleted)
node src/images/cli.js close main          # close that account's Chrome window if one was left open
```

- Account names: letters, numbers, `-`, `_` (up to 33). Add as many as you like: `main`, `acc2`, `acc3`...
- **"How many accounts?"**: `add --count N` (1 to 100) opens the login windows **one after another**: window 1 opens; when its login is done it closes by itself and window 2 opens, and so on. The user logs into a different Google account in each. Every account gets a status: `waiting`, `logged_in`, `skipped`, `not_logged_in`, `not_opened`.
  - **Skip** the open window: press Enter in the terminal (on the screen: a Skip button → `control.skip()`), or quit that Chrome (Cmd+Q on Mac; on Windows closing the window is enough). On a Mac, closing the window with the red button does not end Chrome, so use Skip or Cmd+Q.
  - **Stop** all: type `q` + Enter (screen: Stop → `control.stop()`), or Ctrl+C.
  - Two windows in a row with no login for 10 minutes each → the tool stops by itself (so 100 windows never pile up for nobody).
  - Names of accounts that were skipped or not logged in are used again by the next `add --count` (no empty folders pile up). If two windows end up on the same Gmail, the result says so (they would share one daily limit).
- **The tool never types or sees a password.** `add` first checks (no window) whether the account is already logged in. If not, it opens a **completely normal Chrome window**: no debugging port, nothing automated, the page is never read or touched. Google refuses sign-ins in browsers that look automated ("Couldn't sign you in. This browser or app may not be secure"), so the sign-in page never runs in a tool-controlled window.
- `add` knows the login worked when a new Google sign-in cookie appears in the profile's cookie file (it reads cookie **names and times only**, from a copy of the file, never values). Chrome saves cookies about every 30 seconds, so the window closes by itself up to ~30 s after the login (politely, like quitting Chrome). Then a live check confirms it.
- The live check opens `myaccount.google.com` with no window: logged in = the page stays there. An account that looks logged out is checked once more in a minimized window before it is marked logged out. A cookie on disk alone is not trusted (Google ends sessions on its side).
- Each account folder also holds `heygen-account.json` (email, last check, images made today, limit reached) and, during a run, `heygen-images.lock`.
- **One user per account at a time**, also inside one process (29 Nov 2026: a picture run and a Gemini-web question in the same server once drove acc1's browser together, "The Chrome tab was closed."). `lockAccount(name)` returns false while anyone, this process included, holds the account; `isBusy(name)` says the same. Anything else that drives an account's browser (src/reference/gemini-web.js) takes the lock, quits its Chrome, then unlocks. Before a picture browser opens, the tool waits up to 10 s for a browser of that profile that is still closing, then closes it; no-window mode is tried twice, and a minimized window is only the logged last resort.
- `accounts` statuses: `ready`, `limit_today` (try again tomorrow), `logged_out` (run `add <name>` again), `busy` (used by a run right now), `unknown` (never checked).

## Making images

```bash
node src/images/cli.js data/jobs/<job-id>                 # make the job's images (no Chrome window)
node src/images/cli.js data/jobs/<job-id> --window        # use a minimized Chrome window instead of headless
node src/images/cli.js data/jobs/<job-id> --show          # same, with the Chrome window visible (to watch it)
node src/images/cli.js data/jobs/<job-id> --account main  # only these accounts (comma list)
node src/images/cli.js data/jobs/<job-id> --redo 3,7      # make img_3 and img_7 again (old files go to images/old/)
node src/images/cli.js data/jobs/<job-id> --json          # one JSON line at the end, for the main tool
```

Other options: `--daily-cap N` (pictures per account per day; default 1000; 0 = no cap), `--chunk 5` (prompts per Generate click, 1 to 10; the app makes up to 10 at once), `--pause SEC` (wait between Generate clicks; default 4 to 8 s, `--pause 0` = none), `--parallel N` (for tests only: N browsers at once instead of all ready accounts), `--turn N` (move to the next waiting account after N images instead of at its daily limit), `--retry-failed` (also retry prompts Gemini refused before), `--ignore-limits` (also try accounts marked "limit today"), `--no-style`, `--fake`.
Ctrl+C stops after the images in progress. Exit code: 0 = all ready, 2 = some missing (limits, logins, refused prompts), 1 = error.

From the main tool:

```js
const images = require('./src/images');
const r = await images.generateImages(jobDir, {
  log: line => console.log(line),                    // progress lines (they also go to the job's log.txt)
  onProgress: p => update(p.done, p.total),          // { done, total, key, file, account, width, height }
  signal: abortController.signal,                    // optional: stop
  spare: 1,                                          // optional: keep 1 ready account free at every moment (e.g. for Gemini-web
                                                     // clip checks during stock); at least 1 account still makes pictures
  busyWaitSec: 120,                                  // default: if every free account is only busy with other work of this tool
                                                     // (e.g. the plan part's Gemini-web question), wait up to 120 s for one
                                                     // instead of stopping with 0 images; logged-out / limit accounts are not
                                                     // waited for; 0 = don't wait
});
// r = { ok, reason, message, total, done, made, skipped, missing: [files], failed: [{ key, file, reason, error }],
//       accounts: [{ name, made, status, note }], canvas, imagesDir }
// reason: complete | all_accounts_limited | needs_login | prompts_failed | stopped | incomplete
//         | no_accounts | tool_missing | busy | blocked (Google's "unusual traffic" page on this network)
await images.addAccount('main', { log });           // → { ok, account, email, message }
await images.removeAccount('main');
// → { ok: true, account, movedTo, message } | { ok: false, account, reason: 'not_found' | 'busy' | 'window_open', message }
// The profile folder is MOVED to data/profiles/_removed/gemini-<name>.<time> (never deleted). Refused while the account
// makes pictures (any run, this process included) or while its login window is open; a tool browser left open is closed first.
const control = {};                                 // the tool adds control.skip() and control.stop()
await images.addAccounts(10, { log, control, onStatus: list => show(list) });
// onStatus gets [{ name, state, email, note }] after every change → { ok, ready, notDone, status, duplicates, message }
images.capacity(await images.listAccounts({ live: false }));
// → { readyAccounts, leftTodayEstimate, knownLeftToday, accountsWithKnownLimit, accountsWithUnknownLimit, text }
//   leftTodayEstimate = "about N left today" (learned limits, else Google's published number per plan); text = one line for the screen
await images.listAccounts({ live: true });          // → [{ name, status, email, imagesToday, limitReachedToday, ... }]
```

## Inputs and outputs (job folder)

Reads:
- `plan/prompts.json`: `[{ "i": 1, "prompt": "..." }]`, or with `"sub": 0..n` for "multiple" mode. Rows without a whole-number `i`, without a prompt, or listed twice are skipped with a note. Line breaks in a prompt become spaces (the app reads one prompt per line).
- `input.json`: `canvas` (aspect ratio) and `images.style`. If a prompt does not already contain the style text, `. Style: <style>` is added (turn off with `--no-style` / `addStyle: false`). Missing fields fall back to defaults.
- **Character photo (optional, same person in every picture):** `input.json` `images.character` = a JPG, PNG or WebP file, relative to the job folder (e.g. `"character.jpg"`) or absolute; or `--character <file>` / the `character` option. Every account's headless browser puts it into the Gemini app's own "Character Consistency" option (made a 1,024 px JPEG first, because the app sends it with every picture request; set again after each page reload). Prompts can simply say "the woman" / "the man" / "the main character". A named photo that is missing stops the run with a clear message. Demo 29 Nov 2026: `data/jobs/20261129-character-demo` (one AI-made woman, 3 new scenes, 26 s, same face in all 3). Images already made are not redone when the photo changes (use `--redo`).

Writes:
- `images/img_<i>.png` / `images/img_<i>_<sub>.png`: PNG at the size Gemini returns (written to `.part` first, then renamed, so a crash never leaves half an image).
- `images/state.json`: per image which account made it, when, and its size; per failed image the reason and Gemini's message.
- `images/old/`: earlier versions moved aside by `--redo` (never deleted).
- `images/_debug/`: a screenshot when the Gemini page did something unexpected.
- `images/.lock`: while a run is busy (a second run on the same job is refused).
- `log.txt`: lines like `2026-11-12 10:01:02 [images] Made img_3.png (1376x768) with account "main"  [3/10]`.

## How it works inside

1. `browser.js` starts Chrome like `../chrome.js` (real Chrome, `--remote-debugging-port=0`, one profile per account). Image runs and checks use Chrome's **headless mode** (`--headless=new`: the same browser and login, no window). Tested 15 Nov 2026: the logged-in account works headless (tool loads in ~5 s, 2 images in ~10 s) and stays logged in. If headless ever fails for an account, the run retries that account in a **minimized** window by itself (`--window` forces that; `--show` keeps a visible window). The login window is the exception: a plain Chrome without the debugging port (see Accounts).
2. `gemini.js` opens the shared app link. Default `https://gemini.google.com/share/5d7cb64e5809`; the older copy `share/26b1c2d69587` (same page layout, older model) still works as a setting. To use another copy, set `GEMINI_IMAGE_TOOL_URL` (or the `toolUrl` option). Gemini may first show its notice **"This app was created by another person. It may be unsafe..."** with [Try Gemini] [Continue]; the app loads only after Continue. The tool clicks that notice's own Continue button (only that one; nothing else on the page).
3. Per chunk: set the aspect ratio, put the prompts in `#prompts`, click `#generate-btn`, wait, then read every card. The app's own "download all" zip is not used (it crashes Chrome on big batches): each image is read in the page and converted to PNG there.
4. `cdp.js` is a small DevTools client (no npm packages). It never switches on the Runtime domain, to leave the smallest footprint in the page.
5. Error cards are sorted by Gemini's message: **limit** (quota / too many requests: a message that names a day stops the account at once; otherwise wait 60 s, try 1 image, continue if it works; still limited → mark "limit today", next account), **signin** (Permission denied / 401 / not signed in; see below), **blocked** (safety filter: 2 tries, then reported so the prompt can be changed; not retried in later runs unless the prompt changes or `--retry-failed`), **temporary** (network: 3 tries).
   - **signin on a working account**: reload the tool and retry after 5 s, then after 60 s. Still refused, or refused 3 times within 10 minutes → a live Google check: logged in = Gemini is throttling the account for today, counted as its daily limit (with Gemini's message); logged out = `logged_out` (log in again with `add`). When the tool cannot even open (signed out from the start): Google's quiet sign-in once in a separate tab, else `logged_out`.
6. The tool never stays on a Google sign-in page. If Gemini sends the tab there, the tool lets go of the tab at once and the user logs in again with `add`.
7. Google's **"unusual traffic" page** (`google.com/sorry/...`, seen 26 Nov 2026 on this network) blocks the whole network, not one account. When a tab lands there, the run stops at once for every account with reason `blocked` and a clear message ("try again in an hour or more"); no other account is tried, and the tool never tries to get past that page. A live login check that hits it leaves the account's login status unchanged.

## Cost

**$0.** Consumer Gemini in the user's own browser. Each Google account has a daily image limit set by Google (not published; it changes). More accounts = more images per day. The tool counts the images per account per day in `heygen-account.json`.

## How many images can Gemini still make today?

There is no way to ask Gemini for the number, and the Canvas app itself shows no quota (checked in its code, 15 Nov 2026). The **daily limit shown is the lowest** of: the tool's cap (1,000), the learned limit, "at least", Google's published number. So:

0. **The tool's cap** (1,000 a day, see above) is used whenever it is the lowest. Example: acc1 learned 1,147 → shows 1,000 "(tool limit)". A free account Google stops at about 100 still shows and stops at that lower number.
1. **Starting number = Google's own published daily limit for the account's plan.**
   - Source: Google's Gemini Apps Help page "Gemini Apps limits & upgrades for Google AI subscribers", https://support.google.com/gemini/answer/16275805, archived copy of 1 Oct 2025 (https://web.archive.org/web/20251001145844/https://support.google.com/gemini/answer/16275805): Image generation & editing **without a plan: "Up to 100 images / day"**, **Google AI Pro and Google AI Ultra: "Up to 1,000 images / day"**.
   - The same page, checked 15 Nov 2026 (now called "Gemini Apps limits & feature availability"), no longer gives numbers: no plan = "Standard limits", AI Plus "2x higher", AI Pro "4x higher", AI Ultra "5x or 20x higher than AI Pro". Plus was not in the 2025 table, so the tool uses 2 x 100 = 200 for it.
   - Used: free 100, Plus 200, Pro 1,000, Ultra 1,000 (`GOOGLE_DAILY_IMAGES` in `accounts.js`). These are the Gemini app's limits; the Canvas app may count differently, so treat them as "about".
2. **The plan is read from Gemini** during the live login check (`accounts`, `check`, and right after `add`): the tier label Gemini shows on the account button at gemini.google.com/app ("Pro", "Ultra", "Plus"; no label = no plan). Read-only, refreshed every 3 days. The shared tool page does not show that label, so image runs do not change the plan. Example: `acc1` shows "Pro" (15 Nov 2026).
3. **"At least" beats Google's number**: the most images an account made in one day without Gemini stopping it. Its limit is at least that.
4. **The learned number always wins**: the day an account hits its limit, the tool remembers how many images it made that day (middle value of its last 5 limit days).

**Measured 15 Nov 2026 (owner's daily-limit test, `acc1` = Google AI Pro):**
- Prompts: 1,500 different ones made by `make-prompts.js` from word lists (no AI). Job: `data/jobs/20261115-daily-limit-test`.
- Up to about **1,020 images** in the day: smooth, no limit message, no "slow down", not one failed image. 10 at a time ≈ 31 images per minute.
- At 1,021: one chunk "Permission denied on the service." (a reload a minute later worked again). From **1,069**: `API request failed with status 401` every few images; a reload helped for 2 to 45 images each time, then even less.
- Gemini never said "daily limit" or gave a reset time: it throttles with 401 / permission errors instead. The test stopped at **1,147** counted images that day (about 1,150 with 3 probe images), recorded as acc1's learned daily limit (`limitSource: 'learned'`).
- The Google login stayed fine the whole time (live checks before and after).
- A free account (no plan) is expected to be lower (Google's last published number: 100 a day); not tested yet.

Fields in `listAccounts()` per account:
- `plan` (`free` / `plus` / `pro` / `ultra`, or null when not read yet; estimated as free), `planLabel` (Gemini's text, e.g. "Pro")
- `dailyLimitEstimate`: the effective daily limit = the lowest of the cap, the learned limit, "at least" (most made in a day without a stop) and Google's number for the plan
- `leftTodayEstimate`: `dailyLimitEstimate` minus images made today, never below 0 (0 once the limit or the cap was reached today). **null** = only without a cap: the account already made more today than any number seen so far and can keep going (show "more")
- `limitSource`: `'cap'`, `'learned'`, `'at_least'` or `'google'` (screen: "1,000 (tool limit)" / plain number / "1002+" / "about 1000")
- `limitNote`: a short line for the screen, e.g. "1,000 a day (tool limit)", "about 100 a day (Google's published number for free accounts)"
- `dailyCap` (the cap in force; 0 = none), `capReachedToday`, `geminiStoppedToday`; `limitReachedToday` = either of them
- `limitAtLeast`: most images made in one day without a stop (null if none yet)
- still there: `dailyLimit` / `leftToday` (learned only, null until learned)

`capacity(list)` adds `leftTodayEstimate` (sum over ready accounts), `accountsStillGoing` (accounts with a null left) and a `text` line ("About N images left today ..." / "1 account(s) already made more today than any limit seen so far and can keep going."). The CLI `accounts` table shows `~1000` for Google's number, `1002+` for "at least", `more` for an unknown left, and the plain number once learned.

## Keys

None. (`GEMINI_API_KEY` is not used by this module.)

## Test without any account or cost

```bash
node src/images/test.js                  # 30 checks with the fake engine: naming, skip/resume, all accounts at once, hand-over, limits, cap, remove, locks
node src/images/cli.js <jobDir> --fake   # fake coloured PNGs for a real job folder (for wiring tests of the other parts)
```

The real test needs one logged-in account: `add`, then run a job with 2 or 3 prompts.

## Install on another computer

Node 22 or newer and Google Chrome. No `npm install`. Chrome is found automatically on Mac and Windows (`HG_CHROME` overrides). Profiles live under `data/` (`HG_DATA_DIR` moves it). Logins do not move between computers (Chrome encrypts them per machine): each computer runs `add` once per account. Memory: every working account runs its own headless Chrome (about 0.21 GB each, measured 29 Nov 2026), so all ready accounts run at once unless the computer has less than about 0.4 GB free memory or half a CPU core per browser (`browserSlots()` tells how many).

## Known limits

- The shared app adds its own instructions to every prompt (photo-real, logical scene, **no text in the image**). Prompts asking for a drawn or cartoon style still work but lean realistic. The model still writes a word now and then (a boat's name, a shop sign); make such an image again with `--redo <key>`.
- Character / style reference images (the app's other options) are not used yet; every prompt is made on its own.
- If the owner deletes or changes the shared app link, set `GEMINI_IMAGE_TOOL_URL` to another copy of a compatible app.
- Google shows "Couldn't sign you in. This browser or app may not be secure" on a sign-in page that sits in a tool-started Chrome (measured 12 Nov 2026: a sign-in page left idle in a Chrome started with `--remote-debugging-port` was refused after 15 to 40 seconds, even with nothing attached to it). So: logins happen only in the plain `add` window, and image runs never stay on a sign-in page (they let go of the tab and report `logged_out`). If a user ever sees that message in the `add` window, click "Try again".

## Needs from main chat

- Nothing to change in the shared files. To wire it in: `require('./src/images')`, call `generateImages(jobDir, { log, onProgress, signal })`, and show `r.message`.
- Screen (the owner asked for this): a number box **"How many Google accounts to log in?"** (1 to 100) with a button that calls `addAccounts(n, { control, onStatus })`. The login windows open one after another; show the live status list from `onStatus` (logged in / skipped / not logged in) with **Skip** (`control.skip()`) and **Stop** (`control.stop()`) buttons. Next to it the "Image accounts" list (`listAccounts`: name, status, images today, learned limit, left today, email) and the total from `capacity()`. Show `r.message` when `generateImages` ends with `all_accounts_limited` or `needs_login`.
