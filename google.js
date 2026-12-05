// Connect Google: read-only Calendar, Gmail and Drive tools for Orion.
import crypto from "node:crypto";

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
export const REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI || "https://notanaidev.github.io/orionaidev/";
export const googleConfigured = () => Boolean(CLIENT_ID && CLIENT_SECRET);

const SCOPES = [
  "openid", "email",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/drive.readonly"
].join(" ");

export function authUrl(state) {
  return "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
    client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, response_type: "code", scope: SCOPES,
    access_type: "offline", prompt: "consent", include_granted_scopes: "true", state
  });
}

// Refresh tokens are stored encrypted, so the database copy is useless without this server's secret.
// shortcut: key is derived from GOOGLE_CLIENT_SECRET, so rotating that secret means everyone reconnects.
const key = () => crypto.createHash("sha256").update("orion-connections:" + CLIENT_SECRET).digest();
export function seal(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), body].map(b => b.toString("base64")).join(".");
}
export function unseal(sealed) {
  const [iv, tag, body] = sealed.split(".").map(s => Buffer.from(s, "base64"));
  const d = crypto.createDecipheriv("aes-256-gcm", key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]).toString("utf8");
}

async function token(params) {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    signal: AbortSignal.timeout(10000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, ...params })
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(d.error_description || d.error || `token ${r.status}`); e.code = d.error; throw e; }
  return d;
}

// Returns { refresh, email } from the code Google sent back to the page.
export async function exchangeCode(code) {
  const d = await token({ code, grant_type: "authorization_code", redirect_uri: REDIRECT_URI });
  if (!d.refresh_token) throw new Error("Google did not return offline access.");
  const claims = JSON.parse(Buffer.from((d.id_token || "..").split(".")[1] || "", "base64url").toString() || "{}");
  return { refresh: d.refresh_token, email: claims.email || null };
}

export const accessToken = async refresh => (await token({ refresh_token: refresh, grant_type: "refresh_token" })).access_token;

export async function revoke(refresh) {
  await fetch("https://oauth2.googleapis.com/revoke?token=" + encodeURIComponent(refresh), { method: "POST" }).catch(() => {});
}

// Questions likely to need the user's Google data. Other chats skip the tool round entirely.
export const NEEDS_GOOGLE = /\b(e-?mails?|inbox|gmail|mail|unread|calendar|schedule|meetings?|events?|appointments?|agenda|busy|free (on|at|this|tomorrow)|drive|docs?|documents?|sheets?|spreadsheets?|slides|my files?)\b/i;

const fn = (name, description, properties = {}, required = []) =>
  ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });

export const TOOLS = [
  fn("calendar_events", "List events on the user's Google Calendar between two dates.", {
    from: { type: "string", description: "Start, ISO date or datetime. Default: now." },
    to: { type: "string", description: "End, ISO date or datetime. Default: 7 days after start." },
    query: { type: "string", description: "Optional text to filter events." }
  }),
  fn("gmail_search", "Search the user's Gmail. Returns sender, subject, date, snippet and id for each message.", {
    query: { type: "string", description: "Gmail search syntax, e.g. 'is:unread newer_than:2d' or 'from:alex invoice'." },
    max: { type: "integer", description: "1-10, default 8." }
  }, ["query"]),
  fn("gmail_read", "Read the full text of one Gmail message by id.", { id: { type: "string" } }, ["id"]),
  fn("drive_search", "Search the user's Google Drive by file name or content. Returns name, type, modified date, link and id.", {
    query: { type: "string", description: "Words to look for." }
  }, ["query"]),
  fn("drive_read", "Read the text of a Google Doc, Sheet or Slides file, or a plain text file, by id.", { id: { type: "string" } }, ["id"])
];

const cap = (s, n) => (s.length > n ? s.slice(0, n) + " …[cut]" : s);
const day = s => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? s + "T00:00:00Z" : s);

async function g(at, url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(10000), headers: { Authorization: `Bearer ${at}` } });
  if (!r.ok) throw new Error(`Google API ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.headers.get("content-type")?.includes("json") ? r.json() : r.text();
}

function bodyText(part) {
  if (!part) return "";
  if (part.mimeType === "text/plain" && part.body?.data) return Buffer.from(part.body.data, "base64url").toString("utf8");
  for (const p of part.parts || []) { const t = bodyText(p); if (t) return t; }
  if (part.mimeType === "text/html" && part.body?.data)
    return Buffer.from(part.body.data, "base64url").toString("utf8").replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, " ").replace(/\s+/g, " ");
  return "";
}

const header = (m, n) => m.payload?.headers?.find(h => h.name.toLowerCase() === n)?.value || "";

export async function runTool(name, args, at) {
  if (name === "calendar_events") {
    const from = new Date(day(args.from || new Date().toISOString()));
    const to = args.to ? new Date(day(args.to)) : new Date(from.getTime() + 7 * 864e5);
    const d = await g(at, "https://www.googleapis.com/calendar/v3/calendars/primary/events?" + new URLSearchParams({
      timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "25",
      ...(args.query ? { q: args.query } : {})
    }));
    return d.items.map(e => ({ title: e.summary, start: e.start?.dateTime || e.start?.date, end: e.end?.dateTime || e.end?.date, location: e.location, link: e.htmlLink }));
  }
  if (name === "gmail_search") {
    const max = Math.min(Math.max(Number(args.max) || 8, 1), 10);
    const list = await g(at, "https://gmail.googleapis.com/gmail/v1/users/me/messages?" + new URLSearchParams({ q: args.query || "", maxResults: String(max) }));
    return Promise.all((list.messages || []).map(async ({ id }) => {
      const m = await g(at, `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`);
      return { id, from: header(m, "from"), subject: header(m, "subject"), date: header(m, "date"), snippet: m.snippet };
    }));
  }
  if (name === "gmail_read") {
    const m = await g(at, `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(args.id)}?format=full`);
    return { from: header(m, "from"), to: header(m, "to"), subject: header(m, "subject"), date: header(m, "date"), text: cap(bodyText(m.payload) || m.snippet, 4000) };
  }
  if (name === "drive_search") {
    const q = String(args.query || "").replace(/['\\]/g, " ");
    const d = await g(at, "https://www.googleapis.com/drive/v3/files?" + new URLSearchParams({
      q: `(name contains '${q}' or fullText contains '${q}') and trashed = false`, pageSize: "10",
      fields: "files(id,name,mimeType,modifiedTime,webViewLink)", orderBy: "modifiedTime desc"
    }));
    return d.files.map(f => ({ id: f.id, name: f.name, type: f.mimeType.replace("application/vnd.google-apps.", ""), modified: f.modifiedTime, link: f.webViewLink }));
  }
  if (name === "drive_read") {
    const id = encodeURIComponent(args.id);
    const f = await g(at, `https://www.googleapis.com/drive/v3/files/${id}?fields=name,mimeType`);
    const exportAs = { "application/vnd.google-apps.document": "text/plain", "application/vnd.google-apps.spreadsheet": "text/csv", "application/vnd.google-apps.presentation": "text/plain" }[f.mimeType];
    if (!exportAs && !f.mimeType.startsWith("text/")) return { name: f.name, error: `Can't read ${f.mimeType} files as text.` };
    const text = await g(at, exportAs
      ? `https://www.googleapis.com/drive/v3/files/${id}/export?mimeType=${encodeURIComponent(exportAs)}`
      : `https://www.googleapis.com/drive/v3/files/${id}?alt=media`);
    return { name: f.name, text: cap(String(text), 6000) };
  }
  throw new Error("Unknown tool " + name);
}
