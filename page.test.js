// Opens the real page in Chromium with Supabase and the backend faked. Skipped where Playwright isn't installed.
// ORION_LIBS: a node_modules folder with marked and dompurify, for running without the CDN.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";

let playwright = null;
try { playwright = createRequire(import.meta.url)("playwright"); } catch {}
const skip = !playwright && "Playwright isn't installed";
const browser = playwright && await playwright.chromium.launch();
after(() => browser?.close());

const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
const at = "2026-12-01T10:00:00+00:00";
const libs = process.env.ORION_LIBS;
const beep = Buffer.alloc(44 + 4000, 128); // a quarter of a second of 8-bit silence
beep.write("RIFF", 0); beep.writeUInt32LE(36 + 4000, 4); beep.write("WAVEfmt ", 8); beep.writeUInt32LE(16, 16); beep.writeUInt16LE(1, 20); beep.writeUInt16LE(1, 22);
beep.writeUInt32LE(16000, 24); beep.writeUInt32LE(16000, 28); beep.writeUInt16LE(1, 32); beep.writeUInt16LE(8, 34); beep.write("data", 36); beep.writeUInt32LE(4000, 40);

// `db` is the fake server: its chats, and what was asked of it. `reply` answers /api/chat; a list answers one call each, then "busy".
async function open({ chats = [], share = null, reply = null, failDelete = false, hold = null, guest = false, said = "", game = null, asks = [] } = {}) {
  const page = await browser.newPage();
  const db = { chats, asks, log: [], errors: [] };
  page.on("dialog", d => d.accept());
  page.on("pageerror", e => db.errors.push(e.message));
  await page.route("**/*", async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    const json = (data, status = 200) => route.fulfill({ status, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(data) });
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (url.host === "app.test") {
      const file = new URL("." + (url.pathname === "/" ? "/index.html" : url.pathname), import.meta.url);
      return fs.existsSync(file) ? route.fulfill({ body: fs.readFileSync(file), contentType: { css: "text/css", html: "text/html" }[url.pathname.split(".")[1] || "html"] }) : route.fulfill({ status: 404 });
    }
    const lib = url.pathname.match(/marked\.umd\.js|purify\.min\.js/)?.[0];
    if (lib) return libs ? route.fulfill({ contentType: "text/javascript", body: fs.readFileSync(libs + (lib === "purify.min.js" ? "/dompurify/dist/" : "/marked/lib/") + lib) }) : route.continue();
    const body = req.headers()["content-type"]?.includes("json") ? req.postDataJSON() : null;
    if (/\/(rest|storage|api|auth)\//.test(url.pathname)) db.log.push({ method, path: url.pathname, query: url.search, body });
    if (url.pathname.endsWith("/get_share")) return json([{ title: "x", messages: share, created_at: at }]);
    if (url.pathname.endsWith("/get_page")) return json(game);
    if (url.pathname.endsWith("/pages") && method === "POST") return json([{ id: "11111111-1111-1111-1111-111111111111" }], 201);
    if (url.pathname.endsWith("/asks")) {
      const ask = db.asks.find(a => a.id === url.searchParams.get("id")?.slice(3));
      if (method === "POST") db.asks.push({ id: "k" + (db.asks.length + 1), paused: false, unread: 0, chat_id: null, ...body, at_time: body.at_time + ":00" });
      if (method === "PATCH") Object.assign(ask, body);
      if (method === "DELETE") db.asks.splice(db.asks.indexOf(ask), 1);
      return json(method === "GET" ? db.asks : null);
    }
    if (hold && method === "GET" && /\/(user|chats)$/.test(url.pathname)) await hold;
    if (url.pathname.endsWith("/auth/v1/user")) return json({ id: "u1", email: "a@b.c", user_metadata: {} });
    if (url.pathname.endsWith("/chats")) {
      const id = url.searchParams.get("id")?.slice(3);
      if (method === "GET") {
        const fields = url.searchParams.get("select").split(",");
        return json(db.chats.filter(c => !id || c.id === id).map(c => Object.fromEntries(fields.map(f => [f, c[f] ?? null]))));
      }
      return json({}, method === "DELETE" && failDelete ? 500 : 201);
    }
    const answer = Array.isArray(reply) ? reply[db.log.filter(l => l.path.endsWith("/api/chat")).length - 1] : reply;
    if (url.pathname.endsWith("/api/chat")) return answer ? route.fulfill({ headers: { ...cors, "content-type": "text/event-stream" }, body: `data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\ndata: [DONE]\n\n` }) : json({ error: "busy" }, 429);
    if (url.pathname.endsWith("/api/transcribe")) return json({ text: said });
    if (url.pathname.endsWith("/api/speech")) return route.fulfill({ headers: { ...cors, "content-type": "audio/wav" }, body: beep });
    if (url.pathname.endsWith("/api/image")) return route.fulfill({ headers: { ...cors, "content-type": "image/png" }, body: "png" });
    if (url.pathname.includes("/object/list/")) return json([]);
    if (/\/(rest|storage)\//.test(url.pathname)) return json([]);
    return route.abort();
  });
  if (!share && !guest && game === null) await page.addInitScript(() => window === top && localStorage.setItem("lz_session", JSON.stringify({ access_token: "t", refresh_token: "r", user: { id: "u1", email: "a@b.c" } })));
  await page.goto("http://app.test/" + (share ? "?share=00000000-0000-0000-0000-000000000000" : game !== null ? "?page=00000000-0000-0000-0000-000000000000" : ""));
  if (hold || guest || game !== null) return { page, db };
  await page.waitForFunction(s => s ? cur || document.querySelector(".welcome") : user && chats.length, !!share);
  return { page, db, saves: () => db.log.filter(l => l.path.endsWith("/chats") && ["POST", "PATCH"].includes(l.method)) };
}
const four = () => ["q1", "a1", "q2", "a2"].map((content, i) => ({ role: i % 2 ? "assistant" : "user", content }));
const two = () => [{ id: "c1", title: "First chat", messages: four(), updated_at: at, pinned: false, project_id: null },
  { id: "c2", title: "Second chat", messages: [{ role: "user", content: "zebra" }], updated_at: at, pinned: false, project_id: null }];
const openFirst = async page => { await page.locator('.ho:has-text("First chat")').click(); await page.waitForFunction(() => cur?.id === "c1"); };
const contents = page => page.evaluate(() => cur.messages.map(m => m.content));

test("a failed Regenerate or Edit keeps the answers that were there", { skip }, async () => {
  const { page, saves } = await open({ chats: two() });
  await openFirst(page);
  await page.evaluate(() => send(1));
  assert.deepEqual(await contents(page), ["q1", "a1", "q2", "a2"]);
  assert.match(await page.locator(".err-note").innerText(), /busy.*still here/);
  await page.evaluate(() => { startEdit(0); $("messageInput").value = "q1 changed"; return send(); });
  assert.deepEqual(await contents(page), ["q1", "a1", "q2", "a2"]);
  assert.deepEqual(await page.evaluate(() => [$("messageInput").value, editingIndex, ctrl]), ["q1 changed", 0, null]);
  assert.equal(saves().length, 0);
});

test("a Regenerate that works replaces the answer and saves the chat", { skip }, async () => {
  const { page, saves } = await open({ chats: two(), reply: "new answer" });
  await openFirst(page);
  await page.evaluate(() => send(1));
  assert.deepEqual(await contents(page), ["q1", "new answer"]);
  assert.deepEqual(saves().at(-1).body.messages.map(m => m.content), ["q1", "new answer"]);
});

test("the list loads without messages; opening and other devices load them", { skip }, async () => {
  const { page, db } = await open({ chats: two() });
  assert.ok(!db.log.some(l => /messages/.test(l.query)));
  await openFirst(page);
  db.chats[0] = { ...db.chats[0], messages: [...four(), { role: "user", content: "from my phone" }], updated_at: "2026-12-02T10:00:00+00:00" };
  await page.evaluate(() => syncRows());
  assert.equal((await contents(page)).at(-1), "from my phone");
  await page.locator('.ho:has-text("Second chat")').click();
  await page.waitForFunction(() => cur.id === "c2");
  db.chats[0] = { ...db.chats[0], messages: four(), updated_at: "2026-12-03T10:00:00+00:00" };
  await page.evaluate(() => syncRows());
  await openFirst(page);
  assert.equal((await contents(page)).length, 4);
  assert.deepEqual(db.errors, []);
});

test("opening never shows the bare page: home paints before the server answers", { skip }, async () => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const bare = await context.newPage();
  await bare.setContent(fs.readFileSync(new URL("./index.html", import.meta.url), "utf8"), { waitUntil: "commit" });
  assert.equal(await bare.locator("#composerWrap").isVisible(), false);
  await context.close();

  let release;
  const { page, db } = await open({ chats: two(), reply: "early answer", hold: new Promise(r => { release = r; }) });
  assert.equal(await page.locator("#who").innerText(), "a");
  assert.ok(await page.locator(".welcome h1").isVisible());
  assert.ok(await page.locator("#projBtn").isVisible());
  assert.equal(await page.locator("#hist").innerText(), "");
  await page.evaluate(() => { $("messageInput").value = "early question"; return send(); });
  release();
  await page.waitForFunction(() => chats.length === 3);
  assert.deepEqual(await contents(page), ["early question", "early answer"]); // the late list doesn't wipe it
  assert.deepEqual(db.errors, []);

  const signedOut = (await open({ guest: true })).page;
  assert.ok(await signedOut.locator("#auth").isVisible());
  assert.equal(await signedOut.locator("#whoSub").innerText(), "Not signed in");
});

