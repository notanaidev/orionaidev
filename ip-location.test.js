import test from "node:test";
import assert from "node:assert/strict";
import { getCloudflareApproximateLocation } from "./ip-location.js";

test("uses only coarse Cloudflare city, region and country metadata", () => {
  assert.deepEqual(
    getCloudflareApproximateLocation({ city: "Maple Ridge", region: "British Columbia", country: "CA", latitude: "49.2", longitude: "-122.6", ip: "203.0.113.9" }),
    { city: "Maple Ridge", region: "British Columbia", country: "CA", label: "Maple Ridge, British Columbia, CA" }
  );
});

test("falls back to a known region when the city is unavailable", () => {
  assert.equal(getCloudflareApproximateLocation({ city: null, region: "British Columbia", country: "CA" }).label, "British Columbia, CA");
});

test("does not guess a location when Cloudflare has no city or region", () => {
  assert.equal(getCloudflareApproximateLocation({ country: "CA", latitude: "49.2", longitude: "-122.6" }), null);
  assert.equal(getCloudflareApproximateLocation(null), null);
});

test("strips control characters and bounds metadata length", () => {
  const location = getCloudflareApproximateLocation({ city: "  Maple\nRidge  ", region: "B".repeat(120), country: "CA" });
  assert.equal(location.city, "MapleRidge");
  assert.equal(location.region.length, 80);
  assert.equal(location.label.includes("\n"), false);
});

test("explains why an IP-based location could not be used", async () => {
  const { locationFallbackMessage } = await import("./ip-location.js");
  assert.match(locationFallbackMessage(false), /permission to use your location/);
  assert.match(locationFallbackMessage(true), /couldn’t get a city or region estimate/);
});
