import type { MetadataRoute } from "next";
import { chains } from "@/config/chains";

const ROOT_DOMAIN = "https://hoodxchange.com";
const FEATURES = ["swap", "create", "pool", "leaderboard", "stake", "disperse", "launch"];

// Only apex-domain URLs go here — the feature subdomains are blocked from
// crawling entirely (see app/robots.ts) since they mirror these same pages.
export default function sitemap(): MetadataRoute.Sitemap {
  const entries: MetadataRoute.Sitemap = [
    { url: ROOT_DOMAIN, changeFrequency: "daily", priority: 1 },
    // Listed so a crawler or brand-protection scanner reaches the
    // non-affiliation notice on its own rather than only via a page footer.
    { url: `${ROOT_DOMAIN}/disclaimer`, changeFrequency: "yearly", priority: 0.3 },
  ];

  for (const chain of chains) {
    if (chain.isTestnet) continue; // no SEO value in indexing testnet pages
    // routeSlug, not slug: the name-based path now 308-redirects, and a
    // sitemap advertising redirects instead of canonical URLs is a sitemap
    // telling crawlers the wrong thing.
    entries.push({ url: `${ROOT_DOMAIN}/${chain.routeSlug}`, changeFrequency: "daily", priority: 0.9 });
    for (const feature of FEATURES) {
      entries.push({ url: `${ROOT_DOMAIN}/${chain.routeSlug}/${feature}`, changeFrequency: "daily", priority: 0.7 });
    }
  }

  return entries;
}
