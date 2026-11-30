# Avatar Studio: step-by-step guide

Use this guide to record the tutorial. It follows the order a new user goes through: set up once, connect the accounts,
add the keys, then make a video and download it.

Avatar Studio turns a script or a voiceover into a finished video. A HeyGen avatar talks, and AI pictures, stock clips
and captions appear around it. Every user brings **their own** HeyGen account, Gmail accounts and API keys, and pays
their own credits. Nothing is spent until you press **Make video**, and the costs are shown before you press it.

> **Status on 28 Nov 2026:** the HeyGen avatar now works. In the first real test an 8-second Lip sync clip cost
> 1 HeyGen credit, and the finished video showed the talking avatar with pictures and captions.
>
> **New on 29 Nov 2026:** a new avatar can be made from a photo inside the tool (about half a minute, 0 HeyGen credits
> in our test), and every key on the API keys page has a Test button.
>
> **Not connected yet:** the HeyGen voice, and choosing a look other than the avatar's first one. For the voice, choose
> ai33, ElevenLabs or your own recording.
>
> **Tested on 28 Nov 2026:** a whole 20-second video was made through the tool with the avatar. It cost 1 HeyGen
> credit, and the avatar step took about 2 minutes.
>
> **Not tested with real money yet:** a long video with the avatar, and the paid Apify extras. Make your first video
> short.

---

## Part 1: Set up once (first time on a computer)

1. Install **Node.js 22 or newer** from nodejs.org.
2. Install **Google Chrome**.
3. Install **ffmpeg**:
   - Mac: `brew install ffmpeg`
   - Windows: `winget install Gyan.FFmpeg`
4. Install **Python 3**, then open a terminal in the `heygen-tool` folder and run these once. They put the free
   captions (Whisper) and the caption drawing (Pillow) into the tool's own `.venv` folder:
   - Mac: `python3 -m venv .venv`, then `.venv/bin/pip install -r requirements.txt`
   - Windows: `py -3 -m venv .venv`, then `.venv\Scripts\pip install -r requirements.txt`
5. Optional, only for YouTube and Dailymotion clips: install **yt-dlp** (`brew install yt-dlp` or `winget install yt-dlp`).
6. **Start the tool.** In the `heygen-tool` folder, run `node server.js`, then open **http://127.0.0.1:4870** in Chrome.
7. **Check the install.** Open **http://127.0.0.1:4870/api/tools**. Google Chrome, ffmpeg, Whisper and Pillow must show
   `"ok": true`.

The first video downloads the free speech model for the captions once (about 500 MB), so it needs the internet and a
few minutes.

The screen has five pages on the left: **New video**, **Videos**, **Accounts**, **API keys** and **Settings**.

---

## Part 2: Connect your accounts (Accounts page)

![Accounts page](guide/11-accounts.png)

1. **HeyGen.** Press **Log in** next to Account 1.
   - A normal Chrome window opens on HeyGen. Sign in there ("Continue with Google" works).
   - When you are in, the line says **logged in · in use**. You do this only once. If the Chrome window stays open,
     press **Close window**.
   - **Add account** adds one more HeyGen account. With several accounts, press **Use this** on the one whose avatars
     and credits you want to use.
   - **Sign out** takes an account off this computer. An extra account that is not logged in has **Remove**. What an
     account saved on your computer is put aside, not deleted.
2. **Gmail accounts for images.** The images are made free in Gemini with these accounts.
   - Type how many accounts you want to add (1 to 100) and press **Start**.
   - A login window opens for the first account. Sign in, and it closes, then the next one opens, one after another.
   - Use **Skip this one** to jump an account, or **Stop** to end.
3. **The accounts table:**
   - Above the table: how many pictures were made today, and how many more are possible today.
   - **#:** the account's number.
   - **Status:** Ready, Busy (making images right now) or Logged out. A row that is not signed in has its own **Log in**:
     it opens the login window for that same account, so you never have to add a new one.
   - **Daily limit:** 1,000, the tool's own limit. It shows a lower number once Google has stopped that account earlier.
   - **Left:** how many it can still make today.
   - **Remove:** takes that account off the list (the tool asks first). Its saved login is put aside on your computer,
     not deleted, and your Google account itself stays.