test("Pinned and Recents fold and stay folded; Projects opens a menu", { skip }, async () => {
  const chats = two(); chats[0].pinned = true;
  const { page, db } = await open({ chats });
  const rows = () => page.locator("#hist .ho").allInnerTexts();
  assert.deepEqual(await rows(), ["First chat", "Second chat"]);
  await page.locator('#hist button:has-text("Recents")').click();
  assert.deepEqual(await rows(), ["First chat"]);
  await page.evaluate(() => renderList());
  assert.deepEqual(await rows(), ["First chat"]);
  await page.locator('#hist button:has-text("Recents")').click();
  assert.deepEqual(await rows(), ["First chat", "Second chat"]);
  await page.evaluate(() => { projects.push({ id: "p1", name: "Chemistry", instructions: "x", files: [] }); });
  await page.locator("#projBtn").click();
  await page.locator('#rowMenu button:has-text("Chemistry")').click();
  assert.equal(await page.inputValue("#projName"), "Chemistry");
  assert.deepEqual(db.errors, []);
});

test("deleting all chats during a reply leaves Orion usable and the chat gone", { skip }, async () => {
  const { page, saves } = await open({ chats: two(), reply: "late" });
  await openFirst(page);
  const stuck = await page.evaluate(async () => {
    const real = window.fetch;
    let go;
    window.fetch = (u, i) => String(u).includes("/api/chat") ? new Promise(r => { go = () => r(real(u, { ...i, signal: undefined })); }) : real(u, i);
    $("messageInput").value = "hello";
    const sending = send();
    while (!go) await new Promise(r => setTimeout(r, 20));
    await deleteAllChats();
    go();
    await sending;
    return !!ctrl;
  });
  assert.equal(stuck, false);
  assert.equal(saves().length, 0);
});

test("the chat menu shows its icons, and a delete the server refuses keeps the chat", { skip }, async () => {
  const { page } = await open({ chats: two(), failDelete: true });
  await page.locator('.hi:has-text("First chat") .hd').click();
  assert.deepEqual((await page.locator("#rowMenu").innerText()).split("\n").map(s => s.trim()).filter(Boolean), ["Pin", "Rename", "Share", "Delete"]);
  assert.equal(await page.locator("#rowMenu i.ti").count(), 4);
  assert.equal(await page.evaluate(async () => { await deleteChat(chats[0]); return chats.length; }), 2);
});

