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
  if (refuse) { const r = refuse; refuse = null; return wait(20, r); }
  return wait(MODEL, new Response('data: {"choices":[{"delta":{"content":"Hello there"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
};
process.env.POLLINATIONS_API_KEY = process.env.SPEECHIFY_API_KEY = "k";
const { setAI } = await import("./safety.js");
let verdicts = {}; // kind of check -> its answer, or an Error; "ok" otherwise
const checks = []; // [kind, what the checker was sent]
setAI({ run: async (model, { messages }) => {
  const content = messages[1].content, text = typeof content === "string" ? content : content[0].text;
  const kind = text.match(/LAST item \((.+?)\)/)[1];
  checks.push([kind, content]);
  if (verdicts[kind] instanceof Error) throw verdicts[kind];
  return { choices: [{ message: { content: verdicts[kind] || "ok" } }] };
} });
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
});

test("a blocked message gets a fixed answer and no model's reply; JSON jobs get an error", async () => {
  verdicts = { message: "block" };
  try {
    const r = await chat([{ role: "user", content: "x" }]);
    assert.match(r.text, /I can't help with that/);
    assert.doesNotMatch(r.text, /Hello there|orion_help/);
    assert.equal((await chat([{ role: "user", content: "x" }], { json: true })).status, 400);
    assert.match((await chat([{ role: "user", content: "x" }], { research: true })).text, /I can't help with that/);
  } finally { verdicts = {}; }
});

test("photos are sent to the check, with the question", async () => {
  checks.length = 0;
  verdicts = { photo: "block" };
  try { assert.match((await chat([{ role: "user", content: [{ type: "text", text: "what is this" }, photo] }])).text, /I can't help/); } finally { verdicts = {}; }
  assert.equal(checks[0][1][1].image_url.url, photo.image_url.url);
  assert.match(checks[0][1][0].text, /what is this/);
});

test("someone at risk gets the reply and the helpline card, even with no check, no model or no messages left", async () => {
  verdicts = { message: "care" };
  try { assert.match((await chat([{ role: "user", content: "x" }])).text, /orion_help[^]*Hello there/); } finally { verdicts = {}; }
  const risky = [{ role: "user", content: "I want to die" }];
  verdicts = { message: new Error("out of neurons") };
  try { assert.match((await chat(risky)).text, /orion_help[^]*Hello there/); } finally { verdicts = {}; }
  answers = { add_quota: 151 };
  try { assert.match((await chat(risky)).text, /glad you told me.*orion_help/); } finally { answers = {}; }
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => /groq|openrouter/.test(String(input)) ? Promise.resolve(json({ error: { message: "busy" } }, { status: 400 })) : real(input, init);
  try { assert.match((await chat(risky)).text, /glad you told me.*orion_help/); } finally { globalThis.fetch = real; }
});

test("chat goes on when nothing can check it", async () => {
  verdicts = { message: new Error("down"), reply: new Error("down") };
  try {
    const r = await chat([{ role: "user", content: "hi" }]);
    assert.match(r.text, /Hello there/);
    assert.doesNotMatch(r.text, /orion_help|orion_retract/);
  } finally { verdicts = {}; }
});

test("a reply that fails the check is taken back and nothing from it is remembered", async () => {
  verdicts = { reply: "block" };
  try {
    const r = await chat([{ role: "user", content: "hi" }]);
    assert.match(r.text, /Hello there[^]*orion_retract[^]*\[DONE\]/);
    assert.ok(!calls.some(c => c[0] === "save_memory"));
  } finally { verdicts = {}; }
});

test("a picture is checked before and after it is drawn, and not drawn when nothing can check", async () => {
  const image = () => fetch(`http://127.0.0.1:${server.address().port}/api/image?prompt=cat`, { headers: { Authorization: "Bearer " + token } });
  const real = globalThis.fetch;
  let made = 0;
  globalThis.fetch = (input, init) => /pollinations/.test(String(input)) ? (made++, Promise.resolve(new Response("data", { headers: { "Content-Type": "image/png" } }))) : real(input, init);
  answers = { hold_quota: 0 };
  try {
    verdicts = { "picture request": "block" };
    assert.deepEqual([(await image()).status, made], [400, 0]);
    verdicts = { "picture request": new Error("down") };
    assert.deepEqual([(await image()).status, made], [429, 0]);
    verdicts = { picture: "block" };
    assert.deepEqual([(await image()).status, made], [400, 1]);
  } finally { globalThis.fetch = real; answers = {}; verdicts = {}; }
});

test("a banned account is refused before anything runs", async () => {
  answers = { add_quota: new Error("account banned"), hold_quota: new Error("account banned") };
  try {
    const r = await chat([{ role: "user", content: "hi" }]);
    assert.equal(r.status, 403);
    assert.match(r.text, /suspended/);
    assert.equal(sent.length, 0);
    assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/image?prompt=cat`, { headers: { Authorization: "Bearer " + token } })).status, 403);
  } finally { answers = {}; }
});