4. **Envato Elements for stock data** (optional, only with your own Envato Elements subscription).
   - Press **Add account**, sign in in the window that opens, then press **I'm signed in**.
   - Every signed-in account then downloads at the same time (up to 10), each on its own clip, in the background. An
     account that reaches its daily limit, is signed out or is refused hands over to the next one at once.
   - Clips are the 1080p file (never 4K), at most 20 MB. A human check (captcha) stops Envato for that video.
   - **Pause** rests an account, and **Remove** takes it off the list (its saved login is put aside, not deleted).
   - Envato's terms do not allow automated downloads, so use it at your own risk.
5. **ego lite for stock data searches** (optional). ego lite is a browser that you install and sign in to yourself
   (**Get ego lite** opens its site).
   - The line shows its state: **ready**, **installed**, **not ready** (with what to do) or **not installed**.
   - **Open ego lite** opens the app (on a Mac). **Check** asks it again.
   - When it is installed, the YouTube and Dailymotion searches for stock data are read through it (Step 6).
   - The searches run a few at the same time (3) and go round every ego lite profile in turn, so the work never stays
     on one. Profiles are ego lite's accounts: add, sign in or remove them inside ego lite itself. The line shows how
     many it has.
   - ego lite has no hidden mode. Its work windows are kept minimized, so nothing comes in front, but they show in the
     Dock.
   - Its terms are for personal, non-commercial use and forbid heavy scraping, so each window pauses between its pages
     and stops at 60 pages.

**How the Gmail accounts work together:**
- **All ready accounts** make pictures at the same time, each in its own hidden browser in the background. Ten ready
  accounts means ten at once. Nothing opens on your screen.
- When one account stops (its daily limit, a logout or an error), its remaining pictures go straight to the other
  accounts. Nothing waits for a turn.
- Only a weak or busy computer holds some accounts back (about 0.4 GB of free memory and half a processor core for each
  browser). The log says so, and those accounts take over as soon as one stops.
- **Each account makes at most 1,000 pictures a day**, or fewer if Google stops it earlier. A Gemini Pro account reached
  about 1,100 in our test, so 1,000 keeps a safe margin. The next day it starts again from zero.

---

## Part 3: Add your keys (API keys page)

![API keys page](guide/12-api-keys.png)

Paste a key and press **Save**. A saved key stays in its field as dots, and the text beside it gives its last 4
characters. A row that says **Not set** has an empty field.

- **See it:** press the **eye** at the end of the field, and press it again to hide the key.
- **Change it:** select the key (a double click selects all of it), cut or type over it, and press **Save**.
- **Remove it:** empty the field and press **Save**. The tool asks first.
- **Test it:** press **Test** next to a saved key to check that it still works. The check is free.

Add only what you use:

| Block | Key | Needed? |
|---|---|---|
| Voice | ai33 or ElevenLabs | Only if that is your voice (your own recording needs no key) |
| AI for prompts | **Automatic** (the default), or one of four that you choose yourself, each with a model: Gemini in your own Gmail accounts (free, no key), Google Gemini, OpenLux or OpenRouter | Optional. Automatic uses the free ones first and switches by itself when one stops: your Gmail accounts, then your Gemini key, then OpenRouter (paid). Without any of them, free basic prompts are used. "Get a key" opens the sign-up page. Each of the three keys has its own row, and they are also used to check stock clips and to describe your own clips |
| Stock | Pexels and Pixabay | Yes, for stock clips. Both keys are free |
| Stock | Webshare proxies | Optional, for YouTube and Dailymotion |
| Stock | Apify | Optional, only for the paid Apify source |
| Stock | Serper | Optional, only for "Web search too" (2,500 free searches, then paid) |
| Proxies | one per line: `host:port:user:password` | Optional |

---

## Part 4: Settings (once)

![Settings page](guide/13-settings.png)

- **Video quality:** High, or Standard for smaller files.
- **Hide browser windows while working:** login windows always show.
- **Keep old versions when something is made again:** leave this on.
- **Finished videos:** press **Choose folder** and every new video is also saved in that folder. The Videos list keeps
  it too, and a video that is already in the folder is never written over. If no folder window opens, paste the
  folder's full path in the box that appears. **Videos list only** takes the folder away again.
