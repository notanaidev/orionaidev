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
