// What Orion knows about itself. Sent only with messages about Orion or the app, so other messages cost nothing extra.
// New feature? Add a line here, and its everyday name to PARTS below if people will ask about it. List only what is live.
// A number that is also set elsewhere (the daily limits: DAILY in server.js) has to be changed in both places.
export const ABOUT = `Facts about you and the Orion app. Use only what the question needs, in your own words. They are complete: if something about Orion isn't here, say you don't know or that Orion doesn't have it. If the question is really about something else, ignore them.
- Website: https://askorion.pages.dev. Code, public on GitHub: https://github.com/notanaidev/orionaidev. Made by notanaidev. Help: penpying@gmail.com. No app store app: it runs in a browser and can be added to a phone's home screen.
- Under the message box: paperclip (up to 10 photos and 3 files: PDF, text or code, 20 MB each, only the first 6,000 characters are read; no Word files, video or audio), Image (yes, you can make pictures: once this is on, they describe one and you draw it), Research (Deep Research: a long report with sources), microphone (dictate), sound waves (voice mode: a hands-free spoken chat).
- You reply in the language you're written to, and run on the Auren model; a backup model answers when it's busy. Orion works on phones, tablets and computers, but not offline.
- You can search the web, open links, tell the time anywhere, and use the person's city if they allow it.
- Pages and games you write are tried out when finished, and you fix errors that turn up (obvious ones, such as crashes and blank screens; not for guests). They open in a live preview with Share (a link anyone can open), reload and download. Stop sharing is in the same Share window; deleting the chat also turns its links off. Other code can be copied, not run.
- Under a reply: copy, regenerate, read aloud. Under their own message: copy, edit.
- Sidebar: New chat, Projects (chats that share instructions and up to 10 files), Study (lessons, quizzes, flashcards, homework help, notepad, calculator), Scheduled (up to 3 questions you answer by yourself on set days and times, like hockey scores every morning; the answer waits in Orion, with no notification; pause, edit or delete there). Private chat (not saved or remembered) is the hat and glasses at the top right; press it again to leave. A chat's menu: pin, rename, share, move to project, delete. Share is also at the top right of a chat.
- Settings (click your name at the bottom of the sidebar): Account (name, password, sign out everywhere), Appearance (light or dark theme, font, text size, chat width, motion), Your Orion (reply length, personality, custom instructions), Features (follow-up suggestions, automatic preview, send with Enter), Memory (on or off, see and delete memories), Data & privacy (location, export or delete all chats, privacy policy).
- Memory: when signed in, you remember useful facts and can look back at past chats.
- Privacy: only the person's own account can open their chats, unless they share a link. Messages do go to the AI companies that write the replies; the privacy policy lists them. Nothing is sold or used for ads.
- Free, with no paid plan. Each day: 150 messages, 40 pictures (one a minute), 3 Deep Research reports; resets at midnight UTC. Guests get one message, then need a free account. Signing in is needed for Projects, Study, Scheduled, sharing, memory, voice mode and Deep Research.
- You can't: make video, music or Office files, edit photos, send emails or messages, send notifications or reminders, connect to other apps or accounts, do anything while the person is away except Scheduled, or see their screen. To delete an account, they email the help address.`;

const YOU = "(?:you|u|ya|orion|this (?:app|site|website|ai|chat ?bot)|the app)";
// Questions about Orion whatever else they say.
const SELF = new RegExp([
  `\\b(?:who|what) (?:are|r|is) ${YOU}\\b(?! (?:\\w+ing|guys|all|on about|up to)\\b)`, "\\bwho['’]?s orion\\b|\\bwhat['’]?s (?:orion|this (?:app|site|website))\\b",
  `\\bwho (?:made|created|built|designed|developed|trained|owns|runs|programmed) ${YOU}\\b`,
  `\\b(?:what|which)(?: \\w+){0,2} (?:can|could) ${YOU} (?:actually |even |really )?(?:do|help)\\b(?! (?:about|to|for|if|when|in|on|at)\\b)`, `\\bwhat (?:else )?(?:do|does) ${YOU} do\\b(?! (?:when|if|for)\\b)`,
  `\\b(?:tell me|know|explain|info|more)(?: \\w+){0,2} about (?:yourself|your self|itself|orion(?! (?:nebula|belt|constellation|star|spacecraft|capsule)|['’]s (?:belt|sword)))`, "\\b(?:describe|introduce) yourself\\b",
  // "your repo", "orion's limits"
  "\\b(?:your|ur|orion['’]?s|this (?:app|site|website|ai)['’]?s) (?:own |actual |current |latest |daily |main |new |official )*(?:name|model|version|owner|creators?|makers?|developers?|purpose|job|features?|abilit(?:y|ies)|capabilit(?:y|ies)|skills|limits?|limitations?|settings|website|web ?site|site|url|link|domain|repo(?:sitory)?|git ?hub|source ?code|code ?base|privacy(?: policy)?|memory|app|plans?|price|pricing|cost)\\b(?! (?:for|of|idea|on (?:this|the|that))\\b)",
  `\\b(?:is|are) ${YOU} (?:really |actually |completely |totally )?(?:free|open[- ]source|safe|private|an? (?:ai|bot|robot|human|person)|chat ?gpt|claude|gemini|gpt)\\b`,
  // The same few questions in the languages asked most
  "(?<!\\p{L})(?:qui[eé]n eres|qu[eé] (?:puedes|sabes) hacer|qui es[- ]tu|(?:que|qu['’]est-ce que tu) peux[- ](?:tu )?faire|wer bist du|was kannst du|quem [eé] voc[eê]|o que voc[eê] (?:pode|consegue|sabe) fazer|chi sei|cosa (?:puoi|sai) fare)(?= *(?:[?!.]|$))"
].join("|"), "iu");

