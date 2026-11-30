# src/plan: ratio plan, stock keywords, image prompts

Turns the voiceover into a plan for the video:

1. **Timeline**: which part of the voice shows the **avatar**, an **image** or **stock** footage, following the user's ratio
   (for example 30 / 40 / 30). Cuts fall between whole sentences (on short videos also at a comma or before a small word,
   so the split comes out right), every second from 0 to the end of the audio is covered, and the real split is reported next
   to the asked one.
2. **Stock keywords**: for every stock slot, a short search for real footage plus up to four alternatives (specific → wide).
3. **Image prompts**: for every image slot, a prompt (or 1 to 3 prompts in "multiple" mode), all with the same look.

Steps 2 and 3 use an AI with the **user's own key**: OpenRouter, OpenLux, Google Gemini or OpenAI. The default writer is
**DeepSeek V4.1 Flash** (cheap and good). With no key they fall back to free, simple word picking, so the pipeline never blocks.

## Use it

```bash
node src/plan/cli.js data/jobs/<job-id>                 # all three steps
node src/plan/cli.js data/jobs/<job-id> --estimate      # AI calls + the cost with every model pick (calls nothing)
node src/plan/cli.js data/jobs/<job-id> --no-ai         # free basic keywords and prompts only
node src/plan/cli.js data/jobs/<job-id> --only prompts  # one step (timeline, keywords or prompts)
node src/plan/cli.js --providers                        # providers, their Recommended / Cheapest / Most accurate models, prices
node src/plan/cli.js --test-key --provider openrouter   # check a key (one tiny call, far below $0.001)
node src/plan/cli.js --models --provider openai         # every text model of that provider, cheapest first
node src/plan/cli.js --help                             # every option (--provider, --model, --ratio, --images, --style, --force, --json)
```

```js
const { plan, estimate, providers, testKey, listModels } = require('./src/plan');
const summary = await plan('data/jobs/<job-id>', { provider: 'openrouter', apiKey: userKey, onLog: line => console.log(line) });
// summary.timeline.asked / .got = the split in %, summary.ai = provider, model, calls, tokens, cost
```

## Reads (from the job folder)

| File | Used for |
|---|---|
| `input.json` | `ratio` (avatar / images / stock %, default 30 / 40 / 30), `images.mode` (single / multiple), `images.style`, `canvas` (width, height, fps). Missing fields use defaults. |
| `voice/voiceover.srt` | the words and sentence ends (required) |
| `voice/words.json` | exact word times (optional; makes the cuts more precise; ignored with a note if it does not match the SRT) |
| `voice/voiceover.mp3` (or .wav / .m4a) | its length, so the last slot reaches the real end (needs `ffprobe`; without it the plan ends at the last subtitle) |

## Writes

| File | Format |
|---|---|
| `plan/timeline.json` | `[{ "i", "kind": "avatar"\|"image"\|"stock", "start", "end", "dur", "text" }]`, one slot per line |
| `plan/keywords.json` | `[{ "i", "query", "alt": ["...", "...", "...", "..."] (0 to 4), "src": "llm"\|"basic", "parts": [{ "sub", "start", "end", "dur", "query", "alt", "src" }] }]`, one per stock slot; `parts` = one clip per sentence (see "Stock clips follow the sentences") |
| `plan/prompts.json` | single: `[{ "i", "start", "end", "dur", "prompt", "src" }]`; multiple: `[{ "i", "sub", "start", "end", "dur", "prompt", "src" }]` |
| `plan/style.json` | the visual thread, made once from the whole narration: `topic`, `kind` (screen tutorial, story, …), `style` (one line every picture follows), `look`, `setting`, `products` (apps and websites named), `characters` (only people the words name), `avoid` |
| `plan/summary.json` | asked vs real split, counts, AI calls, tokens and cost, notes |
| `log.txt` | progress lines, appended, each starting with `[plan]` |

- A plan file that would change is first copied to `plan/old/<name>.<date-time>.json`, so nothing is lost.
- If pictures or clips already exist in `avatar/`, `images/`, `stock/` or `final/`, the timeline is **kept** (it would no longer
  match them). `--force` rebuilds it anyway; those pictures and clips must then be made again.

## How the timeline is made

- The voice is split into sentences (`.`, `!`, `?`, and Urdu, Hindi and Chinese full stops; "Mr." and `"Wait..." she said` do not
  end a sentence). A sentence longer than 12 s is cut at its best comma or pause. A text with no punctuation is cut at pauses.
- The cut between two sentences sits in the middle of the pause and **on a frame boundary** (`canvas.fps`). Turn any start or
  end into frames with `Math.round(seconds * fps)` and nothing drifts.
- Kinds come from the tested scheduler of `heygen-studio/engine/lib/ratio.js`: before every slot, pick the kind furthest behind
  its share of the time; limit runs of the same kind (avatar 1, stock 1, images 3, raised automatically when a share needs it).
- **Calm pacing:** no part is shorter than `plan.shot.minSeconds` (default **4 s**); only a very short end is glued onto the slot
  before it. Short sentences are gathered until the part is long enough, and every cut stays on a sentence end (until the exact-mix pass below). Target lengths:
  - image about 5 s (`imageMin` 4, `imageMax` 6)
  - stock about 6 s (`stockMin` 5, `stockMax` 7)
  - avatar about 6 s (`avatarMin` 5, `avatarMax` 7; was 5-8 until 29 Nov)
  - the hook has no fast cuts any more (`hook.cutSeconds` 4)
  All of these can be changed in `input.json` → `plan.shot` / `plan.hook`.
- On the owner's real 5:52 voice (130 short sentences, split 16 / 51 / 33): before, 84 parts, 33 of them under 4 s (shortest
  1.9 s); now 59 parts, none under 4 s (4.0 to 8.9 s, 6.0 s on average). The split stayed exactly 16 / 51 / 33.
