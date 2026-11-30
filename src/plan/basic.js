'use strict';
// ============================================================
//  FREE FALLBACK (no API key, or the AI call failed)
//  Simple word picking so the pipeline never blocks:
//    - stock: the words a camera could film ("wooden floor", "farm") + up to 4 alternatives
//    - images: the narration line itself + the shared look
//  Not as good as the AI, but always works and costs nothing.
// ============================================================

const set = s => new Set(s.trim().split(/\s+/));

const STOP = set(`
a about above after again against all almost alone along already also although always am among an and another any
anybody anyone anything anyway anywhere are around as at away back be became because become becomes been before began
begin behind being below beneath beside besides best better between beyond both but by can cannot could did do does
doing done down during each either else enough even ever every everybody everyone everything everywhere few for from
further get gets getting give given gives go goes going gone got gotten had has have having he her here hers herself
him himself his how however i if in inside instead into is it its itself just least less let lets like likely made
make makes making many may maybe me might mine more most much must my myself near nearly neither never next no nobody
none nor not nothing now nowhere of off often oh ok okay on once one only onto or other others otherwise our ours
ourselves out outside over own perhaps please quite rather really same say says said see seem seemed seems seen several
shall she should since so some somebody someone something sometimes somewhere soon still such than that the their
theirs them themselves then there therefore these they thing things this those though through throughout thus to
together too toward towards under unless until up upon us very was way ways we well went were what whatever when
whenever where wherever whether which while who whoever whole whom whose why will with within without would yes yet
you your yours yourself yourselves yeah hey wow
im ive id ill youre youve youd youll hes shes its were theyre theyve weve wed well lets thats theres heres whats whos
dont doesnt didnt cant couldnt wouldnt shouldnt wont isnt wasnt werent arent havent hasnt hadnt aint
i'm i've i'd i'll you're you've you'd you'll he's she's it's we're they're they've we've we'd they'd that's there's
here's what's who's don't doesn't didn't can't couldn't wouldn't shouldn't won't isn't wasn't weren't aren't haven't
hasn't hadn't ain't let's
two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen
nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred hundreds thousand thousands million millions
billion half dozen first second third fourth fifth last lot lots kind sort part rest side end
ago later today tonight tomorrow yesterday day days time times year years moment moments minute minutes hour hours
week weeks month months now then once again soon
`);

// abstract words and common verbs that are not things you can film
const NONVISUAL = set(`
fact idea reason truth problem question answer story stories word words name names sound sounds silence voice mind soul
memory memories thought thoughts plan chance matter point case number deal sense change power value level system
process result effect interest issue situation experience information knowledge decision attention arrangement
feeling feelings fear hope love hate anger pain joy peace trust doubt shame pride guilt regret courage strength
life death future past present history reality world nature truth secret secrets lie lies rule rules law laws
know knew known think thinks tell tells told ask asks want wants need needs feel feels felt seem seems look looks
come comes came take takes took taken put keep keeps kept become becomes find finds found leave leaves left hear
hears heard stand stands stood sit sits sat wait waits run runs ran turn turns hold holds held bring brings brought
happen happens begin begins began try tries tried call calls mean means meant grow grows grew show shows shown stop
stops learn learns live lives believe believes understand understands remember remembers forget forgets nod nods
stare stares whisper whispers scream screams beg begs state states decide decides follow follows wake wakes woke
catch caught pull pulls plant plants
new old good bad big small little great long short high low young sure true real right wrong able free full
hard easy early late own same different only every each certain clear simple strange
`);

