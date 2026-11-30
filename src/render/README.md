# render: the final video

Makes `final/final.mp4` from a job folder (see `docs/CONTRACT.md`): it follows `plan/timeline.json`,
puts the avatar clips, images and stock clips in place, draws the captions, and lays **one** voiceover
under the whole video. Free: no paid calls, no keys, no AI at runtime. Only ffmpeg (any build; the text
filters are not needed) and, for captions, Python 3 with Pillow.

## Run it

```bash
node src/render/cli.js data/jobs/<job-id>                       # whole video → final/final.mp4
node src/render/cli.js data/jobs/<job-id> --from 0 --to 25      # a 25 s part → final/preview.mp4
node src/render/cli.js data/jobs/<job-id> --set layout.avatar=corner --set captions.style=line
```

| Option | Meaning |
|---|---|
| `--from SEC --to SEC` | render only that part (default output `final/preview.mp4`) |
| `--out FILE` | output file, relative to the job folder or absolute |
| `--set key=value` | override `input.json` for this run (repeat it); e.g. `layout.avatar=side`, `captions.on=false` |
| `--force` | rebuild everything (empties the cache in `final/_render/`) |
| `--python PATH` | Python with Pillow for the captions (or set `HG_PYTHON`) |
| `--concurrency N` | clips made at the same time (default: every logical core, up to 12) |
| `--json` | print one JSON line at the end (for the main tool) |
| `--quiet` | no progress on the console (`log.txt` still gets it) |

From the main tool:

```js
const render = require('./src/render');
const r = await render(jobDir, {
  onProgress: ({ step, done, total, pct, message }) => {},   // step: start | clips | captions | final | done
  signal: abortController.signal,                            // optional: abort() stops it (finished clips are kept)
});
// r = { ok, file, seconds, width, height, fps, clips, newClips, captions, layout, avatarBackground, warnings, tookSec,
//       shown: { avatar, avatarLost, avatarStill, images, stock, borrowed, empty } }   seconds really shown per kind
```

It throws only when the video cannot be made at all (no `voice/voiceover.mp3`, ffmpeg missing, cancelled).
Missing pictures, clips or settings never stop it: a nearby picture is used and a warning goes to `log.txt`
and `r.warnings`.

## What it reads

| File | Use |
|---|---|
| `voice/voiceover.mp3` | the only sound of the video (required); its length is the video length |
| `plan/timeline.json` | the slots (`timeline.json` at the job root also works, for old jobs) |
| `avatar/avatar_<i>.mp4` | one clip per avatar slot; its own sound is never used |
| `images/img_<i>.png` | one per image slot (`.jpg`, `.webp` also work); `img_<i>_<sub>.png` in multiple mode |
| `stock/stk_<i>.mp4` | one per stock slot |
| `voice/words.json` | word times for the captions; without it the words of `voice/voiceover.srt` are spread over each line |
| `input.json` | `layout`, `captions`, `canvas`, `images.mode`, `avatar.resolution` (all optional; defaults below) |

## What it writes

- `final/final.mp4`: H.264 + AAC 48 kHz, BT.709, `+faststart`. A part render writes `final/preview.mp4`.
- An older output is never overwritten: it moves to `final/old/<name>-<date-time>.mp4` first.
- `log.txt`: one line per step (`2026-11-12 10:00:12 [render] clip 5/23: slot 4, stock, 3.37s`).
- `final/_render/`: the cache (clips, prepared stills, caption pictures). Safe to delete; a full render
  removes clips it no longer uses.

## Timing and lip sync

Every slot starts on frame `round(start × fps)` of the voiceover clock, so the picture never drifts from
the sound. The avatar clip of a slot starts exactly on that frame, and the sound under it is the same part
of `voiceover.mp3` that the avatar was made from, so the lips stay in sync for the whole video. If a clip
is a little short, its last frame is held; if it is long, it is cut. The first slot starts at frame 0 (if
the timeline starts at 0.24 s the first avatar frame is held for those 0.24 s) and the last one runs to the
end of the voiceover.

## Pictures

- Images get a gentle, slow zoom in / pan right / zoom out / pan left (in turn). It uses ffmpeg's
  `perspective` filter, which moves in sub-pixel steps; `zoompan` moves in whole pixels and shakes
  (measured on a test dot: `zoompan` steps between 0.4 and 0.9 px per frame, `perspective` a steady 0.5).
- Multiple mode: the slot time is split evenly over `img_<i>_0`, `img_<i>_1`, ...
- A picture of a very different shape (portrait on a landscape video) is shown whole over a blurred copy.
- Stock clips are cover-cropped; a clip up to 35% shorter than its slot is slowed down to fill it,
  anything shorter holds its last frame.
