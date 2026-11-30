#!/usr/bin/env node
// ============================================================
//  Gemini images, command line
//    node src/images/cli.js <jobDir> [options]      make the job's images
//    node src/images/cli.js accounts [--quick]      list accounts (+ live login check)
//    node src/images/cli.js add <name>              add an account / log in again
//    node src/images/cli.js add --count 3           3 login windows at once (acc1, acc2, ... chosen for you)
//    node src/images/cli.js check <name>            live login check of one account
//    node src/images/cli.js close <name>            close that account's Chrome window
//  --json prints one JSON line at the end (for the main tool to read).
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');
const images = require('./index.js');

const argv = process.argv.slice(2);
const flag = name => argv.includes(`--${name}`);
const opt = name => { const i = argv.indexOf(`--${name}`); return i > -1 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined; };
const json = flag('json');
const say = s => { if (!json) console.log(s); };
const done = (res, code) => { if (json) console.log(JSON.stringify(res)); process.exit(code); };
const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--') && !['--json', '--quick', '--show', '--window', '--keep-open', '--retry-failed', '--ignore-limits', '--no-style', '--fake', '--help'].includes(argv[i - 1])));

const USAGE = `Usage:
  node src/images/cli.js <jobDir> [--account a,b] [--show | --window] [--chunk 5] [--pause SEC] [--daily-cap 1000] [--character photo.jpg] [--turn N] [--parallel N]
                                  [--redo 3,4_1] [--retry-failed] [--ignore-limits] [--no-style] [--fake] [--json]
  node src/images/cli.js accounts [--quick] [--show] [--daily-cap N] [--json]
  node src/images/cli.js add <name> [--keep-open] [--timeout MIN] [--json]
  node src/images/cli.js add --count 3 [--timeout MIN] [--json]       (or: add acc5 acc6 acc7)
  node src/images/cli.js check <name> [--json]
  node src/images/cli.js remove <name> [--json]      (folder moved to data/profiles/_removed/, never deleted)
  node src/images/cli.js close <name>`;

const localTime = iso => { const d = new Date(iso); const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };

function grid(head, rows) {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i]).length)));
  const line = r => r.map((c, i) => String(c).padEnd(w[i])).join('  ');
  return [line(head), ...rows.map(line)].join('\n');
}

function table(list) {
  if (!list.length) return 'No Gemini account yet. Add some: node src/images/cli.js add --count 3';
  // LIMIT / LEFT: exact once learned; "~" = Google's published daily number for the account's plan
  const rows = list.map(a => [a.name, a.status, a.plan || 'free?', a.imagesToday,
    a.limitSource === 'cap' ? `${a.dailyLimitEstimate} cap` : a.limitSource === 'learned' ? a.dailyLimitEstimate : a.limitSource === 'at_least' ? `${a.dailyLimitEstimate}+` : `~${a.dailyLimitEstimate}`,
    a.leftTodayEstimate == null ? 'more' : (a.limitSource === 'learned' || a.limitSource === 'cap') ? a.leftTodayEstimate : `~${a.leftTodayEstimate}`,
    a.email || '-', a.checkedAt ? localTime(a.checkedAt) : 'never']);
  const cap = images.capacity(list);
  return [grid(['ACCOUNT', 'STATUS', 'PLAN', 'TODAY', 'LIMIT', 'LEFT', 'EMAIL', 'CHECKED'], rows), '',
    `${cap.readyAccounts} of ${list.length} account(s) can make images now. ${cap.text}`,
    `"cap" = the tool's own limit (${list[0] ? list[0].dailyCap : 1000} pictures per account a day; --daily-cap N or HG_IMAGES_DAILY_CAP, 0 = none); "~" = Google's published number for that plan (free 100, Pro/Ultra 1,000); "N+" = made N in a day without a stop; a plain number = learned the day Gemini stopped it. The lowest one counts.`,
    ...list.filter(a => a.status === 'logged_out').map(a => `  "${a.name}" must log in again: node src/images/cli.js add ${a.name}`)].join('\n');
}

