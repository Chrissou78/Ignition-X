const SUBDOMAIN_FEATURES = ["swap", "disperse", "create", "stake", "leaderboard", "profile"];
const ROOT_DOMAIN = "hoodxchange.com";
const DEFAULT_CHAIN = "robinhood";

export function featureHref(feature: string, chainSlug: string, currentSubdomain: string): string {
  const isOnRootDomain = !SUBDOMAIN_FEATURES.includes(currentSubdomain);

  if (currentSubdomain === feature || isOnRootDomain) {
    return `/${chainSlug}/${feature}`;
  }

  const chainSegment = chainSlug === DEFAULT_CHAIN ? "" : `/${chainSlug}`;
  return `https://${feature}.${ROOT_DOMAIN}${chainSegment}`;
}
