// Server-side reads for token metadata, cached 5 minutes. The anon client sees exactly what the
// public site sees.
import { unstable_cache } from "next/cache";
import { isAddress } from "viem";
import { supabase } from "@/lib/supabase";
import { toTokenSeo, type TokenSeo, type TokenSeoRow } from "./tokenSeo";

async function chainDbId(chainSlug: string): Promise<number | null> {
  const { data, error } = await supabase.from("chains").select("id").eq("slug", chainSlug).maybeSingle();
  if (error) throw error;
  return (data?.id as number | undefined) ?? null;
}

// Throws on a database error (unstable_cache does not cache a throw, so a blip is not remembered for 5 minutes);
// returns null only for "no such launch", which is safe to cache.
async function loadTokenRow(chainSlug: string, address: string): Promise<TokenSeoRow | null> {
  const chainId = await chainDbId(chainSlug);
  if (chainId === null) return null;
  const { data: l, error } = await supabase
    .from("launches")
    .select("name, symbol, token_address, version, pair_symbol, base_dest, fee_mode, creator_tax_bps, stealth_until, timestamp, hidden_launches ( launch_id )")
    .eq("chain_id", chainId)
    .ilike("token_address", address)
    .maybeSingle();
  if (error) throw error;
  if (!l) return null;
  const h = (l as { hidden_launches?: unknown }).hidden_launches;
  const hidden = Array.isArray(h) ? h.length > 0 : Boolean(h);
  const base = { ...(l as Omit<TokenSeoRow, "hidden" | "description" | "logo_url">), hidden, description: null, logo_url: null };
  // A hidden launch is never shown, so its description and logo are not even fetched.
  if (hidden) return base;
  const { data: meta, error: metaError } = await supabase
    .from("launch_metadata")
    .select("description, logo_url")
    .eq("chain_id", chainId)
    .ilike("token_address", address)
    .maybeSingle();
  if (metaError) throw metaError;
  return { ...base, description: meta?.description ?? null, logo_url: meta?.logo_url ?? null };
}

const cachedTokenRow = unstable_cache(
  (chainSlug: string, address: string) => loadTokenRow(chainSlug, address),
  ["seo-token-row"],
  { revalidate: 300 },
);

export type TokenSeoResult = { kind: "ok"; seo: TokenSeo } | { kind: "notPublic" } | { kind: "error" };

/** The token's public SEO data. "notPublic": unknown, hidden, still in stealth, or not a valid address. "error": the
 *  read failed, which says nothing about the token, so callers must not treat it as de-indexing. Stealth is
 *  evaluated now, not at cache time, so a cached row never keeps a launch hidden (or public) past its window. */
export async function getTokenSeoResult(chainSlug: string, address: string): Promise<TokenSeoResult> {
  // Validated here, not only by callers: ilike would treat % or _ in an unchecked string as wildcards.
  if (!isAddress(address)) return { kind: "notPublic" };
  try {
    const row = await cachedTokenRow(chainSlug, address.toLowerCase());
    const seo = row ? toTokenSeo(row, Date.now()) : null;
    return seo ? { kind: "ok", seo } : { kind: "notPublic" };
  } catch {
    return { kind: "error" };
  }
}

/** For the share image: the token's public SEO data, or null when it is not public or the read failed. */
export async function getTokenSeo(chainSlug: string, address: string): Promise<TokenSeo | null> {
  const r = await getTokenSeoResult(chainSlug, address);
  return r.kind === "ok" ? r.seo : null;
}