(async () => {
  const cmd = positional[0];

  if (!cmd || cmd === 'help' || flag('help')) { console.log(USAGE); process.exit(cmd ? 0 : 1); }

  if (cmd === 'accounts') {
    const list = await images.listAccounts({ live: !flag('quick'), hidden: !flag('show'), headless: !flag('show') && !flag('window'), cap: opt('daily-cap'), log: say });
    say(table(list));
    return done({ ok: true, accounts: list }, 0);
  }

  if (cmd === 'add') {
    const names = positional.slice(1);
    const count = Number(opt('count'));
    if (count > 0 || names.length > 1) {
      // several accounts: login windows one after another; Enter = skip the open window, q = stop
      const control = {};
      let rl = null;
      if (process.stdin.isTTY && !json) {
        rl = require('readline').createInterface({ input: process.stdin });
        rl.on('line', l => { if (/^\s*q/i.test(l)) { say('Stopping after this window...'); control.stop(); } else { say('Skipping this window...'); control.skip(); } });
        say('While a window is open: press Enter here to skip it, or type q and Enter to stop.');
      }
      process.on('SIGINT', () => { if (control.stop) control.stop(); });
      const r = await images.addAccounts(count || names.length, { names: names.length ? names : null, timeoutMin: Number(opt('timeout')) || 10, log: say, control });
      if (rl) rl.close();
      say('');
      say(grid(['ACCOUNT', 'RESULT', 'EMAIL'], r.status.map(s => [s.name, s.state, s.email || '-'])));
      say('');
      say(r.message);
      return done(r, r.ok ? 0 : 1);
    }
    if (!names[0]) { console.log(USAGE); process.exit(1); }
    const r = await images.addAccount(names[0], { keepOpen: flag('keep-open'), timeoutMin: Number(opt('timeout')) || 10, log: say });
    say(r.ok ? `OK. ${r.message}` : `Not done. ${r.message}`);
    return done(r, r.ok ? 0 : 1);
  }

  if (cmd === 'check') {
    const name = positional[1];
    if (!name) { console.log(USAGE); process.exit(1); }
    const s = await images.checkAccount(name, { hidden: !flag('show'), headless: !flag('show') && !flag('window') });
    say(`Account "${name}": ${s.status}${s.email ? ` (${s.email})` : ''}, ${s.imagesToday} images today.`);
    return done({ ok: true, account: s }, 0);
  }

  if (cmd === 'remove') {
    const name = positional[1];
    if (!name) { console.log(USAGE); process.exit(1); }
    const r = await images.removeAccount(name);
    say(r.message);
    return done(r, r.ok ? 0 : 1);
  }

  if (cmd === 'close') {
    const name = positional[1];
    if (!name) { console.log(USAGE); process.exit(1); }
    const closed = await images.closeAccount(name);
    say(closed ? 'Window closed.' : 'No window was open.');
    return done({ ok: true, closed }, 0);
  }

  // otherwise: a job folder
  const jobDir = path.resolve(cmd);
  if (!fs.existsSync(jobDir)) { console.error(`Not a command and not a job folder: ${cmd}\n\n${USAGE}`); process.exit(1); }

  const ac = new AbortController();
  let stops = 0;
  process.on('SIGINT', () => {
    if (++stops === 1) { say('\nStopping after the images in progress... (Ctrl+C again to quit at once)'); ac.abort(); }
    else process.exit(130);
  });

  const r = await images.generateImages(jobDir, {
    engine: flag('fake') ? 'fake' : 'gemini',
    accounts: opt('account') || null,
    show: flag('show'),
    headless: !flag('window'),
    chunk: opt('chunk'), turn: opt('turn'), parallel: opt('parallel'),
    ...(opt('pause') !== undefined ? { pauseSec: [Number(opt('pause')) || 0, Number(opt('pause')) || 0] } : {}),
    ...(opt('daily-cap') !== undefined ? { dailyCap: opt('daily-cap') } : {}),
    ...(opt('character') ? { character: opt('character') } : {}),
    redo: opt('redo') ? opt('redo').split(',') : [],
    retryFailed: flag('retry-failed'),
    ignoreLimits: flag('ignore-limits'),
    addStyle: !flag('no-style'),
    signal: ac.signal,
    log: say,
  });
  if (r.reason === 'complete' && !r.made) say(r.message);
  return done(r, r.ok ? 0 : (r.reason === 'busy' || r.reason === 'no_accounts' || r.reason === 'tool_missing' ? 1 : 2));
})().catch(e => {
  if (json) console.log(JSON.stringify({ ok: false, reason: 'error', message: e.message }));
  else console.error('ERROR:', e.message);
  process.exit(1);
});