- **Sound:** a bright chime when a video is ready, a lower one when it fails or waits for your OK (not when you stop
  one yourself). The tool plays it itself on this computer's speakers, so it rings on any screen, with this page
  hidden, and in VidStudio even when another screen is open. **Play the sound** tries it (it works even when the box is
  off). Turn the volume up. It needs `afplay` on a Mac (always there), PowerShell on Windows, or `paplay` on Linux; if
  the computer has none, **Play the sound** says so. Untick the box to switch it off.
- **HeyGen price:** the price of one HeyGen credit in US dollars, so that Insights (Part 8) can show the avatar step in
  dollars. Work it out from your plan: the price per month divided by the credits per month. For example $30 and 200
  credits a month is 0.15. Leave it empty to see credits only. It is kept on this computer.

---

## Part 5: Make a video (New video page)

![New video page](guide/00-new-video.png)

Go through the boxes from top to bottom: the avatar first, then the script or recording and the voice. The preview
and the summary on the right change as you choose.

### Optional: Follow a channel

![Follow a channel](guide/00b-follow-channel.png)

Skip this box if you want to choose everything yourself.

- Paste a YouTube channel link, a playlist link, or 1 to 3 video links (with a comma between them), then press
  **Study channel**. It takes 1 to 6 minutes.
- The video then follows that channel. Its **image pace**, **mix** and **layout** are measured free on your computer.
  The pace is the channel's own number: a channel that cuts every 3.9 seconds gives "3.9" in **Seconds per image**,
  and the avatar parts and stock clips get about that length too, even when that is shorter than the tool's usual
  4 seconds (never under 2 seconds).
- Its **image style** and **captions** are described by Gemini when it can (free). If Gemini cannot, the tool asks you:
  **Use what was measured (free)**, or **Describe the look too** with one paid call under 1 cent on your own key.
  Nothing is spent until you choose.
- The line under the box says what is being followed. Anything that could not be read stays as you set it.
- To stop following, choose the first line of the list. You can still change every box yourself.
- **Watch the whole videos:** slower, but more exact.
- **Or pick a channel you studied before:** a channel is studied only once.

### Step 1: Avatar

![Avatar](guide/03-avatar.png)

- **Avatar:** the avatars in your own HeyGen account, with the number of looks each one has. **Refresh** reloads the
  list. The tool uses the avatar's **first look** for now. A look that HeyGen rejected cannot be chosen.
- If the list says **No avatar yet**, log in to HeyGen on the Accounts page and press **Refresh**. Make video does not
  start a video with avatar parts until an avatar is loaded, so nothing is paid for a video that cannot be finished.
- **Video shape** (choose this first): Wide 16:9, Tall 9:16 or Square 1:1.
- **Engine:** HeyGen in your browser. API engines come later.
- **HeyGen mode:** **Lip sync** moves only the lips to your voice (start with this one), **Turbo** is the fastest, and
  **Pro** is the best quality.
- **Cost:** about 1 HeyGen credit per 10 seconds of avatar.
- **New avatar from a photo:** choose a photo, type a name and press **Create avatar**. The tool makes the avatar in
  your own HeyGen account in the background (about half a minute, 0 credits in our test), then shows it in the list and
  chooses it. A name that already exists is refused. If HeyGen ever shows a price, the tool shows it first and waits
  for **Go ahead**. The avatar is made without a HeyGen voice, because the video uses your own voiceover.

**Tip:** match the look to the video shape. A tall look in a wide video with the **Full** layout fills only the middle,
with blurred sides. For a wide video, choose the **Side**, **Corner** or **Circle** layout (a tall look fits those
well), or put a wide look first in HeyGen.

### Step 2: Script or recording

![Script](guide/01-script.png)

- **Write a script:** paste or type it. Under the box it shows the words and about how long it will be when spoken.
- **Upload a voiceover:** drop an MP3, WAV or M4A (your own voice, or one made anywhere). The captions file is made free.
  If you paste the script too, the captions use its exact words.

![Recording](guide/01b-recording.png)

### Step 3: Voice (only for a script)

![Voice](guide/02-voice.png)

