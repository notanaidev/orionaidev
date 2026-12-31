// Runs the real backend with every outside service faked, each answering after a set delay.
import { test, after } from "node:test";
import assert from "node:assert/strict";

Object.assign(process.env, { PORT: "0", SUPABASE_URL: "https://db.test", SUPABASE_PUBLISHABLE_KEY: "k", GROQ_API_KEY: "k", TAVILY_API_KEY: "k", OPENROUTER_API_KEY: "k" });
const DB = 60, SMALL_MODEL = 100, SEARCH = 300, MODEL = 100;
const realFetch = globalThis.fetch;
const sent = []; // chat requests that reached a model
let refuse = null; // makes the main model refuse the next request
const json = (data, init) => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" }, ...init });
const wait = (ms, value) => new Promise(r => setTimeout(r, ms, value));
globalThis.fetch = async (input, init) => {
  const url = String(input?.url || input);
  if (url.startsWith("http://127.0.0.1")) return realFetch(input, init);
  if (url.includes("/auth/v1/user")) return wait(DB, json({ id: "u1", is_anonymous: false }));
  if (url.includes("/rpc/add_quota")) return wait(DB, json(1));
  if (url.includes("db.test")) return wait(DB, json(url.includes("/memories") ? [{ category: "long_term", content: "Likes tea", updated_at: "2026-12-01" }] : []));
  if (url.includes("tavily")) return wait(SEARCH, json({ results: [{ title: "Result", url: "https://news.test/a", content: "Fresh fact" }] }));
  const body = JSON.parse(init.body);
  if (!body.stream) return wait(SMALL_MODEL, json({ choices: [{ message: { content: "rewritten query" } }] }));
  sent.push({ url, body });
  if (refuse) { const r = refuse; refuse = null; return wait(20, r); }
  return wait(MODEL, new Response('data: {"choices":[{"delta":{"content":"Hello there"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
};
const { server } = await import("./server.js");
if (!server.listening) await new Promise(r => server.once("listening", r));
after(() => { server.close(); server.closeAllConnections(); });

const b64 = o => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "u1", exp: Math.floor(Date.now() / 1000) + 3600 })}.${b64("sig")}`;
async function chat(messages, extra = {}) {
  sent.length = 0;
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
