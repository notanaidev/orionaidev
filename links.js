// Reads web pages the user links to in their message, so Orion can answer about them.
import dns from "node:dns/promises";
import net from "node:net";
import { createHmac, timingSafeEqual } from "node:crypto";

const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/gi;
const MAX_LINKS = 2;
const MAX_BYTES = 2_000_000;
const MAX_CHARS = 5000; // per page, about 1,200 tokens

export const findLinks = text => [...new Set((String(text).match(URL_RE) || []).map(u => u.replace(/[.,;:!?]+$/, "")))].slice(0, MAX_LINKS);

// Never fetch the server's own network (localhost, private ranges, cloud metadata).
export function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  // Anything starting "::" (loopback, unspecified, IPv4-mapped like [::ffff:7f00:1]) or NAT64 can point back at IPv4; public sites never need it.
  const v = ip.toLowerCase();
  return v.startsWith("::") || v.startsWith("64:ff9b:") || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith("ff");
}

// shortcut: the address is checked before fetch resolves it again, so DNS rebinding could slip past; pin the IP if this ever matters.
async function safeUrl(raw) {
  const url = new URL(raw);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("unsupported link");
  if (url.port && !["80", "443"].includes(url.port)) throw new Error("unsupported port");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (!addrs.length || addrs.some(a => privateIp(a.address))) throw new Error("blocked address");
  return url;
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = s => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => e[0] === "#"
  ? String.fromCodePoint(Number.parseInt(e.slice(1).replace(/^x/i, ""), /^#x/i.test(e) ? 16 : 10) || 32)
  : ENTITIES[e.toLowerCase()] ?? m);

export function htmlToText(html) {
  const title = decode((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").trim());
  const desc = decode(html.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)/i)?.[1] || "");
  const body = decode(html
    .replace(/<(script|style|noscript|svg|template|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " "))
    .replace(/[ \t\f\r]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
  return [title && "Title: " + title, desc && "Description: " + desc, body].filter(Boolean).join("\n");
}

// Opens an address from the web, checking every redirect on the way.
async function openUrl(raw, accept) {
  let url = await safeUrl(raw);
  let r;
  for (let hop = 0; hop < 4; hop++) { // follow redirects ourselves so each hop is checked
    r = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(8000), headers: { "User-Agent": "Mozilla/5.0 (compatible; OrionAI link reader)", Accept: accept } });
    if (r.status < 300 || r.status >= 400) break;
    const next = r.headers.get("location");
    if (!next || hop === 3) throw new Error("too many redirects");
    url = await safeUrl(new URL(next, url).href);
  }
  if (!r.ok) throw new Error(`the site answered ${r.status}`);
  return r;
}

export async function readLink(raw, max = MAX_CHARS) {
  const r = await openUrl(raw, "text/html,text/plain;q=0.9,*/*;q=0.1");
  const type = r.headers.get("content-type") || "";
  if (!/text\/(html|plain)|application\/(xhtml|json)/i.test(type)) throw new Error(`it is a ${type.split(";")[0] || "file"}, not a web page`);
  let bytes = 0, text = "";
  const decoder = new TextDecoder();
  for await (const chunk of r.body) {
    bytes += chunk.length;
    text += decoder.decode(chunk, { stream: true });
    if (bytes > MAX_BYTES) break;
  }
  const out = /html/i.test(type) ? htmlToText(text) : text.trim();
  return out.length > max ? out.slice(0, max) + " …" : out;
}

// Cloudflare's browser, for pages that are blank until their scripts run. Set by cf-worker.js; Render doesn't have one.
// The free plan allows 10 minutes a day and one page every 10 seconds; when it says no, the plain text is used.
let browser = null, browserBusyUntil = 0;
export const setBrowser = b => { browser = b; browserBusyUntil = 0; };
async function renderPage(raw) {
  if (!browser) throw new Error("no browser here");
  if (Date.now() < browserBusyUntil) throw new Error("the browser is busy");
  const url = await safeUrl(raw);
  const r = await Promise.race([
    browser.quickAction("markdown", { url: url.href, gotoOptions: { waitUntil: "networkidle2", timeout: 12000 } }),
    new Promise((_, no) => setTimeout(no, 15000, new Error("the page took too long")))
  ]);
  const data = await r.json().catch(() => null);
  if (!r.ok || !data?.success) {
    const why = data?.errors?.[0]?.message || `the browser answered ${r.status}`;
    if (r.status === 429) browserBusyUntil = /for today/i.test(why) ? new Date().setUTCHours(24, 0, 0, 0) : Date.now() + 1000 * (Number(r.headers.get("retry-after")) || 10);
    throw new Error(why);
  }
  return String(data.result || "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\n\s*\n+/g, "\n").trim(); // text only: no pictures or link addresses
}

// The parts of a long page that match the question, in page order, with the line before and after each for context.
export function excerpt(text, question, max = MAX_CHARS) {
  if (text.length <= max) return text;
  const words = [...new Set(String(question).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [])];
  const lines = text.split("\n").flatMap(l => l.match(/.{1,600}/g) || []);
  const score = lines.map(l => { const low = l.toLowerCase(); return words.reduce((n, w) => n + low.includes(w), 0); });
  const keep = new Set([0, 1]);
  let used = (lines[0]?.length || 0) + (lines[1]?.length || 0);
  const best = lines.map((_, i) => i).sort((a, b) => score[b] - score[a] || a - b); // no match at all: the start of the page
  for (const i of best) for (const k of [i, i + 1, i - 1]) {
    if (!lines[k] || keep.has(k) || used + lines[k].length + 1 > max) continue;
    keep.add(k); used += lines[k].length + 1;
  }
  return lines.filter((_, i) => keep.has(i)).join("\n");
}

// A page's text. The quick way first; the browser when the page is blocked or nearly blank that way, or when asked for.
const BLANK = 600; // characters
export async function readPage(raw, question = "", useBrowser = false) {
  let text = "", error = null;
  if (!useBrowser) {
    try { text = await readLink(raw, Infinity); } catch (e) { error = e; }
    if (error && /unsupported|blocked address|not a web page/.test(error.message)) throw error; // the browser wouldn't help
  }
  if (text.length < BLANK) {
    try { const full = await renderPage(raw); if (full.length > text.length) { text = full; error = null; } }
    catch (e) { console.error("browser:", e.message); }
  }
  if (!text && useBrowser) text = await readLink(raw, Infinity);
  if (!text && error) throw error;
  return excerpt(text, question);
}

// One system note with every linked page's text (or why it couldn't be opened).
export async function linkNote(text) {
  const links = findLinks(text);
  if (!links.length) return null;
  const pages = await Promise.all(links.map(async link => {
    try { return { link, host: new URL(link).hostname.replace(/^www\./, ""), text: await readPage(link, text) }; }
    catch (e) { return { link, host: (() => { try { return new URL(link).hostname.replace(/^www\./, ""); } catch { return link; } })(), error: e.message }; }
  }));
  const content = "The user's latest message links to these pages. Their text was fetched just now; use it to answer, and say so if a page couldn't be opened.\n\n" +
    pages.map(p => p.error ? `[${p.link}] could not be opened: ${p.error}.` : `[${p.link}]\n${p.text || "(the page had no readable text)"}`).join("\n\n");
  return { content, hosts: pages.filter(p => !p.error).map(p => p.host) };
}

// Backup search when Groq's searching models are out of free use: the best-matching Wikipedia articles, trimmed to
// their opening and the paragraphs that mention the question's words.
const WIKI = "https://en.wikipedia.org/w/api.php?";
const WIKI_HEADERS = { "User-Agent": "OrionAI/1.0 (https://notanaidev.github.io/orionaidev/)" };
export async function wikiSearch(query) {
  const found = await fetch(WIKI + new URLSearchParams({ action: "query", list: "search", srsearch: query, srlimit: "2", format: "json" }),
    { headers: WIKI_HEADERS, signal: AbortSignal.timeout(6000) }).then(r => r.json());
  const titles = (found?.query?.search || []).map(s => s.title);
  const words = String(query).toLowerCase().match(/[a-z0-9]{3,}/g) || [];
  return Promise.all(titles.map(async title => {
    // The page's HTML, not its plain-text extract, so tables and the infobox (squads, captains, office holders) are included.
    const page = await fetch(WIKI + new URLSearchParams({ action: "parse", page: title, prop: "text", redirects: "1", formatversion: "2", format: "json" }),
      { headers: WIKI_HEADERS, signal: AbortSignal.timeout(8000) }).then(r => r.json());
    const text = htmlToText((page?.parse?.text || "").replace(/<sup[^>]*class="[^"]*reference[^>]*>[\s\S]*?<\/sup>/g, ""));
    const paras = text.split(/\n+/).map(p => p.replace(/\s+/g, " ").trim()).filter(p => p.length > 20 && !/^\[?edit\]?$/i.test(p));
    const score = p => words.reduce((n, w) => n + (p.toLowerCase().includes(w) ? 1 : 0), 0);
    const best = paras.slice(2).map((p, i) => ({ p, i, s: score(p) })).filter(x => x.s).sort((a, b) => b.s - a.s).slice(0, 10).sort((a, b) => a.i - b.i);
    return { title, url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(title.replace(/ /g, "_")), text: [...paras.slice(0, 2), ...best.map(x => x.p)].join("\n").slice(0, 4000) };
  }));
}

// Photos from the web are loaded through Orion's server, so the sites never see the reader. Each address is signed when a search finds it,
// so nobody can use the server to fetch anything else.
// shortcut: signed with the search key, so changing that key stops photos in old chats from loading; give it its own secret if that happens.
export const signPhoto = (src, key) => createHmac("sha256", key).update("photo:" + src).digest("base64url").slice(0, 32);
export const photoSigned = (src, sig, key) => {
  const want = Buffer.from(signPhoto(src, key)), got = Buffer.from(String(sig));
  return want.length === got.length && timingSafeEqual(want, got);
};
const MAX_PHOTO = 8_000_000;
export async function readPhoto(src) {
  const r = await openUrl(src, "image/avif,image/webp,image/png,image/jpeg,image/gif");
  const type = (r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!/^image\/(jpeg|jpg|png|webp|gif|avif)$/.test(type) || Number(r.headers.get("content-length")) > MAX_PHOTO) { r.body?.cancel().catch(() => {}); throw new Error("not a photo, or too big"); }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of r.body) {
    bytes += chunk.length;
    if (bytes > MAX_PHOTO) throw new Error("too big");
    chunks.push(chunk);
  }
  return { type, data: Buffer.concat(chunks) };
}

// The photos in a search's answer, best first: {src, sig, page, alt}. The page shows six and keeps the rest for ones that won't load.
const JUNK = /\.svg\b|\.ico\b|logo|icon|sprite|avatar|favicon|placeholder|spacer|pixel|badge|button|banner/i;
export function photosIn(data, query, key) {
  const words = String(query).toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || [];
  const entry = x => typeof x === "string" ? { url: x, description: "" } : { url: String(x?.url || ""), description: String(x?.description || "") };
  const results = data.results || [], onPages = results.flatMap(p => (p.images || []).map(x => ({ ...entry(x), page: p.url, title: p.title })));
  const pageOf = new Map(onPages.map(x => [x.url, x]));
  const best = (data.images || []).map(entry).map(x => ({ ...x, ...pageOf.get(x.url), description: x.description }));
  const more = onPages.filter(x => words.some(w => x.description.toLowerCase().includes(w.replace(/s$/, "")))); // a page also holds pictures of other things
  const seen = new Set();
  return [...best, ...more].filter(x => {
    const id = x.url.split("?")[0];
    return /^https?:\/\//.test(x.url) && x.url.length < 1500 && !JUNK.test(id) && !seen.has(id) && seen.add(id);
  }).slice(0, 10).map(x => ({ src: x.url, sig: signPhoto(x.url, key), page: /^https?:/.test(x.page || "") ? x.page : x.url, alt: (x.description || x.title || String(query)).replace(/\s+/g, " ").slice(0, 200) }));
}

// Tavily: a search engine made for AI apps (1,000 free searches a month). Results come back as text snippets.
// Same query within an hour (people re-ask, regenerate, or several users ask the same thing): reuse the results.
// shortcut: in-memory, so it empties when Render restarts or sleeps; fine at this size.
const searchCache = new Map();
export async function tavilySearch(query, key, photos = false) {
  const k = (photos ? "photos " : "") + query.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const hit = searchCache.get(k);
  if (hit && Date.now() - hit.at < 3600 * 1000) return hit.results;
  const results = await tavilyFetch(query, key, photos);
  if (results.length) {
    searchCache.set(k, { at: Date.now(), results });
    if (searchCache.size > 500) searchCache.delete(searchCache.keys().next().value);
  }
  return results;
}

export async function tavilyFetch(query, key, photos = false) {
  const r = await fetch("https://api.tavily.com/search", {
    method: "POST",
    signal: AbortSignal.timeout(10000),
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, search_depth: "basic", max_results: 5, topic: "general", include_answer: false,
      ...(photos ? { include_images: true, include_image_descriptions: true, safe_search: true } : {}) }) // same price as a search without photos
  });
  if (!r.ok) throw Object.assign(new Error(`tavily answered ${r.status}`), { status: r.status });
  const data = await r.json();
  const results = (data.results || []).filter(x => /^https?:/.test(x.url || ""))
    .map(x => ({ title: String(x.title || x.url).slice(0, 200), url: x.url, content: String(x.content || "").replace(/\s+/g, " ").slice(0, photos ? 300 : 700) })); // for photos the text only helps to introduce them
  if (photos) results.photos = photosIn(data, query, key);
  return results;
}
