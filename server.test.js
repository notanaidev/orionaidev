// Runs the real backend with every outside service faked, each answering after a set delay.
import { test, after } from "node:test";
import assert from "node:assert/strict";

Object.assign(process.env, { PORT: "0", SUPABASE_URL: "https://db.test", SUPABASE_PUBLISHABLE_KEY: "k", GROQ_API_KEY: "k", TAVILY_API_KEY: "k", OPENROUTER_API_KEY: "k" });
const DB = 60, SMALL_MODEL = 100, SEARCH = 300, MODEL = 100;
const realFetch = globalThis.fetch;
const sent = []; // chat requests that reached a model
const calls = []; // database functions called, with their input
let answers = {}; // database function -> its answer, or an Error
let planned = null; // what the memory planner answers
const parts = []; // what the models answer next, in order
let refuse = null; // makes the main model refuse the next request
const json = (data, init) => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" }, ...init });
const wait = (ms, value) => new Promise(r => setTimeout(r, ms, value));
globalThis.fetch = async (input, init) => {
  const url = String(input?.url || input);
  if (url.startsWith("http://127.0.0.1")) return realFetch(input, init);
  if (url.includes("/auth/v1/user")) return wait(DB, json({ id: "u1", is_anonymous: false }));
  const rpc = url.match(/\/rpc\/(\w+)/)?.[1];
  if (rpc) calls.push([rpc, init?.body ? JSON.parse(init.body) : JSON.parse(await input.text())]);
  if (rpc in answers) return answers[rpc] instanceof Error ? json({ message: answers[rpc].message }, { status: 500 }) : json(answers[rpc]);
  if (url.includes("/rpc/add_quota")) return wait(DB, json(1));
  if (url.includes("db.test")) return wait(DB, json(url.includes("/memories") ? [{ category: "long_term", content: "Likes tea", updated_at: "2026-12-01" }] : []));
  if (url.includes("tavily")) return wait(SEARCH, json({ results: [{ title: "Result", url: "https://news.test/a", content: "Fresh fact" }] }));
  const body = JSON.parse(init.body);
  if (!body.stream) return wait(SMALL_MODEL, json({ choices: [{ message: { content: planned || "rewritten query" } }] }));
  sent.push({ url, body });
  if (parts.length) return wait(20, parts.shift());
  if (refuse) { const r = refuse; refuse = null; return wait(20, r); }
  return wait(MODEL, new Response('data: {"choices":[{"delta":{"content":"Hello there "}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
};
process.env.POLLINATIONS_API_KEY = process.env.SPEECHIFY_API_KEY = "k";
const { server } = await import("./server.js");
if (!server.listening) await new Promise(r => server.once("listening", r));
after(() => { server.close(); server.closeAllConnections(); });

const b64 = o => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "u1", exp: Math.floor(Date.now() / 1000) + 3600 })}.${b64("sig")}`;
async function chat(messages, extra = {}) {
  sent.length = calls.length = 0;
  const at = performance.now();
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/chat`, { method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ messages, memory: true, ...extra }) });
  const text = await r.text();
  return { status: r.status, text, ms: performance.now() - at };
}
const notes = () => sent.at(-1).body.messages.filter(m => m.role === "system").map(m => m.content).join("\n");
const photo = { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } };

test("a follow-up about current things gathers memory and search at the same time", async () => {
  const r = await chat([{ role: "user", content: "tell me about Real Madrid" }, { role: "assistant", content: "A club." }, { role: "user", content: "who is the captain today" }]);
  assert.match(r.text, /Hello there/);
  assert.match(notes(), /Likes tea/);
  assert.match(notes(), /Fresh fact/);
  const oneByOne = 5 * DB + SMALL_MODEL + SEARCH + MODEL; // sign-in, quota, facts, history, memories
  assert.ok(r.ms < oneByOne - 2 * DB, `took ${Math.round(r.ms)} ms`);
});

test("asking Orion who it is never searches, on the main or a backup model", async () => {
  for (const busy of [false, true]) {
    if (busy) refuse = json({ error: { message: "too large" } }, { status: 429 });
    const r = await chat([{ role: "user", content: "who are you" }]);
    assert.match(r.text, /Hello there/);
    assert.doesNotMatch(r.text, /Searching|executed_tools/);
    for (const s of sent) assert.doesNotMatch(JSON.stringify(s.body), /web_search|browser_search/);
  }
});

