import type { MetadataRoute } from "next";
import { chains } from "@/config/chains";

const ROOT_DOMAIN = "https://hoodxchange.com";
const FEATURES = ["swap", "create", "pool", "leaderboard", "stake", "disperse", "launch"];

// Only apex-domain URLs go here — the feature subdomains are blocked from
// crawling entirely (see app/robots.ts) since they mirror these same pages.
export default function sitemap(): MetadataRoute.Sitemap {
  const entries: MetadataRoute.Sitemap = [{ url: ROOT_DOMAIN, changeFrequency: "daily", priority: 1 }];

  for (const chain of chains) {
    if (chain.isTestnet) continue; // no SEO value in indexing testnet pages
    entries.push({ url: `${ROOT_DOMAIN}/${chain.slug}`, changeFrequency: "daily", priority: 0.9 });
    for (const feature of FEATURES) {
      entries.push({ url: `${ROOT_DOMAIN}/${chain.slug}/${feature}`, changeFrequency: "daily", priority: 0.7 });
    }
  }

  return entries;
}
