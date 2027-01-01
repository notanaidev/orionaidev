import { test } from "node:test";
import assert from "node:assert/strict";
import { wholeParts, joinAfter, openBlock } from "./continue.js";

const top = "```html\n<!DOCTYPE html>\n<html lang=\"en\"><head><title>Snake</title>\n";
test("knows when a code block is still open", () => {
  assert.equal(openBlock("Hi\n```js\nlet a;"), "let a;");
  assert.equal(openBlock("```js\nlet a;\n```\nDone"), null);
});
test("joins the next part without repeats or a second opening line", () => {
  assert.equal(joinAfter(top + "  a();\n", "  b();\n"), "  b();\n");
  assert.equal(joinAfter(top + "  a();\n", "Here is the rest:\n```html\n  b();\n```"), "  b();\n```");
  assert.equal(joinAfter(top + "    `${player.score} : ${cpu}`;\n", "  `${player.score} : ${cpu}`;\n  };"), "  };");
  assert.equal(joinAfter(top + "  const speed = 10;\n  let score = 0;\n", "  const speed = 10;\n  let score = 0;\n  let x;"), "  let x;");
  assert.equal(joinAfter(top + "</div>\n", "</div>\n</body>"), "</div>\n</body>"); // a short repeat is real code
  assert.equal(joinAfter(top + "</html>\n", "```\nDone."), "```\nDone.");
  assert.equal(joinAfter("The story went", " on."), " on.");
});
test("refuses a part that starts the file again", () => {
  assert.equal(joinAfter(top + "<body>", top), null);
});
test("holds back a line or word until it is whole", () => {
  const code = wholeParts(true), text = wholeParts(false);
  assert.equal(code.push("let a;\nif"), "let a;\n");
  assert.equal(code.push(" (a)"), "");
  assert.equal(code.rest(), "if (a)");
  assert.equal(text.push("one two thr"), "one two ");
  assert.equal(text.push("ee"), "");
});
