import { test } from "node:test";
import assert from "node:assert/strict";
import { aboutApp, ABOUT } from "./about.js";
import { rulesFor } from "./rules.js";

test("knows a message about Orion or the app", () => {
  for (const q of ["who are you", "what is orion", "Who made you?", "what can you do", "what can you actually do?", "tell me about yourself", "what's your github repo", "show me your source code",
    "what is your website", "what are your limits", "your features?", "are you free?", "is this app open source", "can you make pictures?", "can you generate images", "can you make videos",
    "do you have dark mode", "can you remember things", "do you remember past chats", "can you search the web", "can you set reminders", "can you read pdfs", "can you send emails",
    "how do I share this chat", "how do i share a game with my friends", "where are the settings", "how do i turn on dark mode", "how do I change the font", "how do i delete my account",
    "how do I use voice mode?", "can i export my chats", "how many messages can i send", "how do you work", "does orion work on ipad", "can you see my screen", "can you run code", "what is deep research", "is my data private", "can you schedule things", "where is scheduled",  "who can see my chats", "which ai model are you", "what features do you have", "can i see your code", "how do i talk to you", "can you draw", "can you share files", "how do i upload a photo", "how do i make pictures here", "why can't i see my old chats", "is there a daily limit", "hey orion, can you make music?", "¿Quién eres?", "qué puedes hacer?", "was kannst du?"])
    assert.ok(aboutApp([q]), q);
});

test("leaves every other message alone", () => {
  for (const q of ["hi", "how are you", "who am i", "what are you doing", "who are you guys playing tonight", "can you make a picture of a cat", "can you write me a poem", "make a snake game", "can you help me",
    "can you summarize this file for my boss", "how do I delete my instagram account", "how do i turn on dark mode on windows", "what's the weather", "what can you do about back pain", "what can you do in Paris",
    "tell me about Orion's belt", "tell me about the Orion nebula", "is orion a constellation", "how do planes fly", "can you explain photosynthesis", "what is your opinion on tea", "how do I get better at music theory",
    "what is the speed limit in Ontario", "how do I make a website", "how do I learn to sing songs in Italian", "write an email to my teacher", "where is the nearest cafe", "can you search the web for the latest news", "what is music", "how many songs are there", "how do i make a video", "how to write a song", "what is your favourite colour", "what are you up to", "how many photos do i need", "why is my account overdrawn", "your mum is free", "can you help me study", "can you fix this file", "how do i fix this file", "can you check this image", "can you read this pdf", "can you summarize the history", "can you make this a game", "can you code a snake game", "can you draw a cat", "how does a car work", "can you make me a schedule for the gym", "what is the bus schedule", "can you work out my tax", "are you sure", "thanks"])
    assert.ok(!aboutApp([q]), q);
});

test("a short follow-up stays on the subject, and only then", () => {
  assert.ok(aboutApp(["do you have dark mode", "where is it?"]));
  assert.ok(!aboutApp(["do you have dark mode", "thanks"]));
  assert.ok(!aboutApp(["how do planes fly", "how?"]));
});

test("the facts go along only when asked about, and a question about Orion's code isn't a coding task", () => {
  const rules = (text, options) => rulesFor([{ role: "user", text }], options);
  assert.ok(rules("show me your source code").includes(ABOUT));
  assert.doesNotMatch(rules("show me your source code"), /complete, working code/);
  assert.ok(!rules("show me your source code", { research: true }).includes(ABOUT));
  assert.equal(rules("how do planes fly"), "");
  assert.ok(ABOUT.length < 4000, "keep it short: it is paid for on every question about Orion");
});
