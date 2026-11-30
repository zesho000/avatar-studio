'use strict';
// ============================================================
//  IMAGE PROMPTS → plan/prompts.json (+ plan/style.json)
//
//  1) style.json: the whole narration is read FIRST, once: a 1-line topic, the
//     kind of video (screen tutorial, story, ...), one style line every picture
//     follows, the apps/products it names, and only the people the words name.
//     The narrator / speaker is never a character: the avatar shows the speaker.
//  2) prompts.json: one prompt per image slot, or in "multiple" mode one picture
//     about every plan.subSeconds ({ i, sub }).
//     Every prompt = scene (LITERALLY what the words name right then: the screen,
//     object, place or named person; no metaphors, no invented people)
//                  + the SAME look line + frame + "no text"
//     so all pictures look like one video.
//  30 pictures per AI call. Without a key: the narration line + the look.
// ============================================================
const B = require('./basic.js');
const S = require('./subs.js');

const BATCH = 30;
const DEFAULT_LOOK = 'cinematic photo, natural light, realistic detail';
const LETTERS = 'abcdefghij';                      // picture ids in the AI request: 12a, 12b, ... (up to 10 per slot)

const oneLine = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const capFirst = s => s.charAt(0).toUpperCase() + s.slice(1);

// 1920x1080 → "16:9 landscape frame", 1080x1920 → "9:16 vertical frame"
function frameLabel(w = 1920, h = 1080) {
  const r = (Number(w) || 1920) / (Number(h) || 1080);
  const known = [[16 / 9, '16:9 landscape'], [9 / 16, '9:16 vertical'], [1, '1:1 square'], [4 / 3, '4:3 landscape'],
    [3 / 4, '3:4 vertical'], [4 / 5, '4:5 vertical'], [21 / 9, '21:9 wide landscape']];
  let best = known[0];
  for (const k of known) if (Math.abs(Math.log(r / k[0])) < Math.abs(Math.log(r / best[0]))) best = k;
  return `${best[1]} frame`;
}

// ---------- 1) the visual thread of the video (read the whole narration first) ----------
const BIBLE_SYSTEM = 'You are the visual director of a narrated video. You read the whole narration first and fix one consistent visual thread for all of its pictures. You answer with JSON only.';
const KINDS = ['screen tutorial', 'story', 'documentary', 'explainer', 'list', 'news', 'other'];
const KIND_STYLE = {
  'screen tutorial': 'clean, sharp close-ups of the app or website on a laptop or computer screen, flat bright interface, tidy and simple',
  story: 'cinematic photo of the scene the words describe, natural light',
  documentary: 'realistic documentary photo of the subject, natural light',
  explainer: 'clear, simple realistic photo of the thing being explained',
  list: 'clear, simple realistic photo of each item named',
  news: 'realistic news-style photo of the place, object or event named',
  other: 'clear, realistic photo of what the words name',
};
// never characters: the speaker is shown by the avatar, the viewer is not in the video
// (one exception: in a first-person STORY the narrator is the hero and keeps a fixed look)
const NOT_A_CHARACTER = /\b(narrator|speaker|host|presenter|youtuber|vlogger|creator|author|viewer|audience|myself|yourself|me|you|i)\b/i;
// bump when the style rules change: an older style.json is then made again instead of reused
const RULES = 'literal-2026-11-15b';

function bibleMessage(text, style, frame) {
  return `Here is the whole narration of a video, in order:
"""
${B.softenForPictures(String(text || '').slice(0, 20000))}
"""

The user asked for this image style: ${style ? `"${style}"` : 'not given'}.
Every picture is a ${frame}.

Read it all first, then fix ONE visual thread so all pictures belong to the same video. Return JSON:
{
  "topic": "one line: what the video is about",
  "kind": "one of: ${KINDS.join(', ')}",
  "style": "one line every picture follows, fitting the kind (a screen tutorial: \\"clean close-ups of the app on a laptop screen\\"; a story: \\"cinematic photo of the scene\\")",
  "look": "12-30 words for the shared look: ${style ? 'start with the user\'s style, then ' : ''}light, colour palette, lens, texture",
  "setting": "where and when it happens, only if the narration says so, else empty",
  "products": ["every app, website, tool or brand the narration names, exactly as written"],
  "characters": [{"name": "a person the narration names or clearly describes", "look": "the look the words give, plus plain details that fit, 10-25 words"}],
  "avoid": "things that must never appear, a few words, or empty"
}
Rules:
- Never add the narrator, the speaker, a host or "you" (the viewer) as a character: the speaker is shown on video separately. Add only people the words name or describe (at most 5); none is fine.
- One exception: a story told in first person ("I ..."), kind "story". There the narrator is the main character of the story: add them as "the narrator" with the look the words give.
- Products are apps, websites, tools or brands only, never people or places; an empty list is fine.
- If the narration walks through an app or a website, the kind is "screen tutorial" and the style is about clean screens of that app.`;
}

