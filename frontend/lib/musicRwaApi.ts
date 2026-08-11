// frontend/lib/musicRwaApi.ts
// Music RWA's off-chain data layer — mirrors frontend/lib/nftApi.ts's shape
// exactly (resolveChainId helper, typed row interfaces, plain supabase
// reads) against the music_campaigns/music_investments/
// music_investor_positions/music_distributions tables from
// indexer/migrations/2026-08-07-music-rwa.sql.
import { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";

export interface MusicCampaignRow {
  id: number;
  chain_id: number;
  token_address: string;
  sale_address: string;
  distributor_address: string;
  artist: string;
  name: string;
  symbol: string;
  total_supply_for_sale: string;
  funding_goal: string;
  deadline: string;
  revenue_share_bps: number;
  platform_fee_bps: number;
  agreement_doc_hash: string;
  state: "active" | "funded" | "failed";
  total_raised: string;
  artist_withdrawn: boolean;
  tx_hash: string;
  block_number: string;
  timestamp: string;
}

export interface MusicInvestmentRow {
  id: number;
  chain_id: number;
  campaign_id: number;
  investor: string;
  amount_usdg: string;
  token_allocation: string;
  tx_hash: string;
  log_index: string;
  block_number: string;
  timestamp: string;
}

export interface MusicInvestorPositionRow {
  id: number;
  chain_id: number;
  campaign_id: number;
  investor: string;
  total_contributed: string;
  tokens_claimed: boolean;
  tokens_claimed_amount: string;
  tokens_claim_tx_hash: string | null;
  refund_claimed: boolean;
  refund_amount: string;
  refund_tx_hash: string | null;
  updated_at: string;
}

export interface MusicDistributionRow {
  id: number;
  chain_id: number;
  campaign_id: number;
  distribution_id: string;
  payment_token: string;
  total_amount: string;
  snapshot_id: string;
  description: string;
  claimed_amount: string;
  reclaimed: boolean;
  cancelled: boolean;
  tx_hash: string;
  block_number: string;
  timestamp: string;
}

// Resolves chains.id from slug — same lookup every other data-fetching
// function in this codebase does first (chain_id FK always points at the
// internal row id, never the raw EVM chain id).
async function resolveChainId(chainSlug: string): Promise<number | null> {
  const { data } = await supabase.from("chains").select("id").eq("slug", chainSlug).single();
  return data?.id ?? null;
}

export async function getCampaigns(chain: ChainUiConfig, limit = 100): Promise<MusicCampaignRow[]> {
  const chainId = await resolveChainId(chain.slug);
  if (chainId === null) return [];

  const { data, error } = await supabase
    .from("music_campaigns")
    .select("*")
    .eq("chain_id", chainId)
    // Chain order — one row per campaign-creation transaction, so the row
    // id breaks a same-block tie. See lib/chainOrder.ts.
    .order("block_number", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);

  if (error) throw error;
  return data ?? [];
}

export async function getCampaign(chain: ChainUiConfig, tokenAddress: string): Promise<MusicCampaignRow | null> {
  const chainId = await resolveChainId(chain.slug);
  if (chainId === null) return null;

  const { data, error } = await supabase
    .from("music_campaigns")
    .select("*")
    .eq("chain_id", chainId)
    .ilike("token_address", tokenAddress)
    .maybeSingle();

  if (error) throw error;
  return data;
}

export async function getCampaignInvestorPosition(campaignId: number, wallet: string): Promise<MusicInvestorPositionRow | null> {
  const { data, error } = await supabase
    .from("music_investor_positions")
    .select("*")
    .eq("campaign_id", campaignId)
    .ilike("investor", wallet)
    .maybeSingle();

  if (error) throw error;
  return data;
}

export async function getCampaignInvestments(campaignId: number, limit = 200): Promise<MusicInvestmentRow[]> {
  const { data, error } = await supabase
    .from("music_investments")
    .select("*")
    .eq("campaign_id", campaignId)
    // Several investments can land in one block on a busy sale — see
    // lib/chainOrder.ts.
    .order("block_number", { ascending: false })
    .order("log_index", { ascending: false })
    .limit(limit);

  if (error) throw error;
  return data ?? [];
}

export async function getCampaignDistributions(campaignId: number): Promise<MusicDistributionRow[]> {
  const { data, error } = await supabase
    .from("music_distributions")
    .select("*")
    .eq("campaign_id", campaignId)
    .order("distribution_id", { ascending: true });

  if (error) throw error;
  return data ?? [];
}
