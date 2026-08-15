const CHAIN_FEATURES = ["swap", "disperse", "create", "pool", "leaderboard", "stake", "launch", "rwa", "nft", "lock", "bet"];
const ALL_SUBDOMAINS = [...CHAIN_FEATURES];
const ROOT_DOMAIN = "hoodxchange.com";
const DEFAULT_CHAIN = "robinhood";

export function featureHref(feature: string, chainSlug: string, currentSubdomain: string): string {
  const isOnRootDomain = !ALL_SUBDOMAINS.includes(currentSubdomain);

  if (isOnRootDomain) {
    return `/${chainSlug}/${feature}`;
  }

  // Already on that feature's subdomain — the subdomain itself implies the
  // feature, so the path must NOT repeat it (middleware rewrites `/chainSlug`
  // on this subdomain to `/chainSlug/feature` internally; the public URL
  // never carries the `/feature` segment).
  if (currentSubdomain === feature) {
    return `/${chainSlug}`;
  }

  const chainSegment = chainSlug === DEFAULT_CHAIN ? "" : `/${chainSlug}`;
  return `https://${feature}.${ROOT_DOMAIN}${chainSegment}`;
}

export function tokenHref(chainSlug: string, tokenAddress: string, currentSubdomain: string): string {
  const isOnRootDomain = !ALL_SUBDOMAINS.includes(currentSubdomain);
  const path = `/${chainSlug}/token/${tokenAddress}`;
  if (isOnRootDomain) return path;
  return `https://${ROOT_DOMAIN}${path}`;
}

export function homeHref(chainSlug: string, currentSubdomain: string): string {
  const isOnRootDomain = !ALL_SUBDOMAINS.includes(currentSubdomain);
  const path = `/${chainSlug}`;
  if (isOnRootDomain) return path;
  return `https://${ROOT_DOMAIN}${path}`;
}

// Docs is chain-agnostic content (how the whole app works, not one chain's
// data) so it lives at the root domain's /docs, never under a chainSlug or
// its own subdomain — same "am I already on the root domain" check as the
// other helpers, just always pointing at the one fixed path.
export function docsHref(currentSubdomain: string): string {
  const isOnRootDomain = !ALL_SUBDOMAINS.includes(currentSubdomain);
  return isOnRootDomain ? "/docs" : `https://${ROOT_DOMAIN}/docs`;
}

// Same shape as featureHref, but for a specific generated project's page
// under the "launch" feature (launch.hoodxchange.com/<chainSlug>/<slug>) —
// featureHref/homeHref only ever go down to "/<chainSlug>", nothing deeper.
export function launchProjectHref(slug: string, chainSlug: string, currentSubdomain: string): string {
  const isOnRootDomain = !ALL_SUBDOMAINS.includes(currentSubdomain);

  if (isOnRootDomain) {
    return `/${chainSlug}/launch/${slug}`;
  }
  if (currentSubdomain === "launch") {
    return `/${chainSlug}/${slug}`;
  }
  const chainSegment = chainSlug === DEFAULT_CHAIN ? "" : `/${chainSlug}`;
  return `https://launch.${ROOT_DOMAIN}${chainSegment}/${slug}`;
}

// Same shape again, one level deeper still, for a single NFT collection's
// detail page under the "nft" feature.
export function nftCollectionHref(chainSlug: string, collectionAddress: string, currentSubdomain: string): string {
  const isOnRootDomain = !ALL_SUBDOMAINS.includes(currentSubdomain);
  const path = `/${chainSlug}/nft/collection/${collectionAddress}`;
  if (isOnRootDomain) return path;
  if (currentSubdomain === "nft") return `/${chainSlug}/collection/${collectionAddress}`;
  return `https://nft.${ROOT_DOMAIN}${path}`;
}

// Same shape again for a single Music RWA campaign's detail page under the
// "rwa" feature — token address is the campaign's identity (see
// indexer/migrations/2026-08-07-music-rwa.sql's comment on why).
export function musicCampaignHref(chainSlug: string, tokenAddress: string, currentSubdomain: string): string {
  const isOnRootDomain = !ALL_SUBDOMAINS.includes(currentSubdomain);
  const path = `/${chainSlug}/rwa/campaign/${tokenAddress}`;
  if (isOnRootDomain) return path;
  if (currentSubdomain === "rwa") return `/${chainSlug}/campaign/${tokenAddress}`;
  return `https://rwa.${ROOT_DOMAIN}${path}`;
}
// PROBETS' own ops console, a level under the "bet" feature. Same shape as
// the helpers above — the subdomain already implies the feature, so the path
// must not repeat it there.
export function probetsAdminHref(chainSlug: string, currentSubdomain: string): string {
  const isOnRootDomain = !ALL_SUBDOMAINS.includes(currentSubdomain);
  const path = `/${chainSlug}/bet/admin`;
  if (isOnRootDomain) return path;
  if (currentSubdomain === "bet") return `/${chainSlug}/admin`;
  return `https://bet.${ROOT_DOMAIN}${path}`;
}