test("questions about the app get the facts about it, and aren't searched or treated as coding", async () => {
  const r = await chat([{ role: "user", content: "where is the source code for your latest version" }]);
  assert.match(notes(), /github\.com\/notanaidev\/orionaidev/);
  assert.doesNotMatch(r.text, /Searching|Writing the code/);
  await chat([{ role: "user", content: "how do planes fly" }]);
  assert.doesNotMatch(notes(), /github\.com/);
});

test("every message of a chat about Orion gets the facts, and only the backup model the honesty line", async () => {
  const said = ["tell me all aout orion ai then", "Explain Orion’s memory system", "then where can i use orion ai"], list = [];
  for (const q of said) {
    list.push({ role: "user", content: q });
    for (const busy of [false, true]) {
      if (busy) refuse = json({ error: { message: "too large" } }, { status: 429 });
      await chat(list);
      assert.match(notes(), /only place to use Orion is its website/, q);
      assert.equal(/Never invent facts/.test(notes()), busy);
      assert.doesNotMatch(JSON.stringify(sent.at(-1).body), /web_search|browser_search/);
    }
    list.push({ role: "assistant", content: "ok" });
  }
});

test("photo chats stay under the input limit, keeping the newest photo and the question", async () => {
  const old = Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: i ? "x".repeat(1100) : [{ type: "text", text: "old" }, photo] }));
  await chat([{ role: "system", content: "s".repeat(3000) }, ...old, { role: "user", content: [{ type: "text", text: "what is this" }, photo] }]);
  const { messages } = sent[0].body;
  assert.equal(JSON.stringify(messages).split('"image_url":{').length - 1, 1);
  assert.equal(messages.at(-1).content[0].text, "what is this");
  assert.ok(JSON.stringify(messages).length / 3.8 + 2048 < 7000);
});

test("a photo message waits out a short limit instead of trying the slow backup", async () => {
  refuse = json({ error: { message: "Rate limit reached. Please try again in 0.3s." } }, { status: 429 });
  const r = await chat([{ role: "user", content: [{ type: "text", text: "what is this" }, photo] }]);
  assert.match(r.text, /Hello there/);
  assert.deepEqual(sent.map(s => new URL(s.url).host), ["api.groq.com", "api.groq.com"]);
});

test("when every model is busy the page is not sent to the backup server", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => /groq|openrouter/.test(String(input)) ? Promise.resolve(json({ error: { message: "busy" } }, { status: 400 })) : real(input, init);
  try { assert.equal((await chat([{ role: "user", content: "hi" }])).status, 429); } finally { globalThis.fetch = real; }
});

test("a memory that couldn't be saved, deleted or searched is reported as failed", async () => {
  planned = JSON.stringify({ search: true, terms: ["sister"], remember: { category: "long_term", content: "Has a sister" }, forget: ["tea"] });
  answers = { save_memory: new Error("down"), forget_memories: new Error("down"), search_history: new Error("down"), search_memories: new Error("down") };
  try {
    assert.match((await chat([{ role: "user", content: "remember my sister and forget tea" }])).text, /Hello there/);
    assert.match(notes(), /Tried to save a memory but it failed/);
    assert.match(notes(), /Tried to delete a memory but it failed/);
    assert.match(notes(), /The memory search failed this time/);
    assert.doesNotMatch(notes(), /Saved to memory|nothing was deleted|No matching conversation/);
  } finally { planned = null; answers = {}; }
});

test("over today's message limit nothing reaches a model, and a title has its own count", async () => {
  answers = { add_quota: 151 };
  try {
    assert.equal((await chat([{ role: "user", content: "hi" }])).status, 429);
    assert.equal(sent.length, 0);
  } finally { answers = {}; }
  const counted = async (content, extra) => { await chat([{ role: "user", content }], extra); return calls.find(c => c[0] === "add_quota")[1].p_kind; };
  assert.equal(await counted("hi"), "chat");
  assert.equal(await counted("Write a short title", { max_tokens: 300 }), "title");
  assert.equal(await counted("x".repeat(3000), { max_tokens: 300 }), "chat"); // not a way around the message limit
});