// things a camera can film (they get a higher score)
const VISUAL = set(`
sky sun sunrise sunset dawn dusk moon stars star cloud clouds rain storm thunder lightning snow ice wind fog mist
river lake sea ocean beach shore coast wave waves waterfall mountain mountains hill hills valley canyon cliff cave
forest woods jungle tree trees leaves leaf field fields meadow farm farmland barn stable garden flower flowers grass
desert sand road roads street streets highway bridge city town village countryside house houses home farmhouse cabin
kitchen bedroom room hallway window windows door doors floor wall walls roof stairs porch yard fence gate path trail
church chapel temple mosque school classroom hospital office factory market shop store restaurant cafe bar prison
courtroom station airport harbor port train trains car cars truck bus taxi boat boats ship ships plane airplane
bicycle horse horses buggy carriage wagon tractor cow cows cattle sheep goat goats pig pigs chicken chickens hen
dog dogs cat cats bird birds eagle crow wolf deer fish crops wheat corn hay harvest orchard apple apples
fire flames candle candles lamp lantern lanterns light lights smoke water bread butter milk cheese coffee tea soup
food meal dinner breakfast table tables chair chairs bed beds cot cradle quilt blanket pillow curtain mirror clock
book books bible letter letters paper newspaper pen phone phones computer laptop screen television radio camera
money coins cash wallet ring rings necklace jewelry gold silver diamond knife sword gun rifle rope chain key keys
lock box suitcase bag basket bucket barrel churn pots pot pan plate plates cup cups bottle bottles glass wine
dress dresses shoes boots hat hats bonnet coat scarf gloves uniform apron clothes clothing fabric thread needle
wood wooden stone stones brick bricks metal iron steel glass marble dust mud dirt
hands hand fingers feet footsteps eyes tears shadow shadows silhouette crowd family children child baby girl boy
woman women man men mother father sister brother husband wife bride groom soldier soldiers police doctor nurse
farmer worker workers teacher priest king queen army
wedding funeral grave graves cemetery cross prayer candlelight morning evening night midnight noon afternoon
winter summer autumn spring fireplace chimney oven stove sink well tower castle palace ruins tent camp flag
building buildings ceiling painting paintings sibling family valley lily belly jelly alley trolley
`);

// people words: fine in a query, but a place or an object says more
const PEOPLE = set(`hands hand fingers feet eyes tears crowd family children child baby girl boy woman women man men
mother father sister brother husband wife bride groom soldier soldiers police doctor nurse farmer worker workers
teacher priest king queen army sibling artist artists painter writer student students engineer designer musician
singer dancer actor actress photographer driver pilot officer lawyer judge scientist mechanic builder chef cook
customer customers seller buyer owner boss employee employees`);

// places: the best words for the "setting" of the whole video
const PLACES = set(`farm farmland barn stable garden field fields meadow forest woods jungle desert beach coast shore sea
ocean lake river waterfall mountain mountains hill hills valley canyon cliff cave village town city street streets
countryside house farmhouse cabin kitchen bedroom hallway church chapel temple mosque school classroom hospital office
factory market shop store restaurant cafe bar prison courtroom station airport harbor port castle palace ruins camp
island highway bridge tower studio gym library warehouse hotel bakery`);

const FAMILY = set(`mam mom mum mama mommy momma ma dad dade daddy papa pa grandma grandpa granny nana gran sir madam
miss mister lord god jesus christ`);

