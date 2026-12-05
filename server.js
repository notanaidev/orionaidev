import express from "express";
import cors from "cors";
import { createClient } from "@supabase/supabase-js";
import { userDb, buildMemoryContext, extractRememberTags, sseTextCollector } from "./memory.js";
import { googleConfigured, authUrl, exchangeCode, accessToken, revoke, seal, unseal, NEEDS_GOOGLE, TOOLS, runTool } from "./google.js";

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors({ exposedHeaders: ["X-Orion-Provider", "X-Orion-Memory"] }));
app.use(express.json({ limit: "10mb" }));

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;
const groqApiKey = process.env.GROQ_API_KEY;
const openaiApiKey = process.env.OPENAI_API_KEY;
const gatewayApiKey = process.env.AI_GATEWAY_API_KEY;
// Which model Vercel AI Gateway uses; change it on Render if your plan doesn't cover the default.
const gatewayModel = process.env.AI_GATEWAY_MODEL || "openai/gpt-4o-mini";

// Tried in order: Groq, then Vercel AI Gateway, then OpenAI. Each is used only if the one before it fails.
function providers(hasImages, small = false, web = false) {
  const list = [];
  // Web search: Groq's built-in browser_search tool on the gpt-oss models (search runs on Groq's side).
  if (web && !hasImages && groqApiKey) for (const model of ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]) list.push({
    name: "Groq",
    url: "https://api.groq.com/openai/v1/chat/completions",
    key: groqApiKey,
    model,
    web: true,
    extra: { tools: [{ type: "browser_search" }], tool_choice: "required", reasoning_effort: "low" }
  });
  // Each Groq model has its own free per-minute token allowance, so trying them in turn multiplies capacity.
  const groqModels = hasImages ? ["qwen/qwen3.8-27b"]
    : small ? ["openai/gpt-oss-20b", "qwen/qwen3.8-27b"]
    : ["openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b"];
  if (groqApiKey) for (const model of groqModels) list.push({
    name: "Groq",
    url: "https://api.groq.com/openai/v1/chat/completions",
    key: groqApiKey,
    model,
    extra: model.startsWith("qwen/") ? { reasoning_format: "hidden" } : {}
  });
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
    googleConfigured: googleConfigured()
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

// ---- Connect Google (read-only Calendar, Gmail, Drive) ----
const googleRow = token => userDb(supabaseUrl, supabaseKey, token).from("connections");

app.get("/api/connect/google", requireUser, (req, res) => {
  if (!googleConfigured()) return res.status(503).json({ error: "Google isn't set up on the server yet." });
  if (req.user.is_anonymous) return res.status(403).json({ error: "Sign in to connect apps." });
  const state = String(req.query.state || "");
  if (!/^[\w-]{16,80}$/.test(state)) return res.status(400).json({ error: "Bad state." });
  res.json({ url: authUrl(state) });
});

app.post("/api/connect/google", requireUser, async (req, res) => {
  const code = req.body?.code;
  if (!googleConfigured() || req.user.is_anonymous || typeof code !== "string" || code.length > 2000) {
    return res.status(400).json({ error: "Could not connect Google." });
  }
  try {
    const { refresh, email } = await exchangeCode(code);
    const { error } = await googleRow(req.token).upsert({ user_id: req.user.id, provider: "google", email, token: seal(refresh) });
    if (error) throw new Error(error.message);
    res.json({ email });
  } catch (e) {
    console.error("connect google:", e.message);
    res.status(400).json({ error: "Google didn't finish connecting. Try again." });
  }
});

app.delete("/api/connect/google", requireUser, async (req, res) => {
  const { data } = await googleRow(req.token).select("token").eq("provider", "google").maybeSingle();
  if (data) { try { await revoke(unseal(data.token)); } catch {} }
  const { error } = await googleRow(req.token).delete().eq("provider", "google");
  res.status(error ? 500 : 200).json(error ? { error: "Could not disconnect." } : { ok: true });
});

// "ok" with an access token, "expired" if Google revoked it (row removed so Settings shows Connect again), or null.
async function googleAccess(token) {
  const { data } = await googleRow(token).select("token").eq("provider", "google").maybeSingle();
  if (!data) return null;
  try { return { at: await accessToken(unseal(data.token)) }; }
  catch (e) {
    console.error("google token:", e.message);
    if (e.code === "invalid_grant") { await googleRow(token).delete().eq("provider", "google"); return { expired: true }; }
    return null;
  }
}

