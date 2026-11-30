#!/usr/bin/env node
'use strict';
// node src/plan/cli.js <jobDir> [options]      (run with --help for the list)
const { plan, estimate, providers, testKey, listModels } = require('./index.js');
const L = require('./llm.js');

const HELP = `Plan a video: timeline (avatar / images / stock), stock keywords and image prompts.

  node src/plan/cli.js <jobDir> [options]

  --only STEP          timeline, keywords or prompts (comma list ok); default: all three
  --provider NAME      auto (default: the first key found of openrouter, openlux, gemini, openai),
                       openrouter, openlux, gemini, openai, or none (free basic keywords and prompts)
  --no-ai              same as --provider none
  --model ID           AI model id (see --providers; "id1,id2" = try in this order)
  --ratio A/I/S        avatar/images/stock percent for this run, e.g. 30/40/30 (input.json is not changed)
  --images MODE        single or multiple, for this run
  --style TEXT         image style for this run, e.g. "cinematic photo"
  --force              rebuild the timeline even if pictures or clips were already made from it
  --estimate           only show how many AI calls it needs and what each model would cost; calls nothing
  --json               print the result as one JSON line at the end

  No job folder needed:
  --providers          the providers with their recommended / cheapest / most accurate models and prices
  --test-key           check a key with one tiny call (far below $0.001): --provider NAME [--model ID]
  --models             every text model of a provider, cheapest first: --provider NAME

Keys (each user's own, from the environment or heygen-tool/.env):
  OPENROUTER_API_KEY, OPENLUX_API_KEY, GEMINI_API_KEY, OPENAI_API_KEY`;

function parseArgs(argv) {
  const out = { _: [] };
  const flags = new Set(['force', 'json', 'estimate', 'help', 'h', 'no-ai', 'providers', 'test-key', 'models']);
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (!a.startsWith('-')) { out._.push(a); continue; }
    const [name, val] = a.replace(/^-+/, '').split(/=(.*)/s);
    if (flags.has(name)) out[name] = true;
    else out[name] = val !== undefined ? val : argv[++k];
  }
  return out;
}

function parseRatio(s) {
  if (s == null) return undefined;
  const n = String(s).split(/[/,:\s]+/).map(Number);
  if (n.length !== 3 || n.some(x => !Number.isFinite(x))) throw new Error(`--ratio must look like 30/40/30 (got "${s}")`);
  return { avatar: n[0], images: n[1], stock: n[2] };
}

const money = x => (x == null ? 'price unknown' : `$${x}`);

function printProviders(json) {
  const list = providers();
  if (json) { console.log(JSON.stringify(list)); return; }
  for (const p of list) {
    console.log(`\n${p.name}  (${p.id})   key: ${p.keyName}   get one: ${p.keyUrl}`);
    console.log(`  ${p.note}`);
    for (const m of p.models) {
      const per1M = m.usdPer1M ? `$${m.usdPer1M.in} in / $${m.usdPer1M.out} out per 1M tokens` : '';
      console.log(`  ${m.tagText.padEnd(24)} ${m.label.padEnd(22)} ${m.id.padEnd(30)} ${per1M.padEnd(36)} about ${money(m.usdPer10Min)} per 10-minute video`);
    }
  }
  console.log('\n(Gemini is $0 on its free tier. GPT-5 and Gemini 3 also spend some "thinking" tokens.)');
}

// the provider for --test-key / --models: as given, or the first one that has a key
function providerFor(args, env) {
  if (args.provider && args.provider !== 'auto') return String(args.provider).toLowerCase();
  return L.pickProvider('auto', env);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args.h) { console.log(HELP); return; }

  if (args.providers) { printProviders(args.json); return; }

  if (args['test-key'] || args.models) {
    const env = L.loadEnv();
    const id = providerFor(args, env);
    if (!id || !L.PROVIDERS[id]) throw new Error(`say which provider: --provider ${L.AUTO_ORDER.join('|')}`);
    const key = env[L.PROVIDERS[id].keyName];
    if (args['test-key']) {
      if (!key) throw new Error(`${L.PROVIDERS[id].keyName} is not set (environment or heygen-tool/.env)`);
      const r = await testKey({ provider: id, key, model: args.model });
      if (args.json) console.log(JSON.stringify(r));
      else console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${L.PROVIDERS[id].name}, ${r.model}, ${r.ms} ms: ${r.message}`);
      if (!r.ok) process.exitCode = 1;
      return;
    }
    const r = await listModels({ provider: id, key });
    if (args.json) { console.log(JSON.stringify(r)); return; }
    if (!r.ok) throw new Error(r.message);
    console.log(`${L.PROVIDERS[id].name}: ${r.models.length} text models, cheapest first`);
    for (const m of r.models) console.log(`  ${m.id.padEnd(48)} ${m.usdPer1M ? `$${m.usdPer1M.in} / $${m.usdPer1M.out} per 1M` : ''}`);
    return;
  }

  if (!args._[0]) { console.log(HELP); process.exit(1); }
  const jobDir = args._[0];
  const opts = {
    only: args.only,
    provider: args['no-ai'] ? 'none' : args.provider,
    model: args.model,
    ratio: parseRatio(args.ratio),
    imagesMode: args.images,
    style: args.style,
    force: !!args.force,
  };

  if (args.estimate) {
    const e = estimate(jobDir, opts);
    if (args.json) { console.log(JSON.stringify(e)); return; }
    console.log(`estimate for ${jobDir}`);
    console.log(`  ${e.seconds} s of voice: ${e.imageSlots} image slots (${e.pictures} pictures), ${e.stockSlots} stock slots`);
    console.log(`  ${e.calls} AI calls, about ${e.inTokens} tokens in and ${e.outTokens} tokens out`);
    for (const c of e.costs) console.log(`  ${c.providerName.padEnd(14)} ${c.tagText.padEnd(24)} ${c.model.padEnd(30)} about ${money(c.usd)}`);
    console.log(`  ${e.note}`);
    return;
  }

  console.log(`plan: ${jobDir}`);
  const summary = await plan(jobDir, { ...opts, onLog: msg => console.log(`  ${msg}`) });
  console.log(`  files: plan/timeline.json, plan/keywords.json, plan/prompts.json, plan/style.json, plan/summary.json`);
  if (args.json) console.log(JSON.stringify(summary));
}

main().catch(e => {
  console.error(`plan failed: ${e.message}`);
  if (process.env.DEBUG) console.error(e.stack);
  process.exit(1);
});
