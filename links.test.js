import { test } from "node:test";
import assert from "node:assert/strict";
import { privateIp, tavilyFetch } from "./links.js";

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
