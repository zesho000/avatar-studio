// Offline login check for a CLOSED Chrome profile: reads the profile's cookie
// file (a copy — Chrome keeps the real one locked). Only cookie NAMES and the
// "heygen_is_login" flag are read; tokens are never read or printed.
//
// Note: "saved cookie looks logged in" is a quick hint, not a guarantee —
// a session can expire on HeyGen's side. The real check happens when a job runs.
const fs = require('fs');
const os = require('os');
const path = require('path');

function heygenSaved(profileDir) {
  const db = ['Default/Network/Cookies', 'Default/Cookies'].map(f => path.join(profileDir, f)).find(f => fs.existsSync(f));
  if (!db) return { names: [], isLoginFlag: null };
  const tmp = path.join(os.tmpdir(), `hg-cookies-${process.pid}-${Date.now()}.db`);
  try {
    fs.copyFileSync(db, tmp);
    const { DatabaseSync } = require('node:sqlite');
    const d = new DatabaseSync(tmp, { readOnly: true });
    const rows = d.prepare("select name, value from cookies where host_key like '%heygen.com'").all();
    d.close();
    const flag = rows.find(r => r.name === 'heygen_is_login');
    // value is usually encrypted on disk → we only trust it when it is plain text
    return { names: [...new Set(rows.map(r => r.name))], isLoginFlag: flag && flag.value ? flag.value : null };
  } catch { return { names: [], isLoginFlag: null }; }
  finally { fs.rmSync(tmp, { force: true }); }
}

module.exports = { heygenSaved };
