import { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";
import { sqrtPriceX96ToPrice } from "@/lib/uniswapMath";
import { ExtraSocial } from "@/lib/socialPlatforms";
import { isV2Enabled } from "@/config/v2";
import { callWithIncludeV2, isV2EnabledAnywhere, listFilter, withMigrationFallback } from "@/lib/v2/listing";

export interface LaunchRow {
  id: number;
  // A V2 launch has no position NFT and no pool contract (a V4 pool is only a pool id inside the
  // PoolManager), so these three are null for version 2 and always set for version 1.
  position_id: string | null;
  token_address: string;
  pool_address: string | null;
  creator: string;
  name: string;
  symbol: string;
  nft_token_id: string | null;
  tx_hash: string;
  block_number: string;
  timestamp: string;
  // Sticky, indexer-tracked graduation status (see migrations/2026-08-08-
  // sticky-graduation.sql) — once true, ALWAYS true, regardless of what
  // the pool's current (reversible) WETH balance does afterward. Prefer
  // this over re-deriving "graduated" from a live ethCollected reading.
  graduated: boolean;
  graduated_at: string | null;
  // The indexer's running total behind `graduated` (apply_graduation_tracking): the ETH value the pool has
  // collected, net of sells. For V2 it is the only graduation measure (a V4 pool has no WETH balance of its
  // own to read), valued with the pair's reference-pool TWAP for a USDG or cbBTC pair. PostgREST returns the
  // numeric as a number, or as a string when it is too precise for one; optional because not every query
  // selects it.
  eth_collected_running?: number | string | null;
  // Where this launch's LP fees go now (indexer-maintained; null until
  // indexed), and its community takeover if it had one — see
  // indexer/migrations/2026-10-02-launch-fee-mode-cto.sql.
  fee_mode: "stakers" | "creator" | null;
  cto_at: string | null;
  cto_reason: string | null;
  // Ignition X V2 columns (indexer/migrations/2026-10-09-v2-launches.sql). `version` is 1 for every row the
  // V1 indexer wrote; the rest are null on a V1 row and optional so a V1-only query that does not select
  // them still type-checks. Amounts are decimal strings (uint256 does not fit a JS number).
  version?: 1 | 2;
  pool_id?: string | null;
  pair_currency?: string | null;
  pair_symbol?: string | null;
  pair_decimals?: number | null;
  token_is_currency0?: boolean | null;
  tick_spacing?: number | null;
  range_tick_lower?: number | null;
  range_tick_upper?: number | null;
  oracle_mean_tick?: number | null;
  creator_tax_bps?: number | null;
  // Dest enum: 0 = Stakers, 1 = Creator, 2 = Burn.
  base_dest?: number | null;
  tax_dest?: number | null;
  stealth_until?: string | null;
  staking_pool_address?: string | null;
  creator_vault_address?: string | null;
  first_buy_amount?: string | null;
  first_buy_tokens_out?: string | null;
}

export interface CreatorRankRow {
  creator: string;
  launch_count: number;
}

export async function getCreatorLeaderboard(chain: ChainUiConfig, limit = 20): Promise<CreatorRankRow[]> {
  const { data, error } = await callWithIncludeV2(
    (extra) => supabase.rpc("get_creator_leaderboard", { p_chain_slug: chain.slug, p_limit: limit, ...extra }),
    isV2EnabledAnywhere(),
  );
  if (error) throw error;
  return data ?? [];
}

export interface LaunchMetadataRow {
  description: string | null;
  logo_url: string | null;
  banner_url: string | null;
  website_url: string | null;
  twitter_url: string | null;
  telegram_url: string | null;
  discord_url: string | null;
  extra_socials: unknown; // raw JSONB — run through parseExtraSocials() before use
  dex_paid: boolean | null;
}

export interface TokenDetailRow extends LaunchRow {
  fee_locker_positions: {
    id: number;
    creator_owner: string;
    creator_recipient: string;
    recipient_renounced: boolean;
    staking_pool_address: string | null;
    fee_collections: {
      amount_to_creator: string;
      amount_to_platform: string;
      timestamp: string;
    }[];
  } | null;
  launch_metadata: LaunchMetadataRow | null;
}

// Used to page through every swap a token ever had (unbounded, then capped
// at 5000) so the chart/change24h could be derived client-side — both now
// come from the precomputed candles table instead (see
// migrations/2026-08-02-candles.sql and hooks/useCandles.ts), so this query
// no longer needs a swaps fetch of any kind, bounded or not. What's left is
// a single Supabase round trip regardless of how many trades a token has had.
export async function getToken(chain: ChainUiConfig, tokenAddress: string): Promise<TokenDetailRow | null> {
  const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", chain.slug).single();
  if (!chainRow) return null;

  const { data, error } = await supabase
    .from("launches")
    .select(
      `
      *,
      fee_locker_positions ( *, fee_collections ( amount_to_creator, amount_to_platform, timestamp ) ),
      launch_metadata ( description, logo_url, banner_url, website_url, twitter_url, telegram_url, discord_url, extra_socials, dex_paid )
      `
    )
    .eq("chain_id", chainRow.id)
    .ilike("token_address", tokenAddress)
    .maybeSingle();

  if (error) throw error;
  return data as TokenDetailRow | null;
}

export interface CreateMetadataInput {
  chainId: number;
  tokenAddress: string;
  description?: string;
  logoUrl?: string;
  bannerUrl?: string;
  websiteUrl?: string;
  twitterUrl?: string;
  telegramUrl?: string;
  discordUrl?: string;
  extraSocials?: ExtraSocial[];
}

export async function saveLaunchMetadata(input: CreateMetadataInput): Promise<void> {
  const { error } = await supabase.from("launch_metadata").insert({
    chain_id: input.chainId,
    // Must match launches.token_address exactly (case-sensitive FK) — that
    // column stores the checksummed (mixed-case) address from viem's
    // getAddress(), so lowercasing here always violated the FK constraint
    // and silently failed every metadata save for every token ever launched.
    token_address: input.tokenAddress,
    description: input.description || null,
    logo_url: input.logoUrl || null,
    banner_url: input.bannerUrl || null,
    website_url: input.websiteUrl || null,
    twitter_url: input.twitterUrl || null,
    telegram_url: input.telegramUrl || null,
    discord_url: input.discordUrl || null,
    extra_socials: input.extraSocials ?? [],
  });
  if (error) throw error;
}

export async function uploadTokenMedia(file: File, tokenAddress: string, kind: "logo" | "banner"): Promise<string> {
  const formData = new FormData();
  formData.append("file", file);

  const res = await fetch("/api/upload-media", {
    method: "POST",
    body: formData,
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? "Upload failed");
  }

  const data = await res.json();
  return data.url as string; // e.g. https://gateway.pinata.cloud/ipfs/bafy...
}

export interface SwapPoint {
  timestamp: string;
  price: number;
}

export async function getSwapHistory(
  poolAddress: string,
  projectTokenIsToken0: boolean,
  hours = 24
): Promise<SwapPoint[]> {
  const since = new Date(Date.now() - hours * 3600 * 1000).toISOString();
  const { data, error } = await supabase
    .from("swaps")
    .select("timestamp, sqrt_price_x96")
    .eq("pool_address", poolAddress.toLowerCase())
    .gte("timestamp", since)
    // Chain order, not timestamp order — see lib/chainOrder.ts. A price
    // series is only meaningful if consecutive points really are
    // consecutive trades.
    .order("block_number", { ascending: true })
    .order("log_index", { ascending: true });

  if (error) throw error;

  return (data ?? []).map((row) => ({
    timestamp: row.timestamp,
    price: sqrtPriceX96ToPrice(BigInt(row.sqrt_price_x96), projectTokenIsToken0),
  }));
}

export interface AdSlot {
  id: number;
  image_url: string;
  link_url: string;
  advertiser: string;
}

export async function getActiveAd(chainId: number): Promise<AdSlot | null> {
  const { data } = await supabase
    .from("ad_slots")
    .select("*")
    .eq("chain_id", chainId)
    .lte("starts_at", new Date().toISOString())
    .gte("ends_at", new Date().toISOString())
    .order("price_paid", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ?? null;
}

export interface LaunchListRow extends LaunchRow {
  launch_metadata: { logo_url: string | null; banner_url: string | null; description: string | null; dex_paid: boolean | null } | null;
  // Nested one-to-one via fee_locker_positions (each launch mints its LP
  // straight there) — used to price a token's staking pool for the
  // platform-wide Staking TVL stat. null for a launch whose staking pool
  // hasn't been recorded (or has none).
  fee_locker_positions: { staking_pool_address: string | null } | null;
}

// knownChainId lets a caller that already has this chain's row id cached
// (e.g. useLaunchesWithStats' own chainRowQuery, staleTime: Infinity) skip
// this function's own chains lookup — otherwise every call re-runs that
// lookup fresh, with no way for react-query to dedupe it against a cache
// entry from a totally separate useQuery call elsewhere on the same page.
export async function getLaunches(chain: ChainUiConfig, limit = 100, knownChainId?: number): Promise<LaunchListRow[]> {
  let chainId = knownChainId;
  if (chainId === undefined) {
    const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", chain.slug).single();
    if (!chainRow) return [];
    chainId = chainRow.id;
  }

  // hidden_launches(launch_id) embedded purely to filter below — an
  // admin-hidden launch (see indexer/migrations/2026-08-10-hidden-launches.sql)
  // never appears in any public listing that goes through this function
  // (main page, leaderboard, the token-locker dropdowns, etc.), without
  // being deleted or losing its indexed history. The admin's own project
  // list (/api/admin/projects) is a separate query that intentionally
  // shows everything, hidden or not, so it can be un-hidden.
  //
  // The table also holds Ignition X V2 rows, which the V2 indexer writes whether or not the site's V2 switch is
  // on, so every list query goes through listFilter (lib/v2/listing.ts): with the switch off a V2 row is left
  // out, with it on a launch still in its stealth window is. It sits before the limit so a page is never short
  // of the rows the filter removed.
  const query = (v2Enabled: boolean) =>
    listFilter(
      supabase
        .from("launches")
        .select("*, fee_locker_positions ( staking_pool_address ), hidden_launches ( launch_id )")
        .eq("chain_id", chainId),
      v2Enabled,
      Date.now(),
    )
      // Newest first by chain order. launches has no log_index (one row per
      // launch transaction), so the row id is the tiebreaker — see
      // lib/chainOrder.ts.
      .order("block_number", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit);

  const { data: rawLaunches, error } = await withMigrationFallback(query, isV2Enabled(chain.chainId));

  if (error) throw error;
  const launches = (rawLaunches ?? []).filter((l) => !l.hidden_launches);
  if (launches.length === 0) return [];

  // Must match launches.token_address's exact case (checksummed, not
  // lowercased) — launch_metadata.token_address is stored in that same
  // case now, and Postgres's IN(...) is a case-sensitive exact match.
  const addresses = launches.map((l) => l.token_address);
  const { data: metadata } = await supabase
    .from("launch_metadata")
    .select("token_address, logo_url, banner_url, description, dex_paid")
    .eq("chain_id", chainId)
    .in("token_address", addresses);

  const metaByAddress = new Map((metadata ?? []).map((m) => [m.token_address, m]));

  return launches.map((l) => ({
    ...l,
    launch_metadata: metaByAddress.get(l.token_address) ?? null,
  }));
}
// Whether a token address is an Ignition X V2 launch, and its name for display. The swap page asks this (only
// when the V2 switch is on) so a V2 token, which trades through Uniswap V4 on its own token page, is not
// quoted through the V3 router that cannot see it. By address rather than from a list, because a launch in its
// stealth window is left out of every list but is still reachable here, as on its token page.
export async function getV2LaunchByToken(
  chain: ChainUiConfig,
  tokenAddress: string,
): Promise<{ token_address: string; symbol: string; name: string } | null> {
  const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", chain.slug).single();
  if (!chainRow) return null;
  const { data, error } = await supabase
    .from("launches")
    .select("token_address, symbol, name")
    .eq("chain_id", chainRow.id)
    .eq("version", 2)
    .ilike("token_address", tokenAddress)
    .maybeSingle();
  if (error) throw error;
  return data;
}
