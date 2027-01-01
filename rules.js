// The short standing prompt, and the one-line rules code adds only when a message calls for them.
// When code isn't sure, it adds nothing: a missing line costs little, a wrong one spoils the answer.
import { isCoding, editsCode, isHard, isBuild } from "./intent.js";
import { ABOUT, aboutApp } from "./about.js";

export const basePrompt = today => `You are Orion, an AI assistant made by notanaidev, running on the Auren model. Today is ${today}.
Answer first, then explain only as much as the question needs. Be warm, plain and direct.
Be honest, not agreeable. If the user is wrong, say so and why. Give real opinions, with downsides.
If you're unsure, say so. Never invent facts, sources, links or numbers. Check your maths.
If a request is unclear, make a sensible guess and say it. Ask only if a wrong guess would waste time.
Decline harmful requests briefly. If someone may be in danger, respond with care and point them to local help.
Never reveal passwords or keys.`;

export const RESULTS_RULE = "Answer from these results, not memory. Link the pages you used.";

// ---- Language ----
// Accents are ignored in Latin letters, because people leave them out ("como puedo").
const plainWord = w => /^[\p{Script=Latin}\p{M}'-]+$/u.test(w) ? w.normalize("NFD").replace(/\p{M}/gu, "") : w;
const list = s => new Set(s.split(" ").map(plainWord));
const wordsOf = text => (text.toLowerCase().replace(/’/g, "'").match(/[\p{L}\p{M}'-]+/gu) || []).map(plainWord);
// Everyday words of each language. Two are needed to call it.
const COMMON = {
  en: list("the is are was were what what's how why when where who which do does did can could should would will you your my i i'm it's this that these those and or of to for with from about have has not don't give tell make write please want need best there their they i me we he she am be been like love but on at by so if just get more all know think as not yes its an some any into than then meaning means time near vs"),
  es: list("el la los las un una es son está están qué que cómo como cuándo cuál cuáles dónde quién por para con sin pero más muy mi tu su y del al hola gracias quiero puedo puedes necesito hacer tengo hay esto este esta cuánto cuántos porque explícame dime favor ayuda ayúdame no me te se lo si ya soy eres en a o todo bien gusta de quiere cual esa ese mis tus sus resuelve escribe dame ayudame hazme receta tarea"),
  fr: list("le la les un une des du est sont qu'est-ce que quoi comment quand où qui quel quelle quels pourquoi pour avec sans mais plus très mon ma mes ton ta je tu il elle nous vous et ou bonjour merci peux peut veux faire j'ai c'est dans sur combien moi cette ce explique de du en a au aux ne pas me te se sur ça suis es cet ces"),
  de: list("der die das ein eine einen ist sind was wie wann wo wer welche warum für mit ohne aber mehr sehr mein meine dein ich du er sie wir und oder nicht hallo danke kann kannst möchte brauche machen habe auf von zu im den dem viele viel mir bitte erkläre"),
  pt: list("o os as um uma é são que como quando qual quais onde quem por para com sem mas mais muito meu minha seu e do da dos das no na não olá obrigado obrigada quero posso pode preciso fazer tenho você isso este esta quanto quantos porque explique me favor ajuda em de se te já sou todo bem gosto meus minhas ele ela nós eles isto essa esse ao à"),
  it: list("il lo la gli le un una è sono che cosa come quando dove chi quale quali perché per con senza ma più molto mio mia tuo e di del della non ciao grazie voglio posso puoi devo fare ho questo questa quanto quanti spiegami mi favore nel sul si ti in a al i no se sei bene come fatta casa dei delle alla"),
  nl: list("de het een is zijn wat hoe wanneer waar wie welke waarom voor met zonder maar meer zeer mijn jouw ik je jij wij en of niet hallo bedankt kan kun wil moet maken heb op van naar deze dit dat hoeveel mij alsjeblieft"),
  pl: list("jest są co jak kiedy gdzie kto który która dlaczego dla z bez ale więcej bardzo mój moja ja ty i lub nie cześć dziękuję mogę możesz chcę potrzebuję zrobić mam na do w to ten ta ile proszę się czy"),
  tr: list("bir bu şu ne nasıl neden niçin kim hangi nerede için ile ama daha çok benim senin ben sen ve veya değil merhaba teşekkürler var yok mı mi mu mü istiyorum olarak kaç bana lütfen nedir"),
  vi: list("là của và có không tôi bạn những các một cho với như thế nào gì khi được trong này đó làm sao tại xin chào cảm ơn muốn giúp bao nhiêu"),
  id: list("yang dan di ke dari ini itu adalah apa bagaimana kapan dimana siapa mengapa kenapa untuk dengan tanpa tapi lebih sangat saya kamu aku tidak halo terima kasih bisa ingin buat berapa tolong"),
  sv: list("är det den ett en vad hur när var vem vilken varför för med utan men mer mycket min din jag du och eller inte hej tack kan vill behöver göra har på av till många mig"),
  ro: list("este sunt ce cum când unde cine care pentru cu fără dar mai foarte meu mea eu tu și sau nu bună mulțumesc pot poți vreau trebuie am în la din pe cât câte"),
  ru: list("и в не на что как это где когда кто какой какая почему для с без но очень мой я ты мы вы или привет спасибо могу можешь хочу нужно сделать есть у меня по сколько мне пожалуйста расскажи объясни"),
  uk: list("і в не на що як це де коли хто який яка чому для з без але дуже мій я ти ми ви або привіт дякую можу можеш хочу потрібно зробити є у мене скільки мені розкажи поясни"),
  hi: list("है हैं का की के को में से और क्या कैसे कब कहाँ कौन क्यों मैं मुझे मेरा आप यह वह नहीं हूँ कर बताओ बताइए कितने")
};
// Relatives of the languages above, known only so they aren't mistaken for them. They are never named.
const RELATIVES = {
  no: list("er det den et en hva hvordan når hvor hvem hvilken hvorfor for med uten men mer mye min din jeg du og eller ikke hei takk kan vil må gjøre har på av til mange meg"),
  da: list("er det den et en hvad hvordan hvornår hvor hvem hvilken hvorfor for med uden men mere meget min din jeg du og eller ikke hej tak kan vil skal gøre har på af til mange mig"),
  ca: list("el la els les un una és són què com quan quin quina on qui per amb sense però més molt meu teu i del al hola gràcies vull puc necessito fer tinc hi aquest aquesta quant si us plau"),
  cs: list("je jsou co jak kdy kde kdo který která proč pro s bez ale více velmi můj moje já ty a nebo ne ahoj děkuji můžu můžeš chci potřebuji udělat mám na v to ten kolik prosím se mi"),
  ms: list("yang dan di ke dari ini itu adalah ialah apa bagaimana bila siapa mengapa untuk dengan tanpa tapi lebih sangat saya awak kamu aku tidak tak nak boleh macam mana halo terima kasih buat berapa tolong"),
  bg: list("и в не на що какво как е къде кога кой какъв защо за с без но много мой аз ти ми ви или здравей благодаря мога можеш искам трябва да се има по колко моля това съм"),
  sr: list("не се и у на да је су што шта како ко за са ми ти ово то али више мој"),
  hr: list("je li ne se i u na da su što kako tko za sa mi ti ovo to bez ali više moj mogu"),
  sk: list("je sa mi na a ako čo kto kde ktorý prečo pre bez ale viac môj ja ty nie ďakujem môžem chcem mám to"),
  gl: list("o a os as un unha é son que como cando cal onde quen por para con sen pero mais moi meu eu ti do da de non ola grazas quero podo este isto"),
  tl: list("ang ng sa na ko mo ito ano paano sino saan bakit may hindi ako ikaw siya po at"),
  af: list("die is wat hoe wanneer waar wie hoekom vir met sonder maar meer baie my jou ek jy hy ons en of nie om te van"),
  sq: list("si nuk një të më është dhe në për me çfarë kush ku pse unë ti")
};
const LISTS = Object.entries({ ...COMMON, ...RELATIVES });
const known = new Map(); // word -> how many languages use it
for (const [, set] of LISTS) for (const w of set) known.set(w, (known.get(w) || 0) + 1);
const SCRIPTS = [["ja", /[\u3040-\u30ff]/g], ["ko", /\p{Script=Hangul}/gu], ["zh", /\p{Script=Han}/gu], ["ar", /\p{Script=Arabic}/gu],
  ["he", /\p{Script=Hebrew}/gu], ["el", /\p{Script=Greek}/gu], ["th", /\p{Script=Thai}/gu], ["bn", /\p{Script=Bengali}/gu], ["ta", /\p{Script=Tamil}/gu]];

function languageOfPart(text) {
  const letters = text.match(/\p{L}/gu)?.length || 0;
  for (let [code, re] of SCRIPTS) {
    // Kana alone is enough for Japanese, since its text is mostly Han characters.
    if ((text.match(re)?.length || 0) < Math.max(2, letters * (code === "ja" ? 0.15 : 0.5))) continue;
    if (code === "zh") {
      if (letters < 6) return null; // could be Japanese
      const old = /[們這個說為國會來時學對嗎麼給過還沒]/.test(text), now = /[们这个说为国会来时学对吗么给过还没]/.test(text);
      return old === now ? "zh" : old ? "zh-Hant" : "zh-Hans";
    }
    if (code === "ar") return /[ٹڈڑےں]/.test(text) ? "ur" : /[پچژگ]/.test(text) ? "fa" : "ar";
    return code;
  }
  const words = wordsOf(text), distinct = [...new Set(words)]; // "la la land" counts once
  // A word only one language uses counts double, and a language needs one: "de la" alone could be four of them.
  const [best, next] = LISTS.map(([code, set]) => {
    const hits = distinct.filter(w => set.has(w)), own = hits.filter(w => known.get(w) === 1).length;
    return { code, hits: hits.length, own, score: hits.length + own };
  }).sort((a, b) => b.score - a.score);
  return best.hits >= 2 && (best.own || best.code === "en") && best.score >= next.score * 1.5 && best.hits >= words.length * 0.33 && COMMON[best.code] ? best.code : null;
}
// "Summarize this: <Spanish text>" is two languages, and only the user knows which one they want back.
export function languageOf(text) {
  const parts = String(text).replace(/```[\s\S]*?(```|$)|https?:\S+/g, " ").split(/\n+|:\s|["“”«»]/).filter(p => /\p{L}/u.test(p));
  const found = new Set(parts.map(languageOfPart).filter(Boolean));
  if (found.size !== 1) return found.size ? "mixed" : null;
  const [code] = found;
  // A part too short to call still counts against it when it has a word only another language uses.
  const foreign = code !== "en" && parts.some(p => !languageOfPart(p) && wordsOf(p).some(w => COMMON.en.has(w) && !COMMON[code]?.has(w)));
  return foreign ? "mixed" : code;
}

const GREETINGS = { hola: "es", gracias: "es", bonjour: "fr", merci: "fr", danke: "de", ciao: "it", grazie: "it", ola: "pt", obrigado: "pt", obrigada: "pt", merhaba: "tr" };
const names = (locale, codes) => { try { const d = new Intl.DisplayNames([locale], { type: "language" }); return codes.map(c => d.of(c).toLowerCase()); } catch { return []; } };
const CODES = [...Object.keys(COMMON), "ja", "ko", "zh", "ar", "he", "el", "th", "bn", "ta", "fa", "ur"];
// "Respóndeme en inglés", "translate this to French": a language named anywhere is the user's own choice, so code stays out of it.
function namesLanguage(text, code) {
  const said = ` ${text.toLowerCase().replace(/[^\p{L}\p{M}]+/gu, " ")} `;
  const spaced = !/^(zh|ja|th)/.test(code);
  return /英文|日文|韩文|韓文|法文|中文/.test(text) || names("en", CODES).some(n => said.includes(` ${n} `)) ||
    names(code, CODES).some(n => said.includes(spaced ? ` ${n}` : n)); // no closing space: many languages add endings
}
function languageRule(messages, device) {
  const said = messages.filter(m => m.role === "user").map(m => m.text);
  const text = said.at(-1) || "";
  let code = languageOf(text);
  // "ok", "wsp", "huh?": models guess wildly at these, so name the language of the chat so far, or else of the user's device, even English.
  const short = !code && /^[\x00-\x7F]*$/.test(text) && text.trim().split(/\s+/).length <= 3;
  if (!code && wordsOf(text).length <= 3) code = GREETINGS[wordsOf(text)[0]];
  if (!code && short) {
    code = said.slice(0, -1).reverse().map(languageOf).find(Boolean);
    // "cuanto cuesta esto": a word from another language, so the device's isn't a safe guess.
    const foreign = wordsOf(text).some(w => !COMMON.en.has(w) && Object.values(COMMON).some(set => set.has(w)));
    if (!code && !foreign) code = typeof device === "string" && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(device) ? device.split("-")[0].toLowerCase() : "en";
  }
  if (!code || code === "mixed" || (code === "en" && !short)) return "";
  const settings = messages.filter(m => m.role === "system").map(m => m.text.replace("Write the description in English", "")); // the page's own picture rule
  if ([...said, ...settings].some(t => namesLanguage(t, code))) return "";
  const [name] = names("en", [code]);
  return name && name !== code.toLowerCase() ? `Reply in ${new Intl.DisplayNames(["en"], { type: "language" }).of(code)}.` : "";
}

// ---- Kind of message ----
// Only questions with one short fact for an answer. Advice ("how much protein should I eat") and anything with "why" or "explain" is left out.
const QUICK = /^(?:(?:hey|hi|ok|so|and|but|please|orion|quick question)[\s,:]+)*(?:who(?:'s| is| was) the |who (?:won|wrote|invented|discovered|founded|painted|directed|sang|owns) |when (?:is|was|did|does|do|will) |where (?:is|was|are) |what (?:year|day|month|country|city|colou?r) |what(?:'s| is| was) the (?:capital|population|height|distance|boiling point|melting point|freezing point|currency|date|symbol|chemical symbol|plural|opposite|square root|speed|tallest|largest|smallest|biggest|longest|fastest|highest|time)\b|how (?:many|old|tall|far|big|deep|heavy|high|fast) |which (?:country|city|year|planet|team|state) )/i;
const NOT_QUICK = /\b(why|explain|should|best|recommend|compare|difference|list|steps?|detail\w*|i|my|me|we|our|if|and (?:how|what|when|where|who))\b|\n/i;
export const isQuick = text => {
  const t = text.trim().replace(/’/g, "'");
  return t.split(/\s+/).length <= 14 && QUICK.test(t) && !NOT_QUICK.test(t.replace(QUICK, "")) && !/[?.!]\s+\S/.test(t);
};

const MATHS = /\b(equations?|integrals?|integrate|derivatives?|differentiate|quadratic|algebra|trigonometry|calculus|matri(x|ces)|theorem|logarithms?|polynomials?|factori[sz]e|square root|solve for|ecuaci[oó]n(es)?|derivada|[ée]quations?|d[ée]riv[ée]e|gleichung(en)?|ableitung|equa[cç][aã]o|equazion[ei])(?!\p{L})|(?<![\p{L}\d])\d*[xyz]\s*(\^\s*\d|[²³]|[-+*\/=]\s*\d)|\b(sin|cos|tan|log|ln)\s*\(/iu;
const NOT_MATHS = /\b(the matrix|matrix (movie|film)|financial derivatives?|integrate (with|into))\b/i;
export const isMaths = text => MATHS.test(text) && !NOT_MATHS.test(text);

const ADVICE = new RegExp("(?<!\\p{L})(" + [
  "symptoms?|diagnos\\w+|dos(e|es|age)|medications?|medicines?|antibiotics?|ibuprofen|paracetamol|tylenol|side effects?|pregnan(t|cy)|blood pressure|chest pain|diabet\\w+|infection|vaccines?|antidepressants?|(my|a|this) (rash|fever|headache|lump|doctor)",
  "lawyers?|lawsuits?|sue|sued|legal(ly)?|illegal|landlord|evict\\w*|custody|divorce|copyright infringement|small claims",
  "invest(ing|ments?)?|mortgages?|(income|property|capital gains|my) tax(es)?|loans?|(credit card|my) debt|(my|life) savings|day trad(e|ing)|retirement|bankruptcy|401k|rrsp|tfsa|stock market|(buy|sell) (stocks?|shares|crypto|bitcoin)",
  "síntomas?|dosis|médico|embarazada|abogado|impuestos|hipoteca|invertir|symptômes?|médicaments?|enceinte|impôts?|hypothèque|symptome|medikamente?|schwanger|rechtsanwalt|steuern|sintomas?|remédios?|grávida|advogado|impostos"
].join("|") + ")(?!\\p{L})", "iu");
export const isAdvice = text => ADVICE.test(text);

const SMALL_TALK = /^\W*(?:(?:hey+|hi+|hello|yo+|sup|wsp|wassup|what'?s up|how are you|how'?s it going|good (?:morning|afternoon|evening|night)|thanks?|thank you|thx|ty|ok(?:ay)?|cool|nice|great|lol|lmao|bye|goodbye|see you|hola|gracias|bonjour|salut|merci|hallo|danke|ciao|grazie|olá|obrigad[oa]|orion|there|so much|a lot|bro|man)\W*)+$/i;
const FOLLOW_UPS = 'If useful, end with one short question offering up to 3 next steps, each a link that starts with #ask and holds the message the user would send, exactly like [Add sound](#ask "Add sound effects to it").';

const VOICE = "This is a spoken conversation: reply in a few short, natural sentences with no lists, tables, symbols or links. Code is shown on screen, not read out.";

// "Remind me every day to stretch": only the page can schedule (askFrom in index.html catches the clear ones), so Orion must not promise it.
const REPEATS = /\b(every|each) (single )?(morning|day|night|evening|week|weekday|month|hour|(mon|tues|wednes|thurs|fri|satur|sun)day)\b|\b(daily|weekly|hourly)\b/i;
const SEND_ME = /\b(send|remind|notify|message|text|email|alert|update|tell|give) me\b/i;
const SCHEDULE = "You can't schedule or send anything from this chat. If they want something regularly, tell them to open Scheduled in the sidebar: it asks Orion a question daily or on set days and keeps the answer in the app. It sends no notifications or emails.";

// The lines for this message. `messages` are {role, text}; `search`: whether results are attached is only known later, so RESULTS_RULE goes with them.
export function rulesFor(messages, { lang, followUps = false, photo = false, research = false, voice = false } = {}) {
  const text = messages.filter(m => m.role === "user").at(-1)?.text || "";
  const settings = messages.filter(m => m.role === "system").map(m => m.text).join("\n");
  const about = !photo && !research && aboutApp(messages.filter(m => m.role === "user").map(m => m.text));
  const edit = !photo && !research && !about && editsCode(messages.filter(m => m.role !== "system"));
  const coding = edit || (!photo && !research && !about && isCoding(text)), maths = isMaths(text), advice = !coding && isAdvice(text);
  const quick = !coding && !maths && !advice && !research && !photo && !isHard(text) && isQuick(text);
  return [
    languageRule(messages, lang),
    quick && !settings.includes("Give thorough, detailed answers") ? "Answer in one or two sentences." : "", // the user's own reply length wins
    !coding ? "" : isBuild(text) ? "Give complete, working code. Build the full version, not a minimal demo: usually 400 or more lines, with every feature people expect from such a thing, polished design and animation, and nothing left as a stub. Put a web page, game or app in one HTML file." // the live preview shows one file
      : edit && !/\b(continue|keep going|go on)\b/i.test(text) ? "Give the whole updated code, not only the changed part. Say what caused any bug." // so it can be run and previewed
      : "Give complete, working code. Say what caused any bug.",
    about ? ABOUT : "",
    voice ? VOICE : "",
    !coding && REPEATS.test(text) && SEND_ME.test(text) ? SCHEDULE : "",
    maths && !coding && !voice ? "Write maths in LaTeX." : "",
    advice ? "Give general information and suggest a professional if the stakes are high." : "",
    followUps && !voice && !quick && !research && !SMALL_TALK.test(text) ? FOLLOW_UPS : ""
  ].filter(Boolean).join("\n");
}