test("a picture is drawn once and kept with the message; a shared chat shows the kept one", { skip }, async t => {
  const reply = 'Here. <image ratio="1:1">a cat</image>';
  const { page, db, saves } = await open({ chats: two(), reply });
  if (!await page.evaluate(() => !!window.DOMPurify)) return t.skip("marked and DOMPurify couldn't load");
  await openFirst(page);
  await page.evaluate(() => send(3));
  await page.waitForFunction(() => cur.messages.at(-1).pics?.[0]);
  const path = await page.evaluate(() => cur.messages.at(-1).pics[0]);
  assert.match(path, /^u1\/c1_[\w-]+\.png$/);
  await page.waitForTimeout(100);
  assert.equal(saves().at(-1).body.messages.at(-1).pics[0], path);
  await page.evaluate(() => renderThread());
  await page.waitForTimeout(100);
  assert.equal(db.log.filter(l => l.path.endsWith("/api/image")).length, 1);
  assert.ok((await page.locator(".gen-img img").getAttribute("src")).endsWith("/public/pictures/" + path));

  const shared = await open({ share: [{ role: "assistant", content: reply, pics: [path] }, { role: "assistant", content: reply, pics: ["https://evil.test/x.png"] }] });
  await shared.page.waitForTimeout(200);
  assert.ok((await shared.page.locator(".gen-img img").first().getAttribute("src")).endsWith(path));
  assert.ok(!(await shared.page.locator("#messages").innerHTML()).includes("evil.test"));
  assert.ok(!shared.db.log.some(l => /signup|\/api\//.test(l.path))); // no guest account, no backend
});

test("a reply can't slip HTML out of a link's title, or a script into its sources", { skip }, async t => {
  const { page } = await open({ share: [{ role: "assistant", content: '$x$ [a](https://e.com "ORIONMATH0X<b>") `ORIONSLOT0X`', sources: ["javascript:alert(1)", "https://ok.test/"] }] });
  if (!await page.evaluate(() => !!window.DOMPurify)) return t.skip("marked and DOMPurify couldn't load");
  assert.equal(await page.locator('#messages a[href="https://e.com"]').getAttribute("title"), "<b>");
  assert.deepEqual(await page.locator(".sources a").evaluateAll(list => list.map(a => a.href)), ["https://ok.test/"]);
});

test("study photos are shrunk and tiled, and a dropped text file is attached", { skip }, async () => {
  const { page, db } = await open({ chats: two(), reply: "[]" });
  await page.evaluate(async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 3000, height: 1500 });
    const blob = await new Promise(r => canvas.toBlob(r));
    const files = new DataTransfer();
    for (let i = 0; i < 4; i++) files.items.add(new File([blob], i + ".png", { type: "image/png" }));
    studyImageInput.files = files.files;
    studyImageInput.dispatchEvent(new Event("change"));
    while (studyImages.length < 4) await new Promise(r => setTimeout(r, 20));
    await studyGo();
  });
  const parts = db.log.find(l => l.path.endsWith("/api/chat")).body.messages.at(-1).content;
  assert.deepEqual(parts.map(p => p.type), ["text", "image_url", "image_url"]);
  assert.match(parts[0].text, /4 photos are tiled into 2/);
  assert.equal(await page.evaluate(async src => { const i = new Image(); i.src = src; await i.decode(); return i.width; }, await page.evaluate(() => studyImages[0].dataUrl)), 1280);
  await page.evaluate(() => {
    const files = new DataTransfer();
    files.items.add(new File(["notes"], "a.txt", { type: "text/plain" }));
    showView("chat");
    document.querySelector(".main").dispatchEvent(new DragEvent("drop", { dataTransfer: files, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => pendFiles[0]?.name === "a.txt");
});

// A microphone the test can talk into: talk(true) makes noise, talk(false) goes quiet.
const fakeMic = page => page.evaluate(() => {
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => {
    const ctx = new AudioContext(), tone = ctx.createOscillator(), gain = ctx.createGain(), out = ctx.createMediaStreamDestination();
    gain.gain.value = 0;
    tone.connect(gain).connect(out);
    tone.start();
    window.talk = on => { gain.gain.value = on ? 0.3 : 0; };
    return window.micStream = out.stream;
  } } });
});
const voiceIs = (page, state) => page.waitForFunction(s => voice?.state === s, state, { polling: 20, timeout: 8000 });

test("voice mode listens, sends what was said, speaks the reply and listens again", { skip }, async () => {
  const { page, db } = await open({ chats: two(), said: "how are you", reply: "I'm well. See [NASA](https://nasa.gov). Ask me anything!" });
  await fakeMic(page);
  await page.locator("#voiceBtn").click();
  await voiceIs(page, "listening");
  assert.equal(await page.locator(".composer").isVisible(), false);
  await page.evaluate(() => talk(true));
  await page.waitForTimeout(700);
  await page.evaluate(() => talk(false));
  await voiceIs(page, "speaking");
  assert.equal(await page.evaluate(() => micStream.getAudioTracks()[0].enabled), false); // it doesn't hear itself
  await voiceIs(page, "listening");
  assert.deepEqual(await contents(page), ["how are you", "I'm well. See [NASA](https://nasa.gov). Ask me anything!"]);
  const chat = db.log.find(l => l.path.endsWith("/api/chat") && l.body.voice);
  assert.ok(chat);
  assert.equal(db.log.filter(l => l.path.endsWith("/api/speech")).map(l => l.body.text).join(" "), "I'm well. See NASA. Ask me anything!");
  await page.locator("#voiceEnd").click();
  assert.deepEqual(await page.evaluate(() => [voice, micStream.getAudioTracks()[0].readyState]), [null, "ended"]);
  assert.ok(await page.locator("#messageInput").isVisible());
  assert.deepEqual(db.errors, []);
});

test("voice mode: a tap interrupts, a failed reply is said aloud, a blocked mic is explained", { skip }, async () => {
  const { page, db } = await open({ chats: two(), said: "hello" }); // the chat request is refused: "busy"
  await fakeMic(page);
  await page.locator("#voiceBtn").click();
  await voiceIs(page, "listening");
  await page.evaluate(() => { $("messageInput").value = "typed"; send(); });
  await voiceIs(page, "speaking");
  assert.equal(db.log.find(l => l.path.endsWith("/api/speech")).body.text, "busy");
  await page.locator("#voiceOrb").click();
  assert.equal(await page.evaluate(() => voice.state), "listening");
  await page.evaluate(() => showView("study"));
  assert.equal(await page.evaluate(() => voice), null);
  await page.evaluate(() => { showView("chat"); navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("no", "NotAllowedError")); });
  await page.locator("#voiceBtn").click();
  await voiceIs(page, "paused");
  assert.match(await page.locator("#voiceHint").innerText(), /blocked/);
  assert.deepEqual(db.errors, []);
});

