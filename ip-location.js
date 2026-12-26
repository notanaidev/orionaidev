export function cleanLocationPart(value) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80);
}

export function getCloudflareApproximateLocation(cf) {
  if (!cf || typeof cf !== "object") return null;
  const city = cleanLocationPart(cf.city);
  const region = cleanLocationPart(cf.region);
  const country = cleanLocationPart(cf.country);
  if (!city && !region) return null;
  return {
    city: city || null,
    region: region || null,
    country: country || null,
    label: [city, region, country].filter(Boolean).join(", ")
  };
}

export function locationFallbackMessage(consentGranted) {
  return consentGranted
    ? "I couldn’t get a city or region estimate from this network for this request. What city or neighborhood should I use?"
    : "I don’t have permission to use your location. What city should I use? You can also allow it under Settings → Data & privacy.";
}