- With any avatar share, the video **opens on the avatar** (about the first 5 s, never under 4 s) and, when the avatar time
  holds 3 parts or more, the last sentence is on the avatar too. Back-to-back avatar slots are merged into one take.
- A balance pass then flips or swaps slot kinds until the split is as close as the sentence lengths allow.
- **Avatar spread through the video (29 Nov, the owner).** "6 s avatar, 6 s clip, 6 s avatar …", never all at the start:
  - An opening that would run past 1.6 × the open length (a 3 s first sentence + a 9 s one = 12 s) is cut at the full stop
    or comma nearest to it; the rest of that sentence starts the next part.
  - The balance pass also counts every stretch without the avatar that is longer than 1.5 × the even one
    (6 s × (1 − avatar share) / avatar share), so it does not move the middle avatar away to keep the closing one.
  - The video closes on the avatar only when the avatar time holds 3 parts or more (30 % of 45 s does not: open + close
    left the whole middle without it).
  - The real 1-minute job (30 / 70 / 0): before 2 avatar parts (12.0 s, 5.2 s) with 21 s of pictures between them; now
    3 parts (6.8, 5.5, 5.0 s) about 14 s apart. At 30 / 40 / 30: before 12.0 + 5.1 s with a 40 s gap, now 8.0, 4.7, 5.0 s.
  - Longest stretch without the avatar, as a multiple of the even one, worst of 5 splits: 1-min 3.1 → 1.6, 45 s 2.2 → 1.8,
    5:52 4.4 → 2.2, 13:52 3.2 → 2.6 (long single sentences there). The split stays within 1.8 points.
- **No long clips (29 Nov, the owner: "zyada lambe clips na hon").**
  - A sentence longer than **8 s** (was 12 s) is first cut at its best comma (both halves at least 2 s).
  - A part never takes in one more sentence past 1.3 × its kind's longest length (image 7.8 s, stock 9.1 s, avatar 9.1 s
    with the defaults). A short sentence (under 4 s) that would have to take in a long one joins the part before instead,
    when that part stays within its cap.
  - An opening avatar that would be 12 s (a 3 s sentence + a 9 s one with no comma) is just the first sentence.
  - A picture still longer than 7.8 s (one long sentence) is cut into two or more pictures at a comma, pause or just before
    a small word; the split does not change.
  - Left long on purpose: a single sentence of 9-14 s with no comma stays one stock clip (a stock clip changes only at a
    full stop or comma) or one avatar take.
  - Parts over the cap (images > 8 s, stock / avatar > 9 s), 5 splits: 10-min voice avatar 9 → 2, images 35 → 2, stock
    9 → 0; 13:52 voice avatar 37 → 26, images 95 → 35, stock 23 → 8; longest picture 14.0 → 9.9 s.
- **Average on target (29 Nov).** A slot closes on the sentence end that keeps its kind's *average* length on target (each
  kind carries how far its earlier slots were over or under), not only the end nearest to the target.
- **Exact mix (29 Nov).** If the split is still more than 1 point off, a last pass moves cuts inside sentences:
  - Only to a comma, full stop or pause, or just before a small word ("…the narrow stairs | of the old lighthouse.").
  - A cut next to a **stock** part only on a full stop or a comma (the end of a clause), never at a bare pause or before a
    small word: the clip changes where the talk about its thing ends (the owner, 29 Nov: "laazmi").
  - Never after a joining word (a, the, of, to, in, and, his, her, this, that …): no "…stairs of the | old lighthouse."
  - Never inside a phrase either: no "the old | lighthouse", "Near | midnight" or "One hundred | and".
  - A kind with more parts than its share holds gives its shortest part away first (15 % of 45 s is 6.7 s, but two avatar
    parts are at least 8 s). On a short video (up to 24 parts) it also tries giving each part to another kind once and
    keeps the closest result (26 / 51 / 23 on 45 s: 3 avatar parts of 4 s are too much, 2 longer ones fit).
  - The opening avatar, the closing avatar and the 4 s minimum are kept; a cut may push a same-kind neighbour's cut along.
  - It needs the word times (`voice/words.json`, or the SRT spread over each line), so it runs in `plan()` and `estimate()`.
- "multiple" pictures avoid a joining word at the cut too (only when no other word gap fits).
- Results (10 splits each, worst one):
  - 45 s voices: 1.6 and 1.5 points (before: up to 6.4 and 8.6). About 1.5 cuts inside a sentence per video, all clean.
  - 5:52 and 13:52 voices: 0.8 and 0.7 points; almost every cut stays on a sentence end.
- **The limit:** no part is shorter than 4 s, so a share smaller than one 4 s part cannot be exact. On a 45 s video that is
  any share under about 9 %. 5 / 90 / 5 gives about 11 / 89 / 0: the avatar gets one 5 s opening, and the 2.2 s of stock
  is too short for one part, so it goes to images. Longer videos do not have this limit.
- **Very short voices (8 parts or fewer).** The last pass also tries cutting one part in two at a clean gap (a clause end
  next to stock), the new piece of another kind. An 18 s voice at 30 / 40 / 30 went from 55 / 45 / 0 (2 parts) to
  26 / 39 / 35. When the mix is still more than 2 points off, `summary.json` → `warnings` and the log say so:
  "the mix came out …: this voice (18 s) is too short for this split, because no part is shorter than 4 s".

## A followed channel's pace (29 Nov)

The screen sends `plan.subSeconds`, `plan.hook` and `plan.shot` from the channel's seconds per shot (see main chat). Then:
- A sentence longer than 1.25 × the shortest target is first cut at its best **comma** (both halves at least 2 s; never at a
  bare pause, so a stock clip still changes only at a clause end). Without `plan.shot` sentences stay whole up to 12 s.
