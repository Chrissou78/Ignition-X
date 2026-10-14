import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { robotsFor } from "@/lib/seo/robots";

export const dynamic = "force-dynamic";

// The apex and the feature subdomains are the canonical URLs (see lib/seo/canonical.ts), so all of them are
// crawlable; each page names its own canonical, so subdomain and apex-path twins are never duplicates.
export default async function robots(): Promise<MetadataRoute.Robots> {
  return robotsFor((await headers()).get("host") || "");
}
