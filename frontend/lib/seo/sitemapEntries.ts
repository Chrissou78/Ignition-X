// Sitemap entries, built from canonical URLs. Feature pages are listed on their subdomain; RWA, NFT and Predictions
// are left out while they are admin-only (their pages are noindex).
import type { MetadataRoute } from "next";
import { getAddress } from "viem";
import { apexCanonical, featureCanonical } from "./canonical";

export const INDEXED_FEATURES = ["create", "swap", "pool", "stake", "lock", "leaderboard", "disperse"];

export function staticEntries(routeSlug: string): MetadataRoute.Sitemap {
  return [
    { url: apexCanonical(`/${routeSlug}`), changeFrequency: "hourly", priority: 1 },
    { url: apexCanonical(`/${routeSlug}/calculator`), changeFrequency: "monthly", priority: 0.5 },
    { url: apexCanonical("/docs"), changeFrequency: "monthly", priority: 0.6 },
    { url: apexCanonical("/disclaimer"), changeFrequency: "yearly", priority: 0.3 },
    ...INDEXED_FEATURES.map((f) => ({ url: featureCanonical(f, routeSlug), changeFrequency: "daily" as const, priority: 0.8 })),
  ];
}

export function tokenEntries(routeSlug: string, rows: { token_address: string; timestamp: string }[]): MetadataRoute.Sitemap {
  return rows.map((r) => ({
    url: apexCanonical(`/${routeSlug}/token/${getAddress(r.token_address)}`),
    lastModified: new Date(r.timestamp),
    changeFrequency: "daily" as const,
    priority: 0.7,
  }));
}
