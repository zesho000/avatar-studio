# Avatar Studio — test it on Windows (5 minutes)

This is the standalone Avatar Studio: a script or a voiceover becomes a finished video —
your own HeyGen avatar talks, with AI pictures, stock clips and captions around it.
Everything runs on **your own computer** with **your own accounts and keys**. Nothing is
paid without your yes.

## 1. Get the files

- Download: open **https://github.com/zesho000/avatar-studio** → green **Code** button → **Download ZIP**.
- Unzip it somewhere easy, e.g. `C:\avatar-studio`.

## 2. Install the four free tools (once)

Open **PowerShell** and paste this one line (it uses Windows' own installer):

```
winget install OpenJS.NodeJS Gyan.FFmpeg Python.Python.3.12 yt-dlp.yt-dlp Google.Chrome
```

(If Chrome is already installed, that part is simply skipped.) Close PowerShell when it finishes.

## 3. Run it

- In the unzipped folder, **double-click `start-windows.cmd`**.
- A black window opens (keep it open) and a browser tab opens at **http://127.0.0.1:4870**.
- The first run sets up the caption tool and the first video downloads a voice model once (~500 MB).

## 4. Check it works

- All pages should open: **New video, Videos, Insights, Accounts, API keys, Settings**.
- On **Accounts**, log in with **your own** HeyGen account (and, for AI pictures, your own Google account).
- Add your own keys on **API keys** if you have them (Pexels/Pixabay for free stock, etc.).
- Make a short video from a recording or a script and watch it on the **Videos** page.

## Good to know

- **Your logins and keys stay on your computer** (in the `data` folder and `.env`), never in the download.
- Captions need Python (step 2). Rendering needs ffmpeg (step 2). YouTube/Dailymotion clips need yt-dlp (step 2).
- To stop it, close the black window.
- Not tested on Windows yet — if a page or a video fails, take a screenshot of the black window and the page and send it back.

Full guide: `docs/GUIDE.md`. Plugging it into another app: `docs/INTEGRATE.md`.
