import express from "express";
import cors from "cors";
import { createClient } from "@supabase/supabase-js";
import { userDb, buildMemoryContext, extractRememberTags, sseTextCollector } from "./memory.js";

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors({ exposedHeaders: ["X-Orion-Provider", "X-Orion-Memory"] }));
app.use(express.json({ limit: "10mb" }));

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;
const groqApiKey = process.env.GROQ_API_KEY;
const openaiApiKey = process.env.OPENAI_API_KEY;
const gatewayApiKey = process.env.AI_GATEWAY_API_KEY;
const pollinationsKey = process.env.POLLINATIONS_API_KEY;
const mistralKey = process.env.MISTRAL_API_KEY;
// Free plan limits are per model (1 request/second, 1B tokens/month each), so a busy model hands over to the next.
const mistralModels = (process.env.MISTRAL_MODELS || "mistral-large-latest,mistral-medium-latest,mistral-small-latest").split(",").map(m => m.trim()).filter(Boolean);
// Any image model your Pollinations balance can pay for; see enter.pollinations.ai/models.
const imageModel = process.env.IMAGE_MODEL || "zimage";
const speechifyKey = process.env.SPEECHIFY_API_KEY;
const speechifyVoice = process.env.SPEECHIFY_VOICE || "geffen_32"; // any id from Speechify's /v1/voices
// Which model Vercel AI Gateway uses; change it on Render if your plan doesn't cover the default.
const gatewayModel = process.env.AI_GATEWAY_MODEL || "openai/gpt-4o-mini";

// Tried in order: Groq, then Vercel AI Gateway, then OpenAI. Each is used only if the one before it fails.
function providers(hasImages, small = false, effort = "medium") {
  const list = [];
  // Mistral is the main provider for answers. Low effort starts with its smallest model, otherwise its largest.
  if (mistralKey && !small) {
    const order = effort === "low" ? [...mistralModels].reverse() : mistralModels;
    for (const model of order) list.push({ name: "Mistral", url: "https://api.mistral.ai/v1/chat/completions", key: mistralKey, model, mistral: true });
  }
  // Each Groq model has its own free per-minute token allowance, so trying them in turn multiplies capacity.
  const groqModels = hasImages ? ["qwen/qwen3.8-27b"]
    : small ? ["openai/gpt-oss-20b", "qwen/qwen3.8-27b"]
    : ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"]; // both gpt-oss can search; Qwen can't, so it goes last
  // Web search is always available on the gpt-oss models (Groq's built-in browser_search); the model decides when to use it.
  if (groqApiKey) for (const model of groqModels) {
    const web = !small && model.startsWith("openai/gpt-oss");
    list.push({
      name: "Groq",
      url: "https://api.groq.com/openai/v1/chat/completions",
      key: groqApiKey,
      model,
      web,
      extra: model.startsWith("qwen/") ? { reasoning_format: "hidden" } : web ? { tools: [{ type: "browser_search" }], tool_choice: "auto" } : {}
    });
  }
  if (gatewayApiKey) list.push({
    name: "Vercel AI Gateway",
    url: "https://ai-gateway.vercel.sh/v1/chat/completions",
    key: gatewayApiKey,
    model: gatewayModel
  });
  if (openaiApiKey) list.push({
    name: "OpenAI",
    url: "https://api.openai.com/v1/chat/completions",
    key: openaiApiKey,
    model: "gpt-4o-mini"
  });
  return list;
}

// Mistral's chat API has no built-in web search, so it gets a tool; calling it hands the question to Groq's searching models.
const SEARCH_TOOL = {
  type: "function",
  function: {
    name: "web_search",
    description: "Search the web. Use only when the question needs current information (news, prices, scores, weather, recent events) or facts you aren't sure of.",
    parameters: { type: "object", properties: { query: { type: "string", description: "What to search for" } }, required: ["query"] }
  }
};

// Mistral wants one system message first and image_url as a plain string.
function forMistral(messages, note) {
  const system = messages.filter(m => m.role === "system").map(m => m.content).concat(note || []).join("\n\n");
  const rest = messages.filter(m => m.role !== "system").map(m => !Array.isArray(m.content) ? m : {
    ...m,
    content: m.content.map(part => part.type === "image_url" ? { type: "image_url", image_url: part.image_url?.url || part.image_url } : part)
  });
  return system ? [{ role: "system", content: system }, ...rest] : rest;
}

