// lib/extraSocialsValidation.ts — SERVER-SIDE validation for the free-form
// "extra socials" list, shared by save-metadata (tokens) and
// save-collection-metadata (NFT collections).
//
// Extracted rather than reimplemented per route because this is a security
// boundary, not just shape-checking: extra_socials is a free-form JSONB
// column whose contents get rendered as real anchor hrefs, so without the
// isSafeUrl check it's a straight sink for `javascript:` URLs. A second,
// hand-written copy on the NFT side would very plausibly have ended up
// weaker than this one.
import { isSafeUrl } from "@/lib/url-safety";
import { SOCIAL_PLATFORMS, CUSTOM_SOCIAL_PLATFORM } from "@/lib/socialPlatforms";
import { CUSTOM_SOCIAL_ICON_IDS } from "@/components/icons/CustomSocialIcons";

export const MAX_URL_LEN = 500;
export const MAX_EXTRA_SOCIALS = 20;
export const MAX_CUSTOM_LABEL_LEN = 30;

const VALID_PLATFORM_IDS = new Set<string>(SOCIAL_PLATFORMS.map((p) => p.id));
const VALID_CUSTOM_ICON_IDS = new Set<string>(CUSTOM_SOCIAL_ICON_IDS);

export type ValidatedExtraSocial = { platform: string; url: string; label?: string; icon?: string };

/// Returns the cleaned list, or an error string to hand straight back to
/// the caller as a 400. Never throws.
export function validateExtraSocials(raw: unknown): { ok: true; value: ValidatedExtraSocial[] } | { ok: false; error: string } {
  const rows = Array.isArray(raw) ? raw : [];
  if (rows.length > MAX_EXTRA_SOCIALS) return { ok: false, error: "Too many extra social links" };

  const out: ValidatedExtraSocial[] = [];
  for (const entry of rows) {
    const platform = (entry as any)?.platform;
    const url = (entry as any)?.url;
    const isCustom = platform === CUSTOM_SOCIAL_PLATFORM;

    if (typeof platform !== "string" || (!isCustom && !VALID_PLATFORM_IDS.has(platform))) {
      return { ok: false, error: `Unknown social platform: ${platform}` };
    }
    if (typeof url !== "string" || url.length > MAX_URL_LEN || !isSafeUrl(url)) {
      return { ok: false, error: `Invalid or unsafe URL for ${platform}` };
    }
    if (isCustom) {
      const label = (entry as any)?.label;
      if (typeof label !== "string" || label.trim().length === 0 || label.length > MAX_CUSTOM_LABEL_LEN) {
        return { ok: false, error: "Custom social links need a label (max 30 chars)" };
      }
      const rawIcon = (entry as any)?.icon;
      const icon = typeof rawIcon === "string" && VALID_CUSTOM_ICON_IDS.has(rawIcon) ? rawIcon : "link";
      out.push({ platform, url, label: label.trim(), icon });
    } else {
      out.push({ platform, url });
    }
  }
  return { ok: true, value: out };
}
