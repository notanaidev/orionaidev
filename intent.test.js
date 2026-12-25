import { test } from "node:test";
import assert from "node:assert/strict";
import { isCoding, dateIn } from "./intent.js";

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

test("uses the user's date, not UTC", () => {
  const evening = new Date("2026-12-26T01:30:00Z"); // Dec 25, 8:30 pm in Toronto
  assert.match(dateIn("America/Toronto", undefined, evening), /Dec 25/);
  assert.match(dateIn(undefined, undefined, evening), /Dec 26/);
  assert.match(dateIn("Not/AZone", undefined, evening), /Dec 26/);
});
