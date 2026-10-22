"use client";

import { usePathname } from "next/navigation";
import { FEATURE_SUBDOMAINS, featureForSegment, type FeatureKey } from "@/lib/chainRegistry";
import { featureHref, homeHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";

const BUTTON =
  "inline-flex items-center justify-center gap-2 font-extrabold rounded-full transition-all duration-200 px-6 py-3 text-base " +
  "bg-grad-chrome text-[#06110B] shadow-chromeIgnite hover:brightness-110 hover:-translate-y-0.5 text-center";

const isSubdomain = (s: string | undefined): s is (typeof FEATURE_SUBDOMAINS)[number] => (FEATURE_SUBDOMAINS as readonly string[]).includes(s ?? "");

/** The page this panel replaced, as a route segment ("lock", "calculator"), read from the URL: the feature subdomain
 *  the visitor is on (lock.ignition-x.com/8453), else the segment after the chain (/8453/lock). The launchpad's own
 *  pages (board, token) have no segment worth keeping, so they go to the board. */
function replacedSegment(subdomain: string, pathname: string): string | undefined {
  if (isSubdomain(subdomain)) return subdomain;
  const seg = pathname.split("/").filter(Boolean)[1];
  return featureForSegment(seg) && seg !== "token" ? seg : undefined;
}

// FeatureKey -> its route segment, for a feature-level panel (a live chain that lacks the feature).
const FEATURE_SEGMENT: Partial<Record<FeatureKey, string>> = {
  swap: "swap", lock: "lock", pool: "pool", disperse: "disperse", bet: "bet", nft: "nft", rwa: "rwa", stake: "stake", leaderboard: "leaderboard", calculator: "calculator",
};

/** The primary button of the coming-soon page: the same page on the default live chain. Client-side because the right
 *  href depends on which subdomain and path the visitor is on (see lib/routes.ts). */
export function ComingSoonCta({ chainSlug, feature, label }: { chainSlug: string; feature?: FeatureKey; label: string }) {
  const subdomain = useSubdomain();
  const pathname = usePathname() ?? "";
  const segment = feature ? FEATURE_SEGMENT[feature] : replacedSegment(subdomain, pathname);
  let href: string;
  if (isSubdomain(segment)) href = featureHref(segment, chainSlug, subdomain);
  else if (segment === "calculator") href = `${homeHref(chainSlug, subdomain)}/calculator`;
  else href = homeHref(chainSlug, subdomain);
  return (
    <a href={href} className={BUTTON}>
      {label}
    </a>
  );
}
