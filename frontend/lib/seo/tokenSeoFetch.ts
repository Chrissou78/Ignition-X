// Server-side reads for token metadata, cached 5 minutes. The anon client sees exactly what the
// public site sees. Any failure returns null, which the callers treat as "show the generic page".
import { unstable_cache } from "next/cache";
import { supabase } from "@/lib/supabase";
import { toTokenSeo, type TokenSeo, type TokenSeoRow } from "./tokenSeo";

async function chainDbId(chainSlug: string): Promise<number | null> {
  const { data } = await supabase.from("chains").select("id").eq("slug", chainSlug).maybeSingle();
  return (data?.id as number | undefined) ?? null;
}

async function loadTokenRow(chainSlug: string, address: string): Promise<TokenSeoRow | null> {
  const chainId = await chainDbId(chainSlug);
  if (chainId === null) return null;
  const { data: l, error } = await supabase
    .from("launches")
    .select("name, symbol, token_address, version, pair_symbol, base_dest, fee_mode, creator_tax_bps, stealth_until, timestamp, hidden_launches ( launch_id )")
    .eq("chain_id", chainId)
    .ilike("token_address", address)
    .maybeSingle();
  if (error || !l) return null;
  const { data: meta } = await supabase
    .from("launch_metadata")
    .select("description, logo_url")
    .eq("chain_id", chainId)
    .ilike("token_address", address)
    .maybeSingle();
  const h = (l as { hidden_launches?: unknown }).hidden_launches;
  const hidden = Array.isArray(h) ? h.length > 0 : Boolean(h);
  return { ...(l as Omit<TokenSeoRow, "hidden" | "description" | "logo_url">), hidden, description: meta?.description ?? null, logo_url: meta?.logo_url ?? null };
}

const cachedTokenRow = unstable_cache(
  async (chainSlug: string, address: string) => {
    try { return await loadTokenRow(chainSlug, address.toLowerCase()); } catch { return null; }
  },
  ["seo-token-row"],
  { revalidate: 300 },
);

/** The token's public SEO data, or null when it is unknown, hidden or still in stealth. Stealth is evaluated now, not
 *  at cache time, so a cached row never keeps a launch hidden (or public) past its window. */
export async function getTokenSeo(chainSlug: string, address: string): Promise<TokenSeo | null> {
  const row = await cachedTokenRow(chainSlug, address.toLowerCase());
  return row ? toTokenSeo(row, Date.now()) : null;
}
