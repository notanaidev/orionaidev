// Orion cross-chat memory: targeted retrieval, never the whole history.
//
// Pipeline per message:
//   user message → does it refer to the past or give a memory command? (cheap regex)
//   → if yes: a small AI "planner" call turns it into search terms / remember / forget
//   → if no: automatic recall searches with the message's own key words (no extra AI call)
//     and only uses a past chat that clearly shares them
//   → search only this user's indexed messages and saved memories (database RLS + auth.uid())
//   → keep the best 1-2 conversations, expand a few messages around each hit
//   → hand Orion that evidence, with sources, as extra system context.
// Saved facts (long-term + project) are always included because they are short.

import { createClient } from "@supabase/supabase-js";

// Phrases that suggest the user means an earlier conversation or a memory command.
export const HISTORY_RE = /\b(remember|recall|forget|last time|previous(ly)?|earlier|before|yesterday|last (week|month|night)|the other day|we (talked|discussed|spoke|chatted|did|worked|went over|covered)|you (told|taught|showed|said|explained|helped|gave|suggested|recommended)|i (told|showed|sent|gave|asked) you|(find|search|look up|pull up) (the|that|our|my) (chat|conversation|discussion)|that (website|link|site|thing|project|time|chat|conversation)|continue (what|where)|pick up where|same (approach|way|method|thing) as|what do you know about me|about my project)\b/i;

const CATEGORIES = ["long_term", "episodic", "project", "contextual"];
const MAX_CHATS = 2;            // conversations handed to Orion per turn
const WINDOW = 2;               // messages of context on each side of a hit
const MAX_CHARS_PER_CHAT = 3000;
const MIN_SCORE = 0.05;         // below this a match is noise
const RELATIVE_FLOOR = 0.5;     // keep a second chat only if it scores at least half of the best
const AUTO_MIN_SCORE = 0.3;     // automatic recall is stricter: it runs on every message

const STOP_SET = new Set(("about above after again against also always another anything around because been before being below between both could does doing done during each either else enough even every from further have having here hello hows into just know like make many maybe more most much must need never only other over please really same should show some something still such sure tell than thank thanks that their them then there these they thing things think this those though through today very want were what whats when where which while will with would yeah your yours explain give help mean okay").split(" "));

