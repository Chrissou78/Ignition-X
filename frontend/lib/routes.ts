const CHAIN_FEATURES = ["swap", "disperse", "create", "stake", "leaderboard", "profile"];
const ALL_SUBDOMAINS = [...CHAIN_FEATURES, "bridge"];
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

// Bridge has no chain segment, ever — it's a single chain-agnostic subdomain.
export function bridgeHref(currentSubdomain: string): string {
  if (currentSubdomain === "bridge") return "/bridge";
  return `https://bridge.${ROOT_DOMAIN}`;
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