- A slot with no picture of its own (an avatar shown over a picture, or a missing file) borrows one:
  the previous slot's image keeps moving (no visible cut), else the next slot's image starts early,
  else the nearest image in time, else the nearest stock clip, else a still of the nearest avatar clip (never an empty screen).
  Safety net: one picture or stock file never fills more than 1.3 x `plan.shot.imageMax` in a row
  (6 s without it), even with a new crop. A longer hole is cut into pieces of about `imageMax`, each
  with a different picture (nearest first, ones not shown within ~10 s preferred) and its own motion.
  Avatar slots are never cut. When nothing else fits, a still of the avatar comes between; only when there
  is no avatar either is a file repeated, with a "had to repeat" line. Each avatar still uses another frame.
  Every slot that borrows gets its own line in `log.txt`. Check: `node test/plan-holes-check.js [jobDir]`.
- An avatar slot may also bring its own background: `images/img_<i>.png` or `stock/stk_<i>.mp4` with the
  avatar slot's number is used behind the avatar.

## Avatar layouts (`input.json.layout`)

| Field | Default | Meaning |
|---|---|---|
| `avatar` | `full` | `full` (avatar fills the screen), `corner` (small, in a corner over the picture), `side` (split screen), `circle` (round bubble), `mixed` (avatar slots take `full` and `side` in turn, starting with `full`), `mix` (a 9-shape playlist on both sides, see below; its full turn always fills the whole screen) |
| `corner` | `bottom-right` | for `corner` and `circle`: `bottom-right`, `bottom-left`, `top-right`, `top-left` |
| `background` | `auto` | `auto`: remove the avatar's background when it is one plain colour; `green`; `#RRGGBB` (that colour); `none` (never remove) |
| `size` | 40 / 58 / 34 | % of the canvas height: corner box / cut-out person / circle |
| `side` | `right` | side layout: avatar on the `right` or `left` (portrait canvas: `bottom` or `top`) |
| `sideWidth` | 40 | side layout: avatar panel width in % |
| `fill` | `#F4F1EA` | circle with a removed background: colour inside the bubble |
| `border` | `#FFFFFF` | frame / ring colour of the box and circle (`""` = no frame) |
| `fade` | 0.25 | seconds the corner/circle avatar fades in and out |

How each layout looks:

- **full**: background kept → the clip fills the screen. Background removed → the person over the picture.
- **corner**: background kept → a rounded 4:5 box (head and chest) with a thin frame and a soft shadow.
  Background removed → the cut-out person stands on the bottom edge (always at the bottom).
- **side**: picture on one side, avatar on the other. Background removed → the person over a soft colour
  field taken from the picture.
- **circle**: round bubble with a white ring and shadow. Background removed → the person on the `fill` colour.
- **mixed**: copies @EliasYoderAmish. Avatar slots alternate: full, side, full, side … In side slots the
  presenter is on the left half and the nearest picture on the right half (`side` defaults to `left` and
  `sideWidth` to 50 here; set them to change that). With no pictures in the job, the nearest stock clip is used.
- **mix**: a fixed playlist, each avatar slot takes the next shape, then again from the top (never three alike in
  a row): 1 full, 2 circle bottom-right, 3 side with the avatar on the right (`sideWidth`), 4 square 1:1 box
  bottom-left, 5 half screen (avatar left, picture right, as `mixed`), 6 wide 16:9 box top-right, 7 side with
  the avatar on the left, 8 circle top-left, 9 corner box 4:5 bottom-right. The `corner` and `side` settings
  do not drive mix (each shape brings its own place); boxes and circles fade in and out and captions move
  aside, as in `corner`/`circle`. The square crop holds the whole head (as the circle: about 2.2 head widths,
  from just above the cap or hair); the wide box shows the clip's own 16:9 frame. With a removed background
  the square and wide boxes show the cut-out person standing on the bottom edge on their side, as `corner`
  does. Check: `node src/render/test/mix-check.js` (order, places, head inside). Its full turn always covers the whole screen,
  and never cuts the head or the mouth: a plain background that was kept → the whole clip at full height, sides filled
  with that background colour; a removed (green) background → the full-height cut-out over the picture; a real room →
  cover crop centred on the moving face. With no pictures or stock in the whole job, every avatar part fills the screen.
  Plain `full` still shows a portrait avatar whole over a blurred copy.

