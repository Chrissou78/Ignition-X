"use client";

import type { FeatureKey } from "@/config/chains.generated";
import { featureHref, homeHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";

// Features that have their own subdomain (lock.ignition-x.com). The rest live on the apex under /[chain].
const SUBDOMAIN_FEATURE: Partial<Record<FeatureKey, string>> = {
  swap: "swap", lock: "lock", pool: "pool", disperse: "disperse", bet: "bet", nft: "nft", rwa: "rwa", stake: "stake", leaderboard: "leaderboard",
};

const BUTTON =
  "inline-flex items-center justify-center gap-2 font-extrabold rounded-full transition-all duration-200 px-6 py-3 text-base " +
  "bg-grad-chrome text-[#06110B] shadow-chromeIgnite hover:brightness-110 hover:-translate-y-0.5 text-center";

/** The primary button of the coming-soon page: the same page on the default live chain. Client-side only because the
 *  right href depends on which subdomain the visitor is on (see lib/routes.ts). */
export function ComingSoonCta({ chainSlug, feature, label }: { chainSlug: string; feature?: FeatureKey; label: string }) {
  const subdomain = useSubdomain();
  const sub = feature ? SUBDOMAIN_FEATURE[feature] : undefined;
  let href: string;
  if (sub) href = featureHref(sub, chainSlug, subdomain);
  else if (feature === "calculator") href = `${homeHref(chainSlug, subdomain)}/calculator`;
  else href = homeHref(chainSlug, subdomain);
  return (
    <a href={href} className={BUTTON}>
      {label}
    </a>
  );
}