test("pictures and read-aloud are held before the work starts, and refused at the limit", async () => {
  const base = `http://127.0.0.1:${server.address().port}/api/`, headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  const image = () => fetch(base + "image?prompt=cat", { headers });
  const speech = () => fetch(base + "speech", { method: "POST", headers, body: JSON.stringify({ text: "hello" }) });
  const real = globalThis.fetch;
  let made = 0, works = true;
  globalThis.fetch = (input, init) => /pollinations|speechify/.test(String(input))
    ? (made++, Promise.resolve(new Response("data", { status: works ? 200 : 500, headers: { "Content-Type": "image/png" } }))) : real(input, init);
  try {
    answers = { hold_quota: -1 };
    assert.deepEqual([(await image()).status, (await speech()).status, made], [429, 429, 0]);
    answers = { hold_quota: 25 };
    assert.match((await (await image()).json()).error, /25s/);
    answers = { hold_quota: 0 };
    calls.length = 0;
    assert.deepEqual([(await image()).status, (await speech()).status, made], [200, 200, 2]);
    assert.deepEqual(calls.map(c => c[0]), ["hold_quota", "add_quota", "hold_quota", "add_quota"]);
    works = false;
    calls.length = 0;
    assert.equal((await image()).status, 503);
    assert.deepEqual(calls.map(c => c[0]), ["hold_quota"]); // a failed picture isn't counted
  } finally { globalThis.fetch = real; answers = {}; }
});

test("code and essays go to the model with room for them, everything else to Auren", async () => {
  const model = async content => { await chat([{ role: "user", content }]); return sent[0].body.model; };
  assert.equal(await model("write an essay about rivers"), "openai/gpt-oss-120b");
  assert.equal(await model("how do rivers form?"), "qwen/qwen3.8-27b");
  refuse = json({ error: { message: "busy" } }, { status: 429 });
  await chat([{ role: "user", content: "Write a short title" }], { max_tokens: 300 }); // small jobs don't use up Auren's day
  assert.deepEqual(sent.map(s => s.body.model), ["openai/gpt-oss-20b", "openai/gpt-oss-120b"]);
});

