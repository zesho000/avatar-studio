'use strict';
// "My clips": a folder of video files the user downloaded and licensed themself (Envato Elements, Storyblocks,
// their own camera...). Used FIRST, before every online source. Free, no network.
//
// Why not log into Envato and download in the background? Envato Elements' User Terms (revised 10 Nov 2026) forbid
// accessing Elements "through scripts, bots, automated tools ... or other automated or programmatic means", "data
// mining, robots", and "scripts or bots to mass download"; Envato can suspend the account and the licenses with it.
// So the person downloads on the Envato website as usual (registering the project for the license), drops the files
// into this folder, and the tool matches them to the slots by their file names.
//
// Folder: option libraryDir, input.json "stock": { "libraryDir": "..." }, or env STOCK_LIBRARY_DIR.
// Files are never moved, changed or deleted. Sub-folders count, and the folder name is part of the words
// ("office/typing-hands.mov" matches "hands typing office").
const fs = require('fs');
const path = require('path');

const VIDEO = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;

// "businessman-typing-on-laptop-2023-11-27-05-12-34-utc.mov" → "businessman typing on laptop"
function wordsOfFile(rel) {
  return rel
    .replace(VIDEO, '')
    .replace(/\d{4}-\d{2}-\d{2}(-\d{2}){0,3}(-utc)?/gi, ' ')       // Envato's date stamp
    .replace(/\b(utc|4k|uhd|hd|1080p?|2160p?|720p?|prores|h264|final|copy|v\d+)\b/gi, ' ')
    .replace(/[_\-./\\]+/g, ' ')
    .replace(/\b\d+\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function listFiles(dir, max = 5000) {
  const out = [];
  const walk = d => {
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (out.length >= max || e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (VIDEO.test(e.name)) out.push(p);
    }
  };
  walk(dir);
  return out;
}

const dirOf = (env = {}, cfg = {}) => cfg.libraryDir || env.STOCK_LIBRARY_DIR || '';

module.exports = {
  name: 'library',
  label: 'My clips',
  version: 1,
  tier: 0,                 // the user's own licensed clips come before everything else
  local: true,             // the file is used where it is: never deleted after use
  license: "Your own clip (for Envato Elements: licensed to you for one project; register that project on Envato)",
  licenseUrl: '',

  async check(env, cfg) {
    const dir = dirOf(env, cfg);
    if (!dir) return 'no clip folder set (libraryDir or STOCK_LIBRARY_DIR)';
    if (!fs.existsSync(dir)) return `the clip folder does not exist: ${dir}`;
    return listFiles(dir, 1).length ? null : `no video files in ${dir}`;
  },

  // Every file whose name, or whose AI index words (library-index.js), share a word with the query (the main ranking
  // scores them like any other result: the subject word must be there).
  async search(q, ctx) {
    const dir = path.resolve(dirOf(ctx.env, ctx.cfg));
    if (!ctx.libraryFiles) ctx.libraryFiles = listFiles(dir);           // listed once per run
    if (!ctx.libraryWords) ctx.libraryWords = require('../library-index.js').loadIndex(dir);
    const { overlap } = require('../queries.js');
    const found = [];
    for (const abs of ctx.libraryFiles) {
      const rel = path.relative(dir, abs);
      const title = wordsOfFile(rel);
      const tags = ctx.libraryWords[rel] || '';
      if (overlap(q, `${title} ${tags}`) > 0) found.push({ abs, rel, title, tags });
    }
    return found.map((f, rank) => ({
      source: 'library', id: f.rel, uid: `library:${f.rel}`, title: f.title, tags: f.tags,
      duration: 0,                                                       // measured after "fetch" (ffprobe)
      pageUrl: `file://${f.abs}`, author: '', authorUrl: '', rank, count: found.length,
      files: null, localFile: f.abs,
    }));
  },

  // No download: the file is used where it is (keep: true tells the main loop never to delete it).
  async fetch(c) {
    if (!c.localFile || !fs.existsSync(c.localFile)) throw new Error('the clip file is gone');
    return { file: c.localFile, sectionStart: 0, keep: true };
  },

  wordsOfFile, listFiles,
};