// Non-streamed tool rounds; returns the final reply text (and who wrote it) or null to fall back to a normal reply.
async function googleAnswer(outgoing, at, effort, maxTokens) {
  const msgs = [{
    role: "system",
    content: `You can read the user's Google Calendar, Gmail and Drive with tools. They are read-only: you can't send, edit or delete anything. ` +
      `Today is ${new Date().toUTCString()}. Use a tool when the question needs their data, then answer from what it returns. Include links when useful.`
  }, ...outgoing];
  for (let round = 0; round < 4; round++) {
    let msg = null, used = null;
    for (const p of providers(false)) {
      try {
        const r = await fetch(p.url, {
          method: "POST",
          signal: AbortSignal.timeout(30000),
          headers: { Authorization: `Bearer ${p.key}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: p.model, messages: msgs, temperature: 0.3, max_completion_tokens: maxTokens, stream: false,
            tools: TOOLS, tool_choice: round < 3 ? "auto" : "none",
            ...(p.model.startsWith("openai/gpt-oss") ? { reasoning_effort: effort } : {}), ...p.extra
          })
        });
        if (!r.ok) { console.error(`${p.name} ${p.model} tools error ${r.status}`); continue; }
        msg = (await r.json())?.choices?.[0]?.message;
        if (msg) { used = p; break; }
      } catch (e) { console.error(`${p.name} tools failed:`, e.message); }
    }
    if (!msg) return null;
    if (!msg.tool_calls?.length) return msg.content ? { text: msg.content, provider: used } : null;
    msgs.push({ role: "assistant", content: msg.content || "", tool_calls: msg.tool_calls });
    for (const c of msg.tool_calls) {
      let out;
      try { out = await runTool(c.function.name, JSON.parse(c.function.arguments || "{}"), at); }
      catch (e) { out = { error: e.message }; }
      msgs.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(out).slice(0, 6000) });
    }
  }
  return null;
}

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

  const web = req.body?.web === true;
  const webNote = {
    role: "system",
    content: `You can search the web. Today is ${new Date().toUTCString().slice(0, 16)}. Search for anything current or that you aren't sure of, ` +
      "and end with the sources you used as markdown links, e.g. [Site name](https://…)."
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

    // Connected Google account: answer with tools when the question looks like it needs their data.
    const last = [...messages].reverse().find(m => m.role === "user");
    const lastText = typeof last?.content === "string" ? last.content : (last?.content || []).map(p => p.text || "").join(" ");
    if (googleConfigured() && !req.user.is_anonymous && !hasImages && !web && NEEDS_GOOGLE.test(lastText)) {
      const g = await googleAccess(req.token);
      const done = g?.at ? await googleAnswer(outgoing, g.at, effort, maxTokens) : null;
      if (done) {
        upstream = { body: [Buffer.from(`data: ${JSON.stringify({ choices: [{ delta: { content: done.text } }] })}\n\ndata: [DONE]\n\n`)] };
        provider = done.provider;
      } else if (g?.expired) {
        outgoing.splice(1, 0, { role: "system", content: "The user's Google connection has expired. If they asked about their email, calendar or Drive, tell them to reconnect Google in Settings." });
      }
    }

    // If every model is rate-limited, wait the few seconds Groq asks for (max 8s) and try once more.
    for (let attempt = 0; attempt < 2 && !upstream; attempt++) {
    if (attempt) { if (!waitMs) break; await sleep(waitMs); }
    for (const p of providers(hasImages, false, web)) {
      try {
        const r = await fetch(p.url, {
          method: "POST",
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${p.key}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model: p.model,
            messages: p.web ? [webNote, ...outgoing] : outgoing,
            temperature: 0.7,
            max_completion_tokens: maxTokens,
            stream: true,
            ...(p.model.startsWith("openai/gpt-oss") && !p.web ? { reasoning_effort: effort } : {}),
            ...p.extra
          })
        });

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

    for await (const chunk of upstream.body) {
      collected.push(chunk);
      if (res.destroyed) break;
      if (!res.write(chunk)) {
        await new Promise(resolve => res.once("drain", resolve));
      }
    }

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
