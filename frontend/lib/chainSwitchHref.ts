// Where the chain picker sends the visitor: the same page on the chosen chain, otherwise the chosen chain's home. The
// same page is used when the chain is live and offers that feature, and also when the chain is not live yet (its URL
// shows a coming-soon page, and choosing the old chain again from there lands back on the page the visitor left).
import { FEATURE_SUBDOMAINS, featureAvailable, featureForSegment, type FeatureKey, type RegistryChain } from "./chainRegistry";
import { featureHref, homeHref } from "./routes";

const isSubdomain = (s: string | undefined): s is (typeof FEATURE_SUBDOMAINS)[number] => (FEATURE_SUBDOMAINS as readonly string[]).includes(s ?? "");

/** The page the visitor is on as a route segment ("lock", "create", "calculator"), read from the URL: the feature
 *  subdomain they are on (lock.ignition-x.com/8453), else the segment after the chain (/8453/lock). Token pages and the
 *  board have no segment worth carrying to another chain. (Shared with the coming-soon button.) */
export function currentFeatureSegment(subdomain: string, pathname: string): string | undefined {
  if (isSubdomain(subdomain)) return subdomain;
  const seg = pathname.split("/").filter(Boolean)[1];
  return featureForSegment(seg) && seg !== "token" ? seg : undefined;
}

// FeatureKey -> its route segment (the launcher lives at /create).
const FEATURE_SEGMENT: Record<FeatureKey, string> = {
  launchpad: "create",
  swap: "swap",
  lock: "lock",
  pool: "pool",
  disperse: "disperse",
  bet: "bet",
  nft: "nft",
  rwa: "rwa",
  stake: "stake",
  leaderboard: "leaderboard",
  calculator: "calculator",
};

export function chainSwitchHref(target: RegistryChain, currentFeature: FeatureKey | null, subdomain: string): string {
  if (currentFeature && (target.status !== "live" || featureAvailable(target, currentFeature))) {
    const segment = FEATURE_SEGMENT[currentFeature];
    if (isSubdomain(segment)) return featureHref(segment, target.slug, subdomain);
    if (segment === "calculator") return `${homeHref(target.slug, subdomain)}/calculator`;
  }
  return homeHref(target.slug, subdomain);
}
