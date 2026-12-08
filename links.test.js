import { test } from "node:test";
import assert from "node:assert/strict";
import { privateIp } from "./links.js";

const host = u => new URL(u).hostname.replace(/^\[|\]$/g, "");

test("blocks the server's own network, in every spelling", () => {
  for (const u of ["http://127.0.0.1/", "http://10.1.2.3/", "http://169.254.169.254/", "http://[::1]/", "http://[::]/",
    "http://[::ffff:127.0.0.1]/", "http://[::ffff:a9fe:a9fe]/", "http://[::127.0.0.1]/", "http://[64:ff9b::7f00:1]/",
    "http://[fd00::1]/", "http://[fe80::1]/", "http://[febf::1]/"]) assert.equal(privateIp(host(u)), true, u);
});

test("lets public addresses through", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "2001:4860:4860::8888"]) assert.equal(privateIp(ip), false, ip);
});
