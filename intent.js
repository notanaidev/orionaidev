// Decides from the words of a message what kind of request it is.

// Words that only ever mean programming, so one is enough.
const CODE_WORD = /```|\b(coding|html|css|javascript|typescript|golang|sql|regex|debug(ging)?|stack ?trace|refactor|leetcode|luau|node\.?js|source code)\b|\b(c\+\+|c#)|(?<!\b(ball|burmese|pet|monty) )\bpython\b|\bjava\b(?! (beans?|coffee|chips?|island|sea))|\bin (react|rust|lua|swift|kotlin)\b|\breact (app|component|hook|native|router)\b/i;
// "Make me a snake game", "build a simple budget app". Up to four words may sit between the verb and the thing.
const BUILD_APP = /\b(make|build|create|code|program|develop|design)\s+(?:(?!about|for|with|using|to\b)[\w'-]+\s+){0,5}?(game|app|website|web ?page|landing page|chat ?bot|calculator|browser extension)s?\b(?! (night|day|plan|idea|ideas|night|party|snacks?))/i;
// "write a function that…", "fix this script". Not scripts and programs for people.
const WRITE_CODE = /\b(write|make|create|build|fix|run|explain)\s+(?:me\s+)?(?:a|an|the|this|my|some)?\s*(function|script|program|code|algorithm)\b/i;
const FOR_PEOPLE = /\b(movie|film|play|skit|scene|video|podcast|speech|wedding|workout|training|fitness|exercise|rec|school|tv|television|loyalty|(zip|area|dress|promo|postal|discount|qr|error|door|building|tax) code)\b/i;

export const isBuild = text => BUILD_APP.test(text);
export const isCoding = text => CODE_WORD.test(text) || BUILD_APP.test(text) || (WRITE_CODE.test(text) && !FOR_PEOPLE.test(text));
// "Add sound", "it's broken": a change to code Orion wrote in its last two replies, in words that don't mention code.
const EDIT = /\b(add|change|fix|make|remove|delete|replace|rename|move|update|improve|continue|finish|keep going|go on|longer|bigger|smaller|faster|slower|harder|easier|rewrite|convert|optimi[sz]e|code|bugs?|errors?|broken|crash(es|ed)?|(not|isn['’]?t|doesn['’]?t|don['’]?t|won['’]?t|stopped) (?:it |this |that )?(work|load|start|run|show)(ing|s)?)\b/i;
export const editsCode = messages => EDIT.test(messages.at(-1)?.text || "") &&
  messages.slice(0, -1).filter(m => m.role === "assistant").slice(-2).some(m => m.text.includes("```"));

// Questions worth a moment of thinking first: maths, logic and careful decisions.
const HARD = /\b(solve|prove|proof|calculate|equation|integral|derivative|probability|riddle|puzzle|logic|step[- ]by[- ]step|think (hard|carefully)|pros and cons|trade-?offs?|how many .{0,60}\b(if|left|each|total)|word problem)\b|\d\s*[-+*\/×÷^]\s*\d.*[-+*\/×÷^=]/i;
export const isHard = text => HARD.test(text);

// BC and Alberta stopped changing their clocks in 2026. Devices and servers with older time zone data are an hour off there
// in winter, so their fixed offsets are used (the sign is reversed in these names).
const FIXED = { "America/Vancouver": "Etc/GMT+7", "America/Edmonton": "Etc/GMT+6" };
// The date where the user is ("Fri, 25 Dec 2026"); the server's own clock is UTC, which is already tomorrow in a Canadian evening.
export function dateIn(timeZone, options = { weekday: "short", day: "2-digit", month: "short", year: "numeric" }, now = new Date()) {
  try { return new Intl.DateTimeFormat("en-US", { ...options, timeZone: FIXED[timeZone] || timeZone || "UTC" }).format(now); }
  catch { return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(now); } // not a real time zone
}

// "What time is it right now" is answered from the clock; "what time is the game today" still needs a search.
export const asksClock = text => /^\W*what(['’]?s| is)? (the )?(current )?(time|date|day)( is it)?( in [\p{L} ,.'-]+?)?( (right )?now| today)?\W*$/iu.test(text);

