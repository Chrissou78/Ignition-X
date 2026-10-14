// A token logo for the share image, as a data URL, or null. The logo URL is user-submitted, so the fetch is limited
// to the hosts next.config.js allows for images, follows no redirects, caps the body at 2 MB while streaming, and
// trusts the file's own bytes rather than the header. The image renderer only draws PNG, JPEG and GIF; any other
// type, a slow host (2 s) or an error returns null and the card shows the ticker's initials instead.
const ACCEPTED = ["image/png", "image/jpeg", "image/gif"];
const MAX_BYTES = 2_000_000;

export function acceptedLogoType(contentType: string | null): boolean {
  if (!contentType) return false;
  return ACCEPTED.includes(contentType.split(";")[0].trim().toLowerCase());
}

// Mirrors images.remotePatterns in next.config.js: https only; "**.mypinata.cloud" (any subdomain) and
// gateway.pinata.cloud, both under /ipfs/. Keep the two in step.
export function isAllowedLogoUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  const host = u.hostname.toLowerCase();
  const hostOk = host === "gateway.pinata.cloud" || (host.endsWith(".mypinata.cloud") && host.length > ".mypinata.cloud".length);
  return hostOk && u.pathname.startsWith("/ipfs/") && u.pathname.length > "/ipfs/".length;
}

export function sniffImageType(b: Uint8Array): "image/png" | "image/jpeg" | "image/gif" | null {
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "image/gif";
  return null;
}

export async function fetchLogoDataUrl(url: string, timeoutMs = 2000): Promise<string | null> {
  try {
    if (!isAllowedLogoUrl(url)) return null;
    const signal = AbortSignal.timeout(timeoutMs); // covers the headers and the whole body read
    const res = await fetch(url, { redirect: "manual", signal });
    if (res.status < 200 || res.status > 299 || !res.body) return null;
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_BYTES) {
      await res.body.cancel().catch(() => {});
      return null;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const buf = Buffer.concat(chunks);
    const type = sniffImageType(buf);
    return type ? `data:${type};base64,${buf.toString("base64")}` : null;
  } catch {
    return null;
  }
}
