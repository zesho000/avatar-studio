#!/usr/bin/env node
'use strict';
// node src/reference/cli.js study <channel | playlist url> [--newest] [--count N] [--full] [--yes] [--free] [--force] [--json]
// node src/reference/cli.js study --videos "url1,url2" [--full] ...
// node src/reference/cli.js list [--json]
// node src/reference/cli.js show <ref-id>
const { study, list, load } = require('./index.js');

const HELP = `Reference channel: study a YouTube channel (or chosen videos) once and save its style.

  node src/reference/cli.js study <channel-url>          its 3 most viewed long videos; the look comes from your own
                                                         logged-in Gemini web (free); asks before any paid step
  node src/reference/cli.js study <channel-url> --newest its newest long videos instead of the most viewed
  node src/reference/cli.js study --videos "url1,url2"   exactly these 1-3 videos
  node src/reference/cli.js study <playlist-url>         the playlist's first 3 videos
  node src/reference/cli.js study <link> --full          measure the cuts over each whole video (360p) instead of 75 s
  node src/reference/cli.js study <link> --yes           if Gemini web fails: the paid look step (under 1 cent, your own key)
  node src/reference/cli.js study <link> --free          never the paid step (Gemini web, else defaults)
  node src/reference/cli.js list                         studied channels
  node src/reference/cli.js show <ref-id>                print one profile.json

Options: --count N (channel videos, 1-4), --account accN (Gemini account), --no-gemini (skip Gemini web),
         --force (study again from the start), --json (machine output), --model <id>, --frames N
Gemini web: one of your ready Gemini accounts (data/profiles/gemini-<name>, set up on the images screen), headless.
Keys for the paid fallback only (your own, environment or heygen-tool/.env): OPENROUTER_API_KEY, else GEMINI_API_KEY.
Saved in data/references/<ref-id>/: profile.json, free.json, frames/*.jpg`;

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--yes' || a === '-y') out.yes = true;
    else if (a === '--json') out.json = true;
    else if (a === '--free') out.free = true;
    else if (a === '--force') out.force = true;
    else if (a === '--full') out.full = true;
    else if (a === '--newest') out.newest = true;
    else if (a === '--no-gemini') out.noGemini = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (['--model', '--samples', '--frames', '--count', '--account', '--videos'].includes(a)) out[a.slice(2)] = argv[++i];
    else out._.push(a);
  }
  return out;
}

async function main() {
  const a = args(process.argv.slice(2));
  const cmd = a._[0];
  const target = a.videos || a._[1];
  if (a.help || !cmd) { console.log(HELP); return 0; }

  if (cmd === 'list') {
    const rows = list();
    if (a.json) { console.log(JSON.stringify(rows, null, 2)); return 0; }
    if (!rows.length) { console.log('No reference channels studied yet.'); return 0; }
    for (const r of rows) {
      console.log(`${r.id.padEnd(24)} ${r.done ? 'done   ' : 'pending'} ${String(r.shotSeconds).padStart(5)} s/shot  ${r.shape}  ` +
        `${r.layout || '-'}  ${r.lookFrom}  ${r.title || r.channel}`);
    }
    return 0;
  }

  if (cmd === 'show') {
    const p = load(target);
    if (!p) { console.error(`no profile for "${target}"`); return 1; }
    console.log(JSON.stringify(p, null, 2));
    return 0;
  }

  if (cmd !== 'study' || !target) { console.error(HELP); return 1; }
  const ctl = new AbortController();
  process.on('SIGINT', () => ctl.abort());
  const t0 = Date.now();
  const r = await study(target, {
    allowPaid: !!a.yes, freeOnly: !!a.free, force: !!a.force, signal: ctl.signal,
    model: a.model, samples: a.samples, frames: a.frames, count: a.count, fullVideo: !!a.full,
    pick: a.newest ? 'newest' : 'top', geminiAccount: a.account, geminiWeb: a.noGemini ? false : undefined,
    log: a.json ? () => {} : line => console.log(`[reference] ${line}`),
  });
  const secs = Math.round((Date.now() - t0) / 100) / 10;
  if (a.json) { console.log(JSON.stringify({ ...r, seconds: secs }, null, 2)); return r.ok || r.reason === 'needs_ok' ? 0 : 1; }
  if (r.ok) {
    const p = r.profile;
    console.log(`\nDone in ${secs} s${r.cached ? ' (already studied; --force to study again)' : ''}: ${r.dir}`);
    console.log(`  ${p.title}: ${p.videos.length} videos, ${p.shotSeconds} s per shot, ${p.shape}, layout ${p.layout}`);
    console.log(`  look (${p.lookFrom}${p.account ? `, account ${p.account}` : ''}): ${p.look}`);
    if (p.shotSecondsGemini) console.log(`  Gemini's own pace guess: ${p.shotSecondsGemini} s per shot`);
    console.log(`  mix: avatar ${p.mix.avatar} / images ${p.mix.images} / stock ${p.mix.stock}`);
    if (p.note) console.log(`  note: ${p.note}`);
    return 0;
  }
  if (r.reason === 'needs_ok') {
    console.log(`\nFree steps done in ${secs} s: ${r.free.videos} videos, ${r.free.shotSeconds} s per shot, ${r.free.shape}, ${r.free.frames} frames.`);
    if (r.geminiWebError) console.log(`Gemini web (free) failed: ${r.geminiWebError.error}`);
    console.log(`The paid look step costs ${r.estimate.note}.`);
    console.log(`Run again with --yes to pay for it, or --free to finish without it.`);
    return 0;
  }
  console.error(`\nFailed (${r.reason}): ${r.error}`);
  return 1;
}

main().then(code => { process.exitCode = code; }, e => { console.error(e.message); process.exitCode = 1; });