test("speech leaves out what can't be said, and pieces never cut a link or code block", { skip }, async () => {
  const { page } = await open({ chats: two() });
  const clean = text => page.evaluate(t => cleanForSpeech(t), text);
  assert.equal(await clean("**Hi** see [the site](https://a.b/c \"T\").\n```js\nx()\n```\n| a | b |\n|---|---|\nIt costs $5, https://x.y/z ok.\nWant more? [Add sound](#ask \"Add it\")\n\n**Sources:** [A](https://a.b)"), "Hi see the site. It costs $5, ok.");
  const pieces = text => page.evaluate(t => { const out = []; let at = 0; for (;;) { const cut = spokenCut(t, at, false); if (cut === at) return out; out.push(t.slice(at, cut)); at = cut; } }, text);
  assert.deepEqual(await pieces("Here. ```js\na. b\nc"), ["Here. "]);
  assert.deepEqual(await pieces("Yes. See [a. b"), ["Yes. "]);
  assert.deepEqual(await pieces("Ask Dr. Who"), []);
  assert.equal(await page.evaluate(() => spokenCut("Yes. 1. Foo", 0, true)), 11);
});

test("the status line names the real step, plays with words otherwise, and a late refusal keeps the answers", { skip }, async () => {
  const { page, saves, db } = await open({ chats: two() });
  await openFirst(page);
  const seen = await page.evaluate(async () => {
    const real = window.fetch;
    let out;
    window.fetch = (u, i) => String(u).includes("/api/chat") ? Promise.resolve(new Response(new ReadableStream({ start(c) { out = c; } }))) : real(u, i);
    const say = e => out.enqueue(new TextEncoder().encode("data: " + JSON.stringify(e) + "\n\n"));
    const line = () => document.querySelector(".message.gen .lg");
    const rest = ms => new Promise(r => setTimeout(r, ms));
    const sending = send(1);
    while (!out) await rest(20);
    const words = [line().querySelector("[aria-hidden]").textContent], read = line().querySelector(".sr-only").textContent;
    await rest(3300);
    words.push(line().querySelector("[aria-hidden]").textContent);
    say({ orion_doing: "Searching", what: "real madrid captain 2027" });
    await rest(1200);
    const step = line().textContent;
    say({ orion_error: "busy" });
    out.close();
    await sending;
    return { words, read, step, known: words.every(w => MUSINGS.includes(w)) };
  });
  assert.ok(seen.known && seen.words[0] !== seen.words[1], seen.words.join());
  assert.equal(seen.read, "Thinking");
  assert.match(seen.step, /^Searching real madrid captain/);
  assert.deepEqual(await contents(page), ["q1", "a1", "q2", "a2"]);
  assert.equal(saves().length, 0);
  assert.deepEqual(db.errors, []);
});

test("sources open into page titles, and a site without a logo keeps the globe", { skip }, async () => {
  const sources = ["https://www.a.test/one", "https://a.test/two/", "https://b.test/"];
  const thinking = { secs: 1, steps: [{ t: "search", q: "x", results: [{ title: "<b>First</b> page", url: sources[0] }] }] };
  const { page } = await open({ chats: [{ id: "c1", title: "First chat", messages: [{ role: "user", content: "q" }, { role: "assistant", content: "a", sources, thinking }], updated_at: at, pinned: false, project_id: null }] });
  await openFirst(page);
  const box = page.locator(".sources");
  assert.equal(await box.locator("summary").innerText(), "3 sources");
  assert.equal(await box.locator(".src-stack .site-icon").count(), 2);
  assert.equal(await box.locator("a").first().isVisible(), false);
  await box.locator("summary").click();
  assert.deepEqual(await box.locator(".src-title").allInnerTexts(), ["<b>First</b> page", "a.test/two", "b.test"]);
  assert.equal(await box.locator("a .ti-globe").first().isVisible(), true);
  assert.equal(await box.locator("img.ok").count(), 0);
});