function basicBible(ctx = {}, style = '') {
  const kind = ctx.kind || 'other';
  const app = (ctx.products || [])[0];
  return {
    // a tutorial is about its app ("Google Vids tutorial"), not about a word it says once ("kitchen")
    topic: kind === 'screen tutorial' && app ? `${app} tutorial` : (ctx.themeQuery || ''),
    kind, style: KIND_STYLE[kind] || KIND_STYLE.other,
    setting: kind === 'screen tutorial' ? '' : (ctx.themeQuery || ''),
    // apps only matter for a screen tutorial (a story's "Lancaster County" or "Samuel Lapp" is not a product)
    look: style || DEFAULT_LOOK, products: kind === 'screen tutorial' ? (ctx.products || []).slice(0, 8) : [],
    characters: [], avoid: '', src: 'basic',
  };
}

const escapeRe = w => String(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function cleanBible(res, style, basic, text = '') {
  const o = res && typeof res === 'object' && !Array.isArray(res) ? res : {};
  let look = oneLine(o.look, 300).replace(/[\s.]+$/, '') || basic.look;
  if (style && !look.toLowerCase().includes(style.toLowerCase())) look = `${style}, ${look}`;
  const raw = String(text || '');
  const said = raw.toLowerCase();
  const kind = KINDS.includes(String(o.kind || '').toLowerCase()) ? String(o.kind).toLowerCase() : basic.kind;
  // a character must really be in the words: a proper name said with a capital ("Bella"), or a person word ("woman",
  // "artist"); a common word that happens to be said ("the guide") is not enough. "ann" is not in "announce".
  const isNamed = name => String(name).replace(/^the\s+/i, '').split(/[^A-Za-z0-9']+/).filter(w => w.length >= 3).some(w => {
    const lw = w.toLowerCase();
    if (B.PEOPLE.has(lw)) return new RegExp(`\\b${escapeRe(lw)}\\b`).test(said);
    return new RegExp(`\\b${escapeRe(lw.charAt(0).toUpperCase() + lw.slice(1))}\\b`).test(raw);
  });
  const storyHero = c => kind === 'story' && /\bnarrator\b/i.test(String(c.name)) && /\b(I|me|my)\b/.test(raw);
  const characters = (Array.isArray(o.characters) ? o.characters : [])
    .filter(c => c && c.name && c.look)
    .filter(c => storyHero(c) || (!NOT_A_CHARACTER.test(String(c.name)) && (!raw || isNamed(c.name))))
    .slice(0, 5)
    .map(c => ({ name: oneLine(c.name, 60), look: oneLine(c.look, 240) }));
  const charNames = characters.map(c => c.name.toLowerCase().replace(/^the\s+/, ''));
  // the AI's list is trusted, even an empty one; only apps the narration names, never a person
  const products = Array.isArray(o.products)
    ? o.products.map(p => oneLine(p, 60)).filter(Boolean)
      .filter(p => !said || said.includes(p.toLowerCase().split(' ')[0]))
      .filter(p => !charNames.some(n => n && p.toLowerCase().includes(n))).slice(0, 8)
    : basic.products;
  return {
    topic: oneLine(o.topic, 160) || basic.topic,
    kind,
    style: oneLine(o.style, 200).replace(/[\s.]+$/, '') || KIND_STYLE[kind] || basic.style,
    setting: oneLine(o.setting, 160),
    look, products, characters,
    avoid: oneLine(o.avoid, 200),
    src: 'llm',
  };
}

async function makeBible({ client = null, text = '', style = '', frame = '16:9 landscape frame', ctx = {}, log = () => {} } = {}) {
  const basic = basicBible(ctx, style);
  if (!client) return basic;
  try {
    // race: the first question, everything waits for it - Gmail asks it on two free accounts at once (29 Nov, "full fast")
    const res = await client.askJson(BIBLE_SYSTEM, bibleMessage(text, style, frame), { maxTokens: 1500, temperature: 0.5, race: 2 });
    return cleanBible(res, style, basic, text);
  } catch (e) {
    log(`style: AI call failed (${e.message}) - using the basic look`);
    return basic;
  }
}

// ---------- 2) the prompts ----------
const PROMPT_SYSTEM = 'You write prompts for an AI image generator, for the pictures of a narrated video. Each prompt shows literally what the words say at that moment. You answer with JSON only.';

// a reference channel's look (docs/CONTRACT.md "Reference channel") replaces the style line; it decides how a
// picture looks, never what it shows (that always comes from the spoken words)
function withReference(bible, line) {
  const ref = String(line || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  return ref ? { ...bible, style: ref, reference: ref } : bible;
}

// picture-safe wording for every AI request (basic.softenForPictures: no minor ages, sex or gore words)
const soft = s => B.softenForPictures(s);

// the header every prompt and keyword call shares: one topic, one style, the named apps and people
function threadBlock(bible) {
  const chars = bible.characters && bible.characters.length
    ? bible.characters.map(c => `- ${c.name}: ${soft(c.look)}`).join('\n')
    : '- none (show no person unless the words describe one)';
  const products = (bible.products || []).length ? bible.products.join(', ') : 'none';
  return `Topic: ${soft(bible.topic) || 'not given'}
Kind of video: ${bible.kind || 'other'}
Style of every picture: ${bible.style || KIND_STYLE.other}${bible.reference ? '\n(This is the look of the reference channel the user picked. It decides how each picture looks: light, colour, framing, mood of the image. It never decides what a picture shows: that always comes from the spoken words.)' : ''}
Apps, websites and products named: ${products}
${bible.setting ? `Setting: ${soft(bible.setting)}\n` : ''}People named in the words (use these looks when they appear):
${chars}
${bible.avoid ? `Never show: ${bible.avoid}.\n` : ''}`;
}

function promptsMessage(group, bible, multiple) {
  const lines = [];
  for (const slot of group) {
    if (multiple) {
      lines.push(`line ${slot.i} (${Math.round(slot.start)}s-${Math.round(slot.end)}s): ${soft(oneLine(slot.text, 400))}`);
      for (const p of slot.parts) lines.push(`  ${p.id} | ${soft(oneLine(p.text || slot.text, 300))}`);
    } else {
      lines.push(`${slot.parts[0].id} | ${Math.round(slot.start)}s | ${soft(oneLine(slot.text, 400))}`);
    }
  }
  const hero = storyHasHero(bible);
  return `${threadBlock(bible)}
Write ONE image prompt for each id below. Rules:
1. Show exactly what the words of that moment name, literally, using their own nouns and names: the screen, button, object, place, action or person that is said. No metaphors, no symbols, no visual puns, no moods, nothing the words do not mention.
2. ${hero
    ? 'This is a first-person story: "I" is the narrator, the main character. When a line is about "I", show the narrator with the look above. Never invent any other person and never show "you" (the viewer); show other people only when the words name or describe them, with the look above.'
    : 'Never invent a person. Never show the narrator, the speaker, a host, "I", "me" or "you" as a person: the speaker appears on video separately. Show a person only when the words name or describe that person, with the look above.'}
3. When the words name an app, website, software, button, menu, setting, form or screen: a clean, close view of that screen on a laptop or computer monitor (for example "close-up of a video editor screen with a timeline strip along the bottom"). No people; a hand only when the words say click, type or tap.
4. When the line is abstract (an opinion, a promise or a link such as "That was true once. It is not true today."): show the video's main subject plainly (for a screen tutorial, the app's main screen), never a symbol of the idea.
5. Every picture follows the style above, so the whole video looks like one piece.
6. 15 to 40 words: the subject, what is shown or happening, and the framing (close-up, medium or wide).${multiple ? '\n7. ids with letters (12a, 12b, 12c) are parts of one line, shown one after another: show its steps or details in order.' : ''}
- Do NOT write colour grading, lighting style or camera words; the shared look is added later.
- No readable words, signs, captions or logos in the picture (any text on a screen is small and blurred).

Moments (id | narration):
${lines.join('\n')}

Return JSON: {"items": [{"id": "<id>", "prompt": "..."}]} with exactly one item per id.`;
}

// "12", 12, "12b", "12.1" → the id we used for that picture
function normId(raw, multiple) {
  const s = String(raw ?? '').trim().toLowerCase();
  let m = s.match(/^(\d+)\s*([a-j])?$/);
  if (m) return multiple ? `${m[1]}${m[2] || 'a'}` : m[1];
  m = s.match(/^(\d+)\.(\d)$/);
  if (m) return multiple ? `${m[1]}${LETTERS[Number(m[2])] || 'x'}` : m[1];
  return '';
}

function cleanScene(p) {
  let s = oneLine(p, 600).replace(/^["'“]+|["'”]+$/g, '');
  // the model sometimes adds its own "no text" ending: ours is added later
  s = s.replace(/[,.;\s]*\b(no|without)\s+(visible\s+)?(text|words|letters|captions?|logos?|watermarks?|signs?)\b([,\s]*(or|and|no)?\s*(text|words|letters|captions?|logos?|watermarks?|signs?))*[.\s]*$/i, '');
  const w = s.split(' ');
  if (w.length > 60) s = w.slice(0, 60).join(' ');
  return s.replace(/[\s,;:.]+$/, '');
}

// a picture of a screen / app / website (its ending then allows small blurred interface text)
const SCREEN_SCENE = /\b(screen|monitor|laptop|display|interface|browser|website|web ?page|dashboard|menu|button|panel|toolbar|sidebar|editor|form|tab|app window|search results|settings page|timeline strip)\b/i;
// prompts that bring in the speaker or an invented host: rejected, the literal fallback is used instead
// ("the host" / "the speaker" as a person; "web host", "avatar creator screen" or "a bluetooth speaker" are fine)
// ("the speaker icon" or "presenter view" are screen parts, not people)
const INVENTED_PERSON = /\bnarrator('s)?\b|\bthe (speaker|presenter|host|youtuber|vlogger)('s)?\b(?!\s+(icon|button|view|mode|notes|volume|settings?|menu|panel|grille|cable))|\b(presenter|youtuber|vlogger)s?\b(?!\s+(icon|button|view|mode|notes|settings?|menu|panel))/i;
// a generic person in a screen tutorial picture ("A man in his 30s sits at a desk") is invented unless the line is about a person
const GENERIC_PERSON = /\b(man|woman|men|women|person|people|user|guy|girl|boy|lady|someone|he|she|his|him)\b/i;
const PERSON_IN_LINE = /\b(he|she|her|him|his|they|them|woman|man|girl|boy|people|person|someone|friend|wife|husband|mother|father|sister|brother|child|kids?)\b/i;
// a first-person story whose narrator is the hero (see cleanBible)
const storyHasHero = bible => bible.kind === 'story' && (bible.characters || []).some(c => /\bnarrator\b/i.test(c.name));

function finalPrompt(scene, look, frame) {
  const sc = String(scene).replace(/[\s.]+$/, '');
  const lk = String(look || DEFAULT_LOOK).replace(/[\s.]+$/, '');
  const ending = SCREEN_SCENE.test(sc)
    ? 'Any small interface text blurred and unreadable, no logos, no watermark.'
    : 'No text, no letters, no logos, no watermark.';
  return `${sc}. ${capFirst(lk)}, ${frame}. ${ending}`;
}

// imageSlots: timeline slots of kind "image"; tokens: words with times (for sub cuts)
// partsOf(slot): the slot's pictures already cut ([{ sub, start, end, dur, text }], fillHoles), instead of splitSlot
async function makePrompts(imageSlots, {
  tokens = [], multiple = false, client = null, bible = basicBible(), ctx = {},
  frame = '16:9 landscape frame', fps = 30, subSeconds = 3, maxSubs = 6, log = () => {}, partsOf = null,
} = {}) {
  const look = bible.look || DEFAULT_LOOK;
  const slots = imageSlots.map(s => {
    const parts = multiple
      ? (partsOf ? partsOf(s) : S.splitSlot(s, tokens, { fps, ideal: subSeconds, max: maxSubs })).map(p => ({ ...p, id: `${s.i}${LETTERS[p.sub]}` }))
      : [{ sub: null, start: s.start, end: s.end, dur: s.dur, text: s.text, id: String(s.i) }];
    return { ...s, parts };
  });

  const scenes = new Map();
  let invented = 0, offWords = 0;
  // the same thread for the basic path and for the "from the spoken words" check
  const basicCtx = {
    ...ctx, kind: bible.kind || ctx.kind, topic: bible.topic || ctx.topic,
    products: (bible.products && bible.products.length) ? bible.products : ctx.products,
    people: (bible.characters || []).map(c => String(c.name).toLowerCase().replace(/^the\s+/, '')),
  };
  const partText = new Map(slots.flatMap(s => s.parts.map(p => [p.id, { part: p.text || s.text, line: s.text }])));
  // a picture must show what its own words say: it uses one of them, or it is a screen shot for a screen line
  const hero = storyHasHero(bible);
  const isTutorial = (bible.kind || ctx.kind) === 'screen tutorial';
  // the line of that picture talks about a person (a pronoun, a person word, or a named character)
  const linePerson = id => {
    const t = partText.get(id) || { line: '' };
    const lower = String(t.line).toLowerCase();
    return PERSON_IN_LINE.test(t.line) || basicCtx.people.some(n => n && new RegExp(`\\b${escapeRe(n)}\\b`).test(lower));
  };
  const onTheWords = (scene, id) => {
    const t = partText.get(id) || { part: '', line: '' };
    return B.usesSpokenWords(scene, t.part, basicCtx) || B.usesSpokenWords(scene, t.line, basicCtx)
      || (B.isScreenLine(t.part, basicCtx) && SCREEN_SCENE.test(scene));
  };
  if (client && slots.length) {
    const groups = [];
    let cur = [], count = 0;
    for (const s of slots) {                     // a slot's pictures stay in the same call
      if (cur.length && count + s.parts.length > BATCH) { groups.push(cur); cur = []; count = 0; }
      cur.push(s); count += s.parts.length;
    }
    if (cur.length) groups.push(cur);
    // every group at the same time: with Gmail accounts each one goes to its own account (the owner, 29 Nov)
    await Promise.all(groups.map(async g => {
      const ids = new Set(g.flatMap(s => s.parts.map(p => p.id)));
      try {
        const res = await client.askJson(PROMPT_SYSTEM, promptsMessage(g, bible, multiple), { maxTokens: 6000, temperature: 0.7 });
        const items = Array.isArray(res) ? res : Array.isArray(res && res.items) ? res.items : [];
        for (const it of items) {
          if (!it) continue;
          const id = normId(it.id ?? it.i, multiple);
          if (!ids.has(id) || scenes.has(id)) continue;
          const scene = cleanScene(it.prompt ?? it.scene);
          if (scene.split(' ').length < 4) continue;
          if (!hero && INVENTED_PERSON.test(scene)) { invented++; continue; }   // the speaker is the avatar, never a picture
          if (isTutorial && GENERIC_PERSON.test(scene) && !linePerson(id)) { invented++; continue; }   // a made-up person
          if (!onTheWords(scene, id)) { offWords++; continue; }           // a metaphor or a made-up scene
          scenes.set(id, scene);
        }
        const missing = [...ids].filter(id => !scenes.has(id)).length;
        if (missing) log(`prompts: ${missing} of ${ids.size} pictures in a batch got no usable AI prompt - literal basic prompts used for them`);
      } catch (e) {
        log(`prompts: AI batch failed (${e.message}) - basic prompts used for it`);
      }
    }));
  }

  if (invented) log(`prompts: ${invented} AI prompts showed the narrator / a host - replaced with literal basic prompts`);
  if (offWords) log(`prompts: ${offWords} AI prompts did not show the spoken words of their part - replaced with literal basic prompts`);

  const out = [];
  for (const s of slots) {
    for (const p of s.parts) {
      const ai = scenes.get(p.id);
      const entry = { i: s.i };
      if (multiple) entry.sub = p.sub;
      entry.start = p.start;
      entry.end = p.end;
      entry.dur = p.dur;
      entry.prompt = finalPrompt(ai || B.basicScene(p.text || s.text, basicCtx), look, frame);
      entry.src = ai ? 'llm' : 'basic';
      out.push(entry);
    }
  }
  return out;
}

module.exports = {
  DEFAULT_LOOK, LETTERS, KINDS, KIND_STYLE, SCREEN_SCENE, INVENTED_PERSON, GENERIC_PERSON, RULES, storyHasHero, withReference,
  frameLabel, basicBible, cleanBible, makeBible,
  bibleMessage, threadBlock, promptsMessage, normId, cleanScene, finalPrompt, makePrompts, BATCH,
};