**Plain bars.** HeyGen puts a portrait avatar into a 16:9 file with white bars on both sides (seen on
12 Nov 2026: a 1920x1080 file with an 806x1080 picture in the middle). Plain white, grey or black bars of equal
width on two opposite sides are found and cut off, and only the picture inside is used. In `full` layout a
portrait picture is then shown whole in the middle over a blurred copy of itself.

**Asked resolution.** `input.json.avatar.resolution` (optional) is the size the avatar was asked to be made in,
before it was made: `"1920x1080"` (exact file size) or a shape such as `"9:16"` or `"3:4"` (shape of the
picture inside any bars). The render checks the clips against it: `log.txt` says
`avatar clips match the asked resolution 1920x1080`, or gives a warning naming the clips that differ. The video
is still made; the clips are fitted either way.

**Background removal.** With `background: auto` the first avatar clip is checked: if the edge of the frame
is one colour, that colour is keyed out (green and blue with `chromakey` + spill removal, any other colour
with `colorkey`), and the person's box is found so the crop follows the person. Guard: the key may only remove
  background that touches the frame edge; if it would cut holes inside the person (white teeth or a white shirt on a
  white background), the background is kept and `log.txt` says so. Otherwise the background is
kept and a centre crop is used. Best result: in HeyGen set the avatar background to a solid **green**
(`#00FF00` or `#00B140`) and use `corner`, `side` or `circle`. A plain grey or white background also works
if the person wears no clothes of that colour. Advanced: `render.key = { "similarity": 0.12, "blend": 0.06 }`
in `input.json` tunes the key.

While the avatar is on screen in `corner`, `side` or `circle`, the captions move aside so they never cover it.

## Captions (`input.json.captions`)

| Field | Default | Meaning |
|---|---|---|
| `on` | `true` | captions or not |
| `style` | `word` | `word`: a few words, each appears when spoken, the spoken word in the highlight colour. `line`: the whole phrase (up to two lines) at once, the spoken word in the highlight colour |
| `font` | `Anton` | `Anton`, `Montserrat`, `Montserrat Black`, `Bebas Neue`, `Oswald`, `Poppins`, `Inter`, or a path to a `.ttf`/`.otf` |
| `size` | 64 | pixels on a 1080p canvas (scales with the canvas) |
| `color` / `highlight` | `#FFFFFF` / `#F7A600` | text colour / spoken word colour |
| `position` | `bottom` | `top`, `middle`, `bottom`, or a number (% from the top) |
| `uppercase` | `false` | all capitals |
| `outline` | `thin` | `none`, `thin`, `medium`: a dark edge so text reads on bright pictures |
| `shadow` | `true` | soft shadow under the text |

Pages break at sentence ends, commas and pauses, and are split evenly, so a page never ends with one lonely
word. The ffmpeg on many computers has no text filter, so `py/captions.py` (Pillow) draws one transparent
picture per caption state (on several cores when there are over 150), and they are laid over the video.

The fonts in `fonts/` are free (SIL Open Font License 1.1); each has its licence file `OFL-*.txt`.
Add a font: put the `.ttf` and its licence in `fonts/` and add a line to `fonts/fonts.json`.

## Canvas and quality

`input.json.canvas`: `width`, `height`, `fps` (default 1920 × 1080, 30). Portrait (e.g. 1080 × 1920) works:
landscape pictures are shown whole over a blurred copy. Optional `input.json.render`: `crf` (20, lower is
better and bigger), `preset` (`veryfast`), `concurrency` or `maxParallel` (every logical core, up to 12), `motion` (1 = normal, 0 = still pictures, 2 = stronger),
`direct` (true).