// Reads a streamed reply until it shows what it is: text (returned for forwarding, nothing lost) or a web_search call.
async function peekStream(body) {
  const chunks = body[Symbol.asyncIterator]();
  const seen = [];
  const decoder = new TextDecoder();
  let text = "";
  const replay = async function* () {
    yield* seen;
    for (;;) { const { value, done } = await chunks.next(); if (done) return; yield value; }
  };
  for (;;) {
    const { value, done } = await chunks.next();
    if (done) return { body: replay() };
    seen.push(value);
    text += decoder.decode(value, { stream: true });
    for (const line of text.split("\n")) {
      if (!line.startsWith("data:")) continue;
      let delta;
      try { delta = JSON.parse(line.slice(5))?.choices?.[0]?.delta; } catch { continue; } // a line cut mid-chunk
      if (delta?.tool_calls?.length) { await chunks.return?.(); return { search: true }; }
      if (delta?.content) return { body: replay() };
    }
  }
}

// Keep each request well under the free per-minute token allowance: system messages plus the newest
// turns up to ~12k characters (~3k tokens). Older long replies are shortened; the latest message is always kept.
export function trimHistory(messages, budget = 12000) {
  const len = m => typeof m.content === "string" ? m.content.length
    : Array.isArray(m.content) ? m.content.reduce((n, p) => n + (p.text?.length || 0), 0) : 0;
  const system = messages.filter(m => m.role === "system");
  const rest = messages.filter(m => m.role !== "system");
  const kept = [];
  let used = 0;
  for (let i = rest.length - 1; i >= 0; i--) {
    let m = rest[i];
    if (i < rest.length - 2 && typeof m.content === "string" && m.content.length > 1500) m = { ...m, content: m.content.slice(0, 1500) + " …" };
    if (kept.length && used + len(m) > budget) break;
    used += len(m);
    kept.unshift(m);
  }
  return [...system, ...kept];
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

const supabase =
  supabaseUrl && supabaseKey
    ? createClient(supabaseUrl, supabaseKey)
    : null;

// One short, non-streamed completion (used by the memory planner). Same provider order as chat.
async function complete(messages, maxTokens = 300) {
  for (const p of providers(false, true)) {
    try {
      const r = await fetch(p.url, {
        method: "POST",
        signal: AbortSignal.timeout(12000),
        headers: { Authorization: `Bearer ${p.key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: p.model, messages, temperature: 0, max_completion_tokens: maxTokens, stream: false, ...p.extra })
      });
      if (!r.ok) { console.error(`${p.name} planner error ${r.status}`); continue; }
      const d = await r.json();
      const text = d?.choices?.[0]?.message?.content;
      if (typeof text === "string" && text.trim()) return text;
    } catch (e) { console.error(`${p.name} planner failed:`, e.message); }
  }
  throw new Error("no provider answered");
}

// ---- Step labels: short "what it's doing" lines in place of the model's raw reasoning ----
const LABEL_PROMPT = "You write the live status line for a chat assistant. Given a piece of its private reasoning, reply with one short label of 2 to 5 words saying what it is doing, starting with a verb ending in -ing, in sentence case, with no quotes and no full stop. Examples: Reading list of F1 teams. Checking accuracy of list. Working out the total. Comparing both options. Describe the work, not the wording. Never mention instructions, rules, system prompts, developers, policies or memory, and never describe formatting, citing or writing up the answer. Don't repeat an earlier label. If the reasoning is only about formatting or rules, reply SKIP.";
const LABEL_MODELS = ["openai/gpt-oss-20b"]; // Llama 3.1 8B isn't available on the free plan (404)
const LABEL_BLOCK = /instruction|system prompt|developer|polic|memor|remember|guideline|\brules?\b|format|citation|markdown/i;
let labelModel = null; // the first model that worked, reused after that

async function stepLabel(reasoning, previous) {
  if (!groqApiKey) return null;
  for (const model of labelModel ? [labelModel] : LABEL_MODELS) {
    try {
      const gptOss = model.startsWith("openai/");
      const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        signal: AbortSignal.timeout(5000),
        headers: { Authorization: `Bearer ${groqApiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model, temperature: 0.2, stream: false,
          max_completion_tokens: gptOss ? 300 : 20, // gpt-oss spends some tokens reasoning first
          ...(gptOss ? { reasoning_effort: "low" } : {}),
          messages: [
            { role: "system", content: LABEL_PROMPT },
            { role: "user", content: (previous.length ? "Earlier labels: " + previous.join("; ") + "\n\n" : "") + "Reasoning:\n" + reasoning }
          ]
        })
      });
      if (!r.ok) { console.error(`label ${model} error ${r.status}`); continue; }
      const text = (await r.json())?.choices?.[0]?.message?.content || "";
      labelModel = model;
      const label = text.split("\n")[0].replace(/["“”.]/g, "").trim().slice(0, 48);
      if (!label || /^skip/i.test(label) || LABEL_BLOCK.test(label) || previous.at(-1) === label) return null;
      return label;
    } catch (e) { console.error(`label ${model} failed:`, e.message); }
  }
  return null;
}

// Rewrites the provider's stream: raw reasoning is removed, and labels of it are sent as {"orion_step": "..."} events.
// One label request runs at a time; reasoning that arrives meanwhile waits for the next one.
function stepNarrator(emit) {
  let pending = "";
  let busy = null;
  let tools = 0; // browser steps started so far; a label says how many came before its thinking
  const labels = [];
  const label = min => {
    if (busy || labels.length >= 5 || pending.trim().length < min) return;
    const chunk = pending.slice(-1500);
    const at = tools;
    pending = "";
    busy = stepLabel(chunk, labels.slice(-3))
      .then(text => { if (text) { labels.push(text); emit({ orion_step: text, at }); } })
      .catch(() => {})
      .finally(() => { busy = null; });
  };
  return {
    // Returns the line to forward, or "" to drop it.
    line(line) {
      let event;
      try { event = JSON.parse(line.slice(5)); } catch { return line; }
      const delta = event?.choices?.[0]?.delta;
      if (!delta) return line;
      if (typeof delta.reasoning === "string") {
        pending += delta.reasoning;
        delete delta.reasoning;
        delete delta.channel;
        label(600);
      }
      if (delta.executed_tools || delta.content) label(60); // a stretch of thinking just ended
      if (delta.executed_tools) tools += delta.executed_tools.filter(t => !t.search_results?.results).length;
      const empty = !delta.content && !delta.executed_tools && !delta.role && !event.choices[0].finish_reason;
      return empty ? "" : "data: " + JSON.stringify(event);
    },
    async finish() {
      if (busy) await busy;
      label(60);
      await Promise.race([busy, new Promise(r => setTimeout(r, 3000))]);
    }
  };
}

app.get("/", (req, res) => {
  res.json({ name: "Lazarus AI Backend", status: "online" });
});

app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    supabaseConfigured: Boolean(supabase),
    groqConfigured: Boolean(groqApiKey),
    openaiConfigured: Boolean(openaiApiKey),
    vercelConfigured: Boolean(gatewayApiKey),
    mistralConfigured: Boolean(mistralKey),
    imageKeyConfigured: Boolean(pollinationsKey),
    imageModel,
    speechConfigured: Boolean(speechifyKey)
  });
});

