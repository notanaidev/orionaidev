import { test } from "node:test";
import assert from "node:assert/strict";
import { isCoding, editsCode, isHard, dateIn, freshQuery, clockNote, asksClock, timesIn, needsSearch, aboutOrion, scheduledQuery, wantsPhotos, photoTopic } from "./intent.js";

test("spots coding requests", () => {
  for (const q of ["Make a snake game in html", "make me a simple budget app", "build a website for my bakery", "write a function that adds two numbers",
    "fix this script", "how do I sort a list in python", "what does this regex do", "```js\nlet a\n```", "why does my react component re-render", "create a tic tac toe game", "C++ pointers"])
    assert.ok(isCoding(q), q);
});

test("leaves everyday questions alone, so they can search the web", () => {
  for (const q of ["What TV program is on tonight?", "How should I react to my boss yelling at me?", "best java beans for espresso", "Write a birthday card using a design tool",
    "is there a rec program for kids this week", "what is the function of the liver", "movie script ideas", "write a script for a wedding speech", "what is the zip code for Moose Jaw",
    "make a snack plan for game night", "who won the game last night", "ball python care", "make a workout program", "how do I get rust off my car"])
    assert.ok(!isCoding(q), q);
});

test("thinks first only about hard questions", () => {
  for (const q of ["Solve 3x + 5 = 20", "what is 12 * 4 + 7", "how many apples are left if I give away 3 of 10", "pros and cons of leasing a car", "here's a riddle"]) assert.ok(isHard(q), q);
  for (const q of ["hi", "what's the weather today", "how many people live in Canada", "write me a poem", "Dec 25-26 plans", "who won the 2024-25 cup"]) assert.ok(!isHard(q), q);
});

test("uses the user's date, not UTC", () => {
  const evening = new Date("2026-12-26T01:30:00Z"); // Dec 25, 8:30 pm in Toronto
  assert.match(dateIn("America/Toronto", undefined, evening), /Dec 25/);
  assert.match(dateIn(undefined, undefined, evening), /Dec 26/);
  assert.match(dateIn("Not/AZone", undefined, evening), /Dec 26/);
});

test("tells the search engine when now is", () => {
  const dec = new Date("2026-12-26T18:00:00Z"), jan = new Date("2027-01-10T18:00:00Z"), tz = "America/Toronto";
  assert.equal(freshQuery("Who won the last Stanley Cup?", tz, dec), "Who won the last Stanley Cup? 2026");
  assert.equal(freshQuery("Who won the last Stanley Cup?", tz, jan), "Who won the last Stanley Cup? 2026 2027");
  assert.equal(freshQuery("weather in Toronto today", tz, dec), "weather in Toronto today December 26, 2026");
  for (const q of ["who won the 1998 world cup", "who was the first prime minister of Canada", "who invented the telephone"]) assert.equal(freshQuery(q, tz, dec), q);
});

