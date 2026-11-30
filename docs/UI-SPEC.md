# heygen-tool screen: everything it must hold

One screen for the avatar part, gathered from the owner's requests in every chat (12 Nov 2026). Labels in plain English.
The screen fills `input.json` (see CONTRACT.md); a long form stays calm through sections, sensible defaults and "More" toggles.

## Pages

1. **New video**: the form below plus a summary with a live preview and one **Make video** button.
2. **Videos**: every job with its stage progress (Voice, Plan, Avatar, Pictures, Stock, Render); finished videos play, download, open folder.
3. **Accounts**: HeyGen login, and Google (Gemini) accounts for pictures.
4. **API keys**: every key in one place, each with a Test button.
5. **Settings**: data folder, browser windows hidden or shown, old versions kept.

## New video, section by section

| Section | Controls | Goes to |
|---|---|---|
| Script or recording | Write a script / Upload a recording (any voiceover file, from anywhere); words and length shown | `mode`, `script`, `recording` |
| Voice (script only) | HeyGen voice (the avatar's own) / ai33 / ElevenLabs; voice name or id; speed; cost estimate; a note that the voice should match the avatar (male avatar, male voice) | `voice.*` |
| Avatar | Engine: HeyGen (browser) now, API engines (Synthesia, DreamFace, HeyGen API) later; avatar list with Refresh; New avatar from a photo; video shape asked before the avatar is made (16:9, 9:16, 1:1); HeyGen mode (Lip sync, Turbo, Pro) | `avatar.name`, `avatar.resolution` |
| Mix | Avatar %, Pictures %, Stock % (always add up to 100), shown as one bar | `ratio` |
| Pictures | One or several pictures per scene; picture style; prompt writer (DeepSeek via OpenRouter, Gemini, OpenAI, OpenLux); Gemini accounts and pictures left today | `images.*`, `plan.provider` |
| Stock clips | Sources: Pexels, Pixabay, YouTube, Dailymotion (YouTube and Dailymotion carry a copyright warning); use proxies; check clips with Gemini | `stock.*` |
| Layout | Avatar position: full, corner (which corner), side, circle; shown as small pictures | `layout.*` |
| Captions | On or off; font; size; colour and highlight; position (top, middle, bottom); word by word or full line; live sample | `captions.*` |
| Summary | Length, avatar seconds, number of pictures and clips, estimated cost (voice credits, HeyGen credits), Make video | `POST /api/make` |

## Accounts page

- HeyGen: status (logged in or not), Log in (opens a normal Chrome window), Close window.
- Google accounts for pictures: "How many accounts to log in?" (1 to 100) and Start; the login windows open one after
  another; a live list shows each window as waiting, logged in, skipped or not logged in, with Skip and Stop.
- Picture accounts table: name, status, pictures today, learned daily limit, left today; total left today.

## API keys page

ai33, ElevenLabs (voice), OpenRouter, Gemini, OpenAI, OpenLux (prompts), Pexels, Pixabay (stock): masked field, Test,
result. Proxy list for stock downloads (switches proxy when a source limits). Default prompt writer.

## States every data area needs

Loading, empty (what is missing and the one action that fills it), error (what broke, what to do), full.