// never in a stock query: these find people talking to camera or graphics
const BANNED = /\b(talking|talks|talk|speaking|speaks|speech|interview|interviews|vlog|vlogs|vlogger|selfie|presenter|host|podcast|reaction|text|texts|title|titles|logo|logos|caption|captions|subtitle|subtitles|lettering|typography|infographic|animation|animated|cartoon|illustration|meme|quote|quotes)\b/gi;
const SENT_END = /[.!?…。！？؟۔।]["'”’»)\]]*$/;
const OPEN = /^["'“‘«(\[¿¡]+/;

function norm(w) {
  return String(w || '').toLowerCase().replace(/[’`]/g, "'").replace(/'s$/, '')
    .replace(/[^\p{L}\p{N}'-]+/gu, '').replace(/^['-]+|['-]+$/g, '');
}

function cleanQuery(q, maxWords = 6) {
  const s = String(q || '').toLowerCase().replace(/[’`]/g, "'")
    .replace(/[^\p{L}\p{N}' -]+/gu, ' ').replace(BANNED, ' ')
    .replace(/\s+/g, ' ').trim();
  return s.split(' ').filter(Boolean).slice(0, maxWords).join(' ');
}

// Walk the text word by word, knowing which words start a sentence (for name detection).
function walk(text, fn) {
  const toks = String(text || '').split(/\s+/).filter(Boolean);
  let start = true;
  toks.forEach((raw, pos) => {
    fn(raw, pos, start, toks[pos + 1]);
    start = SENT_END.test(raw);
  });
}

const PLACE_NEXT = /^(county|city|river|lake|mountains?|street|valley|island|bay|beach|park|state|province|village|town)$/i;
const GROUP_SURE = /(ish|ese)$/;                 // Amish, English, Japanese: a group or place, even once
const GROUP_MAYBE = /(ian|ans|ic)$/;             // Italian, Americans, Arabic (but also "Brian"): needs 2+ times

// One look at the whole narration: which capitalised words are places or groups we may
// search for ("Amish", "Lancaster County"), and the theme of the video ("amish farm").
function analyse(fullText) {
  const capsMid = new Map();
  const placeHit = new Set();
  walk(fullText, (raw, pos, starts, next) => {
    const bare = raw.replace(OPEN, '');
    if (!/^\p{Lu}/u.test(bare)) return;
    const w = norm(raw);
    if (!w || w === 'i') return;
    if (!starts) capsMid.set(w, (capsMid.get(w) || 0) + 1);
    if (next && PLACE_NEXT.test(norm(next))) placeHit.add(w);
  });
  const properOk = new Set();
  for (const [w, c] of capsMid) {
    if (FAMILY.has(w) || STOP.has(w)) continue;
    if (placeHit.has(w) || GROUP_SURE.test(w) || (c >= 2 && GROUP_MAYBE.test(w))) properOk.add(w);
  }
  const ctx = { properOk, theme: [], themeQuery: '' };
  // contentWords keeps each word once per text, so count per sentence to see what repeats
  const sentences = String(fullText || '').split(/(?<=[.!?…。！？؟۔।])\s+/);
  const freq = new Map(), first = new Map();
  let n = 0;
  for (const s of sentences) {
    for (const x of contentWords(s, ctx)) {
      freq.set(x.w, (freq.get(x.w) || 0) + 1);
      if (!first.has(x.w)) first.set(x.w, n++);
    }
  }
  const best = test => [...freq.keys()].filter(test)
    .sort((a, b) => freq.get(b) - freq.get(a) || first.get(a) - first.get(b))[0];
  // theme = the group/place name + the kind of place, e.g. "amish farm"; else the most used visual words
  const theme = [best(w => properOk.has(w)), best(w => PLACES.has(w))].filter(Boolean);
  for (const w of [...freq.keys()].filter(w => VISUAL.has(w) && !PEOPLE.has(w))
    .sort((a, b) => freq.get(b) - freq.get(a) || first.get(a) - first.get(b))) {
    if (theme.length >= 2) break;
    if (!theme.includes(w)) theme.push(w);
  }
  ctx.theme = theme;
  ctx.themeQuery = theme.join(' ');
  ctx.products = detectProducts(fullText);
  ctx.kind = isScreenTutorial(sentences) ? 'screen tutorial' : 'other';
  // the "I" of a first-person story, when the words say it ("my new husband" → a woman), so pictures do not guess
  ctx.narrator = /\bmy (?:new |late |first |future )?(?:husband|boyfriend)\b/i.test(fullText) ? 'a woman'
    : /\bmy (?:new |late |first |future )?(?:wife|girlfriend)\b/i.test(fullText) ? 'a man' : '';
  return ctx;
}

// ---------- screen tutorials: apps and websites ----------
// words that point at an app or a website on a screen
const UI_WORD = /\b(click|clicks|clicked|tap|taps|tapped|screen|button|buttons|menu|tab|tabs|panel|toolbar|sidebar|app|apps|website|site|webpage|browser|sign in|log in|login|upload|download|settings|dashboard|editor|timeline|template|templates|drag|scroll|paste|search|field|fields|form|preview|generate|generations?|render|export|import|install|account|software|prompt|avatar|avatars|voiceover|videos?|clips?|segments?|box|boxes)\b/i;
// strong signs of a screen walkthrough ("tab" = "then" in Roman Urdu and "menu" is a restaurant word, so not here)
const UI_STRONG = /\b(click|clicked|screen|button|panel|toolbar|sidebar|website|browser|sign in|log in|upload|download|settings|dashboard|editor)\b/gi;
// what part of the screen a line talks about (first match wins)
const UI_PART = [
  [/\btimeline\b/, 'timeline'], [/\bmenu\b/, 'menu'], [/\bbuttons?\b/, 'button'], [/\btoolbar\b/, 'toolbar'],
  [/\b(panel|sidebar|on the right|on the left)\b/, 'side panel'], [/\beditor\b/, 'editor'], [/\bdashboard\b/, 'dashboard'],
  [/\bsettings?\b/, 'settings'], [/\b(form|fields?|box)\b/, 'form'], [/\b(results?|search)\b/, 'search results'],
  [/\bpreview\b/, 'preview'], [/\btemplates?\b/, 'templates'], [/\bupload\b/, 'upload page'], [/\b(sign in|log in|login)\b/, 'sign in page'],
];
// "Open Gemini" → "Gemini": words that only start a sentence are not part of a name
const LEAD = /^(Go|Open|Click|Type|Pick|Choose|Paste|Hit|Save|Select|Use|Try|Find|Search|Sign|Log|Visit|Head|Then|Now|So|And|But|If|When|The|A|An|In|On|At|From|With|This|That|My|Your|Our|Their|Its|It|You|We|They|He|She|I|Here|There|What|Why|How|Every|Each|Same|First|Next|Last|Done|See)\s+/;

// apps, websites and products the narration names: "Google Vids", "Google Docs", "a tool called Canva", "open Gemini"
function detectProducts(fullText) {
  const text = String(fullText || '');
  const counts = new Map();
  const add = n => { const k = n.trim(); if (k && !STOP.has(k.toLowerCase())) counts.set(k, (counts.get(k) || 0) + 1); };
  // a word of a name: "Vids", "Node.js", "Canva+" (a dot only inside, so "Vids. It" is not one name)
  const W = '[A-Z][\\w+-]*(?:\\.[\\w+-]+)*';
  for (const m of text.matchAll(new RegExp(`\\b${W}(?: ${W}){1,2}\\b`, 'g'))) {
    let name = m[0];
    while (LEAD.test(name)) name = name.replace(LEAD, '');
    if (name.split(' ').length >= 2) add(name);
  }
  for (const m of text.matchAll(new RegExp(`\\b(?:[Cc]alled|[Nn]amed|[Oo]pen|[Oo]pening|[Uu]se|[Uu]sing|[Ii]nside|[Ii]nto|[Vv]isit)\\s+(${W}(?: ${W}){0,2})`, 'g'))) {
    if (m[1].replace(/\W/g, '').length >= 3) add(m[1]);
  }
  // people are not products: "Hi, I am Sam Carter", "my name is ...", "meet ...", "a woman named Bella"
  const people = new Set();
  const PERSON_BEFORE = [
    `\\b(?:I am|I'm|I’m|[Mm]y name is|[Mm]eet)\\s+(${W}(?: ${W}){0,2})`,
    `\\b(?:[Ww]oman|[Mm]an|[Gg]irl|[Bb]oy|[Pp]erson|[Cc]haracter|[Ll]ady|[Gg]uy|[Ff]riend|[Ss]he|[Hh]e|[Hh]er|[Hh]im)\\s+(?:is\\s+)?(?:named|called)\\s+(${W}(?: ${W}){0,2})`,
  ];
  for (const re of PERSON_BEFORE) for (const m of text.matchAll(new RegExp(re, 'g'))) people.add(m[1].trim());
  const isPerson = n => [...people].some(p => n === p || n.startsWith(`${p} `) || p.startsWith(`${n} `));
  return [...counts.entries()]
    .filter(([n]) => !n.split(' ').includes('I') && !isPerson(n))                     // "Today I" is not a name
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(e => e[0]).slice(0, 8);
}

// a narration that walks through an app or website (many lines about screens, clicks, buttons).
// Measured 15 Nov 2026: the owner's Google Vids tutorial = 24 % such lines and 13 strong words; a story = 0 and 0.
// Both are needed: a story with "field", "search" or "account" (or one long unpunctuated "sentence") has no strong words.
function isScreenTutorial(sentences) {
  const list = (sentences || []).filter(s => s.trim());
  if (!list.length) return false;
  const share = list.filter(s => UI_WORD.test(s)).length / list.length;
  const strong = list.reduce((a, s) => a + (s.match(UI_STRONG) || []).length, 0);
  return share >= 0.15 && strong >= 5;
}

// in a screen tutorial: the app named in this line (else the video's main app) and the part of the screen
function screenTarget(text, ctx = {}) {
  const lower = String(text || '').toLowerCase();
  const products = ctx.products || [];
  // the longest name that matches ("Google Docs", not "Google")
  const named = products.filter(p => lower.includes(p.toLowerCase())).sort((a, b) => b.length - a.length)[0] || '';
  const part = (UI_PART.find(([re]) => re.test(lower)) || [])[1] || '';
  return { named, main: named || products[0] || '', part };
}

// ---------- "from the spoken words": does a query or prompt use the words of its moment? ----------
// framing words a query may add around the spoken words (they do not count as "from the words");
// real words such as "screen", "video" or "image" do count when they were spoken
const HELPER = set(`close up closeup shot footage stock view wide medium angle top side scene`);
const stem = w => norm(w).replace(/(ing|ed|es|s)$/, '').replace(/e$/, '');
// every word stem said in that moment (plus the stems of an app it names)
function spokenStems(text, ctx = {}) {
  const out = new Set(), verbs = new Set();
  // the AI only ever saw the softened line ("very young", "arranged"), so its words count too
  for (const w of `${text || ''} ${softenForPictures(text)}`.split(/\s+/)) {
    const n = norm(w);
    if (n.length < 3 || STOP.has(n)) continue;
    // "-ing / -ed" verbs are where metaphors hide ("stitching three videos into one" is not a sewing machine);
    // they count only when they name a thing (wedding, building) or a screen action word
    if (/(ing|ed)$/.test(n) && !VISUAL.has(n) && !PLACES.has(n) && !PEOPLE.has(n) && !UI_WORD.test(n)) { verbs.add(stem(n)); continue; }
    out.add(stem(n));
  }
  // ... unless the verb is all the line says ("I nodded." → "girl nodding in bedroom" is the words)
  if (!out.size) for (const v of verbs) out.add(v);
  const { named } = screenTarget(text, ctx);
  for (const w of String(named || '').split(/\s+/)) if (norm(w).length >= 3) out.add(stem(w));
  return out;
}
// a line that names nothing to show (an opinion, a link between steps): it may show the video's main subject
function isAbstractLine(text, ctx = {}) {
  return !contentWords(text, ctx).some(x => x.score >= 2) && !UI_WORD.test(String(text || '')) && !screenTarget(text, ctx).named;
}
// Is this line English? The word check only works on English words; a Urdu, Hindi or Roman Urdu line
// ("Kapre keechar se bhare hue the") is not judged, so a correct English answer from the AI is kept.
const ROMAN_URDU = set(`hai hain ka ki ke ko se mein aur nahi nahin ye yeh woh wo tha thi thay the kya bhi ne par ho hum tum aap
ap mera meri mere tera teri apna apni kar karo karna raha rahi rahe gaya gayi gaye wala wali wale bohat bahut kuch sab jab tab`);
function isEnglishLine(text) {
  const t = String(text || '');
  const letters = (t.match(/\p{L}/gu) || []).length;
  if (!letters) return true;
  if ((t.match(/[A-Za-z]/g) || []).length / letters < 0.5) return false;        // mostly another script
  const words = t.split(/\s+/).map(w => norm(w)).filter(Boolean);
  const stopShare = words.filter(w => STOP.has(w)).length / (words.length || 1);
  const urdu = words.filter(w => ROMAN_URDU.has(w) && !STOP.has(w)).length;
  if (urdu >= 2 || (urdu >= 1 && stopShare < 0.3)) return false;                  // Roman Urdu
  return words.length < 4 || stopShare >= 0.15;
}

// true when `query` uses at least one word of the spoken `text` (or, for an abstract line, of the main app/topic)
// Alternatives that keep the query's subject ("flashing lighthouse lamp shining light" → "lighthouse lamp shining",
// "lighthouse close up"), so a search never swaps to the setting ("town morning" found a modern city at sunrise).
// The subject = the first word that names a thing, skipping -ing/-ed verbs and the story's theme word.
// time-of-day and season words set the scene but are not a subject ("town morning" is a town, not the sailors)
const CONTEXT = set(`morning evening night midnight noon afternoon dawn dusk day today tonight winter summer autumn spring
sunrise sunset daytime nighttime`);

// do two search queries share a thing-word? (a plain word match: queries have no stop words, so the
// narration's English test does not apply to them)
function sharesSubject(a, b) {
  const things = q => new Set(String(q || '').toLowerCase().split(/\s+/)
    .filter(w => w.length >= 3 && !STOP.has(w) && !HELPER.has(w) && !CONTEXT.has(w)).map(stem));
  const B2 = things(b);
  return [...things(a)].some(x => B2.has(x));
}

// alternatives per stock search, specific → wide; the stock part tries them in this order (30 Nov 2026: up to 4)
const ALTS = 4;
const wordSet = q => String(q).split(' ').sort().join(' ');
// the first n new candidates, in order: never the query again, never the same words twice ("night lighthouse" = "lighthouse night")
function addAlts(query, cands, n = ALTS, alt = []) {
  const seen = new Set([query, ...alt].map(wordSet));
  for (const c of cands) {
    if (alt.length >= n) break;
    if (c && !seen.has(wordSet(c))) { seen.add(wordSet(c)); alt.push(c); }
  }
  return alt;
}

function altsAround(query, ctx = {}, n = 2) {
  const theme = new Set((ctx.theme || []).map(w => String(w).toLowerCase()));
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const k = words.findIndex(w => w.length >= 3 && !STOP.has(w) && !HELPER.has(w) && !theme.has(w) && !CONTEXT.has(w)
    && (!/(ing|ed)$/.test(w) || VISUAL.has(w) || PLACES.has(w)));
  if (k < 0) return [];
  const subject = words[k];
  const rest = words.slice(k + 1).filter(w => !STOP.has(w) && !HELPER.has(w));
  const out = [];
  for (const c of [[subject, ...rest].slice(0, 3).join(' '), `${subject} close up`, `${subject} wide shot`].map(x => cleanQuery(x))) {
    if (c && c.includes(' ') && c !== cleanQuery(query) && !out.includes(c)) out.push(c);   // 2+ words: "barn" alone is too wide
  }
  return out.slice(0, n);
}

function usesSpokenWords(query, text, ctx = {}) {
  const q = String(query || '').split(/[\s,.;:!?()"'-]+/).map(w => norm(w)).filter(w => w.length >= 3 && !STOP.has(w) && !HELPER.has(w)).map(stem);
  if (!q.length) return false;
  if (!isEnglishLine(text)) return true;                                           // cannot judge: keep the answer
  const said = spokenStems(text, ctx);
  if (q.some(s => said.has(s))) return true;
  if (!isAbstractLine(text, ctx)) return false;
  const topic = new Set();
  for (const w of [...(ctx.products || []), ctx.topic || '', ctx.themeQuery || ''].join(' ').split(/\s+/)) if (norm(w).length >= 3) topic.add(stem(w));
  return q.some(s => topic.has(s));
}

// what the line does on the screen, as a search word ("type Google Vids" → "typing")
const UI_ACTION = [
  [/\btyp(e|ed|ing)\b/, 'typing'], [/\bclick(s|ed|ing)?\b/, 'clicking'], [/\bscroll(s|ed|ing)?\b/, 'scrolling'],
  [/\bpast(e|ed|ing)\b/, 'pasting'], [/\bdrag(s|ged|ging)?\b/, 'dragging'], [/\b(sign|signs|signed|signing) in\b/, 'signing in'],
  [/\bupload(s|ed|ing)?\b/, 'uploading'], [/\bsearch(es|ed|ing)?\b/, 'searching'], [/\bdownload(s|ed|ing)?\b/, 'downloading'],
];
const screenAction = text => (UI_ACTION.find(([re]) => re.test(String(text || '').toLowerCase())) || [])[1] || '';

// does this line belong on a screen? (it names the app, a screen part, a click... or names nothing a camera could film)
function isScreenLine(text, ctx = {}) {
  if (ctx.kind !== 'screen tutorial') return false;
  const lower = String(text || '').toLowerCase();
  // a line about a named person (style.json characters) shows that person, not a screen
  if ((ctx.people || []).some(n => n && new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lower))) return false;
  if (UI_WORD.test(lower) || screenTarget(text, ctx).named) return true;
  return !contentWords(text, ctx).some(x => x.score >= 2);
}

// The content words of a text, in order, each with a score (visual words score higher).
function contentWords(text, ctx = {}) {
  const out = [];
  const seen = new Set();
  walk(text, (raw, pos, starts) => {
    const w = norm(raw);
    if (!w || w.length < 3 || /^\d+$/.test(w) || STOP.has(w) || NONVISUAL.has(w) || FAMILY.has(w) || seen.has(w)) return;
    const proper = ctx.properOk && ctx.properOk.has(w);
    const capped = /^\p{Lu}/u.test(raw.replace(OPEN, ''));
    if (capped && !starts && !proper) return;          // a person's name: not searchable footage
    if (!VISUAL.has(w) && !proper && /(ed|ing|ly)$/.test(w)) return;   // verbs and adverbs
    seen.add(w);
    const score = PEOPLE.has(w) ? 2 : VISUAL.has(w) ? 3 : proper ? 2.5 : 1;
    out.push({ w, pos, score: score + (w.length >= 6 ? 0.3 : 0) });
  });
  return out;
}

// Stock search query + up to 4 alternatives (specific → wide) for one slot.
function keywordsFor(text, ctx = {}) {
  if (isScreenLine(text, ctx)) {                           // a screen tutorial: plain screen words, never a metaphor
    const { main, part } = screenTarget(text, ctx);
    const action = screenAction(text);
    // no app and no screen part found: a plain screen shot, not the bare "on laptop screen"
    const query = (main || (part && part !== 'screen'))
      ? cleanQuery([main, part && part !== 'screen' ? part : '', 'on laptop screen'].filter(Boolean).join(' '), 8)
      : 'computer screen close up';
    // a word of the line itself ("The tool is called Google Vids" → "tool")
    const own = contentWords(text, ctx).map(x => x.w).find(w => !String(main).toLowerCase().split(' ').includes(w) && !HELPER.has(w)) || '';
    // the alternatives say the same spoken words another way ("typing google vids on laptop", "search results on computer screen")
    const alt = addAlts(query, [
      action ? `${action} ${main || part || 'on'} on laptop` : '',
      part ? `${part} on computer screen` : '',
      main && own ? `${main} ${own} on laptop` : '',
      main ? `${main} on computer screen` : '',
      !main && own ? `${own} on laptop screen` : '',
      'laptop screen close up',
      'typing on laptop keyboard',
    ].map(x => cleanQuery(x.replace(/\bon on\b/, 'on'), 8)));
    return { query, alt };
  }
  const words = contentWords(softenForPictures(text), ctx);
  const strong = words.filter(x => x.score >= 2);          // things you can film; else whatever is there
  const byScore = (strong.length ? strong : words).slice().sort((a, b) => b.score - a.score || a.pos - b.pos);
  const top = byScore.slice(0, 3).sort((a, b) => a.pos - b.pos).map(x => x.w);
  const theme = ctx.theme || [];
  let q;
  if (!top.length) q = theme.slice(0, 2);
  else {
    q = top.slice();
    // a story's setting ("amish") always leads, so "wooden floor" finds a farmhouse and not a basketball gym;
    // a tutorial's one-off place word ("kitchen") would only mislead
    if (ctx.kind !== 'screen tutorial' && theme[0] && !q.includes(theme[0])) q.unshift(theme[0]);
  }
  if (!q.length) q = ['nature', 'landscape'];
  const query = cleanQuery(q.slice(0, 5).join(' ')) || 'nature landscape';
  const best = (byScore.find(x => !CONTEXT.has(x.w)) || {}).w || '';      // "night" sets the scene, "barn" is the subject
  // a story's alternatives may lean on its theme ("amish farm"); a tutorial's stay on the words of that line
  const cands = ctx.kind === 'screen tutorial'
    ? [...top.map(w => `${w} close up`), top.length > 1 ? top.slice().reverse().join(' ') : '', best ? `${best} interior` : '', best ? `${best} wide shot` : '']
    : [
      ...altsAround(query, ctx, 3),                               // the line's subject first, never only the setting
      theme[0] && best && theme[0] !== best ? `${theme[0]} ${best}` : '',
      ctx.themeQuery || '',
      best ? `${best} close up` : '',
      theme[0] ? `${theme[0]} landscape` : '',
      top.length ? '' : 'nature landscape',                       // a line that names nothing; "city street" was never on topic
    ];
  return { query, alt: addAlts(query, cands.map(x => cleanQuery(x))) };
}

// The scene part of an image prompt, straight from the narration line (no quotes, so the
// image model does not try to write the words into the picture).
// ---------- picture-safe wording ----------
// Image models and the AI that writes prompts refuse a line about a minor, sex or gore even in a sad story
// ("forced into a marriage at 16 ... wedding night" was refused twice, 27 Nov 2026). For pictures and searches only
// (never the timeline or captions) those words are softened: the picture shows the place and the people, not the act.
const MINOR = '(?:[1-9]|1[0-7]|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)';
const SOFTEN = [
  [new RegExp(`\\b${MINOR}[- ]years?[- ]old\\b`, 'gi'), 'young'],
  [new RegExp(`\\b(?:at|aged|age)\\s+${MINOR}\\b(?![- ]?(?:years|am|pm|o'clock|:))`, 'gi'), 'when young'],
  // "I was only sixteen," (an age), but not "just two months past"
  [new RegExp(`\\b(?:only|just|barely)\\s+${MINOR}\\b(?=\\s*(?:[,.;!?)]|$))`, 'gi'), 'very young'],
  [/\bforced into\b/gi, 'placed in'], [/\bforced to marry\b/gi, 'promised to marry'], [/\bforced marriage\b/gi, 'arranged marriage'],
  [/\b(?:my |our |her |his |the |their )?wedding night\b/gi, 'the evening after the wedding'],
  [/\b(?:rap(?:e|ed|es|ing|ist)|molest\w*|sexual(?:ly)?|sex|naked|nude|undress\w*|bloody|blood|gore|gory)\b/gi, ''],
];
function softenForPictures(text) {
  let s = String(text || '');
  for (const [re, to] of SOFTEN) s = s.replace(re, to);
  return s.replace(/\s{2,}/g, ' ').replace(/\s+([,.;!?])/g, '$1').trim();
}

function basicScene(text, ctx = {}) {
  let t = softenForPictures(String(text || '').replace(/["“”«»]/g, '')).replace(/\s+/g, ' ').trim();
  const w = t.split(' ');
  if (w.length > 40) t = w.slice(0, 40).join(' ');
  t = t.replace(/[\s,;:.!?…—–-]+$/, '');
  if (isScreenLine(t, ctx)) {                              // a screen tutorial: the app's screen, no invented person
    const { main, part } = screenTarget(t, ctx);
    const what = `Close-up of a laptop screen with ${main || 'the app'} open${part && part !== 'screen' ? `, showing the ${part}` : ''}, no people`;
    return t ? `${what}. It shows what this line describes: ${t}.` : `${what}.`;
  }
  const setting = ctx.kind !== 'screen tutorial' && ctx.themeQuery ? ` Setting: ${ctx.themeQuery}.` : '';
  // "I" in a story is the narrator: say who that is (a woman telling about "my husband" is not drawn as a man)
  const who = ctx.narrator && /\b(I|me|my|myself)\b/.test(t) ? ` Main person: ${ctx.narrator}.` : '';
  return t ? `A scene that shows: ${t}.${who}${setting}` : `A quiet establishing shot.${setting}`;
}

module.exports = {
  STOP, VISUAL, PLACES, PEOPLE, UI_WORD, norm, cleanQuery, analyse, contentWords, keywordsFor, basicScene,
  detectProducts, isScreenTutorial, screenTarget, isScreenLine, softenForPictures, isAbstractLine, usesSpokenWords, altsAround, addAlts, ALTS, CONTEXT, sharesSubject, spokenStems, stem,
  isEnglishLine,
};