test("knows the time where the user is, and in the zones a model asks for", () => {
  const now = new Date("2026-12-29T19:46:00Z");
  assert.match(clockNote("America/Vancouver", now), /Tuesday, December 29, 2026 at 12:46\sPM,/); // BC stays on UTC-7 in winter
  assert.match(clockNote("America/Toronto", now), /2:46\sPM/);
  assert.match(clockNote(undefined, now), /7:46\sPM UTC,/);
  const world = timesIn('{"zones":["Europe/Rome","Asia/Karachi"]}{"zones":["America/Argentina/Buenos_Aires","Not/AZone"]}', now); // two calls at once
  for (const t of [/Rome \(.*?8:46\sPM/, /Karachi \(.*?December 30.*?12:46\sAM/, /Buenos Aires \(.*?4:46\sPM/]) assert.match(world, t);
  assert.doesNotMatch(world, /AZone/);
  assert.match(timesIn("{}", now), /couldn't be looked up/);
});

test("answers clock questions without a search", () => {
  for (const q of ["what time is it", "What time is it right now?", "whats the date today", "what day is it", "what time is it in rome right now"]) assert.ok(asksClock(q), q);
  for (const q of ["what time is the game today", "what time is it on in the news", "what's the date of the next election"]) assert.ok(!asksClock(q), q);
});

test("spots a change to code Orion just wrote", () => {
  const after = (text, reply = "```html\n<p>\n```") => editsCode([{ role: "user", text: "make a game" }, { role: "assistant", text: reply }, { role: "user", text }]);
  for (const q of ["add sound", "it's broken", "make it longer", "the button doesn't work", "continue", "why isn’t it working"]) assert.ok(after(q), q);
  for (const q of ["thanks!", "what's the weather today", "who won the game", "tell me more about Paris"]) assert.ok(!after(q), q);
  assert.ok(!after("add a paragraph", "Dear Sam,"));
});

test("searches first when the answer changes over time", () => {
  for (const q of ["who is the captain of Real Madrid today", "who won the game last night", "latest iphone", "what's the weather today", "bitcoin price", "price of eggs in Canada", "who is the president of France",
    "can you tell me who won the super bowl", "Who's the new CEO of Intel?", "premier league standings", "what's in the news today", "summarize the latest news", "write a report on recent AI news", "who are you and what's the weather today",
    "I want to know today's lakers score", "who are the Beatles current members", "gta 6 release date", "how much does a PS6 cost", "is the Louvre open today", "my dad asked who won the election", "best phones 2027", "give me news about Tesla",
    "who is Zohran Mamdani", "should i buy nvidia stock right now", "who is my local MP in Toronto Centre", "who is playing tonight", "wordle answer today", "what happened yesterday in Gaza", "explain the current situation in Sudan", "look up the best ramen in Toronto", "hey orion who is the prime minister of Canada"])
    assert.ok(needsSearch(q), q);
});

test("doesn't search first when the web has nothing to add", () => {
  for (const q of ["who are you", "Who are you?", "hey who r u", "who is orion", "who's you", "who am i", "who made you", "what's your current version", "which model are you", "how are you today", "hi", "thanks!",
    "I had a bad day today", "I won my game yesterday!", "good news, I passed", "my manager yelled at me this week", "what should I say to my coach", "I'm bored right now", "help me plan my schedule", "my blood test results make me nervous",
    "write a poem about today", "write an email to my manager", "write a birthday card for 2027", "translate: who is the owner", "make a schedule for a toddler", "fix my sentence: the news are good",
    "what does ceo mean", "what is a stock", "difference between manager and coach", "explain electric current", "who was Napoleon", "who was the first president", "who is the main character in Hamlet", "who is the god of thunder", "I feel under the weather",
    "what time is it right now", "what is 2025 * 3", "tell me a joke", "what is photosynthesis"])
    assert.ok(!needsSearch(q), q);
});

test("knows a question that is only about Orion", () => {
  for (const q of ["who are you", "Hey Orion, who are you?", "who made you?", "what's your name", "which model are you", "who are you and who made you", "what are you exactly"]) assert.ok(aboutOrion(q), q);
  for (const q of ["who are you and what's the weather", "what are your sources for that", "who are the Beatles", "hi", "ok", "what is orion's belt", "who is orion in greek myth", "what are you seeing in the news"]) assert.ok(!aboutOrion(q), q);
});

test("a scheduled ask for scores looks at yesterday in the morning and today in the evening", () => {
  const q = (text, time) => scheduledQuery(text, "America/Toronto", new Date(time));
  assert.equal(q("Hockey scores", "2027-01-02T13:00:00Z"), "Hockey scores January 1, 2027"); // 8 AM
  assert.equal(q("Hockey scores", "2027-01-03T03:00:00Z"), "Hockey scores January 2, 2027"); // 10 PM
  assert.equal(q("Weather in Toronto", "2027-01-02T13:00:00Z"), "Weather in Toronto January 2, 2027");
});

test("knows when someone asks to see real photos, and of what", () => {
  for (const [q, topic] of [["show me pictures of snow leopards", "snow leopards"], ["Can you show me some images of the northern lights please?", "the northern lights"], ["pics of lamborghinis", "lamborghinis"],
    ["show me golden retriever pictures", "golden retriever"], ["what does a quokka look like", "a quokka"], ["what does the new iPhone look like now", "the new iPhone"], ["show me what the Kaaba looks like", "the Kaaba"]]) {
    assert.ok(wantsPhotos(q), q);
    assert.equal(photoTopic(q), topic);
  }
  for (const q of ["draw a cat", "make a picture of a dog", "generate an image of a castle", "show me my photos", "how do i get pictures off my phone", "what does a good resume look like", "give me tips for taking photos",
    "i need a picture frame", "describe this image", "get the big picture", "what do you look like", "who won the game", "write a caption for a picture of a beach", "does this look like a rash"]) assert.ok(!wantsPhotos(q), q);
  assert.ok(!wantsPhotos("a picture of a castle at sunset", true)); // Image is on: that's one to draw
  assert.ok(wantsPhotos("find real photos of Mars online", true));
});
