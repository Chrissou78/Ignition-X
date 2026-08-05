// Extra social platforms, stored off-chain in launch_metadata.extra_socials
// (the on-chain TokenInfo.socials struct is fixed at website/twitter/
// telegram/discord/farcaster and can't gain fields without redeploying).
export const SOCIAL_PLATFORMS = [
  { id: "tiktok", label: "TikTok" },
  { id: "instagram", label: "Instagram" },
  { id: "reddit", label: "Reddit" },
  { id: "youtube", label: "YouTube" },
  { id: "github", label: "GitHub" },
  { id: "medium", label: "Medium" },
  { id: "twitch", label: "Twitch" },
  { id: "linkedin", label: "LinkedIn" },
  { id: "facebook", label: "Facebook" },
  { id: "whitepaper", label: "Whitepaper" },
] as const;

export type SocialPlatformId = (typeof SOCIAL_PLATFORMS)[number]["id"];

// "custom" covers anything not in the fixed list above — the user supplies
// their own label and picks an icon (see components/icons/CustomSocialIcons)
// instead of it being derived from a known platform id.
export const CUSTOM_SOCIAL_PLATFORM = "custom" as const;
const MAX_CUSTOM_LABEL_LEN = 30;

export interface ExtraSocial {
  platform: SocialPlatformId | typeof CUSTOM_SOCIAL_PLATFORM;
  url: string;
  // Only meaningful (and required) when platform === "custom".
  label?: string;
  icon?: string;
}

const PLATFORM_IDS = new Set<string>(SOCIAL_PLATFORMS.map((p) => p.id));

export function platformLabel(id: string): string {
  return SOCIAL_PLATFORMS.find((p) => p.id === id)?.label ?? id;
}

// Defensive: extra_socials is a free-form JSONB column, so anything read back
// out of it is untrusted shape-wise — drop rows that aren't either a known
// fixed platform or a well-formed custom entry, each with a non-empty url.
export function parseExtraSocials(raw: unknown): ExtraSocial[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((e): e is ExtraSocial => {
    if (!e || typeof e !== "object") return false;
    const { platform, url, label } = e as any;
    if (typeof url !== "string" || url.trim().length === 0) return false;
    if (platform === CUSTOM_SOCIAL_PLATFORM) {
      return typeof label === "string" && label.trim().length > 0 && label.length <= MAX_CUSTOM_LABEL_LEN;
    }
    return typeof platform === "string" && PLATFORM_IDS.has(platform);
  });
}