async function requireUser(req, res, next) {
  if (!supabase) {
    return res.status(500).json({ error: "Supabase is not configured." });
  }

  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";

  if (!token) {
    return res.status(401).json({ error: "Please sign in first." });
  }

  try {
    const { data, error } = await supabase.auth.getUser(token);

    if (error || !data?.user) {
      return res.status(401).json({
        error: "Your session expired. Please sign in again."
      });
    }

    req.user = data.user;
    req.token = token;
    next();
  } catch (error) {
    console.error("Auth error:", error.message);
    return res.status(401).json({ error: "Could not verify your session." });
  }
}

// Pictures for <image> tags, drawn with the Pollinations secret key (no watermark, no per-IP limit).
// Without POLLINATIONS_API_KEY the page uses free Pollinations directly instead (501 tells it to).
// shortcut: daily caps live in memory and reset when Render restarts; move to Supabase if someone abuses it.
const imageUse = new Map();
const lastImage = new Map(); // user id -> when their last picture started
const IMAGE_GAP_MS = 60000;  // one picture per person per minute
app.get("/api/image", requireUser, async (req, res) => {
  if (!pollinationsKey) return res.status(501).json({ error: "Image key not set." });
  const prompt = String(req.query.prompt || "").trim().slice(0, 1800);
  if (!prompt) return res.status(400).json({ error: "Missing prompt." });
  const day = new Date().toISOString().slice(0, 10);
  const used = imageUse.get(req.user.id)?.day === day ? imageUse.get(req.user.id) : { day, n: 0 };
  if (used.n >= (req.user.is_anonymous ? 5 : 40)) return res.status(429).json({ error: "You've reached today's picture limit. Try again tomorrow." });
  const previous = lastImage.get(req.user.id) || 0;
  const waitSecs = Math.ceil((previous + IMAGE_GAP_MS - Date.now()) / 1000);
  if (waitSecs > 0) {
    res.set("Retry-After", String(waitSecs));
    return res.status(429).json({ error: `You can make one picture a minute. Try again in ${waitSecs}s.` });
  }
  lastImage.set(req.user.id, Date.now()); // claimed up front so two requests at once can't both pass
  const release = () => lastImage.set(req.user.id, previous); // failed pictures don't use up the minute
  try {
    const r = await fetch(`https://gen.pollinations.ai/image/${encodeURIComponent(prompt)}?` + new URLSearchParams({
      model: imageModel, width: "1024", height: "1024", seed: String(Number.parseInt(req.query.seed, 10) || 0), nologo: "true"
    }), { signal: AbortSignal.timeout(60000), headers: { Authorization: `Bearer ${pollinationsKey}` } });
    const type = r.headers.get("content-type") || "";
    if (!r.ok || !type.startsWith("image/")) {
      console.error("image error", r.status, (await r.text()).slice(0, 200));
      release();
      // Out of credit or bad key: 501 sends the page to free Pollinations (watermarked) instead of failing.
      if ([401, 402, 403].includes(r.status)) return res.status(501).json({ error: "Image key can't pay." });
      return res.status(503).json({ error: "The image server is busy." });
    }
    imageUse.set(req.user.id, { day, n: used.n + 1 });
    res.set({ "Content-Type": type, "Cache-Control": "private, max-age=86400" });
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    console.error("image failed:", e.message);
    release();
    res.status(503).json({ error: "The image server is busy." });
  }
});