- Stock clips inside a slot change at a sentence end only when that brings the clip closer to the channel's stock pace,
  and are never shorter than `min(2.5 s, plan.shot.minSeconds)`.
- Seconds per shot (pictures + stock clips + avatar visits), offline on real voices, free prompts:

  | Voice | Channel 3.9 s | Channel 7.5 s | Channel 2.2 s |
  |---|---|---|---|
  | 10 min, before | 4.58 | 6.82 | 3.11 |
  | 10 min, now | 4.14 | 7.32 | 2.91 |
  | 1 min, before | 4.42 | 6.38 | 2.87 |
  | 1 min, now | 4.42 | 8.20 | 3.02 |

  Mix within 0.6 points and the avatar first in all of them. What is left is the shortest part (0.8 × the pace) and the
  sentence lengths: a 1-minute voice of 4.5-5.5 s sentences cannot be cut every 3.9 s without cuts under 2.9 s or inside
  clauses. With `minSeconds` 0.6 × the pace the 10-minute voice lands on 3.87 s (3.9 channel).

## Stock clips follow the sentences (29 Nov)

The owner: a stock clip about a thing ("ambulance") starts where it is said and changes where that sentence ends.
- A stock slot always starts and ends on a sentence end or, on short videos only, a comma (see "Exact mix").
- Inside the slot, `keywords.json` → `parts` has one clip per sentence, each with its own search from that sentence's words.
  A sentence shorter than `plan.shot.stockClipMin` (default **2.5 s**) shares a clip with the next one.
- Part 0's search is also the slot's own `query` / `alt`, so a stock reader that does not know `parts` still works
  (one clip for the whole slot).
- Example (13:52 voice, 30 / 40 / 30): 34 stock slots → 41 clips. At a 4 s minimum the 5-7 s stock slots could never change
  clip at a sentence end, hence 2.5 s.

## Four alternatives per stock search (30 Nov 2026)

The owner: every clip must fit the spoken sentence, no compromise. The stock part tries the main query, then each
alternative, in order, before it gives up on a slot. Two alternatives were too few (job 20261130-103619: 2 of 5 slots ended
"the AI check said BAD").
- `alt` now has up to **4** entries (0 to 4; field names unchanged), ordered from specific to wide:
  1. the same subject said another way (a synonym, another camera angle);
  2. the concrete object or place the words name;
  3. the broader subject in plain stock-footage words;
  4. a generic shot a stock library really has that is still about this moment.
- The relevance rule stays: each alternative must use a spoken word of that moment or share the main query's subject.
  Off-topic ones ("city skyline", "roulette wheel") are dropped. So are repeats: the main query again, the same words in
  another order, and anything past four.
- A thin AI answer is filled up to four from the same words. The AI's own alternatives come first; on a screen line the
  free screen searches come next.
- The free path (no AI) gives the same count when the line names a thing ("barn close up", "barn wide shot", "amish barn",
  "amish farm"). A line that names nothing gets 2 or 3.
  - Time words ("night", "morning") are no longer a subject: no "night close up".
  - Every free alternative has 2+ words. "city street" is gone; "nature landscape" stays only for a line that names nothing.
- Same calls, same batch size (40) and hedges. The prompt is ~120 tokens longer and the answer about 1.5x longer, so
  `maxTokens` went from 4000 to 6000.

## "multiple" images

The screen's "A new picture every…" setting is `input.json` → `"plan": { "subSeconds": 5 }` (or 3 for a faster pace); the
default is 3. `images.mode: "single"` = one picture per scene.

- An image slot gets `round(length / subSeconds)` pictures. No picture is ever shorter than `min(4 s, 0.8 × subSeconds)`.
  At pace 5 that is 4 s, so a 7.6 s scene gets 1 picture, not 2 of 3.8 s. At pace 3 it is 2.4 s, so the faster pace the user
  picked still works.
- Examples: a 10 s scene gets 2 pictures at 5 and 3 at 3; a 12 s scene gets 4 at 3; a 4 s scene gets 1 at 5. The most per slot
  is `plan.maxSubs` (default 6).
- Each cut sits near the even point. A sentence end, comma, subtitle line end or pause close by (about 1 s) wins, so each
  picture matches its own words and the pace stays even.
- Entries carry `sub` (0, 1, 2, …) and their own `start` / `end`. The images part names the files `images/img_<i>_<sub>.png`.
- "My own number of seconds" (29 Nov): any number works. Above 6 s the image parts are made `subSeconds` to 1.5 × `subSeconds`
  long (unless `plan.shot.imageMin` / `imageMax` are set), so 8 s gives pictures of about 8-9 s and 10 s about 11 s.
  Before, image parts were 4-6 s and a picture could never stay longer than about 7 s.
  The render part shows sub `k` from its `start` to its `end`.

## Stock slots without a clip: fillHoles (29 Nov)

The owner: when a stock slot found no clip, the video held ONE picture for 16-20 s ("3.6 second ek image"). After the stock
step the job calls:

```js
const { added, skipped } = await require('./src/plan').fillHoles(jobDir, { slots: [2, 3, 5], onLog, allowPaid, signal });
```

- `slots` = ids of stock slots that ended without a clip. Each becomes an image slot in `plan/timeline.json` (`kind: "image"`,
  `wasStock: true`, same times). The avatar and the planned mix logic are not touched.
- It gets a new picture about every `plan.subSeconds`, never longer than `plan.shot.imageMax` (else 1.2 × `subSeconds`). At
  3.6 / 4.3 s: 7.8 s → 2 × 3.9 s, 5.4 s → 2 × 2.7 s (one 5.4 s picture would be too long), 2.9 s → 1. The cuts are even,
  on frames, because the render shows a slot's pictures for equal times.
