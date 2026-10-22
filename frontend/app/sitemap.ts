import type { MetadataRoute } from "next";
import { featureAvailable, liveChains } from "@/lib/chainRegistry";
import { supabase } from "@/lib/supabase";
import { isV2Enabled } from "@/config/v2";
import { listFilter, withMigrationFallback } from "@/lib/v2/listing";
import { staticEntries, tokenEntries } from "@/lib/seo/sitemapEntries";

export const revalidate = 3600;

// Canonical URLs only: feature pages on their subdomain (every subdomain's robots.txt names this sitemap), the rest on
// the apex. Mainnet chains only. A failed query drops its group, never the whole sitemap.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const out: MetadataRoute.Sitemap = [];
  // Live mainnets only: a coming-soon chain's pages are noindex, so they stay out of the sitemap.
  for (const chain of liveChains()) {
    if (chain.isTestnet) continue;
    out.push(...staticEntries(chain));
    // Tokens are launchpad pages: a chain without the launchpad lists none.
    if (!featureAvailable(chain, "launchpad")) continue;
    try {
      const { data: row } = await supabase.from("chains").select("id").eq("slug", chain.slug).maybeSingle();
      if (!row) continue;
      // The same rule as the public board (getLaunches in lib/api.ts): with the V2 switch off a V2 row is left out, with
      // it on a launch still in its stealth window is, and a database without the V2 migration still lists V1.
      const { data: launches, error } = await withMigrationFallback(
        (v2Enabled) =>
          listFilter(
            supabase.from("launches").select("token_address, timestamp, hidden_launches ( launch_id )").eq("chain_id", row.id),
            v2Enabled,
            Date.now(),
          )
            .order("block_number", { ascending: false })
            .limit(5000),
        isV2Enabled(chain.chainId),
      );
      // supabase-js returns errors instead of throwing: log it, keep the static entries.
      if (error) console.warn("sitemap: launches query failed", error.message);
      const visible = (launches ?? []).filter((l) => {
        const h = (l as { hidden_launches?: unknown }).hidden_launches;
        return !(Array.isArray(h) ? h.length > 0 : h);
      }) as { token_address: string; timestamp: string }[];
      out.push(...tokenEntries(chain.routeSlug, visible));
    } catch {
      // keep the static entries
    }
  }
  return out;
}
