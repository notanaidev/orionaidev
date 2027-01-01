// Joins the parts of a reply that was too long for one model request.

export const CONTINUE = "Your reply was cut off by a length limit. Write what comes right after its last line, and finish it. " +
  "Output only the continuation: no introduction, nothing repeated, and if you were inside a code block, don't open a new one.";

// Sends only whole lines of code (whole words of other text), so a reply that is cut off never stops inside one: models can't pick up there.
export function wholeParts(code) {
  let held = "";
  return {
    push(text) {
      held += text;
      const end = (code ? held.lastIndexOf("\n") : held.search(/\s\S*$/)) + 1;
      const ready = held.slice(0, end);
      held = held.slice(end);
      return ready;
    },
    rest() { const text = held; held = ""; return text; }
  };
}

// The code block still open at the end of the text, without its ``` line, or null.
export function openBlock(text) {
  let start = -1;
  for (const m of text.matchAll(/^[ \t]*```.*$/gm)) start = start < 0 ? m.index + m[0].length + 1 : -1;
  return start < 0 ? null : text.slice(start);
}

// The start of the next part with whatever it repeats removed, or null when the model began the code again from the top.
export function joinAfter(soFar, next) {
  const block = openBlock(soFar);
  if (block !== null) {
    next = next.replace(/^[^`]{0,200}?```[\w+#-]+[ \t]*\n/, ""); // a second opening line; a bare ``` is the real end
    const top = block.trimStart().slice(0, 40);
    if (top.length === 40 && next.trimStart().startsWith(top)) return null;
  }
  const from = next.trimStart();
  for (let n = Math.min(from.length, 500); n >= 24; n--) if (soFar.endsWith(from.slice(0, n))) return from.slice(n);
  // Lines written again, maybe with other spacing. Short ones like </div> can be real repeats, so they stay.
  const done = soFar.trimEnd().split("\n").slice(-10).map(l => l.trim()), lines = next.split("\n");
  for (let n = Math.min(done.length, lines.length); n; n--) {
    const again = lines.slice(0, n).map(l => l.trim());
    if (again.join("").length >= 12 && again.join("\n") === done.slice(-n).join("\n")) return lines.slice(n).join("\n");
  }
  return next;
}