- The prompts are written for the words of each part, in the job's look (`plan/style.json`), with the same rules and the
  same free-first AI as `plan()` (Gmail accounts, then the Gemini key, then DeepSeek V4 Pro only with `allowPaid`). When no
  AI answers, the basic prompts are used.
- The rows go into `plan/prompts.json` as `{ i, sub, start, end, dur, prompt, src }`, so the images part makes
  `images/img_<i>_<sub>.png`. `added[].id` is that key (`"2_0"`).
- `plan/summary.json`: `timeline.got` is the mix after the fill (`asked` stays), and `holes` = { slots, pictures, llm,
  basic, maxSeconds, ai }.
- A slot already filled is skipped (`skipped: [{ slot, why: "already filled" }]`), so a second run changes no file. An
  avatar, image or unknown slot is skipped with its reason. A `signal` that stops it before the end writes nothing.
- **Backup pictures** (29 Nov, "speed barhane jitna ho sake"): `backupPrompts(jobDir, { onLog, allowPaid, signal })`,
  called when the stock step starts, writes rows for every stock slot that has none yet into `plan/prompts.json` with
  `backup: true` (same format and keys, so the images part makes those pictures while stock searches). timeline.json and
  summary.json are not touched; run twice, it changes nothing (`why: "backup ready"`); a stopped run throws and writes
  nothing. Then `fillHoles` (also with `slots: []`) flips a failed slot with backup rows that still fit (same pace, same
  times) at once, with no AI, and the rows lose `backup`; the backup rows of every other slot (its clip was found) are
  removed. A slot without fitting rows is asked as before.

## How pictures and stock searches are chosen (accuracy rules, 15 Nov 2026)

1. **The whole narration is read first.** `plan/style.json` holds:
   - a 1-line `topic`;
   - the `kind` of video (screen tutorial, story, documentary, explainer, list, news, other);
   - one `style` line that every picture follows (a screen tutorial: clean close-ups of the app on a laptop screen);
   - the apps and websites the narration names (`products`);
   - only the people the words name.

   Every prompt and keyword call gets this same thread.
2. **Never an invented person.** The narrator, the speaker, a host or "you" is never a character: the avatar shows the speaker.
   - A person appears only when the words name or describe that person (e.g. "Bella", the avatar being built). A character
     needs a real name said with a capital, or a person word ("woman", "artist"). A common word that happens to be said
     ("the guide") is not enough.
   - An AI prompt that still shows "the narrator" or "the host" is thrown out and replaced with a literal free prompt. So is a
     made-up "man / woman / person" in a screen tutorial, unless the line talks about a person. "the speaker icon" or
     "presenter view" are screen parts and are fine.
   - The one exception is a first-person **story** ("I woke to the smell of rain…"): there the narrator is the hero and keeps
     one fixed look.
   - Products are apps only (never people or places); the AI's list is trusted, even an empty one.
   - `style.json` is made again when these rules change (`RULES` in `prompts.js` is part of its signature), so an old one with
     an invented narrator is not reused.
3. **Literal, not metaphor.** A picture or a stock search shows what the sentence names: the screen, button, object, place,
   action or named person.
   - Abstract lines ("That was true once. It is not true today.") show the video's main subject plainly, never a symbol (no
     rotary phones, dice or puzzle pieces).
   - Apps and websites → plain screen words: a picture prompt "close-up of a video editor screen with a timeline strip along
     the bottom"; a stock search "google vids search results on laptop screen".
4. **From the spoken words.** Each slot's text is exactly the words spoken in its time span (the SRT's words with
   `words.json` times), and each sub-picture has its own words. The AI is told to build every search and all its
   alternatives from those words ("Go to Google, type Google Vids" → "typing google vids in google search"). The code then
   checks every AI answer:
   - A stock search or alternative must use one of the spoken words, or the app the line names.
   - A picture prompt must use one of its part's words, or be a screen shot of a screen line.
   - Spoken "-ing / -ed" verbs do not count ("stitching three videos into one" does not allow a sewing machine), and framing
     words ("close up", "footage") do not count.
   - Only a line that names nothing at all ("That was true once.") may show the video's main app.
   - A failed answer is replaced by one built from the spoken words.

   On the owner's video this throws out the old "rotary phone", "dice", "shuffling cards" and "sewing machine" searches, and
   every "narrator" picture.
5. **Screen pictures** end with "any small interface text blurred and unreadable"; every other picture ends with "No text".
6. **Without a key** the free path does the same:
   - It spots a screen tutorial (≥ 15 % of lines about clicks, buttons or screens, and ≥ 5 strong screen words) and the apps it
     names ("Google Vids", "Google Docs", "Gemini").
   - It then builds screen prompts and searches for those lines.
   - Lines about real things ("a kitchen and an office") or named people stay literal photos.
   - Its alternatives also use the line's own words ("typing google vids on laptop", "kitchen close up").
7. Before and after on the owner's real 5:52 tutorial: `BEFORE-AFTER-2026-11-15.md`.

## Picture-safe wording (27 Nov 2026)

- Image models and the AI that writes prompts refuse a line about a minor, sex or gore, even in a sad story.
  - On 27 Nov 2026 "forced into an Amish marriage at 16 … wedding night" was refused by Gemini twice and then by the image
    model.
  - So for pictures and searches only (never the timeline or captions), `basic.softenForPictures` softens:
    - a minor's age → "young" / "when young";
    - "forced into" → "placed in";
    - "wedding night" → "the evening after the wedding";
    - sex and gore words are dropped.
  - Adult ages and times stay ("30 years", "at 9 am").
  - Every AI request (style, prompts, keywords) and every free prompt gets the softened text. The spoken-words check accepts
    the softened words too.
