# heygen-tool (Avatar Studio)

Open source (MIT, see `LICENSE`). It turns a script or a voiceover into a finished video:
- the user's own HeyGen avatar talks;
- AI pictures (Gemini, with the user's own Google accounts), stock clips and captions appear around it.

Everything runs on the user's own computer, with the user's own accounts and keys. Nothing is spent without the user's yes.

- **Windows, just to try it:** double-click `start-windows.cmd` (see `WINDOWS-TEST.md`).
- **Start (Mac/Linux):** `node server.js`, then open http://127.0.0.1:4870
- **Step-by-step guide** (for users and for the tutorial): `docs/GUIDE.md`
- **Plugging it into another tool:** `docs/INTEGRATE.md`
- **Shared rules and the job folder:** `docs/CONTRACT.md`
- **Status, 29 Nov 2026:** every part is built and tested, including the HeyGen avatar clips and a new avatar from a photo (`src/heygen/`). Not built yet: the HeyGen voice, and choosing a look other than the avatar's first one. See `docs/INTEGRATE.md`.

## Install (once, about 10 minutes)

You need **Node.js 22 or newer**, **Google Chrome**, **ffmpeg** and **Python 3**. There are no npm packages to install.

| | Mac | Windows |
|---|---|---|
| ffmpeg | `brew install ffmpeg` | `winget install Gyan.FFmpeg` |
| Python packages, in the `heygen-tool` folder | `python3 -m venv .venv` then `.venv/bin/pip install -r requirements.txt` | `py -3 -m venv .venv` then `.venv\Scripts\pip install -r requirements.txt` |
| Optional, for YouTube and Dailymotion clips | `brew install yt-dlp` | `winget install yt-dlp` |

Then:

1. Start it: `node server.js`
2. Open http://127.0.0.1:4870 in Chrome.
3. Check the install: open http://127.0.0.1:4870/api/tools . Google Chrome, ffmpeg, Whisper and Pillow must show `"ok": true`.
4. Run the free tests (no accounts, no paid calls): `node src/job/test.js` and `node src/heygen/test.js`.

Good to know:
- The Python packages go into the tool's own `.venv` folder: Whisper for the free captions, Pillow to draw them.
  `WHISPER_PYTHON` and `HG_PYTHON` point the tool at another Python if you need that.
- The first video downloads the free speech model once (about 500 MB), so it needs the internet and a few minutes.
- Logins, keys and videos stay in `data/` and `.env` on your computer. They are never part of the code.
- Tested on macOS (Apple Silicon). The code handles Windows paths (Chrome, the `.venv`), but Windows was not tested.

## The HeyGen part (login, and its build order)

Makes HeyGen avatar videos by driving the user's **own logged-in Chrome**: browser automation only, with no HeyGen API and no AI model at runtime.
Each user logs into their own HeyGen account once, in a Chrome window the tool opens.

## Step 1: build order (one part at a time, each tested before the next)

| Part | What it does | State |
|---|---|---|
| 1a | Login window: the user logs into their own HeyGen and the login is saved | built |
| 1b | Avatar list: the avatars of the user's own account (`src/heygen/avatars.js`, free) | built |
| 1c | Avatar clips: the avatar lip-syncs the voiceover in Lip sync, Turbo or Pro mode. One HeyGen video per job, downloaded in 1080p and cut into the avatar parts (`src/heygen/clips.js`). **Generate is pressed only after the user's yes** and uses the user's own HeyGen credits | built, 28 Nov 2026 |
| 1d | HeyGen's own voice speaks the script | not built |
| 1e | A new avatar from a photo, made in the user's own HeyGen account (`src/heygen/create.js`); 0 credits in the test | built, 29 Nov 2026 |
| 1g | Choosing a look other than the avatar's first one, and giving a new avatar a HeyGen voice | not built |
| 1f | Very long avatar audio in one HeyGen video | not tested |

## The screen

```bash
node server.js                         # then open http://127.0.0.1:4870
```

Avatar Studio, the finished screen (design "Cream", chosen 14 Nov 2026): New video, Videos, Accounts, API keys, Settings, with
every feature asked for. What works today and what is still to be wired: `public/README.md`. The ten design options and their
demo videos: `design-options/`.

## Commands

```bash
node heygen.js status                  # is this computer logged in? (no window opens)
node heygen.js login                   # opens Chrome → log into HeyGen → saved, window closes
node heygen.js login --keep-open       # same, but leave the window open
node heygen.js close                   # close the tool's Chrome window
```

`--account NAME` keeps several HeyGen accounts apart (default: `default`).
`--json` prints one JSON line at the end, which the main tool can read.

## Using it from the main tool

```js
const hg = require('./heygen-tool');
const s = await hg.status();                 // { setUp, loggedIn, windowOpen, ... }
if (!s.loggedIn) await hg.login('default');  // pops up Chrome; resolves when logged in
```

## Where things are kept

- `data/profiles/<account>/`: the Chrome profile, which holds the login. Move it with `HG_DATA_DIR=/some/folder`.
- Chrome is found automatically on Mac and Windows. Set `HG_CHROME=/path/to/chrome` to override.
- Requires Node 22 or newer. No npm install is needed yet.

## How the login works

1. The tool opens the user's real Google Chrome with a separate profile folder, as a **completely normal window**: no
   debugging port and nothing attached. Google blocks "Continue with Google" in browsers that look automated
   ("This browser or app may not be secure"), so logins only ever happen in this plain window.
2. The user logs in with Google, email or Apple. The tool never sees the password; it only watches the profile's cookie
   file (cookie names only) until HeyGen's login cookies appear there (usually within half a minute).
3. The login window closes and the login stays saved in the profile, so next time no login is needed.
4. For the actual work the tool opens the same profile again as a **work window** with a local debugging port
   (`chrome.start`). If a login window is still open, it is closed first, because one profile can only be open once.
5. If the user closes the work window, the tool simply opens it again when needed.