test("each message gets the short prompt first and only the rules it calls for", async () => {
  await chat([{ role: "system", content: "The user's name is Sam." }, { role: "user", content: "¿Cómo puedo resolver la ecuación x^2 = 9?" }], { followups: true });
  const { messages } = sent[0].body;
  assert.match(messages[0].content, /^You are Orion, .*Today is /);
  assert.match(notes(), /Reply in Spanish\.\nWrite maths in LaTeX\.\n.*#ask/);
  assert.match(notes(), /name is Sam/);
  await chat([{ role: "user", content: "hi" }]);
  assert.match(notes(), /Reply in English\./); // too short to tell
  assert.doesNotMatch(notes(), /LaTeX|#ask|Answer from these results/);
  await chat([{ role: "user", content: "who is the captain of Real Madrid today" }]);
  assert.match(notes(), /Answer from these results, not memory\. Link the pages you used\./);
  await chat([{ role: "system", content: "Reply with JSON" }, { role: "user", content: "x" }], { json: true });
  assert.doesNotMatch(notes(), /You are Orion/);
});

test("voice: the second Whisper model steps in, silence comes back empty, and bad sound is refused", async () => {
  const say = (type = "audio/mp4") => fetch(`http://127.0.0.1:${server.address().port}/api/transcribe`, { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": type }, body: "sound" });
  const real = globalThis.fetch, used = [];
  let replies = [];
  globalThis.fetch = (input, init) => {
    if (!/transcriptions/.test(String(input))) return real(input, init);
    used.push([init.body.get("model"), init.body.get("file").name]);
    return Promise.resolve(replies.shift());
  };
  try {
    replies = [json({}, { status: 429 }), json({ text: "x", segments: [{ text: " Hello", no_speech_prob: 0.01 }, { text: " Thank you.", no_speech_prob: 0.9 }] })];
    assert.deepEqual(await (await say()).json(), { text: "Hello" });
    assert.deepEqual(used, [["whisper-large-v3-turbo", "voice.mp4"], ["whisper-large-v3", "voice.mp4"]]);
    replies = [json({}, { status: 429 }), json({}, { status: 429 })];
    assert.equal((await say()).status, 429);
    assert.equal((await say("audio/x-evil")).status, 400);
    assert.equal((await say("text/plain")).status, 400);
  } finally { globalThis.fetch = real; }
});

test("a backup model that wants a better search gets one, instead of every model being tried", async () => {
  const real = globalThis.fetch, asked = [], searches = [];
  globalThis.fetch = (input, init) => {
    const url = String(input?.url || input);
    if (url.includes("tavily")) searches.push(JSON.parse(init.body).query);
    if (!/groq|openrouter/.test(url)) return real(input, init);
    const body = JSON.parse(init.body);
    if (!body.stream) return real(input, init);
    asked.push(body.model);
    if (body.model.startsWith("qwen/")) return Promise.resolve(json({ error: { message: "too large" } }, { status: 429 }));
    if (asked.filter(m => m === body.model).length > 1) return real(input, init);
    const call = { choices: [{ delta: { tool_calls: [{ function: { name: "web_search", arguments: '{"query":"better words"}' } }] } }] };
    return Promise.resolve(new Response(`data: ${JSON.stringify(call)}\n\ndata: [DONE]\n\n`));
  };
  try {
    const r = await chat([{ role: "user", content: "who is the captain of Real Madrid today" }]);
    assert.match(r.text, /Hello there/);
    assert.equal(searches.length, 2);
    assert.match(searches[1], /^better words/);
    assert.deepEqual(asked, ["qwen/qwen3.8-27b", "openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-120b"]);
  } finally { globalThis.fetch = real; }
});

test("the page hears about a search as it starts, and about a failure once the stream is open", async () => {
  const ask = [{ role: "user", content: "who is the captain of Real Madrid today" }];
  const r = await chat(ask);
  assert.ok(r.text.startsWith('data: {"orion_doing":"Searching","what":"who is the captain of Real Madrid'), r.text.slice(0, 200));
  assert.ok(r.text.indexOf("orion_doing") < r.text.indexOf("executed_tools"));
  assert.doesNotMatch((await chat([{ role: "user", content: "hi" }])).text, /orion_doing/);
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => /groq|openrouter/.test(String(input)) && JSON.parse(init.body).stream ? Promise.resolve(json({ error: { message: "busy" } }, { status: 400 })) : real(input, init);
  try {
    const failed = await chat(ask);
    assert.equal(failed.status, 200);
    assert.match(failed.text, /orion_error/);
  } finally { globalThis.fetch = real; }
});

const part = (content, finish_reason = "stop") => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason }] })}\n\ndata: [DONE]\n\n`);
const said = r => r.text.split("\n").filter(l => l.startsWith("data: {")).map(l => JSON.parse(l.slice(6)).choices?.[0]?.delta?.content || "").join("");

test("code cut off by a length limit is carried on by the free coding model as one reply", async () => {
  parts.push(part("```html\n<p>one</p>\n<p>tw", "length"), part("```html\n<p>two</p>\n<p>thr", "length"), part("<p>three</p>"));
  const r = await chat([{ role: "user", content: "make a snake game" }]);
  assert.equal(said(r), "```html\n<p>one</p>\n<p>two</p>\n<p>three</p>\n```\n");
  assert.deepEqual(sent.map(s => s.body.model), ["openai/gpt-oss-120b", "z-ai/glm-5.3:free", "z-ai/glm-5.3:free"]);
  assert.equal(sent[1].body.max_tokens, 16000);
  assert.equal(sent[1].body.messages.at(-2).content, "```html\n<p>one</p>\n");
  assert.match(r.text, /\[DONE\]/);
});

