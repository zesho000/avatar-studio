#!/usr/bin/env node
// ============================================================
//  heygen-tool command line
//    node heygen.js status [--account NAME] [--json]
//    node heygen.js login  [--account NAME] [--keep-open] [--timeout MIN] [--json]
//    node heygen.js close  [--account NAME] [--json]
//  --json prints one JSON line at the end (for the main tool to read).
// ============================================================
const hg = require('./src/index.js');

const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = name => { const i = argv.indexOf(`--${name}`); return i > -1 ? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true) : undefined; };
const account = typeof opt('account') === 'string' ? opt('account') : 'default';
const json = !!opt('json');
const say = s => { if (!json) console.log(s); };
const done = (res, code) => { if (json) console.log(JSON.stringify(res)); process.exit(code); };

(async () => {
  if (cmd === 'status') {
    const s = await hg.status(account);
    say(!s.setUp ? `Account "${account}": not set up yet → run: node heygen.js login`
      : `Account "${account}": ${s.loggedIn ? 'logged in' : 'NOT logged in → run: node heygen.js login'}${s.windowOpen ? ' (window is open)' : ''}`);
    return done({ ok: true, ...s }, 0);
  }
  if (cmd === 'login') {
    const r = await hg.login(account, { keepOpen: !!opt('keep-open'), timeoutMin: Number(opt('timeout')) || 10, log: say });
    say(r.ok ? `OK. ${r.message}` : `Not done. ${r.message} Run: node heygen.js login`);
    return done(r, r.ok ? 0 : 1);
  }
  if (cmd === 'close') {
    const closed = await hg.closeWindow(account);
    say(closed ? 'Window closed.' : 'No window was open.');
    return done({ ok: true, closed }, 0);
  }
  console.log('Usage:\n  node heygen.js status [--account NAME]\n  node heygen.js login  [--account NAME] [--keep-open] [--timeout MIN]\n  node heygen.js close  [--account NAME]');
  process.exit(cmd ? 1 : 0);
})().catch(e => { if (json) console.log(JSON.stringify({ ok: false, error: e.message })); else console.error('ERROR:', e.message); process.exit(1); });
