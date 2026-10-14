// Canonical (official) URLs. Feature pages live on their subdomain (lock.ignition-x.com), as middleware.ts redirects
// the apex paths there; everything else lives on the apex. The default chain's routeSlug is left out of a subdomain
// URL, exactly as lib/routes.ts featureHref builds links.
export const ROOT_DOMAIN = "ignition-x.com";
export const DEFAULT_ROUTE_SLUG = "4663";
// Must match CHAIN_FEATURES in middleware.ts and lib/routes.ts.
export const FEATURE_SUBDOMAINS = ["swap", "disperse", "create", "pool", "leaderboard", "stake", "rwa", "nft", "lock", "bet"] as const;

export function featureCanonical(feature: string, routeSlug: string, rest = ""): string {
  const chainSegment = routeSlug === DEFAULT_ROUTE_SLUG ? "" : `/${routeSlug}`;
  return `https://${feature}.${ROOT_DOMAIN}${chainSegment}${rest}`;
}

export function apexCanonical(path: string): string {
  if (!path.startsWith("/")) throw new Error(`apexCanonical: path must start with / (got "${path}")`);
  return `https://${ROOT_DOMAIN}${path}`;
}
