# src/heygen: avatar list (free) and avatar clips (HeyGen credits)

**Avatar clips** (`clips.js`, uses the user's own HeyGen credits, only after a yes): `makeAvatarClips(jobDir, { allowPaid,
log, signal, onProgress })` and `estimate(jobDir)`. One HeyGen "Single scene" video per job with the avatar parts of the
voiceover, in Pro, Turbo or Lip sync mode, downloaded and cut into `avatar/avatar_<i>.mp4`. Details: `docs/INTEGRATE.md`,
"HeyGen avatar clips". Free checks: `node src/heygen/test.js`.

- **Wait for HeyGen:** 20 s per second of avatar footage, at least 60 min, at most 6 h. If the footage is not known, the
  wait is 60 min. Examples: 1 min of footage = 60 min, 5 min = 100 min, 7.5 min = 150 min, 15 min = 300 min.
  HeyGen says about 10 min per 1 min of video. While it waits, `onProgress` gets
  `{ done: 0, total, message: "HeyGen has been making it for 23 min (7:30 of avatar footage; …)" }` about every
  minute, and `log` gets the same line every 5 minutes. After a timeout, Continue only waits again for the same video;
  it never sends a second one.
- **Credits:** the estimate counts 1 credit per 10 s, on the safe side. The note says that real runs used about
  1 credit per 15 s (29 Nov 2026: 5 credits for 75.7 s).

## Avatar list (read-only)

Lists the avatars in the user's own logged-in HeyGen account. It runs in a **headless** Chrome on the saved profile
(`data/profiles/<account>`), so nothing opens on the screen, and closes that Chrome at the end. If the account's work window
is already open, it re-uses it (a new background tab, closed afterwards) instead of starting a second Chrome.

## How it works

1. Opens `https://app.heygen.com/avatar/my-avatars` and reads the JSON the page itself loads:
   `GET api2.heygen.com/v2/avatar_group.private.list` (Network.responseReceived + Network.getResponseBody).
2. Reads every page of that same list from inside the page (`limit=100`, `look_limit=50`; the browser adds its own cookies).
3. Reads the public avatars ("Public Avatars" tab) the same way: `GET /v3/avatar_group.public.list` (about 650 avatars, 7 pages).

Only GET list calls. Nothing is clicked, created, uploaded, bought or deleted. **Cost: free, no HeyGen credits.**
No keys needed. Cookies, tokens and emails are never read into the output or the log.

## Use

```js
const { listAvatars } = require('./src/heygen/avatars.js');
const res = await listAvatars({ account: 'default', includePublic: true, log: console.log });
```

```
node src/heygen/cli.js avatars            # readable list
node src/heygen/cli.js avatars --json     # full result
node src/heygen/cli.js avatars --mine     # own avatars only (about 4 s instead of about 14 s)
node src/heygen/cli.js avatars --account NAME
```

## Output

```json
{ "ok": true, "account": "default", "ms": 13600,
  "counts": { "mine": 2, "public": 649 },
  "source": "GET /v2/avatar_group.private.list (...) + GET /v3/avatar_group.public.list",
  "avatars": [
    { "id": "…", "name": "My Avatar", "kind": "mine", "type": "PHOTO", "preview": "https://…", "lookCount": 5,
      "looks": [{ "id": "…", "name": "…", "status": "completed", "preview": "https://…" }] },
    { "id": "…", "name": "Annie", "kind": "public", "type": "PUBLIC", "preview": "https://…", "lookCount": 57, "looks": [ /* 1 */ ] }
  ] }
```

- `kind`: `mine` (the user's own avatars, "My Avatars") or `public` (HeyGen's stock avatars).
- `looks`: up to 50 looks for own avatars, 1 for public ones (`lookCount` is the real number). A look's `status` can be
  `moderation_rejected`; such a look cannot be used.
- `preview` links are HeyGen's own (some are signed and expire after a while).
- Errors: `{ ok: false, reason, message }`, reason = `not_logged_in` (no profile, login cookie missing, or HeyGen showed its
  login page; it never tries to log in), `profile_busy` (the login window is open), `timeout`, `chrome_failed`, `api_error`.
  If only the public list fails, the result is still `ok` with `publicError`.

## Needs from main chat

- A `GET /api/avatars?account=default&public=1` route in `server.js` that returns `listAvatars({ account, includePublic })`.
