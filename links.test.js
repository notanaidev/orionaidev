import { test } from "node:test";
import assert from "node:assert/strict";
import { excerpt, privateIp, readPage, setBrowser, tavilyFetch } from "./links.js";

const host = u => new URL(u).hostname.replace(/^\[|\]$/g, "");

test("blocks the server's own network, in every spelling", () => {
  for (const u of ["http://127.0.0.1/", "http://10.1.2.3/", "http://169.254.169.254/", "http://[::1]/", "http://[::]/",
    "http://[::ffff:127.0.0.1]/", "http://[::ffff:a9fe:a9fe]/", "http://[::127.0.0.1]/", "http://[64:ff9b::7f00:1]/",
    "http://[fd00::1]/", "http://[fe80::1]/", "http://[febf::1]/"]) assert.equal(privateIp(host(u)), true, u);
});

test("lets public addresses through", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "2001:4860:4860::8888"]) assert.equal(privateIp(ip), false, ip);
});

test("fetches fresh Tavily results for an uncached nearby search", async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: String(url), options };
    return {
      ok: true,
      json: async () => ({ results: [
        { title: "Cafe Example", url: "https://example.com/cafe", content: "Near   the park" },
        { title: "Unsafe result", url: "file:///etc/passwd", content: "discarded" }
      ] })
    };
  };
  try {
    const results = await tavilyFetch("cafes near 49.28,-123.12", "test-key");
    assert.equal(request.url, "https://api.tavily.com/search");
    assert.equal(request.options.method, "POST");
    assert.equal(request.options.headers.Authorization, "Bearer test-key");
    assert.equal(JSON.parse(request.options.body).query, "cafes near 49.28,-123.12");
    assert.deepEqual(results, [{
      title: "Cafe Example",
      url: "https://example.com/cafe",
      content: "Near the park"
    }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("opens a page the quick way, and in the browser only when it has to", async () => {
  const realFetch = globalThis.fetch;
  const page = html => async () => new Response(html, { headers: { "content-type": "text/html" } });
  let rendered = 0, answer = () => Response.json({ success: true, result: "# Scores\n[Canucks](https://x.ca/a) 4, Flames 2 ![ad](https://x.ca/b.png)\n" + "More text. ".repeat(80) });
  setBrowser({ quickAction: async () => { rendered++; return answer(); } });
  try {
    globalThis.fetch = page("<title>Menu</title><p>" + "Pizza is $12. ".repeat(80));
    assert.match(await readPage("http://8.8.8.8/"), /Pizza is \$12/);
    assert.equal(rendered, 0);
    globalThis.fetch = page("<title>App</title><div id=root></div>"); // blank until its scripts run
    const text = await readPage("http://8.8.8.8/");
    assert.match(text, /Canucks 4, Flames 2/);
    assert.doesNotMatch(text, /https:/);
    assert.equal(rendered, 1);
    await assert.rejects(readPage("http://127.0.0.1/"), /blocked address/);
    await assert.rejects(readPage("http://169.254.169.254/", "", true), /blocked address/);
    assert.equal(rendered, 1);
    answer = () => Response.json({ success: false, errors: [{ message: "Browser time limit exceeded for today." }] }, { status: 429 });
    assert.match(await readPage("http://8.8.8.8/"), /App/); // out of browser time: the quick text is still used
    await readPage("http://8.8.8.8/");
    assert.equal(rendered, 2); // and the browser isn't asked again today
  } finally { globalThis.fetch = realFetch; setBrowser(null); }
});

test("keeps the part of a long page that matches the question", () => {
  const filler = Array.from({ length: 400 }, (_, i) => `Menu item ${i} about something else entirely`);
  const long = ["Title: Library", ...filler, "Opening hours", "Saturday 10 to 5", ...filler].join("\n");
  const out = excerpt(long, "saturday opening hours", 1000);
  assert.ok(out.length <= 1000);
  assert.match(out, /^Title: Library/);
  assert.match(out, /Opening hours\nSaturday 10 to 5/);
  assert.equal(excerpt("short", "x"), "short");
});
