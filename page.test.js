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

// `db` is the fake server: its chats, and what was asked of it. `reply` answers /api/chat.
async function open({ chats = [], share = null, reply = null, events = [], failDelete = false, hold = null, guest = false } = {}) {
  const page = await browser.newPage();
  const db = { chats, log: [], errors: [] };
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
    if (url.pathname.endsWith("/api/chat")) return reply ? route.fulfill({ headers: { ...cors, "content-type": "text/event-stream" }, body: [{ choices: [{ delta: { content: reply } }] }, ...events].map(e => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n" }) : json({ error: "busy" }, 429);
    if (url.pathname.endsWith("/api/image")) return route.fulfill({ headers: { ...cors, "content-type": "image/png" }, body: "png" });
    if (url.pathname.includes("/object/list/")) return json([]);
    if (/\/(rest|storage)\//.test(url.pathname)) return json([]);
    return route.abort();
  });
  if (!share && !guest) await page.addInitScript(() => window === top && localStorage.setItem("lz_session", JSON.stringify({ access_token: "t", refresh_token: "r", user: { id: "u1", email: "a@b.c" } })));
  await page.goto("http://app.test/" + (share ? "?share=00000000-0000-0000-0000-000000000000" : ""));
  if (hold || guest) return { page, db };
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

test("the helpline card shows, is kept with the reply, and isn't shared", { skip }, async () => {
  const { page, db, saves } = await open({ chats: two(), reply: "I'm here.", events: [{ orion_help: true }] });
  await openFirst(page);
  await page.evaluate(() => send(3));
  assert.equal(await page.locator(".help-card a").getAttribute("href"), "https://findahelpline.com/");
  assert.equal(saves().at(-1).body.messages.at(-1).help, true);
  await page.evaluate(() => renderThread());
  assert.equal(await page.locator(".help-card").count(), 1);
  await page.evaluate(() => openShare());
  assert.ok(!("help" in db.log.find(l => l.path.endsWith("/shares")).body.messages.at(-1)));
  assert.deepEqual(db.errors, []);
});

test("a reply that is taken back is replaced and saved without its text", { skip }, async () => {
  const { page, saves } = await open({ chats: two(), reply: "bad words", events: [{ orion_retract: "This reply was removed." }] });
  await openFirst(page);
  await page.evaluate(() => send(3));
  assert.deepEqual(await contents(page), ["q1", "a1", "q2", "This reply was removed."]);
  assert.ok(!(await page.locator("#messages").innerText()).includes("bad words"));
  assert.equal(saves().at(-1).body.messages.at(-1).content, "This reply was removed.");
});

test("a reply can be reported with its question", { skip }, async () => {
  const { page, db } = await open({ chats: two() });
  await openFirst(page);
  await page.locator(".ab.report").last().click();
  await page.locator('#reportReasons label:has-text("Wrong")').click();
  await page.fill("#reportNote", "not true");
  await page.locator("#reportSend").click();
  await page.locator('#reportStatus:has-text("was sent")').waitFor();
  assert.deepEqual(db.log.find(l => l.path.endsWith("/report_reply")).body, { p_reason: "wrong", p_note: "not true", p_question: "q2", p_reply: "a2", p_model: "" });
  await page.keyboard.press("Escape");
  assert.ok(!await page.locator("#reportModal").isVisible());
  assert.deepEqual(db.errors, []);
});
