#!/usr/bin/env node
// Try the HeyGen modules from the command line (read-only).
//   node src/heygen/cli.js avatars [--json] [--mine] [--account NAME]
'use strict';

const { listAvatars } = require('./avatars.js');

const args = process.argv.slice(2);
const cmd = args[0];
const flag = f => args.includes(f);
const opt = (f, d) => { const i = args.indexOf(f); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

async function main() {
  if (cmd !== 'avatars') {
    console.log('Usage: node src/heygen/cli.js avatars [--json] [--mine] [--account NAME]');
    console.log('  --json     print the full result as JSON');
    console.log('  --mine     only your own avatars (skip the public ones)');
    process.exit(cmd ? 1 : 0);
  }
  const json = flag('--json');
  const res = await listAvatars({
    account: opt('--account', 'default'),
    includePublic: !flag('--mine'),
    log: json ? () => {} : m => console.log('·', m),
  });
  if (json) { console.log(JSON.stringify(res, null, 2)); process.exit(res.ok ? 0 : 1); }
  if (!res.ok) { console.log(`Failed (${res.reason}): ${res.message}`); process.exit(1); }

  const mine = res.avatars.filter(a => a.kind === 'mine');
  console.log(`\nMy avatars (${mine.length}):`);
  for (const a of mine) {
    const bad = a.looks.filter(l => l.status && l.status !== 'completed').length;
    console.log(`  - ${a.name}  [${a.type}]  ${a.lookCount} look(s)${bad ? `, ${bad} not ready/rejected` : ''}  id=${a.id}`);
  }
  const pub = res.avatars.filter(a => a.kind === 'public');
  if (pub.length) console.log(`\nPublic avatars: ${pub.length} (first 10: ${pub.slice(0, 10).map(a => a.name).join(', ')})`);
  console.log(`\nSource: ${res.source}\nTime: ${(res.ms / 1000).toFixed(1)} s`);
}

main().catch(e => { console.error('Error:', e.message); process.exit(1); });
