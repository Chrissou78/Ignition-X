import { parseEther } from "viem";
import { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";
import { sqrtPriceX96ToPrice } from "@/lib/uniswapMath";
import { ExtraSocial } from "@/lib/socialPlatforms";
import { DUST_TRADE_ETH_THRESHOLD } from "@/lib/launchConstants";

// PostgREST's own per-request row cap (Supabase's default db-max-rows) —
// not a business limit, just how many rows a single request can return.
const SWAP_PAGE_SIZE = 1000;

// getToken() used to page through ALL of a token's swaps unbounded, which
// made the token page's initial load scale with the token's entire trade
// count — on a high-volume token this meant paginating through tens of
// thousands of rows (several sequential round trips) before the page could
// render anything, since nearly everything on the page (chart, change24h,
// TVL, tabs) waterfalls behind this one query. Capped to the most recent
// N swaps instead — plenty for the chart's "ALL" timeframe on the vast
// majority of tokens; only a token with more than this many trades ever
// loses its very earliest history from that view, which is an acceptable
// trade for the page no longer being blocked on full history every time.
const SWAP_FETCH_CAP = 5000;

export interface LaunchRow {
  id: number;
  position_id: string;
  token_address: string;
  pool_address: string;
  creator: string;
  name: string;
  symbol: string;
  nft_token_id: string;
  tx_hash: string;
  block_number: string;
  timestamp: string;
}

export interface CreatorRankRow {
  creator: string;
  launch_count: number;
}

export async function getCreatorLeaderboard(chain: ChainUiConfig, limit = 20): Promise<CreatorRankRow[]> {
  const { data, error } = await supabase.rpc("get_creator_leaderboard", {
    p_chain_slug: chain.slug,
    p_limit: limit,
  });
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
  swaps: {
    id: number;
    sender: string;
    amount0: string;
    amount1: string;
    sqrt_price_x96: string;
    tick: number;
    tx_hash: string;
    block_number: string;
    timestamp: string;
  }[];
  launch_metadata: LaunchMetadataRow | null;
}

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
  const row = data as (Omit<TokenDetailRow, "swaps"> & { swaps?: never }) | null;
  if (!row) return null;

  // Fetched separately from the embed above. Bounded to the most recent
  // SWAP_FETCH_CAP rows (paged past PostgREST's own per-request row cap to
  // get there) rather than every swap the token has ever had — see
  // SWAP_FETCH_CAP's comment for why. Fetched newest-first so the cap keeps
  // the MOST RECENT trades, then reversed back to ascending order for
  // everything downstream (chart, change24h) that expects chronological order.
  const allSwaps: TokenDetailRow["swaps"] = [];
  for (let offset = 0; offset < SWAP_FETCH_CAP; offset += SWAP_PAGE_SIZE) {
    const pageEnd = Math.min(offset + SWAP_PAGE_SIZE, SWAP_FETCH_CAP) - 1;
    const { data: page, error: swapsError } = await supabase
      .from("swaps")
      .select("id, sender, amount0, amount1, sqrt_price_x96, tick, tx_hash, block_number, timestamp")
      .eq("launch_id", (row as any).id)
      .order("block_number", { ascending: false })
      .range(offset, pageEnd);
    if (swapsError) throw swapsError;
    allSwaps.push(...((page ?? []) as TokenDetailRow["swaps"]));
    if (!page || page.length < pageEnd - offset + 1) break;
  }
  allSwaps.reverse();

  // Uniswap always orders a pool's token0/token1 by raw address comparison
  // (see usePoolTokenOrder.ts) — deriving it here the same way tells us
  // which side of each swap is WETH, without an extra on-chain read.
  const projectTokenIsToken0 = tokenAddress.toLowerCase() < chain.wethAddress.toLowerCase();
  const dustThresholdWei = parseEther(DUST_TRADE_ETH_THRESHOLD.toString());
  const swaps = allSwaps.filter((s) => {
    const wethRaw = BigInt(projectTokenIsToken0 ? s.amount1 : s.amount0);
    return (wethRaw < 0n ? -wethRaw : wethRaw) >= dustThresholdWei;
  });

  return { ...row, swaps } as TokenDetailRow;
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
    .order("timestamp", { ascending: true });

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
  launch_metadata: { logo_url: string | null; banner_url: string | null; description: string | null } | null;
  // Nested one-to-one via fee_locker_positions (each launch mints its LP
  // straight there) — used to price a token's staking pool for the
  // platform-wide Staking TVL stat. null for a launch whose staking pool
  // hasn't been recorded (or has none).
  fee_locker_positions: { staking_pool_address: string | null } | null;
}

export async function getLaunches(chain: ChainUiConfig, limit = 100): Promise<LaunchListRow[]> {
  const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", chain.slug).single();
  if (!chainRow) return [];

  const { data: launches, error } = await supabase
    .from("launches")
    .select("*, fee_locker_positions ( staking_pool_address )")
    .eq("chain_id", chainRow.id)
    .order("timestamp", { ascending: false })
    .limit(limit);

  if (error) throw error;
  if (!launches || launches.length === 0) return [];

  // Must match launches.token_address's exact case (checksummed, not
  // lowercased) — launch_metadata.token_address is stored in that same
  // case now, and Postgres's IN(...) is a case-sensitive exact match.
  const addresses = launches.map((l) => l.token_address);
  const { data: metadata } = await supabase
    .from("launch_metadata")
    .select("token_address, logo_url, banner_url, description")
    .eq("chain_id", chainRow.id)
    .in("token_address", addresses);

  const metaByAddress = new Map((metadata ?? []).map((m) => [m.token_address, m]));

  return launches.map((l) => ({
    ...l,
    launch_metadata: metaByAddress.get(l.token_address) ?? null,
  }));
}