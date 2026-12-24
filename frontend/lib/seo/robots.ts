// robots.txt per host. The apex and the feature subdomains are crawlable and all point at the one apex sitemap (the
// sitemaps protocol accepts another host's URLs when that host's robots.txt names the sitemap). Any other host that
// reaches this app is closed.
import type { MetadataRoute } from "next";
import { FEATURE_SUBDOMAINS, ROOT_DOMAIN } from "./canonical";
import { canonicalSubdomain } from "../chainRegistry";

export function robotsFor(host: string): MetadataRoute.Robots {
  const name = host.split(":")[0].toLowerCase();
  const sub = name.endsWith(`.${ROOT_DOMAIN}`) ? name.slice(0, -(ROOT_DOMAIN.length + 1)) : null;
  const open =
    name === ROOT_DOMAIN ||
    sub === "www" ||
    (sub !== null && (FEATURE_SUBDOMAINS as readonly string[]).includes(canonicalSubdomain(sub))) ||
    name === "localhost" ||
    name.startsWith("127.");
  if (!open) return { rules: { userAgent: "*", disallow: "/" } };
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/api/", "/admin"] }],
    sitemap: `https://${ROOT_DOMAIN}/sitemap.xml`,
  };
}
