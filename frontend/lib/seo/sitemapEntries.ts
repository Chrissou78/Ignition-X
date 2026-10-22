// Sitemap entries, built from canonical URLs. Feature pages are listed on their subdomain; RWA, NFT and Predictions
// are left out while they are admin-only (their pages are noindex).
import type { MetadataRoute } from "next";
import { getAddress } from "viem";
import { featureAvailable, featureForSegment, type RegistryChain } from "../chainRegistry";
import { apexCanonical, featureCanonical } from "./canonical";

export const INDEXED_FEATURES = ["create", "swap", "pool", "stake", "lock", "leaderboard", "disperse"];

/** Pages of one chain, only for the features it offers: the board and tokens need launchpad, a feature page its own
 *  feature. Docs and the disclaimer belong to no chain. */
export function staticEntries(chain: Pick<RegistryChain, "routeSlug" | "features" | "status">): MetadataRoute.Sitemap {
  const has = (segment: string) => {
    const f = featureForSegment(segment);
    return f !== undefined && featureAvailable(chain as RegistryChain, f);
  };
  const { routeSlug } = chain;
  return [
    ...(has("create") ? [{ url: apexCanonical(`/${routeSlug}`), changeFrequency: "hourly" as const, priority: 1 }] : []),
    ...(has("calculator") ? [{ url: apexCanonical(`/${routeSlug}/calculator`), changeFrequency: "monthly" as const, priority: 0.5 }] : []),
    { url: apexCanonical("/docs"), changeFrequency: "monthly", priority: 0.6 },
    { url: apexCanonical("/disclaimer"), changeFrequency: "yearly", priority: 0.3 },
    ...INDEXED_FEATURES.filter(has).map((f) => ({ url: featureCanonical(f, routeSlug), changeFrequency: "daily" as const, priority: 0.8 })),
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
