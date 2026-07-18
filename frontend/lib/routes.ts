// lib/routes.ts
const SUBDOMAIN_FEATURES = ["swap", "disperse", "create", "stake", "leaderboard", "profile"];
const ROOT_DOMAIN = "hoodxchange.com";
const DEFAULT_CHAIN = "robinhood";

export function featureHref(feature: string, chainSlug: string): string {
  if (typeof window === "undefined") {
    return `/${chainSlug}/${feature}`;
  }

  const currentSubdomain = window.location.hostname.split(".")[0];
  const isOnRootDomain = !SUBDOMAIN_FEATURES.includes(currentSubdomain);

  if (currentSubdomain === feature || isOnRootDomain) {
    return `/${chainSlug}/${feature}`;
  }

  const chainSegment = chainSlug === DEFAULT_CHAIN ? "" : `/${chainSlug}`;
  return `${window.location.protocol}//${feature}.${ROOT_DOMAIN}${chainSegment}`;
}
