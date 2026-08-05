const CHAIN_FEATURES = ["swap", "disperse", "create", "pool", "leaderboard", "stake", "launch", "rwa"];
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