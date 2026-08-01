import type { MetadataRoute } from "next";
import { headers } from "next/headers";

const ROOT_DOMAIN = "hoodxchange.com";

export const dynamic = "force-dynamic";

// The feature subdomains (swap., create., launch., pool., leaderboard.,
// stake., disperse.) serve the exact same pages as hoodxchange.com/<chain>/
// <feature> under a path — they exist for the "swap.hoodxchange.com" style
// URLs some users expect, not as separate content. Letting Google crawl
// both would read as duplicate content and dilute which URL actually ranks.
// Only the apex domain is meant to be indexed.
export default async function robots(): Promise<MetadataRoute.Robots> {
  const headersList = await headers();
  const host = (headersList.get("host") || "").split(":")[0];
  const isApex =
    host === ROOT_DOMAIN || host === `www.${ROOT_DOMAIN}` || host === "localhost" || host.startsWith("127.");

  if (!isApex) {
    return { rules: { userAgent: "*", disallow: "/" } };
  }

  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/api/", "/admin"] }],
    sitemap: `https://${ROOT_DOMAIN}/sitemap.xml`,
  };
}
