#!/usr/bin/env node
'use strict';
// Command line for the stock part:  node src/stock/cli.js <jobDir> [options]
const path = require('path');
const { fillStock } = require('./index.js');
const { loadDotEnv } = require('./job.js');

const HELP = `Fill every stock slot of a job with a matching clip.

Usage:
  node src/stock/cli.js <jobDir> [options]

Options:
  --sources pexels,pixabay   sources to use, in order (default: pexels,pixabay)
  --youtube                  also allow YouTube (off by default: copyright risk)
  --no-youtube               never use YouTube, even if input.json or STOCK_YOUTUBE turns it on
  --dailymotion              also allow Dailymotion (off by default: copyright risk)
  --no-dailymotion           never use Dailymotion
  --serper                   Serper (Google video search) after the free sources (SERPER_API_KEY; paid after 2,500 free)
  --serper-max 20            the most Serper searches in this job (default 20)
  --library DIR              a folder of your own licensed clips (e.g. Envato downloads), searched first
  --envato                   Envato Elements in the background (own accounts; RISK, see README)
  --envato-max-mb 800        skip Envato files above this size (use ~15 for small test downloads)
  --apify                    PAID: Apify YouTube search as the last resort (needs APIFY_API_TOKEN)
  --apify-download           PAID: Apify downloads a YouTube video when YouTube refuses every route
  --apify-budget 0.5         the most Apify may cost in this job, in US dollars (default 0.5)
  --apify-any-license        Apify search: not only Creative Commons videos
  --verify                   check every clip with Gemini (needs GEMINI_API_KEY, tiny cost)
  --require-verify           like --verify, and drop clips when the check cannot run
  --gemini-model NAME        Gemini model(s) for the check, comma separated (default: gemini-3.5-flash-lite, then 3.8-flash, then 2.5-flash)
  --only 2,4,6               only these slot numbers
  --limit 3                  make at most 3 clips in this run
  --force                    make finished slots again (old files are kept in stock/_old)
  --concurrency 2            slots worked on at the same time (1-6)
  --keep-downloads           keep the original downloads in stock/_tmp
  --verify-paid              after the free checkers: OpenLux, then OpenRouter (your own keys; costs a little)
  --index-folder DIR         only build the one-time AI index of a "My clips" folder (free first), then stop
  --json                     print one JSON line with the result at the end
  --help                     this text

Keys come from the environment (PEXELS_API_KEY, PIXABAY_API_KEY, GEMINI_API_KEY) or from heygen-tool/.env.
Proxies for YouTube/Dailymotion: YTDLP_PROXY, YTDLP_PROXY_FALLBACK, YTDLP_PROXY_FILE, WEBSHARE_API_KEY (see README).
Exit code: 0 all slots done, 2 some slots failed, 1 error.`;

const FLAGS = new Set(['envato', 'youtube', 'no-youtube', 'dailymotion', 'no-dailymotion', 'serper', 'apify', 'apify-download',
  'apify-any-license', 'verify', 'verify-paid', 'require-verify', 'force', 'keep-downloads', 'json', 'help']);

function parse(argv) {
  const o = { _: [] };
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (a === '-h') { o.help = true; continue; }
    if (!a.startsWith('--')) { o._.push(a); continue; }
    const eq = a.indexOf('=');
    const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
    if (FLAGS.has(name)) { o[name] = true; continue; }
    o[name] = eq > 0 ? a.slice(eq + 1) : argv[++k];
  }
  return o;
}

async function main() {
  const a = parse(process.argv.slice(2));
  if (a['index-folder']) {
    loadDotEnv(path.resolve(__dirname, '..', '..', '.env'));
    const { indexFolder } = require('./library-index.js');
    const r = await indexFolder(path.resolve(a['index-folder']), { log: l => console.log(l), verifyPaid: !!a['verify-paid'] });
    console.log(`\nIndex: ${r.indexed} of ${r.total} clip(s) indexed${r.left ? `, ${r.left} left` : ''}${r.file ? ` (${r.file})` : ''}` +
      `${r.unavailable ? `\nstopped: ${r.unavailable}` : ''}`);
    process.exit(r.unavailable ? 2 : 0);
  }
  if (a.help || !a._[0]) {
    console.log(HELP);
    process.exit(a.help ? 0 : 1);
  }
  const loaded = loadDotEnv(path.resolve(__dirname, '..', '..', '.env'));
  const keyNames = loaded.filter(n => /KEY|TOKEN/i.test(n));
  if (keyNames.length) console.log(`keys loaded from heygen-tool/.env: ${keyNames.join(', ')}`);

  const opts = {};
  if (a.sources) opts.sources = a.sources;
  if (a.youtube) opts.youtube = true;
  if (a['no-youtube']) opts.youtube = false;
  if (a.dailymotion) opts.dailymotion = true;
  if (a['no-dailymotion']) opts.dailymotion = false;
  if (a.serper) opts.serper = true;
  if (a.envato) opts.envato = true;
  if (a['envato-max-mb']) opts.envatoMaxMB = Number(a['envato-max-mb']);
  if (a['serper-max']) opts.serperMaxQueries = Number(a['serper-max']);
  if (a.library) opts.libraryDir = path.resolve(a.library);
  if (a.apify) opts.apify = true;
  if (a['apify-download']) opts.apifyDownload = true;
  if (a['apify-budget']) opts.apifyBudgetUsd = Number(a['apify-budget']);
  if (a['apify-any-license']) opts.apifyCreativeCommons = false;
  if (a.verify) opts.verify = true;
  if (a['require-verify']) { opts.verify = true; opts.requireVerify = true; }
  if (a['gemini-model']) opts.geminiModels = a['gemini-model'];
  if (a.only) opts.only = a.only;
  if (a.limit) opts.limit = Number(a.limit);
  if (a.force) opts.force = true;
  if (a.concurrency) opts.concurrency = Number(a.concurrency);
  if (a['keep-downloads']) opts.keepDownloads = true;
  if (a['verify-paid']) opts.verifyPaid = true;

  const r = await fillStock(path.resolve(a._[0]), opts);
  if (a.json) {
    console.log(JSON.stringify(r));
  } else {
    console.log(`\nStock: ${r.made} made, ${r.skipped} already done, ${r.failed.length} failed (of ${r.total} slots).`);
    for (const f of r.failed) console.log(`  slot ${f.i} ("${f.query}"): ${f.reason}`);
  }
  process.exit(r.failed.length ? 2 : 0);
}

main().catch(e => {
  console.error(`stock: ${e.message}`);
  process.exit(1);
});
