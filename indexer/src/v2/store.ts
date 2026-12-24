// Where V2 ingestion writes. ingest.ts only ever talks to a V2Store, so the same pass runs against the
// production database (supabaseV2Store), an in-memory store for the tests and the backfill's dry run
// (memoryV2Store), and nothing else.
//
// Every write is idempotent in the database, exactly as V1's are: rows are upserted on their natural keys
// (launches on (chain_id, token_address), the whitelist on (launch_id, wallet), swaps, staking rewards and
// burns on (tx_hash, log_index)), and the running totals go through the existing RPCs, which claim each
// (tx_hash, log_index) once before applying it. The indexer's cursor only advances at the end of a pass, so
// a failed pass re-reads the same blocks and must not count anything twice. memoryV2Store keeps the same
// keys so the tests can prove a re-run changes nothing.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Address } from "viem";
import type { BurnRow, LaunchV2Row, StakingRewardRow, SwapV2Row, WhitelistRow } from "./rows.js";

type Hex = `0x${string}`;

/** The default, and Robinhood's. Must match frontend/lib/launchConstants.ts's GRADUATION_ETH_THRESHOLD and V1's (indexer.ts); a V2 launch graduates at the same 4.2 ETH of value. */
export const GRADUATION_ETH_THRESHOLD = 4.2;

/** Chains whose native currency is not ETH have their own, in that currency, by chain id: the site's graduationNative
 *  (frontend/config/chainConstants.ts; frontend/lib/v2/tokenPage.test.mts checks they agree). Elysium: 118 HYPE. */
export const GRADUATION_NATIVE_BY_CHAIN: Record<number, number> = { 99901: 118 };

export const graduationThreshold = (chainId: number): number => GRADUATION_NATIVE_BY_CHAIN[chainId] ?? GRADUATION_ETH_THRESHOLD;

/** What ingestion needs to know about a V2 launch already in the database. */
export type V2LaunchRef = {
  id: number;
  pool_id: Hex;
  token_address: Address;
  pair_currency: Address;
  pair_decimals: number;
  token_is_currency0: boolean;
  creator_tax_bps: number;
  staking_pool_address: Address;
  creator_vault_address: Address;
};

/** A holder burning their own tokens (a Transfer to the zero or dead address), as V1 records it. */
export type SpontaneousBurnRow = Omit<BurnRow, "source" | "claim_tx_hash"> & { source: "spontaneous"; claim_tx_hash: null };

export type CandleBucket = { interval: string; bucket_start: string };

export interface V2Store {
  loadLaunches(chainDbId: number): Promise<V2LaunchRef[]>;
  upsertLaunches(rows: LaunchV2Row[]): Promise<void>;
  upsertWhitelist(rows: WhitelistRow[]): Promise<void>;
  insertSwaps(rows: SwapV2Row[]): Promise<void>;
  /** apply_swap_to_candles, in V1's units: price is the ETH market cap, volume is whole ETH. */
  applyCandles(p: {
    chainId: number;
    launchId: number;
    priceEthMcap: number;
    volumeEth: number;
    tradeCountDelta: 0 | 1;
    txHash: Hex;
    logIndex: number;
    buckets: CandleBucket[];
  }): Promise<void>;
  /** apply_graduation_tracking: the pool's pair-side change in whole native currency (a decimal string), and the chain's threshold. */
  applyGraduation(p: { launchId: number; ethValueDelta: string; threshold: number; txHash: Hex; logIndex: number }): Promise<void>;
  insertStakingRewards(rows: StakingRewardRow[]): Promise<void>;
  insertBurns(rows: (BurnRow | SpontaneousBurnRow)[]): Promise<void>;
  applyStakeDelta(p: { chainId: number; launchId: number; wallet: Address; delta: bigint; txHash: Hex; logIndex: number }): Promise<void>;
  applyTokenTransfer(p: {
    chainId: number;
    launchId: number;
    tokenAddress: Address;
    from: Address;
    to: Address;
    value: bigint;
    txHash: Hex;
    logIndex: number;
  }): Promise<void>;
  setCto(launchId: number, at: Date): Promise<void>;
}

const LAUNCH_COLUMNS =
  "id, pool_id, token_address, pair_currency, pair_decimals, token_is_currency0, creator_tax_bps, staking_pool_address, creator_vault_address";
const PAGE = 1000;

/**
 * The production store. Reads and launch writes throw, because everything after them depends on them and
 * a thrown error makes the indexer retry the whole pass; the other writes log and carry on, as every V1
 * write in indexer.ts does, since each is idempotent and a later pass or the backfill heals it.
 */
