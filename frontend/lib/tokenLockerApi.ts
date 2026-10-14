// frontend/lib/tokenLockerApi.ts — lock.ignition-x.com's off-chain data
// layer, mirroring nftApi.ts/musicRwaApi.ts's conventions against
// public.token_locks (see indexer/migrations/2026-08-10-token-locker.sql).
import { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";

export interface TokenLockRow {
  id: number;
  chain_id: number;
  lock_id: string;
  token_address: string;
  owner: string;
  amount: string;
  unlock_time: string;
  staking_pool_address: string | null;
  withdrawn: boolean;
  weth_reward: string;
  token_reward: string;
  weth_fee: string;
  token_fee: string;
  lock_tx_hash: string;
  lock_block_number?: number | null;
  lock_timestamp: string;
  unlock_tx_hash: string | null;
  unlock_timestamp: string | null;
  // Set only for tranches created by lockVesting() — null for an ordinary
  // single-cliff lock. schedule_index is 0-based ("part 3 of 10" = index 2).
  schedule_id: string | null;
  schedule_index: number | null;
  // Checksummed address of the locker contract that holds this lock (V1 or V2).
  locker: string;
  // V2 only: signed decimal strings per lowercased currency address; a missing key means 0. Null on V1 rows.
  rewards_claimed: Record<string, string> | null;
}

async function resolveChainId(chainSlug: string): Promise<number | null> {
  const { data } = await supabase.from("chains").select("id").eq("slug", chainSlug).single();
  return data?.id ?? null;
}

/** The database's chains.id for this chain (what token_locks.chain_id holds), or null if it has no row. */
export function getChainDbId(chain: ChainUiConfig): Promise<number | null> {
  return resolveChainId(chain.slug);
}

export async function getLocksForOwner(chain: ChainUiConfig, owner: string): Promise<TokenLockRow[]> {
  const chainId = await resolveChainId(chain.slug);
  if (chainId === null) return [];
  const { data, error } = await supabase
    .from("token_locks")
    .select("*")
    .eq("chain_id", chainId)
    .ilike("owner", owner)
    // Chain order — token_locks is one row per lock transaction, so the row
    // id breaks a same-block tie. See lib/chainOrder.ts.
    .order("lock_block_number", { ascending: false })
    .order("id", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

// Public transparency browse — anyone can check whether a given token's
// team allocation is actually locked, same role the "LP Locked" badge
// plays for the bonding curve's own liquidity.
export async function getLocksForToken(chain: ChainUiConfig, tokenAddress: string): Promise<TokenLockRow[]> {
  const chainId = await resolveChainId(chain.slug);
  if (chainId === null) return [];
  const { data, error } = await supabase
    .from("token_locks")
    .select("*")
    .eq("chain_id", chainId)
    .ilike("token_address", tokenAddress)
    // Public lists show what is still locked; withdrawn locks stay in their owner's archive (getLocksForOwner).
    .eq("withdrawn", false)
    // Chain order — token_locks is one row per lock transaction, so the row
    // id breaks a same-block tie. See lib/chainOrder.ts.
    .order("lock_block_number", { ascending: false })
    .order("id", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

// Public transparency browse, unfiltered — the "All locks" section on
// lock.ignition-x.com. No wallet/owner needed; this is deliberately
// readable by anyone (see the migration's public `grant select` — same
// reasoning as getLocksForToken above, just without narrowing to one
// token).
export async function getRecentLocks(chain: ChainUiConfig, limit = 50): Promise<TokenLockRow[]> {
  const chainId = await resolveChainId(chain.slug);
  if (chainId === null) return [];
  const { data, error } = await supabase
    .from("token_locks")
    .select("*")
    .eq("chain_id", chainId)
    .eq("withdrawn", false)
    // Chain order — token_locks is one row per lock transaction, so the row
    // id breaks a same-block tie. See lib/chainOrder.ts.
    .order("lock_block_number", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data ?? [];
}

// Looks up an Ignition X launch's own staking pool address (already
// indexed at launch time — see fee_locker_positions.staking_pool_address),
// so the create-lock form can auto-fill it instead of asking the user to
// paste a pool address themselves. Returns null for anything that isn't a
// launch this platform knows about — the lock form falls back to "plain
// hold" for those, exactly like TokenLocker.sol itself does for
// stakingPool = address(0).
/** What a lock of this token can do with it: stake it (a V1 staking launch), or just hold it, and why. */
export type LockPoolInfo = { pool: string | null; kind: "staking" | "creator" | "v2" | "unknown" };

export async function getStakingPoolForToken(chain: ChainUiConfig, tokenAddress: string): Promise<LockPoolInfo> {
  const chainId = await resolveChainId(chain.slug);
  if (chainId === null) return { pool: null, kind: "unknown" };
  const { data, error } = await supabase
    .from("launches")
    .select("version, fee_mode, staking_pool_address, fee_locker_positions(staking_pool_address)")
    .eq("chain_id", chainId)
    .ilike("token_address", tokenAddress)
    .maybeSingle();
  if (error) throw error;
  // Only a V1 staking launch has a pool the locker can stake into. For a creator-fee launch the same column holds
  // its CreatorFeeVault, which has no stakingToken(): passing it made every lock of that token revert (MSIMP).
  // A V2 launch is reported as kind "v2" with its StakingPoolV2: the original TokenLocker cannot stake into it, but
  // TokenLockerV2 can (the page decides which, from whether V2 is configured).
  const row = data as { version?: number | null; fee_mode?: string | null; staking_pool_address?: string | null; fee_locker_positions?: { staking_pool_address?: string | null } | null } | null;
  if (!row) return { pool: null, kind: "unknown" };
  if (row.version === 2) return { pool: row.staking_pool_address ?? null, kind: "v2" };
  if (row.fee_mode === "creator") return { pool: null, kind: "creator" };
  const pool = row.fee_locker_positions?.staking_pool_address ?? null;
  return { pool, kind: pool ? "staking" : "unknown" };
}