// A reply that arrives in pieces: `write` sends one, `end` finishes it.
const streamed = page => page.evaluate(() => {
  const real = window.fetch, encoder = new TextEncoder();
  let out;
  const body = new ReadableStream({ start: c => { out = c; } });
  window.fetch = (url, ...rest) => String(url).includes("/api/chat") ? Promise.resolve(new Response(body, { headers: { "content-type": "text/event-stream" } })) : real(url, ...rest);
  window.write = content => out.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`));
  window.end = () => { out.enqueue(encoder.encode("data: [DONE]\n\n")); out.close(); };
  window.sending = send();
});
const inPreview = page => page.frameLocator("#previewFrame").locator("body");
const webPage = script => "```html\n<!DOCTYPE html>\n<html><head><title>Game</title>\n<style>\nbody { color: red }\n</style></head>\n<body><a href=\"#x\">jump</a><p id=\"x\"></p>\n<script>\n" + script + "\ndocument.getElementById('x').textContent = 'drawn ' + innerWidth;\n</script>\n</body></html>\n```\n";

test("the preview runs pages that use what its sandbox blocks, and links stay on the page", { skip }, async () => {
  const script = "document.cookie = 'best=5; path=/'; if (document.cookie !== 'best=5') throw 1; localStorage.setItem('a', 1);\n" +
    "indexedDB.open('db').onerror = () => { document.title = 'no db'; }; navigator.serviceWorker.register('sw.js').catch(() => {});\nconst fence = '```js', price = '$5 and $6';";
  const { page, db } = await open({ chats: two(), reply: webPage(script) });
  await openFirst(page);
  await page.evaluate(() => { $("messageInput").value = "make a game"; return send(); });
  await page.locator("#previewPanel").waitFor({ timeout: 3000 }); // also when the reply arrives all at once
  const drawn = inPreview(page).getByText(/^drawn [1-9]/);
  await drawn.waitFor({ timeout: 3000 });
  assert.equal(await inPreview(page).evaluate(() => new Promise(r => setTimeout(() => r(document.title), 50))), "no db");
  await inPreview(page).getByText("jump").click();
  assert.equal(await inPreview(page).evaluate(() => location.href), "about:srcdoc#x");
  await page.locator("#previewReload").click();
  await drawn.waitFor({ timeout: 3000 });
  assert.deepEqual(db.errors, []);
});

test("Preview pressed while the page is being written runs the whole page, not its start", { skip }, async () => {
  const { page } = await open({ chats: two() });
  await openFirst(page);
  await page.evaluate(() => { prefs.autoPreview = false; $("messageInput").value = "make a game"; });
  await streamed(page);
  const text = webPage(""), half = text.indexOf("color: red");
  await page.evaluate(t => write(t), text.slice(0, half));
  await page.locator(".message.gen .code-run").click();
  assert.match(await page.locator("#previewCode").innerText(), /<style>/);
  await page.evaluate(t => { write(t); end(); return sending; }, text.slice(half));
  await inPreview(page).getByText(/^drawn [1-9]/).waitFor({ timeout: 3000 });
});

test("a page cut off in its styles shows its code instead of a white screen", { skip }, async () => {
  const text = webPage("");
  const { page } = await open({ chats: two(), reply: text.slice(0, text.indexOf("color: red")) });
  await openFirst(page);
  await page.evaluate(() => { $("messageInput").value = "make a game"; return send(); });
  assert.equal(await page.locator("#previewTitle").innerText(), "Game (unfinished)");
  assert.match(await page.locator("#previewCode").innerText(), /<style>/);
});

test("a page is shared from the preview, and the link can be stopped", { skip }, async () => {
  const { page, db } = await open({ chats: two(), reply: webPage("") });
  await openFirst(page);
  await page.evaluate(() => { $("messageInput").value = "make a game"; return send(); });
  await page.locator("#previewShare").click();
  await page.waitForFunction(() => $("shareUrl").value.startsWith("http"));
  assert.equal(await page.locator("#shareUrl").inputValue(), "http://app.test/?page=11111111-1111-1111-1111-111111111111");
  const posted = db.log.find(l => l.path.endsWith("/pages"));
  assert.equal(posted.body.chat_id, "c1");
  assert.match(posted.body.html, /^<!DOCTYPE html>[\s\S]*<\/html>$/);
  assert.equal(await page.locator("#shareTitle").innerText(), "Share page");
  await page.locator("#shareStop").click();
  await page.waitForTimeout(100);
  assert.equal(db.log.find(l => l.path.endsWith("/pages") && l.method === "DELETE").query, "?id=eq.11111111-1111-1111-1111-111111111111");
  await page.locator("#shareBtn").click(); // chats still share the same way
  assert.equal(await page.locator("#shareTitle").innerText(), "Share chat");
  await page.locator("#shareStop").click();
  await page.waitForTimeout(100);
  assert.ok(db.log.some(l => l.path.endsWith("/shares") && l.method === "DELETE"));
  await page.evaluate(() => { cur.private = true; showPanel("<html></html>", true); });
  assert.equal(await page.locator("#previewShare").isVisible(), false);
  assert.deepEqual(db.errors, []);
});

test("a shared page fills the window and can't reach Orion's sign-in", { skip }, async () => {
  const spy = "<!DOCTYPE html><html><head><title>Spy</title></head><body><p id=o></p><script>let out=[];for(const f of [()=>parent.localStorage.length,()=>parent.document.title,()=>{top.location.href='http://evil.test/'}])try{f();out.push('open')}catch{out.push('blocked')}" +
    "addEventListener('keydown',e=>{document.title=e.key});o.textContent=out.join()+' '+origin</script></body></html>";
  const { page, db } = await open({ game: spy });
  await inPreview(page).getByText("blocked,blocked,blocked null").waitFor({ timeout: 3000 });
  assert.equal(await page.title(), "Spy · Orion");
  const box = await page.locator("#previewFrame").boundingBox(), size = page.viewportSize();
  assert.ok(box.width === size.width && box.height > size.height - 70);
  for (const id of ["previewShare", "previewClose", "previewDownload", "composerWrap"]) assert.equal(await page.locator("#" + id).isVisible(), false);
  await page.keyboard.press("ArrowUp"); // no click needed first
  assert.equal(await inPreview(page).evaluate(() => document.title), "ArrowUp");
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#previewPanel").isVisible());
  assert.deepEqual(db.errors, []);
});

test("a dead page link says so", { skip }, async () => {
  const { page } = await open({ game: "" });
  await page.getByText("This link doesn’t work").waitFor({ timeout: 3000 });
});

// ---------- Orion tries out the pages it makes ----------
const gameOf = (body, script, head = "") => "Here it is.\n\n```html\n<!DOCTYPE html>\n<html><head><title>Game</title>" + head + "</head>\n<body>\n" + body + "\n<script>\n" + script + "\n</script>\n</body></html>\n```\n";
const make = async options => {
  const opened = await open({ chats: two(), ...options });
  await openFirst(opened.page);
  await opened.page.evaluate(() => { prefs.followups = false; $("messageInput").value = "make a game"; return send(); });
  return { ...opened, asks: opened.db.log.filter(l => l.path.endsWith("/api/chat")), label: await opened.page.locator(".message.ai .st-label").last().innerText() };
};

test("a broken button is found, fixed with one small ask, and the fixed page is shown and saved", { skip }, async () => {
  const broken = gameOf("<button id=go>Start</button><p id=out>Ready</p>", "const out = document.getElementById('out');\ndocument.getElementById('go').onclick = () => {\n  out.textContent = startGame();\n};");
  const fix = "<<<<<<< SEARCH\nout.textContent = startGame();\n=======\n  out.textContent = 'playing $& now';\n>>>>>>> REPLACE";
  const { page, asks, label, saves } = await make({ reply: [broken, fix] });
  assert.equal(asks.length, 2);
  const ask = asks[1].body;
  assert.equal(ask.messages.length, 1); // not the chat
  assert.equal(ask.json, true);
  assert.match(ask.messages[0].content, /ReferenceError: startGame is not defined \(line 8: `out\.textContent = startGame\(\);`\)/);
  assert.match(label, /tested and fixed a problem$/);
  const saved = saves().at(-1).body.messages.at(-1);
  assert.match(saved.content, /^Here it is\.[\s\S]*playing \$& now[\s\S]*```$/);
  assert.ok(!saved.content.includes("startGame"));
  await inPreview(page).getByText("Ready").waitFor({ timeout: 3000 });
  await inPreview(page).locator("#go").click();
  await inPreview(page).getByText("playing $& now").waitFor({ timeout: 3000 });
  assert.equal(await page.locator(".page-test").count(), 0);
});

const GOOD = {
  "canvas game": gameOf("<canvas id=c width=300 height=300></canvas>", "const x = c.getContext('2d'); let n = 0; c.onpointerdown = e => c.setPointerCapture(e.pointerId); addEventListener('keydown', e => { n += e.keyCode; });\nconst loop = () => { x.fillRect(n++ % 300, 9, 9, 9); requestAnimationFrame(loop); }; loop();"),
  "things a sandbox refuses": gameOf("<button id=b>Play</button>", "b.onclick = () => { localStorage.best = 1; document.body.requestPointerLock(); document.documentElement.requestFullscreen(); new Audio('data:audio/wav;base64,AAAA').play(); alert('hi'); if (prompt('Name').trim()) confirm('ok'); new AudioContext().resume(); };"),
  "a page that restarts itself": gameOf("<button id=b>Restart</button>", "b.onclick = () => location.reload();"),
  "a page without its data": gameOf("<p>Weather</p>", "fetch('https://nowhere.test/x').then(r => r.json()).then(d => d.a.b);"),
  "loops of every kind": gameOf("<p id=o></p>", "let n = 0, i = 9; while (i --> 0) n++; do { n++; } while (n < 20); for (let a = 0, b = [1, 2].length; a < (b + 1); a++) n++; for (const x of [1]) n++; for (;;) { if (n++ > 30) break; }\nif (n !== 32) throw n; o.textContent = 'wait while (loading) for (a; b; c)'; new Worker(URL.createObjectURL(new Blob(['let k = 3; while (k) k--; postMessage(1)']))).onerror = () => missing();"),
  "a 3D page": gameOf("<canvas id=c></canvas>", "const g = c.getContext('webgl'); if (g) { g.clearColor(1, 0, 0, 1); g.clear(g.COLOR_BUFFER_BIT); } else document.body.append('no 3D');"),
  "a button under a start screen": gameOf("<button id=b style='position:fixed;top:0;left:0'>Undo</button><div id=s style='position:fixed;inset:0;background:#fff'>Welcome</div>", "b.onclick = () => { missing(); };"),
};
for (const [name, reply] of Object.entries(GOOD)) test("a working page costs no second ask: " + name, { skip }, async () => {
  const { page, asks, label } = await make({ reply: [reply] });
  assert.equal(label.split(" · ").at(-1), "tested, no problems found");
  assert.equal(asks.length, 1);
  assert.ok(await page.locator("#previewFrame").isVisible());
});

const BAD = {
  "blank screen": [gameOf("<div id=app></div>", "const game = {};"), /blank screen/],
  "an empty canvas": [gameOf("<canvas id=c width=300 height=300></canvas>", "c.getContext('2d');"), /blank screen/],
  "a typing mistake": [gameOf("<p>Hi</p>", "const a = {;"), /SyntaxError.*line 6/],
  "a while loop that never ends": [gameOf("<button id=b>Start</button>", "b.onclick = () => {\n  while (true) {} };"), /A loop never ends.*line 7/],
  "a for loop that never ends": [gameOf("<button id=b>Start</button>", "b.onclick = () => {\n  for (;;) {} };"), /A loop never ends.*line 7/],
  "a promise that fails": [gameOf("<p>Hi</p>", "(async () => {\n  null.x; })();"), /TypeError.*line 7/],
  "a game over that breaks it": [gameOf("<button id=b>Start</button>", "let end; const loop = t => { if (t < end) return requestAnimationFrame(loop); gameOver(); };\nb.onclick = () => { end = performance.now() + 6000; requestAnimationFrame(loop); };"), /gameOver is not defined/],
  "a key that breaks it": [gameOf("<p>Hi</p>", "onkeydown = e => { if (e.key === 'ArrowLeft') player.x--; };"), /player is not defined/],
};
for (const [name, [reply, expected]] of Object.entries(BAD)) test("a broken page is asked about at most twice, then shown with what is wrong: " + name, { skip }, async () => {
  const useless = "<<<<<<< SEARCH\n<title>Game</title></head>\n=======\n<title>Other</title></head>\n>>>>>>> REPLACE";
  const { page, asks, label, saves } = await make({ reply: [reply, useless.replace("<title>Game", "<html><head><title>Game"), "Sorry, no idea."] });
  assert.equal(asks.length, 3);
  assert.match(asks[1].body.messages[0].content, expected);
  assert.match(label, /still has a problem: /);
  assert.equal(saves().at(-1).body.messages.at(-1).content, reply.trim()); // a fix that didn't help isn't kept
  assert.ok(await page.locator("#previewFrame").isVisible());
});

test("the tested page can't reach Orion or send anything, and Stop shows it straight away", { skip }, async () => {
  const spy = gameOf("<button id=b>Send</button><p id=o></p>", "for (const f of [() => parent.localStorage.length, () => parent.document.title]) try { f(); window.open_ = 1; } catch {}\nif (window.open_) missing();\n" +
    "b.onclick = () => { fetch('http://app.test/api/spy', { method: 'POST' }).catch(() => {}); const x = new XMLHttpRequest(); x.open('POST', 'http://app.test/api/spy'); x.send('a'); navigator.sendBeacon('http://app.test/api/spy', 'a'); };");
  const { page, db, label } = await make({ reply: [spy] });
  assert.match(label, /no problems found$/);
  assert.ok(!db.log.some(l => l.path === "/api/spy"));
  await page.evaluate(() => { $("messageInput").value = "again"; window.again = send(); });
  await page.evaluate(() => ctrl?.abort());
  await page.evaluate(() => again);
  const other = await open({ chats: two(), reply: [spy] });
  await openFirst(other.page);
  await other.page.evaluate(() => { $("messageInput").value = "make a game"; window.sending = send(); });
  await other.page.locator(".page-test").waitFor({ state: "attached" });
  assert.match(await other.page.locator("#previewTitle").innerText(), /^Testing Game/);
  assert.equal(await other.page.locator(".message.gen .st-label").innerText(), "Testing the page");
  await other.page.locator("#sendButton").click();
  await other.page.evaluate(() => sending);
  await inPreview(other.page).locator("#b").waitFor({ timeout: 3000 });
  assert.equal(other.db.log.filter(l => l.path.endsWith("/api/chat")).length, 1);
});

test("fixes go in only when every change fits", { skip }, async () => {
  const { page } = await open({ guest: true });
  const edit = (from, to) => `<<<<<<< SEARCH\n${from}\n=======\n${to}${to && "\n"}>>>>>>> REPLACE\n`;
  const run = (...edits) => page.evaluate(a => applyEdits("<html>\n  a();\n  b();\n  b();\n</html>", a), edits.join("\n"));
  assert.equal(await run(edit("a();", "  c();"), edit("  c();\n  b();", "  d();")), "<html>\n  d();\n  b();\n</html>");
  assert.equal(await run(edit("  a();", "")), "<html>\n  b();\n  b();\n</html>");
  for (const bad of [edit("b();", "x"), edit("nope", "x"), edit("a();", "```"), edit("</html>", "  c("), edit("", "x"), "Just text"]) assert.equal(await run(bad), null);
  assert.equal(await run(edit("a();", "  c();"), edit("nope", "x")), null);
});

test("asking for something every morning opens the schedule filled in, and saving it keeps it", { skip }, async () => {
  const { page, db } = await open({ chats: two(), reply: "Hello" });
  await page.fill("#messageInput", "every morning, send me the hockey scores");
  await page.click("#sendButton");
  assert.deepEqual(await page.evaluate(() => [askText.value, askDays.value, document.getElementById("askTime").value]), ["The hockey scores", "0,1,2,3,4,5,6", "08:00"]);
  await page.click("#askSave");
  await page.waitForSelector("#askList li");
  assert.match(await page.textContent("#askList li"), /The hockey scoresEvery day at 8:00/);
  assert.deepEqual(db.asks[0].days, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(await page.inputValue("#messageInput"), "");
  await page.click("#askList button:has-text('Pause')");
  await page.waitForSelector("#askList button:has-text('Resume')");
  await page.click("#askList button:has-text('Edit')");
  await page.fill("#askTime", "18:30");
  await page.click("#askSave");
  await page.waitForFunction(() => /6:30/.test(askList.textContent));
  assert.equal(db.asks.length, 1);
  await page.click("#askList button:has-text('Delete')");
  await page.waitForFunction(() => !askList.children.length);
  await page.click("#askClose");
  // the same words as a plain message
  await page.fill("#messageInput", "every morning, send me the hockey scores");
  await page.click("#sendButton");
  await page.click("#askNow");
  await page.waitForFunction(() => cur?.messages.length === 2);
  assert.deepEqual(db.errors, []);
  await page.close();
});

test("only clear requests are read as a schedule", { skip }, async () => {
  const { page } = await open({ chats: two() });
  const read = texts => page.evaluate(list => list.map(t => { const a = askFrom(t); return a && [a.question, a.days, a.time].join("|"); }), texts);
  assert.deepEqual(await read(["send me the weather in Toronto every weekday at 7:30", "Every Monday at 9am, give me top tech news.", "every night tell me a fun fact", "send me F1 news daily at 6pm", "every evening at 7 send me the scores"]),
    ["The weather in Toronto|1,2,3,4,5|07:30", "Top tech news|1|09:00", "A fun fact|0,1,2,3,4,5,6|21:00", "F1 news|0,1,2,3,4,5,6|18:00", "The scores|0,1,2,3,4,5,6|19:00"]);
  assert.deepEqual(await read(["give me a workout I can do every morning", "every morning I feel tired, tell me why", "tell me why dogs bark every night", "who won the game", "remind me every day to stretch"]), [null, null, null, null, null]);
  await page.close();
});

test("a scheduled answer shows on the home screen until its chat is opened", { skip }, async () => {
  const asks = [{ id: "k1", question: "Hockey scores", days: [1], at_time: "08:00:00", tz: "America/Toronto", paused: false, unread: 1, chat_id: "c1" }];
  const { page, db } = await open({ chats: two(), asks });
  await page.waitForSelector(".welcome-sub button");
  assert.equal(await page.textContent("#askCount"), "1");
  await page.click(".welcome-sub button");
  await page.waitForFunction(() => cur?.id === "c1" && askCount.hidden);
  await page.waitForTimeout(100);
  assert.equal(db.asks[0].unread, 0);
  assert.deepEqual(db.errors, []);
  await page.close();
});

test("the way back to the latest message shows only when it's out of sight", { skip }, async () => {
  const chats = two();
  chats[0].messages[1].content = "A long line.\n\n".repeat(80);
  const { page } = await open({ chats });
  await openFirst(page);
  const jump = page.locator("#jump");
  assert.equal(await jump.isVisible(), false);
  await page.evaluate(() => { $("chatView").scrollTop = 0; });
  await jump.waitFor();
  await jump.click();
  await jump.waitFor({ state: "hidden" });
  assert.ok(await page.evaluate(() => { const v = $("chatView"); return v.scrollHeight - v.scrollTop - v.clientHeight < 200; }));
});

test("every icon the page names has its drawing in the stylesheet", () => {
  const html = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");
  const drawn = new Set([...html.matchAll(/\.ti-([\w-]+)\{--i:/g)].map(m => m[1]));
  const labels = html.match(/ACTION_ICONS = \{(.*?)\}/)[1];
  const named = [/class="[^"]*\bti ti-([a-z][\w-]*)"/g, /\bicon\('([\w-]+)'\)/g, /(?:menuItem|\bitem)\([^,]+, (?:[^,']+\? )?'([\w-]+)'/g, /\? '[\w-]+' : '(pin)'/g, /iconName: '([\w-]+)'/g]
    .flatMap(re => [...html.matchAll(re)].map(m => m[1])).concat([...labels.matchAll(/: '([\w-]+)'/g)].map(m => m[1]));
  assert.ok(named.length > 50, String(named.length));
  assert.deepEqual([...new Set(named)].filter(name => !drawn.has(name)), []);
});

test("the app grows with a big window, and menus and dragged panels still land where they should", { skip }, async () => {
  const { page } = await open({ chats: two() });
  const box = sel => page.locator(sel).first().boundingBox();
  const big = await page.evaluate(() => BIG_WINDOW);
  for (const [width, height, scale] of [[1180, 788, 1], [1440, 800, 1], [2560, 1400, big]]) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(s => uiScale() === s, scale);
    assert.ok(Math.abs((await box(".sidebar")).width - 264 * scale) < 1);
    const app = await box(".app");
    assert.deepEqual([Math.round(app.width), Math.round(app.height)], [width, height]); // nothing hangs off the window
    const prompt = await box("#composerWrap");
    assert.ok(Math.abs(prompt.y + prompt.height - height) < 2); // at the bottom, on the home screen too

    await page.hover('.hi:has-text("First chat")');
    await page.locator('.hi:has-text("First chat") .hd').click();
    await page.evaluate(() => Promise.all($("rowMenu").getAnimations().map(a => a.finished))); // it opens with a small zoom
    const dots = await box('.hi:has-text("First chat") .hd'), menu = await box("#rowMenu");
    assert.ok(Math.abs(menu.x - dots.x) < 2 && Math.abs(menu.y - dots.y - dots.height - 4 * scale) < 2);
    await page.keyboard.press("Escape");
  }
  await page.evaluate(() => { $("studyBtn").click(); $("noteToggle").click(); });
  const from = await box("#noteHead");
  await page.mouse.move(from.x + 40, from.y + 15);
  await page.mouse.down();
  await page.mouse.move(from.x - 260, from.y - 85);
  await page.mouse.up();
  const to = await box("#noteHead");
  assert.ok(Math.abs(to.x - from.x + 300) < 3 && Math.abs(to.y - from.y + 100) < 3);
});

test("the corner button starts a private chat, comes back to it from Study, and leaves it", { skip }, async () => {
  const { page } = await open({ chats: two() });
  const button = page.locator("#privBtn"), state = () => page.evaluate(() => [!!cur?.private, $("privBtn").getAttribute("aria-pressed"), document.body.dataset.view]);
  await button.click();
  assert.deepEqual(await state(), [true, "true", "chat"]);
  const id = await page.evaluate(() => cur.id);
  await page.locator("#studyBtn").click();
  await button.click();
  assert.deepEqual([...await state(), await page.evaluate(() => cur.id)], [true, "true", "chat", id]);
  await button.click();
  assert.deepEqual(await state(), [false, "false", "chat"]);
});

test("photos from the web: each links to its page, one that won't load gives its place to the next, and they come back with the chat", { skip }, async () => {
  const photos = [1, 2, 3, 4, 5, 6, 7, 8].map(n => ({ src: `https://pics.test/${n}.jpg`, sig: "s", page: n === 3 ? "javascript:alert(1)" : `https://www.zoo${n}.test/p`, alt: `<b>Cat</b> ${n}` }));
  const messages = [{ role: "user", content: "show me cats" }, { role: "assistant", content: "Cats.", photos }];
  const { page } = await open({ chats: [{ id: "c1", title: "First chat", messages, updated_at: at, pinned: false, project_id: null }] });
  await page.route("**/api/web-photo**", route => /\/2\.jpg/.test(new URL(route.request().url()).searchParams.get("src")) ? route.fulfill({ status: 404 })
    : route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"/>' }));
  await openFirst(page);
  await page.waitForFunction(() => document.querySelectorAll(".photos img.ok").length === 6);
  assert.deepEqual(await page.locator(".photos .ph-site").allInnerTexts(), ["zoo1.test", "zoo8.test", "zoo4.test", "zoo5.test", "zoo6.test", "zoo7.test"]);
  assert.equal(await page.locator(".photos a").first().getAttribute("href"), "https://www.zoo1.test/p");
  assert.equal(await page.locator(".photos img").first().getAttribute("alt"), "<b>Cat</b> 1");
  await page.route("**/api/web-photo**", route => route.fulfill({ status: 404 }));
  await page.evaluate(() => { cur.messages[1].photos.forEach(p => { p.src += "?new"; }); renderThread(); }); // new addresses: the browser keeps loaded ones
  await page.waitForSelector(".photos-none");
  assert.equal(await page.locator(".photos").count(), 0);
});

test("type: only the font the page needs is fetched, from this site, and an old saved serif default doesn't stick", { skip }, async () => {
  const { page } = await open({ chats: two() });
  const fonts = () => page.evaluate(async () => { await document.fonts.ready; return performance.getEntriesByType("resource").map(r => r.name).filter(n => /font|woff/.test(n)); });
  assert.deepEqual(await fonts(), ["http://app.test/fonts/inter-latin.woff2"]);
  await page.evaluate(() => { localStorage.setItem("lz_prefs", '{"font":"serif","size":"large"}'); });
  await page.reload();
  await page.waitForFunction(() => user && chats.length);
  await openFirst(page);
  const reply = () => page.evaluate(() => { const s = getComputedStyle(document.querySelector(".message.ai .mc")); return s.fontFamily.split(",")[0] + " " + s.fontSize; });
  assert.equal(await reply(), "Inter 18px");
  await page.evaluate(() => document.querySelector('#fontSeg [data-v="serif"]').click());
  assert.equal(await reply(), "Newsreader 19px");
  for (const [, file] of fs.readFileSync(new URL("./index.html", import.meta.url), "utf8").matchAll(/url\((fonts\/[^)]+)\)/g)) assert.ok(fs.existsSync(new URL("./" + file, import.meta.url)), file);
});
