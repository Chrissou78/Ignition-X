// frontend/lib/url-safety.ts

/**
 * Returns true only for well-formed https:// URLs within a reasonable
 * length. Does NOT allow null/undefined — callers with optional fields
 * must check for that themselves before calling this.
 */
export function isSafeUrl(url: unknown): boolean {
  if (typeof url !== "string") return false;
  if (url.length === 0 || url.length > 2048) return false;

  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * What people type into a link field, as the https:// URL the server accepts: "ignition-x.com" or
 * "www.x.com/abc" gains "https://", "http://" becomes "https://". Anything that does not look like a domain
 * (a handle such as "@name", text with spaces) is returned trimmed but otherwise as typed.
 */
export function normalizeUrl(input: string): string {
  const s = input.trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s.replace(/^http:\/\//i, "https://");
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#]\S*)?$/i.test(s)) return `https://${s}`;
  return s;
}
