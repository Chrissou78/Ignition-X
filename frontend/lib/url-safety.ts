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