const CLOCK = { weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" };
export const clockNote = (timeZone, now = new Date()) =>
  `You have a clock. It reads ${dateIn(timeZone, CLOCK, now)}${timeZone ? "" : " UTC"}, the user's local time, and it is exact. When they ask the time or date, or ask you to check it again, ` +
  "answer with it: no search, no UTC offset. Any earlier reply in this chat saying you can't check the time, or giving another time, was wrong. " +
  "For the time anywhere else, call get_time: never work it out yourself. Otherwise don't mention the time.";

// Exact times for the time zones a model asked for (Europe/Rome). Models are good at naming the zone and bad at the arithmetic.
export function timesIn(args, now = new Date()) {
  const zones = [...new Set(String(args).match(/[A-Za-z_]+\/[A-Za-z_/+\-0-9]+/g))].slice(0, 12)
    .filter(zone => { try { return !!new Intl.DateTimeFormat("en-US", { timeZone: zone }); } catch { return false; } });
  return zones.length ? "Exact times right now: " + zones.map(zone => `${zone.split("/").pop().replace(/_/g, " ")} (${zone}): ${dateIn(zone, CLOCK, now)}`).join("; ") + ". Just say these; don't show the zone names."
    : "The time there couldn't be looked up. Say so and ask which city they mean.";
}

// Search engines answer "the last Stanley Cup" with old pages unless the query says when now is, so the date is added:
// the full date for today's things, otherwise the year (and last year's until March, when most yearly events haven't happened yet).
const TODAY = /\b(today|tonight|right now|now|this (morning|afternoon|evening)|weather|forecast|yesterday)\b/i;
const DATED = /\b(1[89]|20)\d{2}\b/;
const HISTORY = /\b(first|ever|original(ly)?|history|historical|invent(ed|or)|founded|founder|born|died|ancient|war|century|all[- ]time|used to|back in)\b/i;
export function freshQuery(query, timeZone, now = new Date()) {
  if (DATED.test(query) || HISTORY.test(query)) return query;
  if (TODAY.test(query)) return `${query} ${dateIn(timeZone, { month: "long", day: "numeric", year: "numeric" }, now)}`;
  const [month, year] = dateIn(timeZone, { month: "numeric", year: "numeric" }, now).split("/").map(Number);
  return `${query} ${month <= 3 ? `${year - 1} ${year}` : year}`;
}

// A scheduled ask repeats, so it's about that day. Scores are about the last games played: in the morning those were yesterday's.
export const scheduledQuery = (question, timeZone, now = new Date()) =>
  `${question} ${dateIn(timeZone, { month: "long", day: "numeric", year: "numeric" }, /\b(scores?|results?|won|recaps?|highlights)\b/i.test(question) ? new Date(now - 12 * 3600 * 1000) : now)}`;

// ---- Does it need a web search before answering? ----
// Only yes when that's clear. Anything else goes to the model, which can still search by itself.
// Questions about Orion or the person asking: the web can't know, and finds other things called Orion.
const ABOUT_US = /\b(?:who|what|how)(?:['’]?s| is| are|['’]?re| r| am| was| were) (?:you|u|orion|i|we)\b(?! (?:guys|all)\b)(?: (?:doing|feeling|really|exactly|called|today|tonight|right now|this (?:morning|evening|week)))*|\b(?:who|what (?:company|team|person)) (?:made|created|built|designed|developed|trained|owns|runs|programmed) (?:you|u|orion)\b|\bwhat(?:['’]?s| is| are) your (?:current |latest )?(?:name|model|version|owner|creator|maker|purpose|job)\b|\b(?:what|which) (?:(?:ai|language|current|version) )*model (?:are you|do you (?:use|run on)|is this)(?: (?:running|using|based)(?: on)?)?\b|\bwho (?:is|are) your (?:owner|creator|maker|developer|boss|ceo)\b/gi;
const FILLER = /\b(?:hey+|hi+|hello|yo|ok(?:ay)?|so|and|but|please|pls|orion|bro|man|then|tell me|wait|btw|actually|really|exactly|again|even|like)\b/gi;
export const aboutOrion = text => text.search(ABOUT_US) >= 0 && !/[\p{L}\p{N}]/u.test(text.replace(ABOUT_US, " ").replace(FILLER, " "));

// Phrases that hold a search word without asking about anything current.
const NOT_CURRENT = /\b(?:(?:good|bad|great|big|amazing|exciting|some|have|got) news\b(?! (?:sites?|apps?|about|on))|under the weather|(?:electric(?:al)?|ocean|direct|alternating) currents?|as a result|at all costs?)\b|\b(?:can|could|would|will) you (?:please )?|\b(?:tell|show|give|get|find|remind|update|help) (?:me|us)\b|\bfor me\b|\b(?:i|we)(?:['’]?d)? (?:want|need|like|wanna)(?: to)? (?:know|find out|see)\b|\bi(?:['’]?m| am)? (?:wonder(?:ing)?|curious)\b/gi;
// Always current, whoever is asking.
const SURELY = /\b(latest|newest|news|weather|forecast|standings|league table|breaking|who(?:['’]?s| is| are)? (?:won|winning|playing)|who(?:['’]?s| is| are) the (?:current |new |latest )?(?:[\p{L}'’-]+ ){0,3}(?:captain|manager|coach|ceo|president|prime minister|owner|king|queen|mayor|champions?)|(?:stock|share|bitcoin|gas|gold) prices?|price of|scores? of|release dates?|(?:buy|sell|invest in) .{0,40}\b(?:stocks?|shares|crypto|bitcoin)|my (?:local )?(?:mp|mpp|mla|mayor|governor|senator|congress(?:man|woman)|councill?or|representative)|look (?:it |this |that )?up|search (?:for|the web|online|up)|google)\b/iu;
// Often current, but not in a message about the person's own life or a piece of writing.
const MAYBE = /\b(who(?:['’]?s| is| are)|current(?:ly)?|recent(?:ly)?|right now|today(?:['’]?s)?|tonight|yesterday|this (?:week|month|year|season)|scores?|results?|won|winners?|captain|manager|coach|ceo|president|prime minister|owner|prices?|costs?|stocks?|release[ds]?|transfers?|signed|rank(?:ing|ings|ed)?|squad|lineup|fixtures?|schedule|20[2-3]\d)\b/i;
const PERSONAL = /\b(i|i['’](?:m|ve|ll|d)|im|ive|my|me|mine|we|our)\b/i;
// "Write a poem about today", "translate this": made from the words given, unless it's about the news.
const WRITING = /^\W*(?:(?:hey|hi|ok|orion|please|now)\W+)*(?:write|rewrite|draft|compose|translate|proofread|paraphrase|summari[sz]e|shorten|rephrase|correct|edit|fix|make|create|design|plan|brainstorm|suggest|imagine|pretend|roleplay|continue|define)\b/i;
const NEWSY = /\b(latest|newest|news|recent|look (?:it |this |that )?up|search|google)\b/i;
const MEANING = /^\W*what(?:['’]?s| is) an? [\p{L}'’-]+\W*$|\d\s*[*×÷+]\s*\d|\b(?:what (?:does|do|is meant by)\b.*\bmean|meaning of|definition of|synonyms?|difference between|who(?:['’]?s| is| are) the (?:main character|protagonist|villain|hero|author|narrator|(?:god|goddess|father|mother|patron saint) of))\b/iu;
const PAST = /\b(first|original(?:ly)?|in history|invent(?:ed|or)|founded|founder|born|ancient|century)\b/i;
export function needsSearch(text) {
  if (asksClock(text)) return false;
  const t = text.replace(ABOUT_US, " ").replace(NOT_CURRENT, " ");
  if (WRITING.test(t)) return NEWSY.test(t) && !(PERSONAL.test(t) || /["“”\n]/.test(t));
  if (SURELY.test(t) && !PAST.test(t)) return true;
  return MAYBE.test(t) && !PERSONAL.test(t) && !MEANING.test(t) && !PAST.test(t) && !isHard(t);
}

// ---- Does it ask to see pictures that already exist? ----
// "Show me photos of snow leopards", "what does a quokka look like". Anything unclear goes to the model, which can ask for photos when it searches.
const PIC = "(?:pictures?|pics?|photos?|photographs?|images?)(?! (?:frame|editor|editing|book|album|format|size|quality|gallery|viewer|generator|model|ideas?|prompts?|file)s?\\b)";
const SHOW = new RegExp(`\\b(?:show|find|get|give|see|look up|search (?:for )?|google|pull up|want|need)\\b(?: [\\w'’-]+){0,6}? ${PIC}(?= (?:of|from|showing|with)\\b|(?: (?:please|pls|from|on) ?.*)?\\W*$)`, "i");
const PICS_OF = new RegExp(`^\\W*(?:(?:hey|hi|ok|orion|please|can i have|some|an?|more|real|actual|good|nice|the)\\W+)*${PIC} of\\b`, "i");
const LOOKS = /\b(?:what|how) (?:do|does|did) (?!(?:an? |the )?(?:good|bad|typical|ideal|perfect|normal|average|healthy|life|code)\b)(?:[\p{L}\p{N}'’-]+ ){1,7}?looks?(?: like)?(?: (?:now|today|in real life|irl))?\W*$|\bshow me (?:what|how) .{2,60} looks?(?: like)?\W*$/iu;
// Making or changing a picture, and the person's own ones.
const NOT_PHOTOS = /\b(draw|paint|sketch|make|made|generate|create|design|edit|crop|resize|convert|compress|upload|describe|caption|take|taking|took|write|print|my|mine|our|your|yourself|you look|this|these|those|big picture)\b|^\W*how (?:do|can|to|would) (?:i|you|we)?\b.*\b(?:find|get|see|show)\b/i;
const FROM_WEB = /\b(web|internet|online|google|real|actual|search|find|look up)\b/i;
// `drawing`: Orion's own pictures are switched on, so only a clear ask for real ones counts.
export const wantsPhotos = (text, drawing = false) => text.length <= 200 && !NOT_PHOTOS.test(text) &&
  (SHOW.test(text) || PICS_OF.test(text) || LOOKS.test(text)) && (!drawing || FROM_WEB.test(text));
// "Can you show me some photos of snow leopards please" -> "snow leopards"
export const photoTopic = text => (text.match(/\b(?:pictures?|pics?|photos?|photographs?|images?) of (.+)/i)?.[1] ||
  text.match(/\b(?:what|how) (?:do|does|did) (.+?) looks?\b/i)?.[1] || text.match(/\bshow me (?:what|how) (.+?) looks?\b/i)?.[1] ||
  text.replace(/^.*?\b(?:show|find|get|give) (?:me |us )?(?:some |an? |the )?/i, "").replace(/\b(?:pictures?|pics?|photos?|photographs?|images?)\b.*$/i, ""))
  .replace(/\b(?:please|pls|for me|from the (?:web|internet)|online|on google)\b/gi, " ").replace(/[?!.\s]+$/, "").replace(/\s+/g, " ").trim() || text.slice(0, 200);