Speed: a whole video is made "direct": each clip is encoded once, at the final `crf`/`preset`, with its
captions already on, and the final pass only joins the clips (stream copy, no second encode) and adds the
voiceover. Each caption keeps its exact frame (the clip's frames carry their time in the whole video).
Measured on an M4 Pro: 1 min 16 → 14 s, 10 min 142 → 103 s, 1 h (see the main chat's report). A preview
part (`--from/--to`) and `render.direct=false` use the old way: clips at crf 16, then one long pass that
adds the captions and encodes the whole video again. The picture motion (perspective filter) is the main
cost of a clip; the hardware encoder (h264_videotoolbox) and a final pass split in parts were measured and
gave no gain, so neither is used.

Render while the other steps run: `startPrebuilder(jobDir, { log, signal, maxParallel })` returns
`{ stop() }`. It reads `status.json` every ~3 s and makes the direct clips whose inputs are final, with the
same cache keys as `render()`, so the final render finds them and only joins:
- voice + plan done: the caption pictures;
- images done: the clips of slots with their own picture (stock and avatar slots count as "clip coming");
- stock done too (or warning): every clip without the avatar;
- avatar done: the avatar clips.
It runs at low priority with at most `maxParallel` ffmpeg (default half the cores), stops at the render step,
`stop()` or the signal, and is safe to restart. A clip it guessed wrong (a stock clip that never came, a
removed avatar background) simply has another cache key, and the render makes it: the video is exactly the
same with or without it (`test/prebuild-check.js`).

## Resume

Each clip is cached under a hash of everything that shapes it. A stopped render (Ctrl+C, crash, power cut)
continues where it stopped; a render with nothing changed finishes at once ("already up to date"); changing
one setting remakes only what that setting touches.

## Install on another computer

1. Node 22 or newer. No npm install.
2. ffmpeg and ffprobe on the PATH (or `FFMPEG_PATH` / `FFPROBE_PATH`). Any build with libx264.
   Mac: `brew install ffmpeg`. Windows: `winget install ffmpeg`.
3. For captions: Python 3 with Pillow in the tool's `.venv` (the root README.md, Install, has the steps).
   Python is looked for in this order: `--python`, `HG_PYTHON`, `.venv` in `heygen-tool/` or up to 3 folders
   above it (`.venv/bin/python`, Windows `.venv\Scripts\python.exe`), then `python3` / `python` / `py`.
   The first one that can import Pillow is used.

Speed on an M4 Pro: the 2-minute test job renders in about 18 s; a resumed or unchanged render in seconds.

## Cost

None. Everything runs on the user's computer.

## Free test (no paid calls)

```bash
# 1. a test job from an old heygen-studio / faceless-studio job folder (its own avatar clips, or
#    --avatar-src = any folder of talking-head mp4s as placeholders)
node src/render/test/make-test-job.js data/jobs/render-test --sample /path/to/old-job [--avatar-src /path/to/avatar-clips]
#    optional: real word times with free local Whisper (pip install faster-whisper)
python src/render/test/whisper-words.py data/jobs/render-test/voice/voiceover.mp3 data/jobs/render-test/voice/words.json
# 2. previews of every layout and both caption styles (28 s each) + an overview picture
node src/render/test/run-previews.js data/jobs/render-test [data/jobs/render-test-green]
# offline checks (make their own small jobs, ~1 min): the direct path matches the old one frame by frame,
# a preview part works, captions drawn on several cores are byte-identical; borrowed-picture limits
node src/render/test/direct-check.js
node src/render/test/prebuild-check.js
node src/render/test/plan-holes-check.js
```

The second job is optional: the same test job with avatar clips on a green background, to see the
background removal.

Use a sample whose avatar clips were made from its own voice, so lips and voice belong together:
`--sample <faceless-studio job>` without `--avatar-src` takes the sample's own `avatar/avatar_<tag>.mp4` clips
and `voice/words.json` (`--until 40` keeps only the first 40 s). The previews the owner approved on
12 Nov 2026 came from `faceless-studio/work/beavers-desert-river` (each clip's own sound sits at 0 ms from its slot
start in the voiceover, and the render places clip frame 0 on frame `round(start × fps)`).

## Needs from main chat

1. **The owner's request (12 Nov 2026): ask the avatar resolution before the avatar is made**, whichever service
   makes it (HeyGen or another). Save the answer as `input.json.avatar.resolution` (`"1920x1080"`, `"1080x1920"`,
   or a shape like `"9:16"`), make the avatar in that size, and the render checks the clips against it.
   Note: HeyGen Generate gave a 1920x1080 file with a 3:4 portrait avatar between white side bars; the render
   cuts the bars off, but picking the matching video shape in HeyGen gives a sharper, larger picture.
2. `docs/CONTRACT.md` could list the optional fields this part understands: `avatar.resolution`,
   `layout.background`, `layout.size`, `layout.side`, `layout.sideWidth`, `layout.fill`, `layout.border`,
   `layout.fade`, `captions.uppercase`, `captions.outline`, `captions.shadow`, and
   `render.{crf,preset,concurrency,motion,direct}`. All have defaults.
3. HeyGen part: for `corner`, `side` and `circle`, render the avatar on a solid green background
   (`#00FF00`) when HeyGen allows it; the render removes it. For `full` any background is fine.
4. Plan / images parts (optional): for an avatar slot in `corner`, `side` or `circle` layout, an
   `images/img_<i>.png` with that slot's number becomes the picture behind the avatar. Without it the render
   borrows the nearest picture, so the same picture can show twice close together.
5. Screen: the layout and caption settings above; `onProgress` gives a percentage for a progress bar.
6. Captions find Pillow in the tool's `.venv` by themselves; `HG_PYTHON` is only needed for a Python elsewhere.
