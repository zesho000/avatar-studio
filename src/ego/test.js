'use strict';
// Free tests of the ego lite part. `node src/ego/test.js` needs nothing installed.
// `node src/ego/test.js --live` also asks the installed ego lite: status, then ONE YouTube and ONE Dailymotion search page.
const assert = require('assert');
const ego = require('./index.js');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; console.log(`ok   ${m}`); };

(async () => {
  // the marked result line is found even with something printed in front of it
  const msgs = ego._parseOut('noise\n[log] @@HG_EGO@@{"space":7}\n@@HG_EGO@@{"ok":true,"result":{"a":1}}\n@@HG_EGO@@{cut');
  ok(msgs.length === 2 && msgs[0].space === 7 && msgs[1].result.a === 1, 'result lines are read, a prefix and a cut line do not break it');
  // the program we send is valid JavaScript (an async body: top-level await inside ego lite)
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  ok(typeof new AsyncFunction(ego._wrap('return 1;', { args: { q: 'a"b' }, space: { name: 'x' } })) === 'function', 'the wrapped program parses');
  ok(typeof new AsyncFunction(ego._wrap('return 1;', { space: { name: 'x', profileId: 'P"2', hide: true } })) === 'function', 'the wrapped program with a profile and a hidden window parses');
  // inputs are refused before anything runs
  ok((await ego.searchVideos({ site: 'nope', query: 'x' })).reason === 'bad_site', 'unknown site is refused');
  ok((await ego.searchVideos({ site: 'youtube', query: ' ' })).reason === 'bad_query', 'empty query is refused');
  // switched off: clear "not installed", no crash
  const keep = process.env.HG_EGO; process.env.HG_EGO = 'off';
  const st = await ego.egoStatus();
  ok(st.installed === false && /lite\.ego\.app/.test(st.message), 'HG_EGO=off reads as not installed, with the install link');
  ok((await ego.searchVideos({ site: 'youtube', query: 'x' })).reason === 'not_installed', 'a search without ego lite says not_installed');
  const offPool = ego.egoPool({ lanes: 3 });
  ok((await offPool.search('youtube', 'x', 5)).reason === 'not_installed', 'the bulk pool without ego lite says not_installed');
  await offPool.close();
  if (keep === undefined) delete process.env.HG_EGO; else process.env.HG_EGO = keep;

  if (process.argv.includes('--live')) {
    const s = await ego.egoStatus();
    console.log('     status:', JSON.stringify({ installed: s.installed, ready: s.ready, version: s.version, message: s.message }));
    ok(s.installed && s.ready, 'ego lite is installed and ready');
    for (const [site, q] of [['youtube', 'forest drone shot'], ['dailymotion', 'beach sunset']]) {
      const t0 = Date.now();
      const r = await ego.searchVideos({ site, query: q, limit: 10, log: l => console.log('     ' + l) });
      console.log(`     ${site}: ${Math.round((Date.now() - t0) / 1000)} s`, JSON.stringify((r.videos || []).slice(0, 3)).slice(0, 400), r.message || '');
      ok(r.ok && r.videos.length >= 3 && r.videos.every(v => /^https:\/\//.test(v.url)), `${site}: at least 3 video links`);
      ok(r.videos.filter(v => v.seconds > 0).length >= 2, `${site}: durations read`);
      ok(r.videos.filter(v => /\p{L}{3}/u.test(v.title)).length >= 3, `${site}: real titles read`);
      ok(r.videos.every(v => typeof v.uploader === 'string') && r.videos.filter(v => v.uploader).length >= 3, `${site}: uploader names read`);
      const words = q.split(' ');
      ok(r.videos.slice(0, 5).some(v => words.some(w => v.title.toLowerCase().includes(w))), `${site}: results match the search words`);
    }
    // bulk: 4 searches over 2 hidden task spaces at the same time
    const pool = ego.egoPool({ lanes: 2 });
    const t1 = Date.now();
    const rs = await Promise.all(['sea waves', 'night city', 'forest path', 'coffee cup'].map(q => pool.search('youtube', q, 8)));
    const slots = pool.slots; await pool.close();
    console.log(`     pool: ${Math.round((Date.now() - t1) / 1000)} s`, rs.map(r => r.ok ? r.videos.length : r.reason).join(' '), JSON.stringify(slots));
    ok(rs.every(r => r.ok && r.videos.length >= 3 && r.videos.length <= 8), 'pool: every search answered, at most the asked number');
    ok(slots.length >= 2 && slots.filter(x => x.open).length === 2, 'pool: two task spaces were used');
    // a search the site finds nothing for gives no videos (not its suggestions)
    const none = await ego.searchVideos({ site: 'dailymotion', query: 'ocean waves' });
    ok(none.ok && none.videos.length === 0 || none.videos.some(v => /ocean|wave/i.test(v.title)), 'dailymotion: "nothing found" gives no unrelated videos');
  }
  console.log(`\n${n} passed`);
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