- **ai33** or **ElevenLabs:** paste the voice ID from your account, or leave it empty to use the default voice "Sarah"
  (a female voice). The voice is not matched to the avatar, so for a male avatar paste a male voice's ID. The cost for
  this script is shown under the boxes.
- **HeyGen voice:** not connected yet. Choose ai33 or ElevenLabs, or upload your own recording in Step 2.
- **Speed:** Normal, Slightly faster or Slower.

### Step 4: Mix

![Mix](guide/04-mix.png)

- How much of the video is avatar, images and stock data (stock clips). The three always add up to 100.
- Quick mixes: **Mostly avatar**, **Balanced** and **No avatar**. The video always opens on the avatar.
- **The mix is kept.** The finished video has the shares you set. In our tests on videos of 6 and 14 minutes, a mix of
  26 / 51 / 23 came out as 26.0 / 51.0 / 23.0. A very short video (under a minute) can be a few points off, because
  parts are cut at the ends of sentences.

### Step 5: Images

![Images](guide/05-pictures.png)

- **A new image every:** one per scene, about 4 seconds, about 5 seconds, about 3 seconds (faster), or your own
  number of seconds.
- **Image style:** for example "cinematic photo, warm light".
- **Character photo** (optional): choose one photo (JPG, PNG or WebP), and every image shows that same person.
  Gemini's own image tool does this, in the background and free. **Remove** takes the photo off again. The photo is
  kept for this visit only: choose it again for a later video.
- **Prompts written by:** **Automatic** (free first), or the AI you chose on the API keys page (**Change** goes there).
- The last line shows how many Gmail accounts are ready and how many images are left today.

### Step 6: Stock data

![Stock data](guide/06-stock.png)

- **Sources:** tick the ones you want. They are searched in this order for every stock part: your own clips, then
  **Envato**, then **YouTube** and **Dailymotion**, then (paid, only when you tick them) **Web search** and **Apify**,
  and last, only for a part that is still without a clip, **Pexels** and **Pixabay** (their footage is the thinnest).
  A later group is used only when the earlier ones found nothing.
  - **Envato:** clips from your own Envato account (Accounts page), fetched in the background. It starts ticked when
    you are signed in. Each account stops at 500 downloads a day (it was 25 until 29 Nov), with about 15 s between two of its downloads.
  - **YouTube** and **Dailymotion:** can bring copyright claims.
  - **Apify:** paid, it helps with YouTube and is used only when you tick it. When it is ticked, a **Budget per
    video** (default $0.50) appears. It uses your own Apify key and stops at that budget.
  - **Pexels** and **Pixabay:** free to use. Pexels needs your own key (a real key is 56 characters long).
- **A part that still has no matching clip** is never filled with one long picture. The tool makes NEW pictures for
  it, one about every 3.6 seconds (the pace of your images), in the same style and with the same character photo.
  The video says so: "3 stock parts had no matching clip: 5 new pictures, about 3.2 s each. The mix came out as …
  (asked …)". So the video then has more pictures and less stock than you asked. More stock needs more sources:
  sign in to Envato and add a working Pexels key.
- **Use my proxies:** switches proxy when a source limits you.
- **YouTube and Dailymotion clips are always checked for free**, whether the switch below is on or off: the AI drops
  any clip with a watermark, a logo or channel bug, a news banner or ticker, a burned-in caption, or that is off-topic,
  and uses a clean picture instead. (The same goes for web-search and Apify clips.) This protects you from copyright
  claims, and the video adds its own captions anyway. A clip that cannot be checked is not used.
- **Also check my Envato, Pexels and Pixabay clips with AI:** turn this on to run the same check on those sources too,
  and replace a clip that does not fit (up to 3 tries; after that the part shows a picture). The check is free: it uses
  your Gemini key's free tier, then your Gmail accounts.
  - **When the free checks run out, use my OpenLux or OpenRouter key:** a second switch, off at the start. It costs
    about 0.05 US cent a clip, and only for the clips the free checks could not do.
- **Web search too:** a Google video search after the free searches, with your own Serper key (paid after the free
  searches).
- **Search YouTube and Dailymotion through ego lite:** on from the start when ego lite is installed (Accounts page).
  The search pages are then read in your own ego lite browser. The clips are still downloaded the usual way. If ego
  lite is not ready, the tool says so and uses the usual search.
