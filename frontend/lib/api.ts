import { parseEther } from "viem";
import { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";
import { sqrtPriceX96ToPrice } from "@/lib/uniswapMath";
import { ExtraSocial } from "@/lib/socialPlatforms";
import { DUST_TRADE_ETH_THRESHOLD } from "@/lib/launchConstants";

// How many of the most recent NON-dust swaps the chart gets. PostgREST can't
// filter "whichever side is WETH" at the query level (that side flips per
// token, per Uniswap's address-ordering rule — see usePoolTokenOrder.ts), so
// dust has to be filtered out client-side after fetching. RAW_SWAP_FETCH_LIMIT
// over-fetches to leave enough real trades after dust is dropped; a token
// with an unusually extreme dust ratio can still fall short of CHART_SWAP_LIMIT.
const CHART_SWAP_LIMIT = 2000;
const RAW_SWAP_FETCH_LIMIT = 6000;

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
      swaps ( * ),
      launch_metadata ( description, logo_url, banner_url, website_url, twitter_url, telegram_url, discord_url, extra_socials, dex_paid )
      `
    )
    .eq("chain_id", chainRow.id)
    .ilike("token_address", tokenAddress)
    // Descending + limit gets the most RECENT swaps — ascending here would
    // cap out at the oldest ones for any token past this trade count,
    // permanently freezing the chart right after that many swaps regardless
    // of how much has traded since.
    .order("block_number", { referencedTable: "swaps", ascending: false })
    .limit(RAW_SWAP_FETCH_LIMIT, { referencedTable: "swaps" })
    .maybeSingle();

  if (error) throw error;
  const row = data as TokenDetailRow | null;
  if (row) {
    // Uniswap always orders a pool's token0/token1 by raw address comparison
    // (see usePoolTokenOrder.ts) — deriving it here the same way tells us
    // which side of each swap is WETH, without an extra on-chain read.
    const projectTokenIsToken0 = tokenAddress.toLowerCase() < chain.wethAddress.toLowerCase();
    const dustThresholdWei = parseEther(DUST_TRADE_ETH_THRESHOLD.toString());
    const nonDust = row.swaps.filter((s) => {
      const wethRaw = BigInt(projectTokenIsToken0 ? s.amount1 : s.amount0);
      return (wethRaw < 0n ? -wethRaw : wethRaw) >= dustThresholdWei;
    });
    // Still descending at this point (query order) — take the most recent
    // CHART_SWAP_LIMIT, then reverse to chronological order for the chart.
    row.swaps = nonDust.slice(0, CHART_SWAP_LIMIT).reverse();
  }
  return row;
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
}

export async function getLaunches(chain: ChainUiConfig, limit = 100): Promise<LaunchListRow[]> {
  const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", chain.slug).single();
  if (!chainRow) return [];

  const { data: launches, error } = await supabase
    .from("launches")
    .select("*")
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