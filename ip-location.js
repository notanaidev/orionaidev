function cleanLocationPart(value) {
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
