'use strict';
// ============================================================
//  STOCK KEYWORDS → plan/keywords.json
//  One entry per stock slot: { i, query, alt: [0 to 4 other queries, specific → wide], src }
//  query = a short search for real footage of LITERALLY what the words name
//  (the object, place, action or app; screen words for apps and websites;
//  never a metaphor). src = "llm" or "basic" (free fallback).
//  Many slots go in one AI call (40 per call).
// ============================================================
const B = require('./basic.js');

const BATCH = 40;
const SYSTEM = 'You choose search queries for stock video footage (Pexels, Pixabay, YouTube B-roll). Each query names literally what the words say. You answer with JSON only.';

const oneLine = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

function userMessage(batch, bible) {
  const products = (bible.products || []).length ? bible.products.join(', ') : 'none';
  return `Video topic: ${B.softenForPictures(bible.topic) || 'not given'}
Kind of video: ${bible.kind || 'other'}
Apps, websites and products named: ${products}
${bible.reference ? `Look of the reference channel: ${bible.reference} (prefer footage with this look; the spoken words always decide what the footage shows)\n` : ''}${bible.setting ? `Setting: ${bible.setting}\n` : ''}${bible.avoid ? `Never show: ${bible.avoid}\n` : ''}
For each moment below, give ONE search query for real stock footage that shows what the words of that moment name, plus up to FOUR alternative queries.

Rules:
1. Build each query from the words spoken in that moment: use its own nouns, names and actions, literally. No metaphors, no symbols, no moods, nothing the words do not mention. ("Go to Google, type Google Vids" → "typing google vids in google search"; "That was true once. It is not true today." is NOT "old rotary phone"; "The tool is called Google Vids." is NOT "hands typing laptop".)
2. When the words name an app, website, software or online service: plain screen words around those words, for example "google vids editor on laptop screen", "google search page typing", "video editing timeline on computer screen".
3. Only when the line names nothing at all (an opinion, a promise or a link between steps): use the video's main subject plainly (for a screen tutorial, its app on a laptop screen), never a symbol of the idea.
4. 2 to 6 plain English words, the way people search stock sites.
5. No people talking to the camera, no interviews, no vlogs, no titles, logos, charts or animation.
6. The alternatives, in this order from specific to wide: (a) the same subject said another way (a synonym or another camera angle), (b) the concrete object or place the words name, (c) the broader subject in plain stock-footage words, (d) a generic shot a stock library really has that is still about this moment. Each one keeps a word spoken in that moment or the main query's subject, has 2 to 5 words, is never a different subject, never the main query again and never the same as another alternative (for "Go to Google, type Google Vids": "google search page typing", "google vids search result", "google search on computer screen", "typing on laptop keyboard").

Moments (id | time | narration):
${batch.map(s => `${s.i} | ${Math.round(s.start)}s | ${B.softenForPictures(oneLine(s.text, 300))}`).join('\n')}

Return JSON: {"items": [{"id": "<id>", "query": "...", "alt": ["...", "...", "...", "..."]}]} with exactly one item per id.`;
}

// stockSlots: timeline slots with kind "stock"; ctx: basic.analyse() of the whole narration
async function makeKeywords(stockSlots, { client = null, bible = {}, ctx = {}, log = () => {} } = {}) {
  const fromAi = new Map();
  // the same thread for the basic path and for the "from the spoken words" check
  const basicCtx = {
    ...ctx, kind: bible.kind || ctx.kind, topic: bible.topic || ctx.topic,
    products: (bible.products && bible.products.length) ? bible.products : ctx.products,
    people: (bible.characters || []).map(c => String(c.name).toLowerCase().replace(/^the\s+/, '')),
  };
  let offWords = 0;
  if (client && stockSlots.length) {
    const batches = [];
    for (let k = 0; k < stockSlots.length; k += BATCH) batches.push(stockSlots.slice(k, k + BATCH));
    // every batch at the same time: with Gmail accounts each one goes to its own account (the owner, 29 Nov)
    await Promise.all(batches.map(async batch => {
      try {
        // 4 alternatives make the answer about 1.5x longer: room for 40 items so the JSON is never cut off
        const res = await client.askJson(SYSTEM, userMessage(batch, bible), { maxTokens: 6000, temperature: 0.4 });
        const items = Array.isArray(res) ? res : Array.isArray(res && res.items) ? res.items : [];
        for (const it of items) {
          if (!it) continue;
          const digits = String(it.id ?? it.i ?? '').replace(/[^\d]/g, '');
          const i = Number(digits);
          if (!digits || !batch.some(s => s.i === i) || fromAi.has(i)) continue;
          const query = B.cleanQuery(it.query ?? it.q);
          if (!query) continue;
          // a search must come from the words spoken in that slot; a metaphor or a mood is replaced
          const said = (batch.find(s => s.i === i) || {}).text || '';
          if (!B.usesSpokenWords(query, said, basicCtx)) { offWords++; continue; }
          const alt = (Array.isArray(it.alt) ? it.alt : []).map(a => B.cleanQuery(a))
            // an alternative may repeat the accepted query's subject ("lighthouse beam at night") even if that word
            // was not spoken in this slot; a metaphor shares neither and is still dropped
            .filter(a => {
              const core = a.split(' ').filter(w => !B.CONTEXT.has(w)).join(' ');     // "morning" alone keeps nothing on topic
              return a && core && (B.usesSpokenWords(core, said, basicCtx) || B.sharesSubject(core, query));
            });
          fromAi.set(i, { query, alt: B.addAlts(query, alt) });                  // the AI's order kept: specific → wide
        }
        const missing = batch.filter(s => !fromAi.has(s.i)).length;
        if (missing) log(`keywords: ${missing} of ${batch.length} slots in a batch got no usable AI search - basic searches from the spoken words used for them`);
      } catch (e) {
        log(`keywords: AI batch failed (${e.message}) - basic keywords used for it`);
      }
    }));
  }
  if (offWords) log(`keywords: ${offWords} AI searches did not use the spoken words of their slot - replaced with searches built from those words`);
  return stockSlots.map(s => {
    const basic = B.keywordsFor(s.text, basicCtx);
    const ai = fromAi.get(s.i);
    if (!ai) return { i: s.i, query: basic.query, alt: basic.alt, src: 'basic' };
    // a thin AI answer is filled up to 4 from the same spoken words (after the AI's own, so the order stays specific → wide);
    // a screen line takes the free screen searches first ("google close up" is no screen shot)
    const fill = B.isScreenLine(s.text, basicCtx) ? [...basic.alt, basic.query] : [...B.altsAround(ai.query, basicCtx, 3), ...basic.alt, basic.query];
    const alt = B.addAlts(ai.query, fill, B.ALTS, ai.alt.slice());
    return { i: s.i, query: ai.query, alt, src: 'llm' };
  });
}

module.exports = { makeKeywords, userMessage, BATCH };
