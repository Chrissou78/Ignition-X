// Pure helpers for backfillLaunchMetadata.ts, kept free of the database client so they can be tested on their own.

/**
 * MUST MATCH frontend/lib/url-safety.ts isSafeUrl (the indexer cannot import frontend code): a well-formed https://
 * URL of at most 2048 characters. Rejects javascript:, data:, http: and anything that is not a URL.
 */
export function isSafeUrl(url: unknown): boolean {
  if (typeof url !== "string") return false;
  if (url.length === 0 || url.length > 2048) return false;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

/** MUST MATCH safeUrlOrNull in frontend/app/api/launch-metadata/sync/route.ts: https only and at most 500 chars. */
export function safeUrlOrNull(v: string | undefined | null): string | null {
  return v && isSafeUrl(v) && v.length <= 500 ? v : null;
}

const MAX_TEXT_LEN = 2000;

export interface OnChainInfo {
  logo: string;
  description: string;
  socials: { website: string; twitter: string; telegram: string; discord: string };
}

export const FILLABLE_COLUMNS = ["logo_url", "description", "website_url", "twitter_url", "telegram_url", "discord_url"] as const;
export type FillableColumn = (typeof FILLABLE_COLUMNS)[number];
export type MetadataColumns = Record<FillableColumn, string | null>;

/** What the chain's TokenInfo would put in each column, with every URL passed through the https-only check. */
export function onChainColumns(info: OnChainInfo): MetadataColumns {
  return {
    logo_url: safeUrlOrNull(info.logo),
    description: info.description.trim().slice(0, MAX_TEXT_LEN) || null,
    website_url: safeUrlOrNull(info.socials.website),
    twitter_url: safeUrlOrNull(info.socials.twitter),
    telegram_url: safeUrlOrNull(info.socials.telegram),
    discord_url: safeUrlOrNull(info.socials.discord),
  };
}

/**
 * The columns to write for an EXISTING row: only those that are currently null and have a safe on-chain value. A
 * column that already holds something (a creator's or an admin's later edit) is never in the result.
 */
export function fillPatch(existing: Partial<Record<FillableColumn, string | null>>, info: OnChainInfo): Partial<MetadataColumns> {
  const wanted = onChainColumns(info);
  const patch: Partial<MetadataColumns> = {};
  for (const col of FILLABLE_COLUMNS) {
    if (existing[col] == null && wanted[col] != null) patch[col] = wanted[col];
  }
  return patch;
}