// Key words of a message for automatic recall: 4+ letters, not filler, at most 8.
export function autoTerms(text) {
  const words = (text.toLowerCase().match(/[a-z0-9][a-z0-9'-]{3,}/g) || []).filter(w => !STOP_SET.has(w));
  return [...new Set(words)].slice(0, 8);
}

// How many of the terms a past message contains; a crude stem (drop up to 3 letters) covers plurals, -ing, -ed.
export function coverage(terms, text) {
  const t = (text || "").toLowerCase();
  return terms.filter(w => t.includes(w.slice(0, Math.max(4, w.length - 3)))).length;
}

// A Supabase client acting as the signed-in user, so row-level security applies to every query.
export function userDb(url, key, token) {
  return createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

const textOf = m => typeof m.content === "string"
  ? m.content
  : Array.isArray(m.content) ? m.content.filter(p => p.type === "text").map(p => p.text).join(" ") : "";

const day = iso => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

// Strict parsing of the planner's JSON; anything malformed becomes "do nothing".
export function parsePlan(raw) {
  const empty = { search: false, terms: [], remember: null, forget: null };
  const match = typeof raw === "string" ? raw.match(/\{[\s\S]*\}/) : null;
  if (!match) return empty;
  let p;
  try { p = JSON.parse(match[0]); } catch { return empty; }
  const words = v => (Array.isArray(v) ? v : [])
    .filter(t => typeof t === "string")
    .map(t => t.toLowerCase().replace(/[^a-z0-9\s'-]/g, "").trim())
    .filter(t => t.length >= 2 && t.length <= 40)
    .slice(0, 8);
  const rem = p.remember && typeof p.remember.content === "string" && p.remember.content.trim()
    ? { category: CATEGORIES.includes(p.remember.category) ? p.remember.category : "long_term", content: p.remember.content.trim().slice(0, 500) }
    : null;
  const forget = words(p.forget);
  return { search: p.search === true, terms: words(p.terms), remember: rem, forget: forget.length ? forget : null };
}

// Pull <remember category="...">fact</remember> tags Orion added to its own reply.
export function extractRememberTags(text) {
  const out = [];
  const re = /<remember(?:\s+category="([a-z_]+)")?\s*>([\s\S]*?)<\/remember>/gi;
  let m;
  while ((m = re.exec(text)) && out.length < 3) {
    const content = m[2].trim();
    if (content) out.push({ category: CATEGORIES.includes(m[1]) ? m[1] : "long_term", content: content.slice(0, 500) });
  }
  return out;
}

const PLANNER_PROMPT =
  'You plan memory lookups for Orion, an AI assistant. Reply with ONLY a JSON object and nothing else:\n' +
  '{"search": boolean, "terms": [strings], "remember": null | {"category": "long_term" | "project" | "episodic", "content": string}, "forget": null | [strings]}\n' +
  'Rules:\n' +
  '- search = true only if the user refers to an earlier conversation, asks what Orion remembers/knows about them, or wants to continue or reuse something from before.\n' +
  '- terms: up to 8 lowercase keywords and close synonyms likely to appear in that earlier conversation (e.g. "taught me to sing" → ["sing","singing","voice","vocal","pitch"]). Use [] if the reference is too vague to search (e.g. "continue what we were doing").\n' +
  '- remember: only when the user explicitly asks Orion to remember something. Write one short third-person fact, resolving "this"/"that" from the recent messages. Never store passwords, keys or card numbers.\n' +
  '- forget: only when the user explicitly asks Orion to forget something; give the 1 to 3 words that appear in that one fact, e.g. "forget my sister\'s birthday" → ["sister","birthday"]. A memory is deleted only if it contains every word, so no synonyms.';

// Builds the memory context for one turn. Never throws: memory problems must not block chat.
export async function buildMemoryContext({ db, complete, messages, chatId, msgIndex }) {
  const info = { planned: false, searched: false, terms: [], chats: [], saved: null, forgot: null };
  const lastUser = [...messages].reverse().find(m => m.role === "user");
  const userText = lastUser ? textOf(lastUser).slice(0, 2000) : "";
  const sections = [];
  const actions = [];

  // 1. Saved long-term and project facts: small, so always included. Loaded while the lookup below runs.
  const facts = (async () => {
    try {
      const { data } = await db.from("memories").select("category,content,updated_at")
        .in("category", ["long_term", "project"]).order("updated_at", { ascending: false }).limit(15);
      if (data?.length) return "## Saved facts about this user\n" + data.map(m => `- [${m.category === "project" ? "project" : "fact"}] ${m.content} (saved ${day(m.updated_at)})`).join("\n");
    } catch (e) { console.error("memory load:", e.message); }
    return null;
  })();

  // 2. Plan a lookup when the message hints at the past or a memory command;
  //    otherwise fall back to automatic recall with the message's own key words.
  let plan = parsePlan("");
  const auto = !!userText && !HISTORY_RE.test(userText);
  if (auto) {
    const terms = autoTerms(userText);
    plan = { ...plan, search: terms.length > 0, terms };
  } else if (userText) {
    info.planned = true;
    const recent = messages.filter(m => m.role !== "system").slice(-5, -1)
      .map(m => `${m.role === "user" ? "User" : "Orion"}: ${clip(textOf(m), 400)}`).join("\n");
    try {
      plan = parsePlan(await complete([
        { role: "system", content: PLANNER_PROMPT },
        { role: "user", content: `Recent messages:\n${recent || "(none)"}\n\nLatest user message:\n${userText}` }
      ], 300));
    } catch (e) { console.error("memory planner:", e.message); }
  }

  // 3. Explicit memory commands.
  if (plan.remember) {
    try {
      const { data } = await db.rpc("save_memory", { p_content: plan.remember.content, p_category: plan.remember.category, p_chat_id: chatId || null, p_msg_idx: Number.isInteger(msgIndex) ? msgIndex : null });
      info.saved = data;
      actions.push(data?.action === "updated"
        ? `- Updated an existing memory to: "${plan.remember.content}" (it previously said "${data.previous}").`
        : `- Saved to memory: "${plan.remember.content}".`);
    } catch (e) { actions.push("- Tried to save a memory but it failed. Tell the user it wasn't saved."); console.error("save_memory:", e.message); }
  }
  if (plan.forget) {
    try {
      const { data } = await db.rpc("forget_memories", { p_terms: plan.forget });
      const gone = data?.deleted || [];
      info.forgot = gone;
      actions.push(gone.length ? `- Deleted these memories: ${gone.map(g => `"${g}"`).join(", ")}.` : `- Nothing in saved memory matched "${plan.forget.join(" ")}", so nothing was deleted.`);
    } catch (e) { actions.push("- Tried to delete a memory but it failed. Tell the user."); console.error("forget_memories:", e.message); }
  }

  // 4. Targeted search of past conversations.
  if (plan.search) {
    info.searched = !auto;
    info.terms = plan.terms;
    try {
      const memories = plan.terms.length ? db.rpc("search_memories", { p_terms: plan.terms, p_limit: 5 }).then(r => r) : null; // .then sends it now
      memories?.catch(() => {}); // handled where it is awaited
      let picked = [];
      if (plan.terms.length) {
        const { data: hits } = await db.rpc("search_history", { p_terms: plan.terms, p_exclude_chat: chatId || null, p_limit: 20 });
        const byChat = new Map();
        for (const h of hits || []) {
          if (h.score < (auto ? AUTO_MIN_SCORE : MIN_SCORE)) continue;
          // shortcut: keyword overlap, not meaning; upgrade to embeddings if recall feels noisy
          if (auto && coverage(plan.terms, `${h.title || ""} ${h.content || ""}`) < Math.min(2, plan.terms.length)) continue;
          const c = byChat.get(h.chat_id) || { id: h.chat_id, best: 0, idx: [] };
          c.best = Math.max(c.best, h.score);
          c.idx.push(h.msg_idx);
          byChat.set(h.chat_id, c);
        }
        const ranked = [...byChat.values()].sort((a, b) => b.best - a.best);
        picked = ranked.filter(c => c.best >= ranked[0]?.best * RELATIVE_FLOOR).slice(0, auto ? 1 : MAX_CHATS); // automatic recall: one chat, to save tokens
      } else {
        // Vague reference ("continue what we were doing"): use the most recent other conversation.
        const { data } = await db.from("chats").select("id").neq("id", chatId || "").order("updated_at", { ascending: false }).limit(1);
        if (data?.[0]) picked = [{ id: data[0].id, best: null, idx: [] }];
      }

      if (picked.length) {
        const { data: rows } = await db.from("chats").select("id,title,messages,updated_at").in("id", picked.map(p => p.id));
        for (const p of picked) {
          const chat = rows?.find(r => r.id === p.id);
          if (!chat || !Array.isArray(chat.messages)) continue;
          const n = chat.messages.length;
          const keep = new Set();
          const anchors = p.idx.length ? p.idx : [n - 3, n - 2, n - 1];
          for (const i of anchors) for (let j = i - WINDOW; j <= i + WINDOW; j++) if (j >= 0 && j < n) keep.add(j);
          const lines = [];
          let used = 0;
          for (const j of [...keep].sort((a, b) => a - b)) {
            const t = clip(textOf(chat.messages[j]).trim(), 700);
            if (!t || used + t.length > (auto ? 1500 : MAX_CHARS_PER_CHAT)) continue;
            used += t.length;
            lines.push(`[#${j}] ${chat.messages[j].role === "user" ? "User" : "Orion"}: ${t}`);
          }
          if (!lines.length) continue;
          const idxs = [...keep].sort((a, b) => a - b);
          info.chats.push({ id: chat.id, title: chat.title, score: p.best, messages: idxs });
          sections.push(`## ${auto ? "Possibly related past conversation (use only if it helps with the current message; don't mention it otherwise)" : "Past conversation"}: "${chat.title || "Untitled"}" (${day(chat.updated_at)}, messages ${idxs[0]}–${idxs[idxs.length - 1]})\n${lines.join("\n")}`);
        }
      }

      // Episodic memories that match the same terms.
      if (plan.terms.length) {
        const { data: mems } = await memories;
        const extra = (mems || []).filter(m => m.score >= (auto ? AUTO_MIN_SCORE : MIN_SCORE) && !["long_term", "project"].includes(m.category));
        if (extra.length) sections.push("## Related saved memories\n" + extra.map(m => `- ${m.content} (saved ${day(m.updated_at)})`).join("\n"));
      }

      if (auto) info.searched = info.chats.length > 0;
      if (!info.chats.length && !auto) {
        sections.push(`## Search result\nSearched this user's past conversations for: ${plan.terms.join(", ") || "(recent activity)"}. No matching conversation was found. Say so plainly and ask for a detail that would help; do not guess or invent what was said.`);
      }
    } catch (e) {
      console.error("history search:", e.message);
      if (!auto) sections.push("## Search result\nThe memory search failed this time. Tell the user you couldn't check past conversations right now; do not guess.");
    }
  }

  const saved = await facts;
  if (saved) sections.unshift(saved);
  if (actions.length) sections.push("## Memory actions taken this turn\n" + actions.join("\n"));

  const rules =
    "# Orion memory (private to this user)\n" +
    "Only what appears below is real memory. Use it naturally, the way a person who knows the user would: don't announce that you remembered something, " +
    "don't say which past chat it came from unless the user asks, and never claim to remember anything that isn't listed. " +
    "If a saved fact conflicts with what the user says now, trust the user. If two saved facts conflict, trust the newer one. " +
    "Past chats record what was said then, not what is true now: for anything that can change (who holds a role or plays where, sports, news, prices), " +
    "search the web if you can instead of repeating an old answer, and never treat a past chat as proof.\n" +
    'Save memories automatically: whenever the user shares something worth knowing in future chats (their name, preferences, goals, what they are learning or building, ' +
    'ongoing projects) that is not already in the saved facts above, end your reply with a line like <remember category="long_term">short third-person fact</remember> ' +
    '(category "project" for project details; at most 2 per reply). Don\'t save one-off questions or small talk, never save passwords, keys or other secrets, and never mention the tag.';

  return { system: [rules, ...sections].join("\n\n"), info };
}

// Reads the text out of an OpenAI-style SSE stream as it passes through the server.
export function sseTextCollector() {
  let buffer = "";
  let text = "";
  return {
    push(chunk) {
      buffer += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try { const d = JSON.parse(payload)?.choices?.[0]?.delta?.content; if (typeof d === "string") text += d; } catch {}
      }
    },
    text: () => text
  };
}
