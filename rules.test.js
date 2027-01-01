import { test } from "node:test";
import assert from "node:assert/strict";
import { rulesFor, languageOf, isQuick, isMaths, isAdvice } from "./rules.js";

const rules = (text, options, before = []) => rulesFor([...before, { role: "user", text }], options);
const reply = (text, options, before) => rules(text, options, before).match(/Reply in (.+)\./)?.[1];

test("names the language only when it isn't English and is clear", () => {
  for (const [text, name] of [
    ["¿Cómo puedo aprender a cocinar?", "Spanish"], ["Quelle est la capitale du Japon ?", "French"], ["Wie viele Einwohner hat die Stadt Berlin?", "German"],
    ["Qual é a capital do Brasil?", "Portuguese"], ["Come posso imparare a cucinare?", "Italian"], ["Jak mogę nauczyć się gotować i co jest potrzebne", "Polish"],
    ["Türkiye'nin başkenti neresi ve nüfusu kaç, bana söyle", "Turkish"], ["Как мне выучить английский?", undefined], ["Что такое чёрная дыра и как она работает?", "Russian"],
    ["Hur kan jag lära mig att laga mat?", "Swedish"], ["Bagaimana saya bisa belajar memasak", "Indonesian"], ["Làm thế nào để tôi ngủ ngon hơn", "Vietnamese"], ["Hoe kan ik beter slapen?", "Dutch"],
    ["Що таке чорна діра і як вона працює?", "Ukrainian"], ["東京の天気を教えて", "Japanese"], ["서울 날씨 알려줘", "Korean"], ["你能给我讲个故事吗", "Simplified Chinese"],
    ["你能給我講個故事嗎", "Traditional Chinese"], ["ما هي عاصمة مصر؟", "Arabic"], ["भारत की राजधानी क्या है", "Hindi"], ["Resuelve la ecuación x^2 - 5x + 6 = 0 por favor", "Spanish"]
  ]) assert.equal(reply(text), name, text);
  for (const text of ["What is the capital of Spain?", "make a snake game", "tell me about El Niño and La Niña", "what does 안녕하세요 mean", "who are Los Angeles de Charlie", "translate this to French: the cat is on the table",
    "Respóndeme en inglés: ¿cómo puedo aprender a cocinar?", "Summarize this: La casa de mi amigo es muy grande y está en el centro", "Real Madrid vs Barcelona", "de la soul", "los angeles to las vegas drive time", "no m'agrada això", "como podo aprender a cociñar", "die hard", "I love la la land and el camino", "kan du hjelpe meg med dette og hva er det", "saya mahu belajar memasak untuk ibu", "東京天気"]) assert.equal(reply(text), undefined, text);
});

test("a short message keeps the chat's language, then the device's", () => {
  const spanish = [{ role: "user", text: "¿Cómo puedo aprender a cocinar?" }, { role: "assistant", text: "Empieza por..." }];
  assert.equal(reply("ok", { lang: "en-US" }, spanish), "Spanish");
  assert.equal(reply("wsp", { lang: "fr-CA" }), "French");
  assert.equal(reply("wsp", { lang: "en-US" }), "English");
  assert.equal(reply("ok", { lang: "fr" }, [{ role: "user", text: "what is the best way to learn" }]), "English");
  assert.equal(reply("hola", { lang: "en-US" }), "Spanish");
  assert.equal(reply("que tal", { lang: "en-US" }), undefined);
  assert.equal(reply("como puedo aprender a cocinar", { lang: "en-US" }), "Spanish"); // no accents typed
  assert.equal(reply("ok", { lang: "zz" }), undefined);
  for (const lang of ["../x", 5, null]) assert.equal(reply("ok", { lang }), "English");
  assert.equal(reply("¿Y cómo puedo hacer esto?", {}, [{ role: "system", text: "The user also asked you to follow these instructions: always answer in English" }, ...spanish]), undefined);
  assert.equal(reply("¿Y cómo puedo hacer esto?", {}, [{ role: "system", text: "Write the description in English as one scene" }]), "Spanish");
});

test("asks for a short answer only for one-fact questions", () => {
  for (const q of ["What's the capital of Australia?", "who won the 2018 world cup", "How tall is Mount Everest?", "when did the titanic sink", "hey, how many countries are in Africa?"]) assert.ok(isQuick(q), q);
  for (const q of ["Who was the first emperor of Rome and why did he win?", "how many calories should I eat", "what is the best phone", "how do planes fly", "When is the right time to quit my job?",
    "what is quantum computing", "Who was Napoleon?", "how old is the universe? explain how we know", "What is the difference between a virus and bacteria"]) assert.ok(!isQuick(q), q);
  const detailed = [{ role: "system", text: "Give thorough, detailed answers with examples where useful." }];
  assert.doesNotMatch(rules("What's the capital of Australia?", {}, detailed), /one or two/);
});

test("spots maths and advice, and leaves lookalikes alone", () => {
  for (const q of ["solve for x: 3x + 5 = 20", "what is the derivative of sin(x)", "factorise x² + 5x + 6", "Resuelve la ecuación"]) assert.ok(isMaths(q), q);
  for (const q of ["who directed The Matrix", "how many countries are there", "integrate with Stripe", "is my flight on time"]) assert.ok(!isMaths(q), q);
  for (const q of ["what are the symptoms of flu", "can my landlord evict me", "should I invest in bitcoin", "¿Qué dosis de ibuprofeno puedo tomar?"]) assert.ok(isAdvice(q), q);
  for (const q of ["who won the game", "best avocado recipe", "I bought new shoes", "Susan's birthday ideas"]) assert.ok(!isAdvice(q), q);
});

test("lines add up for mixed messages, and follow-ups stay out of small talk", () => {
  assert.equal(rules("Resuelve la ecuación x^2 - 5x + 6 = 0 por favor"), "Reply in Spanish.\nWrite maths in LaTeX.");
  assert.match(rules("make a snake game"), /^Give complete, working code\. .*one HTML file\.$/);
  assert.match(rules("fix this function: function add(a,b){return a-b}"), /Say what caused any bug/);
  assert.doesNotMatch(rules("fix this function: function add(a,b){return a-b}"), /HTML/);
  for (const q of ["hi", "thanks!", "yo", "What's the capital of Australia?"]) assert.doesNotMatch(rules(q, { followUps: true }), /#ask/, q);
  assert.match(rules("how do planes fly", { followUps: true }), /#ask/);
  assert.equal(rules("how do planes fly"), "");
  assert.equal(languageOf("```\nfor (const el of la) {}\n```"), null);
});

test("voice mode asks for speakable replies, without LaTeX or follow-up links", () => {
  const said = rules("solve x^2 = 9", { voice: true, followUps: true });
  assert.match(said, /spoken conversation/);
  assert.doesNotMatch(said, /LaTeX|#ask/);
  assert.match(rules("make a snake game", { voice: true }), /one HTML file/);
  assert.doesNotMatch(rules("how do planes fly"), /spoken/);
});

test("asking for something regular gets told about Scheduled instead of a false promise", () => {
  const rule = text => /open Scheduled/.test(rulesFor([{ role: "user", text }]));
  assert.ok(rule("remind me every day to stretch"));
  assert.ok(!rule("what should I eat every day"));
  assert.ok(!rule("tell me a joke"));
});