- A first-person story that says "my husband" / "my wife" tells the free prompts who "I" is ("Main person: a woman").
- Free stock searches in a story always start with the setting ("amish door wooden floor", not "wooden floor", which found
  a basketball gym).
- **Alternatives keep the subject** (27 Nov 2026).
  - Any stock alternative must share a thing-word with the spoken line or with the accepted main query. An AI alternative such
    as "lighthouse beam at night" therefore stays, even when "lighthouse" was not spoken in that slot.
  - Time and season words ("morning", "winter") do not count, so "town morning" (which found a modern city) is dropped.
  - Gaps are filled around the query's subject ("lighthouse lamp shining", "lighthouse close up"), never with the setting alone.

## Reference channel (docs/CONTRACT.md)

- When `input.json` has `plan.styleLine` (or `reference.look`), that line becomes the one style line of every picture prompt.
  It replaces the AI's own style line in `style.json` (`style` and `reference`).
- The keyword calls get it too ("prefer footage with this look").
- **Accuracy first:** the AI is told the look decides how a picture looks (light, colour, framing), never what it shows. The
  "from the spoken words" checks above still throw out any answer that does not show what is said.
- A new look makes `style.json` again.
- A `plan.subSeconds` that comes from the reference works as before, with cuts on sentence ends and no picture under
  min(4 s, 0.8 × subSeconds).

## Providers, models, keys

