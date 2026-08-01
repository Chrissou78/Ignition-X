// Pollinations.ai image generation — used by the logo/banner generation
// routes. Deliberately not a paid provider: no API key, no billing, ever
// (switched away from Gemini's image models after confirming, live, that
// this Google Cloud project has zero free-tier quota for image generation
// on ANY model — gemini-3-pro-image and gemini-2.5-flash-preview-image
// both returned "limit: 0" — so a model swap alone never had a chance of
// working without enabling billing).
// Trade-off: quality/reliability is more hit-or-miss than a paid model and
// there's no real SLA, which is the accepted cost of "never pay for this."
const BASE_URL = "https://image.pollinations.ai/prompt";

// Returns an image buffer (JPEG), or throws if the request fails outright.
// width/height default to a square logo-ish shape; callers pass their own
// for other aspect ratios (e.g. a wide banner).
export async function generateImage(prompt: string, opts?: { width?: number; height?: number }): Promise<Buffer> {
  const width = opts?.width ?? 768;
  const height = opts?.height ?? 768;
  // A random seed per call — Pollinations returns the SAME image for the
  // same prompt+dimensions otherwise, defeating "regenerate" entirely.
  const seed = Math.floor(Math.random() * 1_000_000_000);
  const url = `${BASE_URL}/${encodeURIComponent(prompt)}?width=${width}&height=${height}&nologo=true&seed=${seed}`;

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Pollinations image generation failed: ${res.status}`);
  }
  const arrayBuffer = await res.arrayBuffer();
  return Buffer.from(arrayBuffer);
}
