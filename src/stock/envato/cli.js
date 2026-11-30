#!/usr/bin/env node
'use strict';
// Envato accounts for the stock part:  node src/stock/envato/cli.js <command> [name] [query]
//   add <name>            open a Chrome window on the Envato sign-in page; log in, then CLOSE the window
//   status [name]         check the login in the background (all accounts when no name)
//   list                  every account: logged in?, downloads today, disabled?
//   disable <name>        stop using an account (its login is kept)
//   enable <name>         use it again
//   search <name> <query> show what Envato finds for a query (nothing is downloaded)
// RISK: Envato's User Terms forbid bots and automated downloads; the account can be suspended. See src/stock/README.md.
const envato = require('./index.js');
const site = require('./site.js');

const [cmd, name, ...rest] = process.argv.slice(2);
const say = (...a) => console.log(...a);

async function main() {
  if (cmd === 'add') {
    if (!name) throw new Error('usage: add <name>');
    const added = envato.addAccount(name);
    if (added.note) say(added.note);
    say(`A Chrome window opened for "${name}". Log in to Envato there (your own account),`);
    say('then press Enter here (or quit that Chrome with Cmd+Q / Alt+F4).');
    // on a Mac, closing the window leaves Chrome running: Enter quits it properly (cookies saved) and checks the login
    const enter = new Promise(resolve => {
      if (!process.stdin.isTTY) return;
      process.stdin.resume();
      process.stdin.once('data', () => { process.stdin.pause(); resolve('enter'); });
    });
    const closed = envato.waitForLogin(name).then(s => ({ s }));
    const first = await Promise.race([enter, closed]);
    const s = first === 'enter' ? await envato.finishLogin(name) : first.s;
    say(s.loggedIn ? `"${name}" is logged in and ready.` : `"${name}" is NOT logged in${s.note ? ` (${s.note})` : ''}. Run "add ${name}" again.`);
    return;
  }
  if (cmd === 'status') {
    const names = name ? [name] : envato.listAccounts().map(a => a.name);
    if (!names.length) return say('No Envato account yet. Add one: node src/stock/envato/cli.js add <name>');
    for (const n of names) {
      const s = await envato.status(n);
      say(`${n}: ${s.loggedIn ? 'logged in' : 'NOT logged in'}, ${s.usedToday} download(s) today${s.disabled ? ', disabled' : ''}${s.note ? ` (${s.note})` : ''}`);
    }
    return;
  }
  if (cmd === 'list') {
    const list = envato.listAccounts();
    if (!list.length) return say('No Envato account yet.');
    for (const a of list) say(`${a.name}: ${a.loggedIn === false ? 'NOT logged in' : a.loggedIn ? 'logged in' : 'not checked'}, ${a.usedToday} today${a.disabled ? ', disabled' : ''}`);
    return;
  }
  if (cmd === 'disable' || cmd === 'enable') {
    if (!name) throw new Error(`usage: ${cmd} <name>`);
    envato.setDisabled(name, cmd === 'disable');
    return say(`"${name}" ${cmd}d.`);
  }
  if (cmd === 'search') {
    const q = rest.join(' ');
    if (!name || !q) throw new Error('usage: search <name> <query>');
    const items = await envato.withAccount(name, (conn, page, base) => site.search(page, q, base));
    items.slice(0, 15).forEach((it, k) => say(`${k + 1}. ${it.title}  (${it.id}, ${it.author})  ${it.url}`));
    return say(`${items.length} result(s).`);
  }
  say('commands: add <name> | status [name] | list | disable <name> | enable <name> | search <name> <query>');
}

main().catch(e => { console.error(`envato: ${e.message}`); process.exit(1); });
