import { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";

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

export async function getLaunches(chain: ChainUiConfig, limit = 100): Promise<LaunchRow[]> {
  const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", chain.slug).single();
  if (!chainRow) return [];

  const { data, error } = await supabase
    .from("launches")
    .select("*")
    .eq("chain_id", chainRow.id)
    .order("timestamp", { ascending: false })
    .limit(limit);

  if (error) throw error;
  return data ?? [];
}

export async function getCreatorLeaderboard(chain: ChainUiConfig, limit = 20): Promise<CreatorRankRow[]> {
  const { data, error } = await supabase.rpc("get_creator_leaderboard", {
    p_chain_slug: chain.slug,
    p_limit: limit,
  });
  if (error) throw error;
  return data ?? [];
}