test("Auren is never asked for more than Groq lets it write, and a longer answer is carried on with the same search results", async () => {
  const budget = async (content, extra) => { await chat([{ role: "user", content }], extra); return [sent[0].body.model, sent[0].body.max_tokens]; };
  assert.deepEqual(await budget("how do rivers form?"), ["qwen/qwen3.8-27b", 600]);
  assert.deepEqual(await budget("solve 3x + 2 = 11"), ["qwen/qwen3.8-27b", 1000]);
  assert.deepEqual(await budget([{ type: "text", text: "what is this" }, photo]), ["qwen/qwen3.8-27b", 1000]);
  parts.push(part("The captain is Da", "length"), part("Dani, since May."));
  const r = await chat([{ role: "user", content: "who is the captain of Real Madrid today" }]);
  assert.equal(said(r), "The captain is Dani, since May.");
  assert.deepEqual(sent.map(s => s.body.model), ["qwen/qwen3.8-27b", "openai/gpt-oss-120b"]);
  assert.match(notes(), /Fresh fact/);
  parts.push(part("A cat on a ma", "length"));
  assert.match(said(await chat([{ role: "user", content: [{ type: "text", text: "what is this" }, photo] }])), /^A cat on a\s+This reply was cut off.*Continue the answer/);
  assert.equal(sent.length, 1);
});

test("code that no model can carry on ends with a closed block and a way to continue", async () => {
  parts.push(part("```html\n<p>one</p>\n<p", "length"), ...Array.from({ length: 4 }, () => json({ error: { message: "busy" } }, { status: 503 })));
  const r = await chat([{ role: "user", content: "make a snake game" }]);
  assert.match(said(r), /<p>one<\/p>\n\n```\n\nThis reply was cut off.*#ask "Continue the code/);
  assert.equal(parts.length, 0);
});

test("a change to long code goes to a model that gets all of it", async () => {
  const code = "```html\n" + "x".repeat(30000) + "\n```";
  await chat([{ role: "user", content: "make a snake game" }, { role: "assistant", content: code }, { role: "user", content: "what are the controls" }, { role: "assistant", content: "Arrow keys." }, { role: "user", content: "add sound effects" }]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.model, "z-ai/glm-5.3:free");
  assert.ok(sent[0].body.messages.some(m => m.content === code));
  assert.match(notes(), /whole updated code/);
});

test("a source's logo is fetched by site name only, and anything else is refused", async () => {
  const icon = host => realFetch(`http://127.0.0.1:${server.address().port}/api/site-icon?host=` + encodeURIComponent(host));
  const real = globalThis.fetch, asked = [];
  let type = "image/png";
  globalThis.fetch = (input, init) => { asked.push(String(input)); return Promise.resolve(new Response("x", { headers: { "Content-Type": type } })); };
  try {
    const ok = await icon("youtube.com");
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get("cache-control"), /public/);
    for (const bad of ["", "localhost", "127.0.0.1", "a.com/x", "a.com&url=b.com", "http://a.com"]) assert.equal((await icon(bad)).status, 400, bad);
    assert.deepEqual(asked, ["https://www.google.com/s2/favicons?domain=youtube.com&sz=64"]);
    type = "text/html";
    assert.equal((await icon("b.com")).status, 404);
  } finally { globalThis.fetch = real; }
});

const run = "11111111-2222-4333-8444-555555555555";
const runAsk = id => { sent.length = calls.length = 0; return fetch(`http://127.0.0.1:${server.address().port}/api/ask`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ run: id }) }); };
test("a scheduled ask is searched, answered and saved with its sources, without using up the person's messages", async () => {
  answers = { claim_ask: [{ user_id: "u1", question: "Hockey scores", tz: "America/Toronto" }], finish_ask: true };
  try {
    const r = await runAsk(run);
    assert.equal(await r.text(), ""); // the answer goes to the chat, not to whoever called
    assert.match(notes(), /runs by itself[\s\S]*Fresh fact|Fresh fact[\s\S]*runs by itself/);
    assert.equal(sent.length, 1);
    const saved = calls.find(c => c[0] === "finish_ask")[1];
    assert.equal(saved.p_run, run);
    assert.equal(saved.p_reply.content, "Hello there");
    assert.deepEqual(saved.p_reply.sources, ["https://news.test/a"]);
    assert.match(saved.p_reply.thinking.steps[0].q, /^Hockey scores \w+ \d+, \d{4}$/);
    assert.ok(!calls.some(c => c[0] === "add_quota"));
  } finally { answers = {}; }
});

