// A token logo for the share image, as a data URL, or null. The logo URL is user-submitted, so the fetch is limited
// to the hosts next.config.js allows for images, follows no redirects, caps the body at 2 MB while streaming, and
// trusts the file's own bytes rather than the header, and refuses an image over 1024 px a side or 4 million pixels. The image renderer only draws PNG, JPEG and GIF; any other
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

// Pixel size from the file's own header (PNG IHDR, GIF logical screen, JPEG start-of-frame), or null when it cannot be
// read. A small file can still decode to a huge bitmap, so the share card refuses by pixels as well as by bytes.
export function imageDimensions(b: Uint8Array): { width: number; height: number } | null {
  const type = sniffImageType(b);
  if (type === "image/png") {
    if (b.length < 24) return null;
    const be32 = (o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
    return { width: be32(16), height: be32(20) };
  }
  if (type === "image/gif") {
    if (b.length < 10) return null;
    return { width: b[6] | (b[7] << 8), height: b[8] | (b[9] << 8) };
  }
  if (type === "image/jpeg") {
    let i = 2;
    while (i + 3 < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) { i += 1; continue; } // fill byte
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd9)) { i += 2; continue; } // markers with no length
      if (m === 0xda) return null; // start of scan: no frame header came first
      const isSof = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
      if (isSof) {
        if (i + 8 >= b.length) return null;
        return { height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] };
      }
      i += 2 + ((b[i + 2] << 8) | b[i + 3]);
    }
  }
  return null;
}

const MAX_SIDE = 1024;
const MAX_PIXELS = 4_000_000;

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
    if (!type) return null;
    const dim = imageDimensions(buf);
    if (!dim || dim.width < 1 || dim.height < 1 || dim.width > MAX_SIDE || dim.height > MAX_SIDE || dim.width * dim.height > MAX_PIXELS) return null;
    return `data:${type};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}