**`provider: "auto"` (the default) = the owner's free-first order (29 Nov; Gmail accounts first since the same day)**,
for the style, the stock keywords and the picture prompts alike (`llm.js` → `CHAIN`):
1. the user's Gmail accounts in Gemini web (headless, free; the Accounts page), **every ready account in turn**;
2. the Gemini API key (`GEMINI_API_KEY`, Google's free tier);
3. OpenRouter with **DeepSeek V4 Pro** (`deepseek/deepseek-v4-pro`), paid, **only with `plan(dir, { allowPaid: true })`**,
   i.e. after the user's yes at the cost gate.
- The job log says `ai: free first: Gmail accounts, then Gemini key (DeepSeek V4 Pro is off: it costs money and needs
  your yes)`; with the yes, `ai: free first: Gmail accounts, then Gemini key, then DeepSeek V4 Pro`. A step not set up is
  left out of that line.
- A step that is not set up (no ready account, no key, no yes) is skipped.
- The Gmail step: **every ready account works at the same time** (the owner: "dus ke dus accounts se") and the
  questions go round them (acc1, acc2, acc3, acc1, ...), never two on one account. The keyword batches (40 slots each)
  and the prompt batches (30 pictures each) are all asked at once: a 10-minute video asks 6 questions (the style, then 5
  at the same time; before, 2 at a time), a 14-minute one 7 (6 at once). Without a list of accounts (tests), two at once.
  An account that hits its limit (Gemini's "you've reached your limit" answer), is signed out or is not ready is out for the rest of the job, and the same question goes **at once** to the next account.
  When every account is out, the Gemini key takes over.
- A step that refuses its key, runs out of quota or credits, has no ready account left, is blocked ("unusual traffic") or
  cannot be reached hands over to the next one, for that request and every later one. Any other failure (a stuck answer
  twice, bad JSON) sends just that request on to the next step; the next request starts at the Gmail accounts again.
- **No long tail** (30 Nov, "cheezein instant karni hain"): a question with no answer from the Gmail accounts after
  **20 s** also goes to the next **free** step, the Gemini key, at the same time. The first good answer wins and the other
  is dropped (a dropped Gmail answer frees its account at once). The paid DeepSeek V4 Pro step is never asked in
  parallel: it starts only once every free step has failed for that question, and only with the yes. Worst case with one
  stuck Gmail account (fake writers, `tail.test.js`): before, 2 × 75 s + the key's answer (about 154 s); now 20 s + the
  key's answer (about 23 s). Without a Gemini key nothing changes. Usage is now each step's own count added up, so
  questions asked at the same time are no longer counted more than once in `summary.json` → `ai.calls`.
- **Accounts are free when a run returns** (30 Nov, job 20261130-112448: 0 of 7 pictures).
  - A race or hedge loser is stopped as soon as another answer wins.
  - But Gemini web keeps its account locked until it has closed that chat's Chrome: it checks for a stop every 1.5 s,
    then closes, so about 2 s. The images step started in that gap and found no free account.
  - Now `plan()`, `fillHoles()` and `backupPrompts()` return only after every chat they opened is closed (at most 5 s;
    log: "closing 1 stopped chat so its account is free for the next step").
  - A question the caller stopped (the job's signal) is no longer handed on to the next step.
- All of it runs in the background; nothing runs a model on the user's computer.
- `summary.json` → `ai`: `provider: "auto"`, `used` (which steps answered, e.g. `["Gemini (your Gmail accounts)",
  "Google Gemini"]`), `accounts` (the Gmail accounts that answered, in order), `costUsd` = only what DeepSeek V4 Pro cost,
  `stopped` (why the AI stopped, when it did).
- Fixed on 29 Nov: before, a real job never asked the Gmail accounts in `auto` (an explicit `env` switched the step off,
  and `plan()` always passes one). Now only `noWeb: true` does that (`plan()` sets it for tests that give their own
  `env` and no fake browser).
- Before 29 Nov `auto` meant "the first provider that has a key" (OpenRouter first). A provider named on its own
  (`gemini`, `gemini-web`, `openrouter`, `openlux`, `openai`) still works exactly as before.

Each user's own key: given by the screen (`apiKey`), from the environment (the main tool sets it), or from `heygen-tool/.env`
while testing. Keys are never printed, logged, written into the job folder or put into a URL.

Every provider has a list of the models that suit this job, cheapest first, each with a tag:

- **Cheapest**: the lowest price on that list (worked out from the prices).
- **Recommended**: the default, cheap and good.
- **Fast**, **Good value**, **Better quality**: the other picks.
- **Most accurate**: the best one on that list.

The tags other than Cheapest are our judgement for writing image prompts and stock searches.

**Prices are real list prices, checked on 15 Nov 2026.** The amounts below are the rough cost of the AI part of one 10-minute
video (5 calls). Sources:

- OpenRouter: its public list, `openrouter.ai/api/v1/models`.
- OpenLux: its public price list, `api.openlux.ai/api/pricing` (ratio × $2 per 1M tokens).
- Gemini: Google's price page, paid tier.
- OpenAI: OpenAI's price page, standard.

| Provider (key) | Models (cheapest first) |
|---|---|
| OpenRouter (`OPENROUTER_API_KEY`), 10 | GLM 5.3 Flash $0.0009 Cheapest · Fast; Qwen 3.7 Flash $0.0012 Fast; DeepSeek V4 Flash $0.0018 Good value; **DeepSeek V4.1 Flash $0.0019 Recommended**; Claude Haiku 5.5 $0.0044 Good value; GPT-6 luna $0.0044 Fast; Gemini 3.1 Flash-Lite $0.013 Fast; DeepSeek V4 Pro $0.018 Better quality; Gemini 3.8 Flash $0.036 Better quality; Claude Sonnet 5.5 $0.088 Most accurate |
| OpenLux (`OPENLUX_API_KEY`), 10 | Doubao Seed 2.0 mini $0.0024 Cheapest · Fast; Qwen Flash $0.0033 Fast; Claude Haiku 5.5 $0.0044 Good value; GPT-6 luna $0.0044 Fast; **DeepSeek V4.1 Flash $0.011 Recommended**; Gemini 3.1 Flash-Lite $0.013 Fast; DeepSeek V4 Flash $0.013 Good value; Gemini 3.8 Flash $0.033 Better quality; DeepSeek V4 Pro $0.039 Better quality; Claude Sonnet 5.5 $0.088 Most accurate |
| Google Gemini (`GEMINI_API_KEY`), 6 | Gemini 3.1 Flash-Lite $0.013 Cheapest · Fast; **Gemini 3.5 Flash-Lite $0.021 Recommended**; Gemini 3.8 Flash $0.033 Good value; Gemini 4 Hydrogen $0.066 Better quality; Gemini 4 Argon $0.088 Better quality; Gemini 4 Carbon $0.088 Most accurate. The first four are $0 on the free tier; Argon and Carbon have no free tier. |
| OpenAI (`OPENAI_API_KEY`), 4 | **GPT-6 luna $0.0044 Cheapest · Recommended · Fast**; GPT-6.1 terra $0.044 Good value; GPT-6.1 sol $0.088 Better quality; GPT-6 astra $0.44 Most accurate |

- Coming price changes (`priceNote` in `providers()`):
  - Gemini 3.8 Flash: $1.50 / $7.50 per 1M from 1 Jan 2027.
  - Gemini 4 Argon and Carbon: $4 / $20 per 1M from 1 Dec 2026.
- Prices move: OpenRouter's DeepSeek prices changed between 12 and 15 Nov. Check them again before a release (see `CHECKED`
  and the catalog in `llm.js`).
- Left out on purpose:
  - Models that are shutting down: OpenAI `gpt-5-mini` and `gpt-5-nano` on 11 Dec 2026, `gpt-4o-mini` on 14 Jan 2027.
  - Gemini 2.5: a new key gets "no longer available to new users".
  - Models that cost the same or more than a newer one from the same maker (e.g. Gemini 3.6 Flash, GPT-5.6).
  - That is why Gemini has 6 and OpenAI 4: that is what they really offer for this job today. `listModels()` shows every other
    model.

- `--provider auto` (the default) takes the first key it finds in this order: OpenRouter, OpenLux, Gemini, OpenAI. DeepSeek on
  OpenRouter comes first because it is the cheapest good writer. No key at all → the free basic path.
- Choose with the options `provider` / `model` / `apiKey`, the CLI flags `--provider` / `--model`, the env vars `PLAN_PROVIDER` /
  `PLAN_MODEL`, or an optional block in `input.json`: `"plan": { "provider": "openrouter", "model": "deepseek/deepseek-v4.1-flash" }`
  (never put a key in `input.json`).
- Any other model id of that provider works too: `listModels()` / `--models` lists them all (OpenRouter and OpenLux from their
  public lists with prices, Gemini and OpenAI with the user's key).
- If the chosen model fails, the run falls back to the provider's other models (the Test button does not: it tests exactly the
  chosen one). A missing model (404) is skipped for the rest of the run. When Google retires a model, its error names the
  replacement ("use models/X") and X is tried next. (On 12 Nov 2026 a new free key got "no longer available" for
  `gemini-2.5-flash` and `-lite`, which is why the list starts at 3.x.)
- A busy model (429 / 5xx) is tried 3 times, then the next one. A refused key, no credits left (e.g. OpenLux "Token quota
  exhausted") or no internet stops the AI at once with a clear message, and the rest uses the basic path.
- GPT-5 / GPT-6 models run with low reasoning effort and their default temperature. Claude 5 runs with its default
  temperature, Gemini 3 and 4 with `thinkingLevel: "low"`. A model that refuses one of these settings is asked again with the
  bare minimum.

Tested on 12 Nov 2026 with a real free-tier Gemini key on the 2-minute sample (multiple images): 3 calls, 7 seconds,
11 of 11 keywords and 18 of 18 prompts made by `gemini-3.5-flash-lite`, $0. The other providers are tested on a fake network
(see Test).

**Gemini web speed (29 Nov).** `provider: "gemini-web"` uses the logged-in Gmail accounts (free, no key).
- The style is asked first; then every keyword and prompt batch is asked **at the same time**, each on its own account
  (with fewer ready accounts they take turns). The account lock lets one process use an account twice, and the first run
  to finish would close the other's Chrome, so the plan hands each question its own account.
- "Full fast" (the owner, 29 Nov): the style question, which everything waits for, goes to **two free accounts at once**;
  the first good answer wins and the other Chrome is stopped. A wrong answer (no JSON) never wins.
- Any question without an answer after **8 s** (was 25 s; normal answers take 6-21 s from the send) also goes to **one more
  free account** (so a question often uses two accounts and the Gmail limits come sooner). Whichever answers first is
  used and the other is stopped, so a slow but good answer is not thrown away (some took 59-63 s).
  With no free account the question just keeps waiting: an extra ask never queues behind other questions.
  Only the Gmail step does this; the Gemini key and the paid DeepSeek step are never asked twice.
- An answer gets **75 s** at most (normal answers: 8-25 s, the slowest normal one 63 s). Then the same question once more in a new
  chat, on the next account; if that also fails, the batch goes to the next step (`auto`) or the free basic searches or
  prompts are used for it, and the AI stays on.
- A signed-out account or one at its limit is left for the next account (see Providers); "unusual traffic" still stops
  the Gmail step at once (it is the whole network, not one account).
- Why: on a 1-minute video one keywords answer took 214 s (15:34:00 → 15:37:34), more than the rest of the video together.

## Cost

Many slots go into one call: one call for the look, 30 pictures per prompt call, 40 stock slots per keyword call. A 2-minute
video needs 3 calls (about $0.001 with DeepSeek V4.1 Flash), a 10-minute one about 5 (about $0.002). `--estimate` /
`estimate(jobDir)` prints the cost of a real job with every model of every provider before anything is spent. After a run,
`plan/summary.json` holds the real calls and tokens (OpenRouter also reports the real cost). Reasoning models (GPT-5/6,
Gemini 3/4, Claude 5) spend some extra "thinking" tokens on top of these numbers.

## Optional fine-tuning in input.json

```json
"plan": {
  "hook": { "avatarOpenSeconds": 5, "seconds": 30, "cutSeconds": 4, "closeWithAvatar": true },
  "shot": { "imageMin": 4, "imageMax": 6, "stockMin": 5, "stockMax": 7, "avatarMin": 5, "avatarMax": 7,
            "minSeconds": 4, "maxAvatarRun": 1, "maxStockRun": 1, "maxImageRun": 3, "stockClipMin": 2.5 },
  "maxSentenceSeconds": 8,
  "subSeconds": 3,
  "maxSubs": 6
}
```

## Test (free, no network)

```bash
node --test src/plan/test/plan.test.js src/plan/test/pacing.test.js src/plan/test/accuracy.test.js src/plan/test/basic-fixes.test.js src/plan/test/reference.test.js src/plan/test/safety.test.js
```

72 checks in six files. `safety.test.js`: no minor ages / "wedding night" in any AI request, the narrator's gender, stock that leans on the setting. `reference.test.js`: the reference channel's look in every call, the words still first. `basic-fixes.test.js`: the free path's tutorial test, non-English lines, names that are not products. `pacing.test.js`: calm parts of at least 4 s, picture pace, overrides. `accuracy.test.js` (fake AI):
- no invented narrator in style.json or in any prompt;
- the literal rules reach the AI;
- free screen prompts and searches for a screen tutorial;
- the longest app name wins;
- real things and named people stay literal;
- AI searches and pictures that do not use the spoken words (dice, sewing machine, seedlings) are replaced.

`mix.test.js`: on an 8-minute voice, 8 splits must all be within 1 point; on a 45 s voice within 2 points; the opening
avatar, the 4 s minimum, full coverage, no back-to-back avatars and no part ending on a joining word are checked for each,
and 5 / 90 / 5 shows the known limit. A made-up 45 s story checks that no cut lands on "of the |" or "the old | lighthouse".

`long-parts.test.js`: a made-up voice where half the sentences are 9-10 s with no comma: at most 15 parts over the cap
(was 23-24), no picture over 8.5 s (was 12.6), no part over 13 s, the split within 1 point.

`chain.test.js`: the free-first order with a fake Google, OpenRouter and browser: the Gmail accounts first, each question
on the next account; one account at its limit → the next account in the same request; every account at its limit → the
Gemini key for good; bad JSON from Gmail sends only that request to the key; no account left and the free quota used up →
DeepSeek V4 Pro with the yes; no account and no yes stops the AI without a paid call; its cost is counted; a step not set
up is skipped; `plan()` with `auto` and no yes spends $0 and names the step and the accounts in `summary.json`; a test's
own `env` never starts the real Chrome.

`avatar-spread.test.js`: on the 2-minute sample, 5 splits keep every avatar part under 10 s, enough parts, no stretch
without the avatar longer than 2 × the even one and the split within 1 point; a 3 s + 9 s opening is cut, not 12 s long.

`channel-pace.test.js`: on an 8-minute voice a followed 3.9 s / 7.5 s channel comes out within 0.4 / 0.6 s per shot with
the mix within 1 point, the avatar first and every stock change at a clause end; a slow channel keeps long stock clips; a
20 s voice gets all three kinds and a warning whenever it is more than 2 points off.

`stock-parts.test.js`: a stock slot is cut at its sentence ends (no clip under 2.5 s, clips tile the slot), `keywords.json`
has `parts` with part 0 = the slot search, no stock cut inside a clause on short or long voices for 6 mixes, and a picture
pace of 8 s and 10 s is honoured.

`alts.test.js` (fake writers): 4 AI alternatives kept in order; repeats removed (also reordered words, more than 4); an
off-topic alternative dropped and the gap filled from the spoken words; a thin answer filled to 4; the free path fills 4,
all 2+ words, no time word as subject; the request asks for four and has room for the answer.

`release.test.js` (a fake browser that, like Gemini web, unlocks an account only when its chat is closed): a slow race
loser is stopped at once and its account is free right after; the chain hedge's stopped Gmail chat gives its account back;
when `plan()` returns no account is locked; a question the caller stopped is not sent to the Gemini key.

`tail.test.js` (fake writers, times scaled 1:250): one stuck Gmail account → the key after 20 s instead of 2 × 75 s; a
normal Gmail answer never asks the key; Gmail's earlier answer wins over a later key answer; with no free key the paid step
starts only after Gmail failed; a key at its quota never brings in the paid step while Gmail still works; questions at
the same time are counted once each.

`speed.test.js`: the style question on two accounts (the first answer wins, the slow one is stopped, a wrong one never
wins, one account = one ask); a question stuck past the hedge time goes to a free account, a slow but good answer still
wins, no free account = no extra ask; the race goes only to Gmail, never to the key or the paid step; `onTimeline` comes
before the first AI call with the file already on disk, and no temp file is left; the runner's two calls (`only: "timeline"`,
then `only: ["keywords", "prompts"]`) leave the timeline file untouched.

`holes.test.js`: 12 slots with 3 holes (no clip) get pictures of at most 4.3 s that tile each slot, unique ids, the old
pictures untouched, the timeline and the mix report updated, no AI call without a key or the yes; with a fake browser one
AI call writes them for $0; a second run and a stopped run change no file; `backupPrompts` adds `backup: true` rows for every
stock slot to prompts.json only, and `fillHoles` then flips the failed slots with them (no AI call) and drops the others
(also with `slots: []`); rows that no longer fit (a new pace) are written again; a stopped backup run writes nothing.

`web.test.js`: Gemini web with a fake browser: a stuck answer is asked once more (on the next account), two stuck answers
fall back without stopping the AI, every ready account works at once, two questions never share an account and the questions go round all the ready
accounts, an account at its limit or signed out is left at once for the next and not asked again, when all are out the AI
stops with each account's reason, and `plan()` asks the keywords and the prompts at the same time after the style.

`plan.test.js`: SRT and `words.json` reading, sentence ends, 30/40/30, 0/50/50 and other splits (every second covered, split within
3 %, cuts on sentence ends and frames), the picture pace (10 s at 5 → 2, at 3 → 3), multiple-image cuts, the free fallback, all
output files, backups to `plan/old`, the timeline lock, a mocked AI run, `estimate`, the model lists (cheapest first, every
model tagged and priced, one Recommended and one Most accurate, no retiring models), provider-specific prices, and all four
providers on a fake network (key only in a header, GPT-6 and Claude 5 settings, OpenLux "no credits", refused key, missing or
retired model and its named replacement, the Gemini thinking setting, a model refusing a setting, no internet, broken or
cut-off JSON, `testKey`, `listModels`, a full run with `provider` + `apiKey`). `test/sample.srt` is a copy of the 2-minute
sample voice.

## Needs from main chat

**Run order.** Call `plan(jobDir, { provider, model, apiKey })` after the voice step (it needs `voice/voiceover.srt`), before
the images, stock and avatar steps. The avatar does not need to wait for the AI: `plan(jobDir, { onTimeline(slots) { ... } })`
is called once `plan/timeline.json` is final and on disk, before the first AI call. Its avatar slots never change after that
(`fillHoles` only turns stock slots into pictures). Plan files are written atomically (a temp file, then a rename).

**Settings screen ("AI for prompts and keywords"), for the interface chat.** Everything comes from this module:

1. Provider dropdown, filled from `providers()`: OpenRouter, OpenLux, Google Gemini, OpenAI. Show each provider's `note`.
2. Model choice under it, filled from that provider's `models`: show `label`, the `tagText` badge (Recommended / Cheapest /
   Most accurate) and `usdPer10Min` ("about $0.003 per 10-minute video"). Preselect `defaultModel` (the Recommended one).
   Optional "All models…" entry, filled from `listModels({ provider, key })`.
3. API key field (password style) with a "Get a key" link to `keyUrl`.
4. **Test** button → `testKey({ provider, key, model })` → `{ ok, model, ms, message }`. Show the message in green or red. It
   costs one tiny call (far below $0.001).
5. Save: keep the key on the user's own computer (the tool's settings file or the OS keychain, never in a job folder), and keep
   provider + model.
6. Before a job runs, the screen can show `estimate(jobDir).costs` for the chosen model.

Suggested server routes: `GET /api/plan/providers` → `providers()`; `POST /api/plan/test-key` `{ provider, key, model }` →
`testKey()`; `POST /api/plan/models` `{ provider, key }` → `listModels()`; `GET /api/plan/estimate?job=<id>` → `estimate()`.

**API keys page.** `checkKey(name, { env })` → `Promise<{ ok, message }>` for `OPENROUTER_API_KEY`, `OPENLUX_API_KEY`,
`GEMINI_API_KEY` and `OPENAI_API_KEY`; `null` for any other name. It uses a call that costs nothing:
- OpenRouter reads the key's own info and says how much credit is left;
- the others list their models.

Plain messages, for example:
- "OpenRouter refused this key (401). Make a new key."
- "OpenLux has no credits left on this key (401). Top up the account."
- "No OpenAI key is saved."

The key is never in the message. When a plan run's key is dead, `log.txt` and `summary.json` (`ai.stopped`) say so: "ai:
stopped - OpenRouter refused this key (401). … The free basic keywords and prompts were used instead."

**Render.** Take each sub-picture's `start` / `end` from `plan/prompts.json`; these are not an equal split of the slot.