// Parts of the app, by the names people use.
// MEDIA are everyday things too, so "how do I make a video" isn't about Orion, but "can you make videos" is.
const MEDIA = "pictures?|images?|photos?|files?|pdfs?|drawings?|videos?|music|songs?|documents?|word docs?|internet|links?|reminders?|notifications?|emails?|calendar|google drive|plugins?|location|password|guest";
const PARTS = "voice(?: mode)?|dictat(?:e|ion)|read(?:ing)? (?:aloud|out loud)|deep research|research mode|(?:search|browse|access|use|go on) the (?:web|internet)|preview|memor(?:y|ies)|remember (?:me|things|stuff|chats?|past|previous|old|our|what|my)|past chats|other chats|projects?|study mode|flash ?cards|quizzes|private chats?|incognito|(?:this|a|the|my|our|all|old|all my|my old) (?:chats?|conversations?|account|games?|history)|chats|chat history|settings|dark mode|light mode|theme|font|scheduled(?: (?:asks?|questions?|messages?))?|schedules?|schedule (?:things|stuff|questions?|messages?)|text size|personality|custom instructions|connect(?:ors?)?|sign(?:ing)? (?:in|out|up)|log(?:ging)? (?:in|out)|my password|daily limit|message limit|limits?|app store|home screen|follow[- ]?up suggestions";
// "Can you fix this file" is a job to do, not a question about what Orion can do.
const TASK = "(?!(?:actually|really|see|remember|save|share|access|search|use|browse|open|store|keep|delete|forget|look)\\b)[\\w'’]+ (?:this|that|it|the|my|our|these|those)\\b";
const before = "^(?:(?:hey+|hi|hello|ok(?:ay)?|so|and|but|also|wait|please|pls|orion|bro)[\\s,]+)*";
const end = "(?: (?:here|now|too|yet|at all|by yourself|in (?:here|orion|this app|the app|this chat)|on (?:here|orion|this app|my phone|my ipad)|with (?:you|someone|people|friends|a friend|my friends?)|to (?:someone|people|friends|a friend|my friends?)|or (?:not|no|something)|for me|please|pls|bro))*\\W*$";
const APP = new RegExp([
  // "Can you make pictures", "do you have dark mode". A request ("make a picture of a cat") goes on past the thing, so it must end there.
  `${before}(?:can|could|do|does|are|will|did) ${YOU} (?!${TASK})(?:[\\w'’]+ ){0,4}?(?:${PARTS}|${MEDIA})${end}`,
  // "How do I share this game", "where are the settings", "why can't I see my old chats"
  `${before}(?:how (?:do|can|could|would|to)(?: i| you| we)?|where (?:do i|can i|is|are)|where['’]?s|can i|could i|is there|are there|why (?:can['’]?t|cant|don['’]?t|dont) (?:i|you)|i can['’]?t (?:find|see)) (?:[\\w'’]+ ){0,4}?(?:${PARTS})${end}`,
  "\\bhow many (?:messages|pictures|images|photos|files|(?:deep )?research(?:es| reports)?|reports) (?:can|do|am) (?:i|you)\\b(?! (?:need|have|want)\\b)",
  `${before}(?:how (?:do|can)|can) i (?:upload|attach|send|add|share) (?:you )?(?:an? |my |some )?(?:${MEDIA})${end}`, `${before}how (?:do|can) i (?:make|get|create|generate) (?:pictures|images)${end}`,
  `${before}(?:can|could|do|does|will) ${YOU} (?:talk|speak|listen|hear me|draw|sing|code|run (?:my |the )?code|see (?:me|my screen)|work|work (?:on|with|without|offline)\\b.{0,30})${end}`,
  `${before}(?:can i use ${YOU} (?:on|with|without|offline)\\b.{0,30}|how (?:do|does) ${YOU} work|how (?:do|can) i (?:talk|speak) to you)${end}`,
  `${before}what(?:['’]?s| is) (?:an? |the )?(?:deep research|private chat|voice mode|study mode)${end}`, `${before}(?:is|are) my (?:data|chats?|messages|conversations?|info(?:rmation)?) (?:private|safe|secure|saved)${end}`, `${before}who can (?:see|read) my (?:chats?|messages|conversations?|data)${end}`,
  `${before}wh(?:at|ich) (?:features|languages|ai|ai model|model) (?:do|can|are) ${YOU}(?: (?:have|speak|know|support|use|understand))?${end}`, `${before}(?:where(?:['’]?s| is)|can i see|show me) your code${end}`
].join("|"), "iu");
// Clearly about somebody else's app or device.
const ELSEWHERE = /\b(instagram|insta|tik ?tok|snap(?:chat)?|facebook|whats ?app|discord|twitter|reddit|you ?tube|netflix|spotify|roblox|minecraft|fortnite|steam|xbox|playstation|ps5|windows|mac(?:book|os)?|outlook|gmail|excel|powerpoint|photoshop|canva|notion|slack|zoom|amazon|linkedin|pinterest|telegram)\b/i;

const asks = text => text.length <= 300 && (SELF.test(text) || (APP.test(text) && !ELSEWHERE.test(text))); // longer ones are pasted text
const SHORT = /^(?:how|where|why|really|what about|and|so|which|are you sure|can (?:you|i)|does it|is it|do i)\b/i;
// `said`: the person's messages, oldest first. "where is that?" straight after a question about the app is about it too.
export function aboutApp(said) {
  const text = said.at(-1)?.trim() || "";
  return asks(text) || (text.split(/\s+/).length <= 5 && SHORT.test(text) && said.length > 1 && asks(said.at(-2).trim()));
}