- **My clips:** your own clips are used first.
  - **Choose folder** picks any folder on your computer. If no folder window opens, paste the folder's full path in
    the box that appears. **Open folder** opens it.
  - **Index now:** an AI looks at each clip once and writes down what it shows, so a clip named `IMG_4821.mp4` is
    found too. It is free (your Gemini key's free tier, then your Gmail accounts). Only with the paid switch above on
    does it go on with your OpenLux or OpenRouter key (about 0.05 US cent a clip, once). Press **Stop** whenever you
    like and go on later: nothing is lost. Each video also describes up to 120 new clips by itself.
  - A file name that says what the clip shows, for example `lighthouse at night.mp4`, works without the AI.

### Step 7: Layout

![Layout](guide/07-layout.png)

- Where the avatar sits: **Full**, **Corner**, **Side**, **Circle**, **Full + side** (full screen and side by turns),
  or **Mix**.
- **Mix** is a fixed playlist of nine looks, one for each avatar part in turn, and then again from the first:
  1 full, 2 circle (bottom right), 3 side with the avatar on the right, 4 square box (bottom left), 5 full + side with
  the avatar on the left, 6 wide box 16:9 (top right), 7 side with the avatar on the left, 8 circle (top left), 9 corner
  box 4:5 (bottom right). The avatar changes place and shape from part to part. The picture on the **Mix** button shows
  all nine. The big preview on the right walks through them about every 1.5 seconds while Mix is chosen (if your computer
  is set to reduce motion, it shows the sheet of all nine and nothing moves). A short line under the layout buttons
  lists the order. On a full look the avatar fills the whole screen, so a tall look is shown close up.
- **More layout settings:** corner, avatar size, side, image motion, removing the plain background, and a white frame.
  The **Corner** and **Side** pickers do not change Mix: with Mix chosen they are switched off and say "Not used in
  Mix".

### Step 8: Captions

![Captions](guide/08-captions.png)

- **Font**, **Position** (bottom, middle, top), **Style** (word by word or full line) and **Size**.
- **Text** and **Highlight** colours, and **Captions on**.
- **More caption settings:** all capitals, thin outline, soft shadow.

### Step 9: Check the summary and press Make video

![Summary](guide/09-summary.png)

1. Read the summary: length, avatar seconds, images, stock data, HeyGen credits, voice cost, prompts cost, and where
   the video is saved.
2. Press **Make video**.
3. Pressing **Make video** is your yes: the whole video is made in one go, paid steps included, with no more questions.
   Check the costs in the summary before you press it.

**Tip:** make your first video short, about 30 seconds. You see the result and the real HeyGen credits before you make
a long one.

---

## Part 6: What the tool does after "Make video"

The steps do not wait for each other any more. The voice and the plan's timeline come first. Then the **avatar starts
at once** (it is the slowest step, because HeyGen makes the video) and works next to the plan's AI prompts, the images
and the stock clips. The final video waits until everything is ready. The Videos page shows every step that is running,
each with its own note. The numbers below are the steps; they are not a queue.

1. **Voice and timing.** It makes the voiceover (or uses your recording), the captions file (SRT) and the time of every
   word (Whisper, free).
2. **Plan.** It splits the video into avatar, picture and stock parts by your mix. It writes one picture prompt per
   picture and search words for every stock part.
3. **Images.** Gemini makes the images with your Gmail accounts: all ready accounts at once, in the background.
4. **Stock data.** It searches the sources you chose in the order of Step 6, then downloads and trims a clip for every
   stock part. Among clips that match equally well, it takes the one whose length is closest to what the sentence
   needs. A part without a matching clip gets new short pictures instead (Step 6).
5. **Avatar.** The tool opens HeyGen in a hidden browser with your own login.
   - It joins the avatar parts of the voiceover into one audio and uploads it.
   - It chooses your avatar and mode, and presses Generate once. HeyGen makes one video. The time is HeyGen's own: an
     8-second clip took about 80 seconds on one day, and a 13-second clip about 6.5 minutes on another.
   - It downloads that video and cuts it into the avatar parts.
   - The credits come from your HeyGen plan. The real number is read from your HeyGen balance and shown on this step.
   - If you stop and continue, it does not pay twice for the same audio: it waits for the video already sent.
6. **Final video.** It puts everything together with your layout and captions.

The steps run one after another on their own. You can stop at any time and continue later; finished steps are kept.

---

## Part 7: Watch and download (Videos page)

![Videos page](guide/10-videos.png)

- **Live, on every page:** the side menu shows a line while a video is being made ("Making: <name> · Images, Avatar
  (HeyGen)"), and "Waiting for your OK" when a yes is needed. When a video finishes, stops or fails, a notice pops up
  on whatever page you are on: it says which video, and a finished one has **Play** and **Show in folder**. A problem
  stays on the screen until you close it. If the tool itself stops answering, the side menu says "The tool is not
  running". The Videos page lists every finished video with the time it was made; a video made again shows the new
  time.
- **Sound:** you do not have to watch the screen. When a video is ready the tool plays a bright chime; when one fails
  or waits for your OK it plays a lower one (Part 4, Sound).
- **Progress bar:** a video that is being made has a bar with its percent beside it, under the list of steps, and the side
  menu shows the same progress as a thin line under its text. The percent is an estimate: every step counts the same,
  a step that is not in your mix (no avatar) is left out, and it never says 100% until the video is really finished. The
  bar shines while the tool is working, so a long wait (for example HeyGen) does not look stuck.
- **If the tool is closed while a video is being made** (or it is killed), the video goes on by itself when the tool is
  opened again, within 24 hours. You do not press Continue for that. A video that you stopped yourself stays stopped.
  A video is never made by two runners at once: the card says **Working** only while it is really working.
- A video that is being made shows its six steps live, with **Stop** and **Continue**. If a step ends with a note (for
  example some images could not be made), the note is written on the card in amber.
- **Where your videos are:** every video is a file on your own computer. The line above the list gives the folder, and
  **Show folder** opens it. Nothing is kept anywhere else.
- **Finished videos** have **Play** and **Download**. In the player you can jump forward and back. **Download** makes
  one more copy of the file, so the first one stays where it is.
- **Show in folder** shows that one video file in its folder.
- **Move to folder** takes a video out of the tool: the file goes to your own folder (the one you chose in Settings,
  else a folder you pick), it leaves this list, and its working files (images, clips, voice) are deleted to free space.
  The tool asks first. Use it when a video is done and you do not need to make it again.
- A video that finished with notes says **Ready, with notes** and shows them under it. Read them before you publish:
  they tell you, for example, that some avatar parts show a picture instead of the avatar.
- Each finished video's folder has a credits file for the stock clips.
- The totals of everything you made, and what it cost, are on the **Insights** page (Part 8).

---

## Part 8: Track your work and cost (Insights page)

![Insights page](guide/14-insights.png)

Open **Insights** in the side menu (right after Videos). It adds up your own videos, so you can see what you made, how
long it took and what it cost. Opening it costs nothing: it only reads what each video wrote in its log.

- **Period:** Today, 7 days, 30 days (shown first) or All time. The page refreshes by itself every 5 seconds.
- **Today's limits** (under the period buttons): for every Gmail account, how many pictures it used today of its 1,000
  and how many are left; for every Envato account, how many downloads it used today of its 500. An account that is not
  signed in says so. If the tool cannot read an account list, that line is simply left out.
- **Nine cards:** Videos made, Minutes of video, Average time to make one (minutes:seconds, from the start to the ready
  video, for all your videos together, long ones included), Work per video minute (for example 2.1 min of work for each minute of video), HeyGen credits, Voice credits,
  Prompt AI cost, Paid stock cost, and Problems / stopped.
- **HeyGen in dollars:** when you have set the price of a HeyGen credit in Settings (Part 4), the HeyGen card says, for
  example, "about $1.05 at $0.15 a credit", each video card shows "(about $0.30)" next to its HeyGen credits, and a strip
  under the cards says "Money in dollars: about $1.09". That sum is HeyGen at your price, the prompt AI and the AI check
  of stock clips. Voice credits are not included (their price is not known). When the HeyGen credits are not known, the
  strip says so instead of counting them as 0. The price you set now is used for every video, not the price at the
  time. With no price set, one quiet line asks for it and links to Settings. A price typed in Settings changes the page
  at once.
- **Time by video length:** the "Average time to make one" card is the average of ALL your videos together, so one long
  video makes it look big. This table shows the time for short (under 3 minutes), medium (3 to 20 minutes) and long
  (over 20 minutes) videos: how many videos, their average length, the average time to make one, and the fastest and
  slowest. A short video has waits that do not get shorter with it (the avatar on HeyGen, the AI answer for the
  prompts, stock searches), so the time is not the length times something. A 10-minute video does not take ten times as
  long as a 1-minute video. A length with no video is left out, and with none at all the section is not shown.
- **Production by day:** one bar for each day. Hold the mouse on a bar to see that day's videos and minutes.
- **Where the time goes:** the average time from the start of a video until each part was ready. The parts run side by
  side, so the bars are not added up.
- **Pictures and clips:** pictures made (also for each Gmail account), how many of the asked stock clips were found,
  Envato downloads, avatar clips and AI calls for the prompts.
- **Stock clips by source:** where your clips came from in this period — Envato, YouTube, Dailymotion, Web search,
  Apify, Pexels, Pixabay and your own clips — and how many slots showed a picture instead of a clip. Each video card
  also has a short "Clips: Envato N · YouTube N · … · N pictures" line. Both are left out when nothing was recorded.
- **Every video:** one card for each video with its time, length, credits and dollars, the mix you asked for and, when
  the video wrote a note about it, the mix that came out. "Made again" marks a video that was made again. "Files
  moved: record kept" marks a video you moved to your own folder: its working files are gone, but its numbers stay
  here. The first 15 are shown; **Show all** opens the rest.
- **Slowest part:** under the time line of each video card, for example "Slowest part: Stock data, ready after 4:38 of
  5:01". It names the part that was ready last before the final video was made, and when that was, counted from the
  start of the video, out of the whole time. It is not shown when the video did not finish or wrote no timing.
- **How to read the money** (the same notes are at the bottom of the page):
  - Credits (HeyGen, voice) and dollars (prompt AI, paid stock) are never added together.
  - HeyGen credits are what the avatar step used. A dash means the avatar step stopped halfway, so credits may have
    been used but are not known.
  - Voice credits are the price shown before the video started (the voice part writes no exact number). 0 means a free
    voice, such as your own recording; a dash means it was not known.
  - Prompt AI cost is the AI that writes the prompts. Paid stock cost is only the AI that checks the stock clips; paid
    web search is not counted yet.
  - Money numbers count videos of any state, because a video that failed can still have cost something. Videos made,
    Minutes of video, Average time and Work per video minute count finished videos only.
  - A dash is not a zero: 0 means "measured, and free", a dash means the video did not write that number.
- **Empty or offline:** with no video in the period the page says "No videos in this period yet."; if the tool is not
  running it says so and offers **Try again**.

---

## Who pays for what (each user pays their own)

| What | Cost |
|---|---|
| HeyGen avatar | Your HeyGen credits, about 1 credit per 10 seconds of avatar. In our test an 8-second Lip sync clip cost 1 credit |
| New avatar from a photo | 0 HeyGen credits in our test (photo avatars were part of the plan). If HeyGen shows a price, the tool asks first |
| HeyGen voice | Not connected yet |
| ai33 or ElevenLabs voice | Your credits there; the screen shows the amount for the script |
| AI for prompts | Free on Automatic while your Gmail accounts or your Gemini key work. Only when both stop does it use OpenRouter (DeepSeek V4 Pro, a few cents at most; the Summary shows the amount). An AI that you choose yourself costs what its line says (DeepSeek V4.1 Flash is about $0.005 per 10-minute video) |
| Gemini pictures | Free. Each account makes at most 1,000 a day (the tool's limit; a Gemini Pro account reached about 1,100 before Google stopped it). Free Gmail accounts are not tested yet and may get fewer |
| Following a channel | Free. One optional paid call under 1 cent, which asks first |
| Pexels and Pixabay clips | Free |
| Envato clips | Your own Envato Elements subscription. Each account stops at 500 downloads a day, at your own risk |
| Gemini clip check | Under 0.1 US cent per clip |
| Web search (Serper) | 2,500 free searches, then about $0.001 per search. At most 20 searches per video |
| Apify clips | Paid, never more than your budget per video (default $0.50) |
