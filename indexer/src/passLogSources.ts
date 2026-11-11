// What one indexer pass reads with eth_getLogs, gathered up front for the per-pass log cache (lib/logCache.ts).
//
// Every address here is one a section of indexer.ts (or the V2 pass in v2/ingest.ts) asks getLogs for, read the
// same way that section reads it: the static contracts from config/chains.ts, and the entity lists from the
// same tables and filters. The sections still build their own lists later in the pass; this list only decides
// what is fetched up front. An address a section asks for that is missing here (a pool launched in this very
// range, a database read that failed here, a row added meanwhile by another writer) is fetched directly by the
// cache's fallback, so a gap here costs one request, never a log. So every database read here is best effort.
//
// Three requests per pass on mainnet today: every V1 watched address without a topic filter, every V2 address
// (factory, hook, escrow, tokens, staking pools, vaults) without a topic filter, and the V4 PoolManager's Swap
// events for our pool ids (the PoolManager emits Swap for every V4 pool on the chain, ~700 logs per 500 blocks,
// so it is never fetched unfiltered; topic-filtered exactly as the V2 pass asks for it).
//
// Only the V1 source is required: a failure there fails the pass, as a failing V1 getLogs always did. Both V2
// sources are optional, so a V2-only failure drops them, the V2 pass's own getLogs go to the node inside
// guardV2Pass, and a persistent V2 failure is given up on there while V1 carries on (as before the cache).

import { getAddress, type AbiEvent, type Address, type Hex } from "viem";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChainConfig } from "./config/chains.js";
import { isZeroAddress } from "./lib/v1Stack.js";
import { topicsOf, type LogSource } from "./lib/logCache.js";
import { isV2Enabled, V2_CHAINS, v2Abis } from "./v2/config.js";
import { ID_BATCH } from "./v2/ingest.js";
import { supabaseV2Store } from "./v2/store.js";

const SWAP_EVENT = (v2Abis.poolManagerSwapEvent as readonly AbiEvent[])[0];
const lower = (a: string) => a.toLowerCase();
const chunks = <T>(xs: T[], n: number): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

export async function passLogSources(
  cfg: ChainConfig,
  chainDbId: number,
  supabase: SupabaseClient,
  opts: { feeLockerAddress?: Address; toBlock: bigint; env?: Record<string, string | undefined>; warn?: (msg: string) => void },
): Promise<LogSource[]> {
  const warn = opts.warn ?? ((m: string) => console.warn(m));
  const addresses = new Set<string>();
  const v2Addresses = new Set<string>();
  // Anything that is not a non-zero address is left out (and so, if a section does ask for it, fetched directly).
  const isAddress = (a: string | null | undefined): a is string =>
    typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a) && !isZeroAddress(a);
  const add = (a: string | null | undefined) => {
    if (isAddress(a)) addresses.add(lower(a));
  };
  const addV2 = (a: string | null | undefined) => {
    if (isAddress(a)) v2Addresses.add(lower(a));
  };

  // Static contracts: section 1 factory, 2 FeeLocker (read once per process; until then section 2 asks the
  // node itself), 3 PlatformFeeRouterV2, 6 NFT factory and marketplace, 8 music factory, 9 / 9b the lockers.
  add(cfg.factoryAddress);
  add(opts.feeLockerAddress);
  add(cfg.platformFeeRouterV2Address);
  add(cfg.nftFactoryAddress);
  add(cfg.nftMarketplaceAddress);
  add(cfg.musicCampaignFactoryAddress);
  add(cfg.tokenLockerAddress);
  add(cfg.tokenLockerV2Address);

  // Sections 3-5: V1 pools and tokens, and their staking pools.
  const { data: knownLaunches, error: launchError } = await supabase
    .from("launches")
    .select("id, pool_address, token_address")
    .eq("chain_id", chainDbId)
    .not("pool_address", "is", null);
  if (launchError) warn(`[logCache] V1 launches read failed, their logs will be fetched directly: ${launchError.message}`);
  if (knownLaunches && knownLaunches.length > 0) {
    for (const l of knownLaunches) {
      add(l.pool_address);
      add(l.token_address);
    }
    const { data: positions, error } = await supabase
      .from("fee_locker_positions")
      .select("staking_pool_address")
      .in("launch_id", knownLaunches.map((l) => l.id));
    if (error) warn(`[logCache] staking pools read failed, their logs will be fetched directly: ${error.message}`);
    for (const p of positions ?? []) add(p.staking_pool_address);
  }

  // Section 6: NFT collections.
  if (cfg.nftFactoryAddress) {
    const { data, error } = await supabase.from("nft_collections").select("collection_address").eq("chain_id", chainDbId);
    if (error) warn(`[logCache] NFT collections read failed, their logs will be fetched directly: ${error.message}`);
    for (const c of data ?? []) add(c.collection_address);
  }

  // Section 8: music campaigns' sale and distributor contracts.
  if (cfg.musicCampaignFactoryAddress) {
    const { data, error } = await supabase.from("music_campaigns").select("sale_address, distributor_address").eq("chain_id", chainDbId);
    if (error) warn(`[logCache] music campaigns read failed, their logs will be fetched directly: ${error.message}`);
    for (const c of data ?? []) {
      add(c.sale_address);
      add(c.distributor_address);
    }
  }

  // Section 10: the V2 pass (v2/ingest.ts indexV2Range), only when it will run for this range.
  const sources: LogSource[] = [];
  const v2 = V2_CHAINS[cfg.chainId];
  if (isV2Enabled(cfg.chainId, opts.env ?? process.env) && v2 && opts.toBlock >= v2.startBlock) {
    addV2(v2.factory);
    addV2(v2.hook);
    addV2(v2.escrow);
    try {
      const launches = await supabaseV2Store(supabase).loadLaunches(chainDbId);
      for (const l of launches) {
        addV2(l.staking_pool_address);
        addV2(l.creator_vault_address); // the zero address (no vault) is skipped by addV2(), as ingest skips it
        addV2(l.token_address);
      }
      // The PoolManager's Swap events for our pools, batched exactly as ingest batches them (ID_BATCH ids in
      // launch order), so each of its requests is covered by one of these.
      const poolIds = [...new Set(launches.map((l) => lower(l.pool_id)))] as Hex[];
      for (const ids of chunks(poolIds, ID_BATCH)) {
        sources.push({
          address: [v2.poolManager],
          topics: topicsOf({ event: SWAP_EVENT, args: { id: ids } }),
          optional: true,
          label: "V2 PoolManager swaps",
        });
      }
    } catch (err) {
      warn(`[logCache] V2 launches read failed, their logs will be fetched directly: ${(err as Error)?.message ?? err}`);
    }
  }

  // An address both passes read stays in the required V1 source only (V1 has always failed the pass on it).
  const v2Only = [...v2Addresses].filter((a) => !addresses.has(a));
  const v2Source: LogSource[] = v2Only.length
    ? [{ address: v2Only.map((a) => getAddress(a)), optional: true, label: "V2 contracts" }]
    : [];
  return [{ address: [...addresses].map((a) => getAddress(a)), label: "watched contracts" }, ...v2Source, ...sources];
}