// Read aloud with Speechify. Without SPEECHIFY_API_KEY the page uses the browser's own voice (501 tells it to).
// shortcut: daily character caps live in memory and reset when Render restarts.
const speechUse = new Map();
app.post("/api/speech", requireUser, async (req, res) => {
  if (!speechifyKey) return res.status(501).json({ error: "Speech key not set." });
  const text = String(req.body?.text || "").trim().slice(0, 5000);
  if (!text) return res.status(400).json({ error: "Nothing to read." });
  const day = new Date().toISOString().slice(0, 10);
  const used = speechUse.get(req.user.id)?.day === day ? speechUse.get(req.user.id) : { day, chars: 0 };
  if (used.chars + text.length > (req.user.is_anonymous ? 5000 : 50000)) {
    return res.status(429).json({ error: "You've reached today's read-aloud limit." });
  }
  try {
    const r = await fetch("https://api.speechify.ai/v1/audio/stream", {
      method: "POST",
      signal: AbortSignal.timeout(60000),
      headers: { Authorization: `Bearer ${speechifyKey}`, Accept: "audio/mpeg", "Content-Type": "application/json" },
      body: JSON.stringify({ input: text, voice_id: speechifyVoice })
    });
    if (!r.ok || !r.body) {
      console.error("speech error", r.status, (await r.text()).slice(0, 200));
      return res.status(503).json({ error: "Read aloud isn't available right now." });
    }
    speechUse.set(req.user.id, { day, chars: used.chars + text.length });
    res.set({ "Content-Type": "audio/mpeg", "Cache-Control": "no-store" });
    for await (const chunk of r.body) {
      if (res.destroyed) break;
      res.write(chunk);
    }
    res.end();
  } catch (e) {
    console.error("speech failed:", e.message);
    if (!res.headersSent) res.status(503).json({ error: "Read aloud isn't available right now." });
    else res.end();
  }
});