export function supabaseV2Store(supabase: SupabaseClient): V2Store & { writeErrors(): number } {
  // Counted so the backfill can tell a clean --apply from one that logged and carried on.
  let writeErrors = 0;
  const logError = (what: string, error: unknown) => {
    if (!error) return;
    writeErrors++;
    console.error(`[v2] ${what} error:`, error);
  };
  return {
    writeErrors: () => writeErrors,
    async loadLaunches(chainDbId) {
      const out: V2LaunchRef[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await supabase
          .from("launches")
          .select(LAUNCH_COLUMNS)
          .eq("chain_id", chainDbId)
          .eq("version", 2)
          .order("id")
          .range(from, from + PAGE - 1);
        if (error) throw error;
        out.push(...((data ?? []) as unknown as V2LaunchRef[]));
        if (!data || data.length < PAGE) break;
      }
      return out;
    },
    async upsertLaunches(rows) {
      if (rows.length === 0) return;
      // ignoreDuplicates: a launch's row is written once from its event and never rewritten, so a re-read
      // of its block cannot undo what later events changed (a CTO's fee_mode and destinations).
      const { error } = await supabase.from("launches").upsert(rows, { onConflict: "chain_id,token_address", ignoreDuplicates: true });
      if (error) throw error;
    },
    async upsertWhitelist(rows) {
      if (rows.length === 0) return;
      const { error } = await supabase
        .from("launch_whitelist")
        .upsert(rows.map((r) => ({ launch_id: Number(r.launch_id), wallet: r.wallet })), { onConflict: "launch_id,wallet", ignoreDuplicates: true });
      logError("launch_whitelist upsert", error);
    },
    async insertSwaps(rows) {
      if (rows.length === 0) return;
      const { error } = await supabase.from("swaps").upsert(rows.map(withIds), { onConflict: "tx_hash,log_index" });
      logError("swaps upsert", error);
    },
    async applyCandles(p) {
      const { error } = await supabase.rpc("apply_swap_to_candles", {
        p_chain_id: p.chainId,
        p_launch_id: p.launchId,
        p_price: p.priceEthMcap,
        p_volume_weth: p.volumeEth,
        p_trade_count_delta: p.tradeCountDelta,
        p_tx_hash: p.txHash,
        p_log_index: p.logIndex,
        p_buckets: p.buckets,
      });
      logError(`apply_swap_to_candles (launch ${p.launchId})`, error);
    },
    async applyGraduation(p) {
      const { error } = await supabase.rpc("apply_graduation_tracking", {
        p_launch_id: p.launchId,
        p_weth_delta: p.ethValueDelta,
        p_threshold: p.threshold,
        p_tx_hash: p.txHash,
        p_log_index: p.logIndex,
      });
      logError(`apply_graduation_tracking (launch ${p.launchId})`, error);
    },
    async insertStakingRewards(rows) {
      if (rows.length === 0) return;
      const { error } = await supabase.from("staking_reward_events").upsert(rows.map(withIds), { onConflict: "tx_hash,log_index" });
      logError("staking_reward_events upsert", error);
    },
    async insertBurns(rows) {
      if (rows.length === 0) return;
      const { error } = await supabase.from("token_burns").upsert(rows.map(withIds), { onConflict: "tx_hash,log_index" });
      logError("token_burns upsert", error);
    },
    async applyStakeDelta(p) {
      const { error } = await supabase.rpc("apply_stake_delta", {
        p_chain_id: p.chainId,
        p_launch_id: p.launchId,
        p_wallet: p.wallet,
        p_delta: p.delta.toString(),
        p_tx_hash: p.txHash,
        p_log_index: p.logIndex,
      });
      logError(`apply_stake_delta (launch ${p.launchId})`, error);
    },
    async applyTokenTransfer(p) {
      const { error } = await supabase.rpc("apply_token_transfer", {
        p_chain_id: p.chainId,
        p_launch_id: p.launchId,
        p_token_address: p.tokenAddress,
        p_from: p.from,
        p_to: p.to,
        p_value: p.value.toString(),
        p_tx_hash: p.txHash,
        p_log_index: p.logIndex,
      });
      logError(`apply_token_transfer (launch ${p.launchId})`, error);
    },
    async setCto(launchId, at) {
      // The hook's cto() points both destinations at the stakers for good, so the row's current
      // destinations and its fee_mode pill follow. The time is only set if nothing set it before: an
      // admin takeover recorded through record_launch_cto keeps its own time and reason.
      const { error } = await supabase.from("launches").update({ fee_mode: "stakers", base_dest: 0, tax_dest: 0 }).eq("id", launchId);
      logError(`launches cto destinations (launch ${launchId})`, error);
      const { error: atError } = await supabase.from("launches").update({ cto_at: at.toISOString() }).eq("id", launchId).is("cto_at", null);
      logError(`launches cto_at (launch ${launchId})`, atError);
    },
  };
}

// launch_id may be a bigint in a row type; PostgREST takes JSON, which has no bigint.
function withIds<T extends { launch_id: number | bigint }>(row: T): T {
  return typeof row.launch_id === "bigint" ? { ...row, launch_id: Number(row.launch_id) } : row;
}

