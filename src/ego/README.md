# src/ego: ego lite as the browser for page reading

[ego lite](https://lite.ego.app) is a Chromium browser made for AI agents. The user installs it and signs in to it himself; this part never installs it. When it is ready, the tool reads search pages through it instead of its own requests.

## Functions

```js
const ego = require('./src/ego');
await ego.egoStatus();                 // { installed, ready, version, path, message, site, note }
await ego.searchVideos({ site: 'youtube', query: 'forest drone shot', limit: 20, signal, log });
//   → { ok: true, videos: [{ url, title, seconds, thumb, uploader, site }] } | { ok: false, reason, message }
//   site: 'youtube' | 'dailymotion' | a search URL with {q}
await ego.egoSession('my job', async s => { await s.page(); return s.run('return await page.title();'); });
await ego.egoRun('return { ready: true };');   // one program, no page
await ego.egoProfiles();               // [{ id, name, isDefault }]: ego lite's own profiles
// bulk: many searches at once, spread over every profile in turn
const pool = ego.egoPool({ lanes: 3, profiles: null, signal, log });   // profiles: ids to use, null = all
await Promise.all(queries.map(q => pool.search('youtube', q, 20)));   // each → searchVideos' answer + .profile
await pool.close();
```

- `reason` is one of `not_installed`, `not_running`, `old_version`, `timeout`, `stopped`, `limit`, `bad_site`, `bad_query`, `no_profile`, `failed`.
- `egoStatus()` also returns `profiles` when ego lite answers.
- **YouTube** is read from its own results page (Videos filter): links, titles, durations, thumbnails.
- **Dailymotion**'s search page finds nothing from here, so ego lite opens Dailymotion's public JSON list instead. It is still read through ego lite.
- `uploader` is the channel name (YouTube) or `owner.screenname` (Dailymotion), a string; `''` when the page does not show it (a search URL of your own).
- If a site says it found nothing, the answer is an empty list. Its suggestions are not returned.
- **Downloads stay with yt-dlp** (`src/stock`). This part only finds the links.

## How it runs

`ego-browser nodejs` runs one JavaScript program inside ego lite. Each job gets its own task space (its own ego lite window), which is closed at the end.

ego lite 2.2.1 prints the program's output on **stderr**, so both streams are read.

**No window in front.** ego lite has no hidden mode. Each task space is its own window, so the tool minimizes that window at every step; pages still load (checked 29 Nov 2026). `HG_EGO_SHOW=1` keeps the windows visible for debugging. The user's own ego lite window is never touched.

**Bulk and rotation (`egoPool`).**
- One slot per profile, and at least one slot per lane. With fewer profiles than lanes, a profile gets more than one window.
- Each search takes the next free slot in turn, so the work moves from profile to profile and never stays on one.
- At most `lanes` pages load at once (default 3, at most 8). Each task space still pauses between its own pages.
- A search that fails or times out is tried once more on another slot. A slot at its page limit is left out.
- **Profiles are added, signed in and removed in ego lite itself.** Its API only lists them (`profiles()`), so the tool can show them but cannot add or delete one.

## Polite use (ego lite's terms)

Its terms are for personal, non-commercial use and forbid abnormal-load scraping. So:
- at most `HG_EGO_LANES` (3) pages load at the same time, each in its own window;
- each window pauses `HG_EGO_PAUSE_MS` (1500 ms) between its pages;
- each window opens at most `HG_EGO_MAX_PAGES` (60) pages.

## Settings

| Variable | What it does |
|---|---|
| `HG_EGO` | path to `ego-browser`, or `off` |
| `HG_EGO_PAUSE_MS` | pause between pages (default 1500 ms) |
| `HG_EGO_MAX_PAGES` | most pages per task space (default 60) |
| `HG_EGO_LANES` | searches at the same time in `egoPool` (default 3) |
| `HG_EGO_SHOW` | `1` keeps the task windows visible |

## Tests

- `node src/ego/test.js` needs nothing installed.
- 30 Nov 2026: `uploader` added (22 passed live). YouTube shows a duration only for results scrolled into view, so the lower results have `seconds: null` (before, they wrongly took the first video's duration).
- `node src/ego/test.js --live` checks the status, then reads one YouTube and two Dailymotion searches. Measured 29 Nov 2026 after the speed fix: 20 passed, one YouTube search 2-3 s (the page waits for its results instead of a fixed 3.7 s), Dailymotion about 1 s, 4 YouTube searches over 2 windows 6 s (was 12 s), 8 searches over 3 lanes 13.5 s. Opening a task window costs about 0.4 s, so tabs inside one window would not save time.