app.post("/api/chat", requireUser, async (req, res) => {
  if (!groqApiKey && !gatewayApiKey && !openaiApiKey) {
    return res.status(500).json({ error: "No AI provider is configured. Add GROQ_API_KEY, AI_GATEWAY_API_KEY or OPENAI_API_KEY on Render." });
  }

  const incoming = req.body?.messages;

  if (!Array.isArray(incoming) || incoming.length === 0) {
    return res.status(400).json({ error: "Please provide chat messages." });
  }

  // Keep only supported roles and valid message content.
  const messages = incoming
    .filter(m =>
      m &&
      ["system", "user", "assistant"].includes(m.role) &&
      (
        typeof m.content === "string" ||
        (
          Array.isArray(m.content) &&
          m.content.every(part =>
            part &&
            (
              (part.type === "text" && typeof part.text === "string") ||
              (
                part.type === "image_url" &&
                typeof part.image_url?.url === "string" &&
                /^data:image\/(jpeg|png|webp|gif);base64,/i.test(
                  part.image_url.url
                )
              )
            )
          )
        )
      )
    )
    .slice(-32);

  if (!messages.length) {
    return res.status(400).json({ error: "No valid messages were provided." });
  }

  const hasImages = messages.some(m =>
    Array.isArray(m.content) &&
    m.content.some(part => part.type === "image_url")
  );

  // Cross-chat memory: signed-in (non-guest) users who have it switched on.
  const chatId = typeof req.body?.chat_id === "string" ? req.body.chat_id.slice(0, 80) : null;
  const msgIndex = Number.isInteger(req.body?.msg_index) && req.body.msg_index >= 0 ? req.body.msg_index : null;
  const useMemory = req.body?.memory === true && !req.user.is_anonymous;
  const db = useMemory ? userDb(supabaseUrl, supabaseKey, req.token) : null;
  let memoryInfo = null;

  if (db) {
    const { system, info } = await buildMemoryContext({ db, complete, messages, chatId, msgIndex });
    memoryInfo = info;
    messages.splice(messages[0]?.role === "system" ? 1 : 0, 0, { role: "system", content: system });
  }

  // Effort picker: how long the gpt-oss models reason, and a reply budget to match.
  // Each budget plus ~3k tokens of history stays under the free plan's 8k tokens a minute.
  const effort = ["low", "medium", "high"].includes(req.body?.effort) ? req.body.effort : "medium";
  const requestedTokens = Number(req.body?.max_tokens);
  const maxTokens = Number.isFinite(requestedTokens) && requestedTokens > 0
    ? Math.min(Math.floor(requestedTokens), 4000)
    : { low: 1200, medium: 2000, high: 4000 }[effort];

  const webNote = {
    role: "system",
    content: `You can search the web. Today is ${new Date().toUTCString().slice(0, 16)}. Search only when the question needs current information ` +
      "or facts you aren't sure of; answer everything else directly without searching. If you search, end with the sources you used as markdown links, e.g. [Site name](https://…)."
  };

  const controller = new AbortController();

  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    let upstream = null;
    let provider = null;
    const outgoing = trimHistory(messages);
    let waitMs = 0;
    let mustSearch = false;        // Mistral asked to search: only Groq's searching models may answer
    let searchUnavailable = false; // ...and they were busy, so Mistral answers without searching

    // If every model is rate-limited, wait the few seconds Groq asks for (max 8s) and try once more.
    for (let attempt = 0; attempt < 3 && !upstream; attempt++) {
    if (attempt) {
      if (mustSearch) { mustSearch = false; searchUnavailable = true; }
      else if (waitMs) await sleep(waitMs);
      else break;
    }
    for (const p of providers(hasImages, false, effort)) {
      if (mustSearch && !p.web) continue;
      try {
        const canSearch = !hasImages && !searchUnavailable;
        const body = p.mistral ? {
          model: p.model,
          messages: forMistral(outgoing, searchUnavailable
            ? "Web search is unavailable right now. Answer from what you know and say that it may be out of date."
            : canSearch ? `Today is ${new Date().toUTCString().slice(0, 16)}. You have a web_search tool: call it only when the question needs current information or facts you aren't sure of, and answer everything else directly.` : null),
          temperature: 0.7,
          max_tokens: maxTokens,
          stream: true,
          ...(canSearch ? { tools: [SEARCH_TOOL], tool_choice: "auto" } : {})
        } : {
          model: p.model,
          messages: p.web ? [webNote, ...outgoing] : outgoing,
          temperature: 0.7,
          max_completion_tokens: maxTokens,
          stream: true,
          ...(p.model.startsWith("openai/gpt-oss") ? { reasoning_effort: effort } : {}),
          ...p.extra,
          ...(mustSearch ? { tool_choice: "required" } : {})
        };
        const r = await fetch(p.url, {
          method: "POST",
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${p.key}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(body)
        });

        if (r.ok && r.body && p.mistral && canSearch) {
          const peek = await peekStream(r.body);
          if (peek.search) { mustSearch = true; continue; } // hand over to Groq's searching models
          upstream = { body: peek.body };
          provider = p;
          break;
        }
        if (r.ok && r.body) {
          upstream = r;
          provider = p;
          break;
        }

        if (r.status === 429 && p.name === "Groq") {
          const secs = Number(r.headers.get("retry-after")) || 5;
          waitMs = Math.min(waitMs || Infinity, secs * 1000, 8000);
        }
        const details = await r.json().catch(() => ({}));
        console.error(`${p.name} ${p.model} error ${r.status}:`, details?.error?.message || details);
      } catch (error) {
        if (error.name === "AbortError") throw error;
        console.error(`${p.name} request failed:`, error.message);
      }
    }
    }

    if (!upstream) {
      return res.status(502).json({
        error: "The AI service could not complete the request. Try again in a moment."
      });
    }

    // Forward the provider's SSE stream (all three use the same format).
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    res.setHeader("X-Orion-Provider", `${provider.name} ${provider.model}`);
    if (memoryInfo) {
      res.setHeader("X-Orion-Memory", encodeURIComponent(JSON.stringify({
        searched: memoryInfo.searched,
        chats: memoryInfo.chats.map(c => ({ id: c.id, title: c.title })),
        saved: memoryInfo.saved?.action || null,
        forgot: memoryInfo.forgot?.length || 0
      })));
    }
    res.flushHeaders();

    const collected = sseTextCollector();
    // Whole events only, so step labels can be slipped in between them safely.
    const send = text => { if (!res.destroyed) res.write(text); };
    const narrator = stepNarrator(event => send("data: " + JSON.stringify(event) + "\n\n"));
    const decoder = new TextDecoder();
    let partial = "";
    let done = false;
    const forward = async line => {
      if (!line.startsWith("data:")) return;
      if (line.slice(5).trim() === "[DONE]") { done = true; return; } // held until the last labels are in
      const out = narrator.line(line);
      if (out && !res.destroyed && !res.write(out + "\n\n")) await new Promise(resolve => res.once("drain", resolve));
    };

    for await (const chunk of upstream.body) {
      collected.push(chunk);
      if (res.destroyed) break;
      partial += decoder.decode(chunk, { stream: true });
      const lines = partial.split("\n");
      partial = lines.pop();
      for (const line of lines) await forward(line.trim());
    }
    await forward(partial.trim());

    await narrator.finish();
    if (done) send("data: [DONE]\n\n");
    if (!res.destroyed) res.end();

    // Facts Orion chose to remember in its reply (<remember> tags), saved after the stream ends.
    if (db) {
      for (const m of extractRememberTags(collected.text())) {
        db.rpc("save_memory", { p_content: m.content, p_category: m.category, p_chat_id: chatId, p_msg_idx: msgIndex === null ? null : msgIndex + 1 })
          .then(({ error }) => error && console.error("save_memory (tag):", error.message));
      }
    }
  } catch (error) {
    if (error.name === "AbortError") return;

    console.error("Chat error:", error);

    if (!res.headersSent) {
      res.status(500).json({
        error: "Something went wrong while processing your message."
      });
    } else if (!res.destroyed) {
      res.end();
    }
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Lazarus backend listening on port ${PORT}`);
});
