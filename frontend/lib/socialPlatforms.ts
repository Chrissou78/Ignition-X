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

export interface ExtraSocial {
  platform: SocialPlatformId;
  url: string;
}

const PLATFORM_IDS = new Set<string>(SOCIAL_PLATFORMS.map((p) => p.id));

export function platformLabel(id: string): string {
  return SOCIAL_PLATFORMS.find((p) => p.id === id)?.label ?? id;
}

// Defensive: extra_socials is a free-form JSONB column, so anything read back
// out of it is untrusted shape-wise — drop rows that aren't a known platform
// with a non-empty url rather than letting them reach the renderer.
export function parseExtraSocials(raw: unknown): ExtraSocial[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (e): e is ExtraSocial =>
      !!e &&
      typeof e === "object" &&
      typeof (e as any).platform === "string" &&
      typeof (e as any).url === "string" &&
      PLATFORM_IDS.has((e as any).platform) &&
      (e as any).url.trim().length > 0
  );
}
