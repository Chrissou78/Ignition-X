import { routeSlugFor } from "@/config/chains";

// Every path below is built from `seg(chainSlug)`, never from chainSlug
// directly. Callers pass the INTERNAL slug (chain.slug, which is also the
// database key) and the public URL gets the numeric routeSlug — so the ~28
// getChainConfig call sites and every component holding a ChainUiConfig stay
// untouched while /robinhood/... becomes /4663/....
const seg = routeSlugFor;

const CHAIN_FEATURES = ["swap", "disperse", "create", "pool", "leaderboard", "stake", "launch", "rwa", "nft", "lock", "bet"];
const ALL_SUBDOMAINS = [...CHAIN_FEATURES];
const ROOT_DOMAIN = "hoodxchange.com";
// Compared against a routeSlug, because that is what reaches the path
// builders after seg(). Was "robinhood"; leaving it as the name slug meant
// the default chain's segment stopped being omitted and every subdomain link
// grew a redundant /4663.
const DEFAULT_CHAIN = "4663";

export function featureHref(feature: string, chainSlug: string, currentSubdomain: string): string {
  const isOnRootDomain = !ALL_SUBDOMAINS.includes(currentSubdomain);

  if (isOnRootDomain) {
    return `/${seg(chainSlug)}/${feature}`;
  }

  // Already on that feature's subdomain — the subdomain itself implies the
  // feature, so the path must NOT repeat it (middleware rewrites `/chainSlug`
  // on this subdomain to `/chainSlug/feature` internally; the public URL
  // never carries the `/feature` segment).
  if (currentSubdomain === feature) {
    return `/${seg(chainSlug)}`;
  }

  const chainSegment = seg(chainSlug) === DEFAULT_CHAIN ? "" : `/${seg(chainSlug)}`;
  return `https://${feature}.${ROOT_DOMAIN}${chainSegment}`;
}

export function tokenHref(chainSlug: string, tokenAddress: string, currentSubdomain: string): string {
  const isOnRootDomain = !ALL_SUBDOMAINS.includes(currentSubdomain);
  const path = `/${seg(chainSlug)}/token/${tokenAddress}`;
  if (isOnRootDomain) return path;
  return `https://${ROOT_DOMAIN}${path}`;
}

export function homeHref(chainSlug: string, currentSubdomain: string): string {
  const isOnRootDomain = !ALL_SUBDOMAINS.includes(currentSubdomain);
  const path = `/${seg(chainSlug)}`;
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
    return `/${seg(chainSlug)}/launch/${slug}`;
  }
  if (currentSubdomain === "launch") {
    return `/${seg(chainSlug)}/${slug}`;
  }
  const chainSegment = seg(chainSlug) === DEFAULT_CHAIN ? "" : `/${seg(chainSlug)}`;
  return `https://launch.${ROOT_DOMAIN}${chainSegment}/${slug}`;
}

// Same shape again, one level deeper still, for a single NFT collection's
// detail page under the "nft" feature.
export function nftCollectionHref(chainSlug: string, collectionAddress: string, currentSubdomain: string): string {
  const isOnRootDomain = !ALL_SUBDOMAINS.includes(currentSubdomain);
  const path = `/${seg(chainSlug)}/nft/collection/${collectionAddress}`;
  if (isOnRootDomain) return path;
  if (currentSubdomain === "nft") return `/${seg(chainSlug)}/collection/${collectionAddress}`;
  return `https://nft.${ROOT_DOMAIN}${path}`;
}

// Same shape again for a single Music RWA campaign's detail page under the
// "rwa" feature — token address is the campaign's identity (see
// indexer/migrations/2026-08-07-music-rwa.sql's comment on why).
export function musicCampaignHref(chainSlug: string, tokenAddress: string, currentSubdomain: string): string {
  const isOnRootDomain = !ALL_SUBDOMAINS.includes(currentSubdomain);
  const path = `/${seg(chainSlug)}/rwa/campaign/${tokenAddress}`;
  if (isOnRootDomain) return path;
  if (currentSubdomain === "rwa") return `/${seg(chainSlug)}/campaign/${tokenAddress}`;
  return `https://rwa.${ROOT_DOMAIN}${path}`;
}
// PROBETS' own ops console, a level under the "bet" feature. Same shape as
// the helpers above — the subdomain already implies the feature, so the path
// must not repeat it there.
export function probetsAdminHref(chainSlug: string, currentSubdomain: string): string {
  const isOnRootDomain = !ALL_SUBDOMAINS.includes(currentSubdomain);
  const path = `/${seg(chainSlug)}/bet/admin`;
  if (isOnRootDomain) return path;
  if (currentSubdomain === "bet") return `/${seg(chainSlug)}/admin`;
  return `https://bet.${ROOT_DOMAIN}${path}`;
}
