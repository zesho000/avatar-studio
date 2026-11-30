// ============================================================
//  Progress lines: appended to <job>/log.txt (newest last), echoed to the console,
//  and passed to an optional onProgress callback for the main tool / screen.
// ============================================================
const fs = require('fs');
const path = require('path');

const pad = (n) => String(n).padStart(2, '0');
const stamp = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };

function makeLogger(jobDir, { quiet = false, onProgress = null } = {}) {
  const file = path.join(jobDir, 'log.txt');
  const write = (text) => {
    const line = `${stamp()} [render] ${text}`;
    try { fs.appendFileSync(file, line + '\n'); } catch {}
    if (!quiet) console.log(line);
  };
  return {
    info: (text) => write(text),
    warn: (text) => write(`WARNING: ${text}`),
    // step: short name ("clips", "captions", "final"); done/total: counts; pct: 0..100 for the whole render
    progress(step, done, total, pct, text) {
      if (text) write(text);
      if (onProgress) { try { onProgress({ step, done, total, pct: Math.round(pct), message: text || '' }); } catch {} }
    },
  };
}

module.exports = { makeLogger };
