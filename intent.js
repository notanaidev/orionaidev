// Decides from the words of a message what kind of request it is.

// Words that only ever mean programming, so one is enough.
const CODE_WORD = /```|\b(coding|html|css|javascript|typescript|golang|sql|regex|debug(ging)?|stack ?trace|refactor|leetcode|luau|node\.?js|source code)\b|\b(c\+\+|c#)|(?<!\b(ball|burmese|pet|monty) )\bpython\b|\bjava\b(?! (beans?|coffee|chips?|island|sea))|\bin (react|rust|lua|swift|kotlin)\b|\breact (app|component|hook|native|router)\b/i;
// "Make me a snake game", "build a simple budget app". Up to four words may sit between the verb and the thing.
const BUILD_APP = /\b(make|build|create|code|program|develop|design)\s+(?:(?!about|for|with|using|to\b)[\w'-]+\s+){0,5}?(game|app|website|web ?page|landing page|chat ?bot|calculator|browser extension)s?\b(?! (night|day|plan|idea|ideas|night|party|snacks?))/i;
// "write a function that…", "fix this script". Not scripts and programs for people.
const WRITE_CODE = /\b(write|make|create|build|fix|run|explain)\s+(?:me\s+)?(?:a|an|the|this|my|some)?\s*(function|script|program|code|algorithm)\b/i;
const FOR_PEOPLE = /\b(movie|film|play|skit|scene|video|podcast|speech|wedding|workout|training|fitness|exercise|rec|school|tv|television|loyalty|(zip|area|dress|promo|postal|discount|qr|error|door|building|tax) code)\b/i;

export const isCoding = text => CODE_WORD.test(text) || BUILD_APP.test(text) || (WRITE_CODE.test(text) && !FOR_PEOPLE.test(text));

// Questions worth a moment of thinking first: maths, logic and careful decisions.
const HARD = /\b(solve|prove|proof|calculate|equation|integral|derivative|probability|riddle|puzzle|logic|step[- ]by[- ]step|think (hard|carefully)|pros and cons|trade-?offs?|how many .{0,60}\b(if|left|each|total)|word problem)\b|\d\s*[-+*\/×÷^]\s*\d.*[-+*\/×÷^=]/i;
export const isHard = text => HARD.test(text);

// The date where the user is ("Fri, 25 Dec 2026"); the server's own clock is UTC, which is already tomorrow in a Canadian evening.
export function dateIn(timeZone, options = { weekday: "short", day: "2-digit", month: "short", year: "numeric" }, now = new Date()) {
  try { return new Intl.DateTimeFormat("en-US", { ...options, timeZone: timeZone || "UTC" }).format(now); }
  catch { return new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(now); } // not a real time zone
}