// ---------------------------------------------------------------------------------------------------------
// In memory
// ---------------------------------------------------------------------------------------------------------

export type MemoryV2Store = V2Store & {
  /** Everything that was written, keyed as the database keys it, so a repeated write replaces itself. */
  state: {
    launches: Map<string, LaunchV2Row & { id: number }>;
    whitelist: Map<string, WhitelistRow>;
    swaps: Map<string, SwapV2Row>;
    candles: Map<string, Parameters<V2Store["applyCandles"]>[0]>;
    graduation: Map<string, Parameters<V2Store["applyGraduation"]>[0]>;
    stakingRewards: Map<string, StakingRewardRow>;
    burns: Map<string, BurnRow | SpontaneousBurnRow>;
    stakeDeltas: Map<string, Parameters<V2Store["applyStakeDelta"]>[0]>;
    transfers: Map<string, Parameters<V2Store["applyTokenTransfer"]>[0]>;
    cto: Map<number, Date>;
  };
  /** Every method call, in order, by name. */
  calls: string[];
  /** How many rows or applications each table holds. */
  counts(): Record<string, number>;
};

/**
 * Applies writes with the database's keys and claim semantics, so a repeated write is a no-op exactly
 * where the database's would be. Seeded with launches the database already has (the backfill's dry run
 * reads them from production and then writes nowhere); new launches get the next free id.
 */
export function memoryV2Store(seed: V2LaunchRef[] = []): MemoryV2Store {
  const key = (tx: string, logIndex: number) => `${tx.toLowerCase()}:${logIndex}`;
  const seeded = new Map(seed.map((l) => [l.token_address.toLowerCase(), l]));
  let nextId = seed.reduce((m, l) => Math.max(m, l.id), 0) + 1;
  const state: MemoryV2Store["state"] = {
    launches: new Map(),
    whitelist: new Map(),
    swaps: new Map(),
    candles: new Map(),
    graduation: new Map(),
    stakingRewards: new Map(),
    burns: new Map(),
    stakeDeltas: new Map(),
    transfers: new Map(),
    cto: new Map(),
  };
  const calls: string[] = [];
  // A claim: the first application of a (tx_hash, log_index) wins and later ones do nothing.
  const claim = <T>(m: Map<string, T>, k: string, v: T) => { if (!m.has(k)) m.set(k, v); };

  return {
    state,
    calls,
    counts: () => Object.fromEntries(Object.entries(state).map(([k, m]) => [k, m.size])),
    async loadLaunches(chainDbId) {
      calls.push("loadLaunches");
      const written = [...state.launches.values()]
        .filter((l) => l.chain_id === chainDbId)
        .map((l): V2LaunchRef => ({
          id: l.id,
          pool_id: l.pool_id,
          token_address: l.token_address,
          pair_currency: l.pair_currency,
          pair_decimals: l.pair_decimals,
          token_is_currency0: l.token_is_currency0,
          creator_tax_bps: l.creator_tax_bps,
          staking_pool_address: l.staking_pool_address,
          creator_vault_address: l.creator_vault_address,
        }));
      return [...seeded.values(), ...written];
    },
    async upsertLaunches(rows) {
      calls.push("upsertLaunches");
      for (const r of rows) {
        const k = r.token_address.toLowerCase();
        if (seeded.has(k) || state.launches.has(k)) continue; // ignoreDuplicates
        state.launches.set(k, { ...r, id: nextId++ });
      }
    },
    async upsertWhitelist(rows) {
      calls.push("upsertWhitelist");
      for (const r of rows) claim(state.whitelist, `${r.launch_id}:${r.wallet.toLowerCase()}`, r);
    },
    async insertSwaps(rows) {
      calls.push("insertSwaps");
      for (const r of rows) state.swaps.set(key(r.tx_hash, r.log_index), r);
    },
    async applyCandles(p) {
      calls.push("applyCandles");
      claim(state.candles, key(p.txHash, p.logIndex), p);
    },
    async applyGraduation(p) {
      calls.push("applyGraduation");
      claim(state.graduation, key(p.txHash, p.logIndex), p);
    },
    async insertStakingRewards(rows) {
      calls.push("insertStakingRewards");
      for (const r of rows) state.stakingRewards.set(key(r.tx_hash, r.log_index), r);
    },
    async insertBurns(rows) {
      calls.push("insertBurns");
      for (const r of rows) state.burns.set(key(r.tx_hash, r.log_index), r);
    },
    async applyStakeDelta(p) {
      calls.push("applyStakeDelta");
      claim(state.stakeDeltas, key(p.txHash, p.logIndex), p);
    },
    async applyTokenTransfer(p) {
      calls.push("applyTokenTransfer");
      claim(state.transfers, key(p.txHash, p.logIndex), p);
    },
    async setCto(launchId, at) {
      calls.push("setCto");
      if (!state.cto.has(launchId)) state.cto.set(launchId, at);
    },
  };
}