test("a scheduled ask with an unknown id does nothing, and a failed one saves nothing", async () => {
  answers = { claim_ask: [] };
  assert.equal((await runAsk(run)).status, 404);
  assert.equal((await runAsk("nope")).status, 404);
  assert.equal(sent.length, 0);
  answers = { claim_ask: [{ user_id: "u1", question: "A fun fact", tz: "UTC" }] };
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => /groq|openrouter/.test(String(input)) ? Promise.resolve(json({ error: { message: "busy" } }, { status: 400 })) : real(input, init);
  try { await (await runAsk(run)).text(); } finally { globalThis.fetch = real; answers = {}; }
  assert.ok(!calls.some(c => c[0] === "finish_ask"));
});

test("asking to see something shows signed photos from the web, and the server fetches nothing else", async () => {
  const real = globalThis.fetch, asked = [], got = [];
  let type = "image/jpeg", status = 200, location = "";
  const image = (url, description) => ({ url, description });
  globalThis.fetch = (input, init) => {
    const url = String(input?.url || input);
    if (url.includes("tavily")) { asked.push(JSON.parse(init.body)); return Promise.resolve(json({
      images: [image("https://1.1.1.1/a.jpg", "A snow leopard"), image("https://1.1.1.1/logo.png", "Zoo logo"), image("http://[::1]/x.jpg", "bad")],
      results: [{ title: "Zoo", url: "https://zoo.test/leopards", content: "Cats", images: [image("https://1.1.1.1/a.jpg?w=2", "same"), image("https://1.1.1.1/b.jpg", "Two snow leopards"), image("https://1.1.1.1/c.jpg", "A car park")] }] })); }
    if (/1\.1\.1\.1|\[::1\]/.test(url)) { got.push(url); return Promise.resolve(new Response("pic", { status, headers: { "Content-Type": type, ...(location && { location }) } })); }
    return real(input, init);
  };
  const load = p => realFetch(`http://127.0.0.1:${server.address().port}/api/web-photo?` + new URLSearchParams(p));
  try {
    const ask = [{ role: "user", content: "show me pictures of snow leopards" }];
    const r = await chat(ask, { photos: true });
    assert.deepEqual([asked[0].query, asked[0].include_images, asked[0].safe_search], ["snow leopards photos", true, true]);
    assert.match(notes(), /already on screen above your reply/);
    const { orion_photos: photos } = r.text.split("\n").filter(l => l.startsWith("data: {")).map(l => JSON.parse(l.slice(6))).find(e => e.orion_photos);
    assert.deepEqual(photos.map(p => [p.src, p.page]), [["https://1.1.1.1/a.jpg", "https://1.1.1.1/a.jpg"], ["http://[::1]/x.jpg", "http://[::1]/x.jpg"], ["https://1.1.1.1/b.jpg", "https://zoo.test/leopards"]]);
    assert.ok(!JSON.stringify(sent[0].body).includes("b.jpg")); // addresses cost tokens and the model has no use for them
    const ok = await load(photos[0]);
    assert.deepEqual([ok.status, ok.headers.get("content-type"), await ok.text()], [200, "image/jpeg", "pic"]);
    assert.equal((await load({ src: "https://1.1.1.1/other.jpg", sig: photos[0].sig })).status, 400);
    assert.equal((await load({ src: photos[0].src })).status, 400);
    assert.equal((await load(photos[1])).status, 404); // signed, but the server's own network
    type = "text/html";
    assert.equal((await load(photos[0])).status, 404);
    status = 302; location = "http://127.0.0.1/secret";
    assert.equal((await load(photos[0])).status, 404);
    assert.ok(got.every(u => u === "https://1.1.1.1/a.jpg"), got.join());
    await chat(ask); // an older page, or a scheduled ask
    assert.doesNotMatch(notes(), /on screen above/);
  } finally { globalThis.fetch = real; }
});

test("the model can ask for photos itself, in any language", async () => {
  const call = { choices: [{ delta: { tool_calls: [{ function: { name: "web_search", arguments: '{"query":"axolotl","photos":true}' } }] } }] };
  parts.push(new Response(`data: ${JSON.stringify(call)}\n\ndata: [DONE]\n\n`));
  await chat([{ role: "user", content: "enséñame un ajolote" }], { photos: true });
  assert.ok(sent[0].body.tools[0].function.parameters.properties.photos);
  assert.match(notes(), /No photos turned up/); // the fake search has none
});
