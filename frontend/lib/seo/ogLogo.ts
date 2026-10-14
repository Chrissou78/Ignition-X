// A token logo for the share image, as a data URL, or null. The image renderer only draws PNG, JPEG and GIF; any
// other type, a slow host (2 s) or an error returns null and the card shows the ticker's initials instead.
const ACCEPTED = ["image/png", "image/jpeg", "image/gif"];
const MAX_BYTES = 2_000_000;

export function acceptedLogoType(contentType: string | null): boolean {
  if (!contentType) return false;
  return ACCEPTED.includes(contentType.split(";")[0].trim().toLowerCase());
}

export async function fetchLogoDataUrl(url: string, timeoutMs = 2000): Promise<string | null> {
  try {
    if (!/^https:\/\//i.test(url)) return null;
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    const type = res.headers.get("content-type");
    if (!res.ok || !acceptedLogoType(type)) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > MAX_BYTES) return null;
    return `data:${type!.split(";")[0].trim()};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}
