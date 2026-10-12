// Equivalence check for the per-pass log cache (src/lib/logCache.ts) on real mainnet ranges. READ-ONLY: the
// database is only ever read (through a guard that throws on any write or rpc call), and nothing is written to
// the chain. It never runs the indexer.
//
// For each range: rebuild every getLogs call one indexer pass makes (V1 sections 1-9b of src/indexer.ts and the
// V2 pass in src/v2/ingest.ts, with their address lists read from the database the same way), and assert the
// cache's answer deep-equals a direct client.getLogs for every one of them, twice:
//   - "full":    the prefetch the indexer makes (src/passLogSources.ts);
//   - "partial": the same with every other address and the PoolManager source left out, so the cache's
//                fallback to the node is exercised on real logs (a launch made inside the range looks like this).
// Then the whole V2 pass (indexV2Range) is run into two in-memory stores, one reading logs directly and one
// through the cache, and the stores must be identical. Prints the getLogs count per pass, old vs new.
//
// Everything goes through the indexer's own RPC limiter (rpcTransport), on the public RPC. To be gentler than the
// indexer while checking, widen its spacing for this run only, e.g. RPC_MIN_INTERVAL_MS=1000 RPC_LOGS_INTERVAL_MS=4000.
//
//   cd indexer && npx tsx scripts/verify-log-cache.ts                 # recent ranges picked from the database
//   cd indexer && npx tsx scripts/verify-log-cache.ts 86500000:86504000 86560000:86561000
import "dotenv/config";
import assert from "node:assert/strict";
import { createPublicClient, getAddress, type Abi, type AbiEvent, type Address, type Hex } from "viem";
import type { SupabaseClient } from "@supabase/supabase-js";
import { chains } from "../src/config/chains.js";
import { rpcTransport } from "../src/lib/rpcTransport.js";
import { supabase as rwSupabase } from "../src/lib/supabase.js";
import { createLogCache, type LogSource } from "../src/lib/logCache.js";
import { passLogSources } from "../src/passLogSources.js";
import {
  factoryEventsAbi,
  feeLockerEventsAbi,
  poolEventsAbi,
  platformFeeRouterEventsAbi,
  stakingPoolEventsAbi,
  erc20TransferEventAbi,
} from "../src/abis/events.js";
import { nftFactoryEventsAbi, nftCollectionEventsAbi, nftMarketplaceEventsAbi } from "../src/abis/nftEvents.js";
import { musicCampaignFactoryEventsAbi, musicRevenueSaleEventsAbi, dividendDistributorEventsAbi } from "../src/abis/musicRwaEvents.js";
import { tokenLockerEventsAbi, tokenLockerVestingEventsAbi } from "../src/abis/lockerEvents.js";
import { V2_CHAINS, v2Abis } from "../src/v2/config.js";
import { ID_BATCH, indexV2Range, type V2Client } from "../src/v2/ingest.js";
import { memoryV2Store, supabaseV2Store } from "../src/v2/store.js";
import { isRpcRefusal } from "../src/lib/pollBackoff.js";

const SLUG = "robinhood";
if (process.env[`RPC_URL_${SLUG.toUpperCase()}`]) throw new Error(`RPC_URL_${SLUG.toUpperCase()} is set: this check runs on the public RPC only`);
const cfg = chains.find((c) => c.slug === SLUG)!;
const client = createPublicClient({ transport: rpcTransport(cfg.rpcUrl, cfg.chainId) });
const v2 = V2_CHAINS[cfg.chainId];
const V2_ENV = { ...process.env, V2_ENABLED: "true" };

// --- a database handle that can only read ------------------------------------------------------------------------
const WRITES = new Set(["insert", "upsert", "update", "delete"]);
const supabase = new Proxy(rwSupabase, {
  get(target, prop) {
    if (prop === "rpc") throw new Error("verify-log-cache is read-only: rpc() refused");
    if (prop === "from") {
      return (table: string) =>
        new Proxy(target.from(table), {
          get(q, p) {
            if (WRITES.has(String(p))) throw new Error(`verify-log-cache is read-only: ${String(p)} on ${table} refused`);
            const v = (q as any)[p];
            return typeof v === "function" ? v.bind(q) : v;
          },
        });
    }
    const v = (target as any)[prop];
    return typeof v === "function" ? v.bind(target) : v;
  },
}) as SupabaseClient;

const { data: chainRow } = await supabase.from("chains").select("id, last_indexed_block").eq("slug", SLUG).single();
const chainDbId: number = chainRow!.id;
const feeLockerAddress = (await retryRefused("feeLocker()", () =>
  client.readContract({
    address: cfg.factoryAddress,
    abi: [{ type: "function", name: "feeLocker", inputs: [], outputs: [{ type: "address" }], stateMutability: "view" }],
    functionName: "feeLocker",
  }),
)) as Address;

// --- every getLogs call of one pass, built as the pass builds it ---------------------------------------------------
type Call = { section: string; params: any };
async function passCalls(fromBlock: bigint, toBlock: bigint): Promise<Call[]> {
  const range = { fromBlock, toBlock };
  const calls: Call[] = [];
  const add = (section: string, params: any) => calls.push({ section, params: { ...params, ...range } });

  add("1 launches", { address: cfg.factoryAddress, events: factoryEventsAbi });
  add("2 feeLocker", { address: feeLockerAddress, events: feeLockerEventsAbi });
  const { data: knownLaunches } = await supabase
    .from("launches")
    .select("id, pool_address, token_address")
    .eq("chain_id", chainDbId)
    .not("pool_address", "is", null);
  if (knownLaunches && knownLaunches.length > 0) {
    add("3 pool swaps", { address: knownLaunches.map((l) => getAddress(l.pool_address)), events: poolEventsAbi });
    add("3 SwapExecuted", { address: cfg.platformFeeRouterV2Address, events: platformFeeRouterEventsAbi });
    const { data: feeLockerPositionRows } = await supabase
      .from("fee_locker_positions")
      .select("id, launch_id, staking_pool_address")
      .in("launch_id", knownLaunches.map((l) => l.id));
    add("4 transfers", { address: knownLaunches.map((l) => getAddress(l.token_address)), events: erc20TransferEventAbi });
    const stakingPools = [...new Set((feeLockerPositionRows ?? []).filter((r) => r.staking_pool_address).map((r) => getAddress(r.staking_pool_address)))];
    if (stakingPools.length > 0) add("5 staking", { address: stakingPools, events: stakingPoolEventsAbi });
  }
  if (cfg.nftFactoryAddress) {
    add("6 NFT factory", { address: cfg.nftFactoryAddress, events: nftFactoryEventsAbi });
    const { data: knownCollections } = await supabase.from("nft_collections").select("id, collection_address").eq("chain_id", chainDbId);
    if (knownCollections && knownCollections.length > 0) {
      add("6 NFT collections", { address: knownCollections.map((c) => getAddress(c.collection_address)), events: nftCollectionEventsAbi });
      if (cfg.nftMarketplaceAddress) add("6 NFT marketplace", { address: cfg.nftMarketplaceAddress, events: nftMarketplaceEventsAbi });
    }
  }
  if (cfg.musicCampaignFactoryAddress) {
    add("8 music factory", { address: cfg.musicCampaignFactoryAddress, events: musicCampaignFactoryEventsAbi });
    const { data: knownCampaigns } = await supabase.from("music_campaigns").select("id, sale_address, distributor_address").eq("chain_id", chainDbId);
    if (knownCampaigns && knownCampaigns.length > 0) {
      add("8 music sales", { address: knownCampaigns.map((c) => getAddress(c.sale_address)), events: musicRevenueSaleEventsAbi });
      add("8 music distributors", { address: knownCampaigns.map((c) => getAddress(c.distributor_address)), events: dividendDistributorEventsAbi });
    }
  }
  if (cfg.tokenLockerAddress) {
    add("9 locker V1", { address: cfg.tokenLockerAddress, events: tokenLockerEventsAbi });
    add("9 locker V1 vesting", { address: cfg.tokenLockerAddress, events: tokenLockerVestingEventsAbi });
  }
  if (cfg.tokenLockerV2Address) {
    add("9b locker V2", {
      address: getAddress(cfg.tokenLockerV2Address),
      events: (v2Abis.tokenLockerV2 as unknown as Abi).filter(
        (x: any) => x.type === "event" && ["Locked", "Unlocked", "RewardsClaimed", "RewardOwed", "OwedPaid", "VestingScheduleCreated"].includes(x.name),
      ),
    });
  }

  // Section 10, as indexV2Range asks (its range starts at the V2 start block at the earliest).
  if (v2 && toBlock >= v2.startBlock) {
    const v2From = fromBlock > v2.startBlock ? fromBlock : v2.startBlock;
    const v2add = (section: string, params: any) => calls.push({ section, params: { ...params, fromBlock: v2From, toBlock } });
    const launches = await supabaseV2Store(supabase).loadLaunches(chainDbId);
    v2add("10 V2 core", { address: [v2.factory, v2.hook, v2.escrow] });
    if (launches.length > 0) {
      const lower = (a: string) => a.toLowerCase();
      const byPool = new Map(launches.map((l) => [lower(l.pool_id), l]));
      const byStakingPool = new Map(launches.map((l) => [lower(l.staking_pool_address), l]));
      const byVault = new Map(launches.filter((l) => BigInt(l.creator_vault_address) !== 0n).map((l) => [lower(l.creator_vault_address), l]));
      const byToken = new Map(launches.map((l) => [lower(l.token_address), l]));
      const chunks = <T>(xs: T[], n: number): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
      for (const batch of chunks([...byStakingPool.keys(), ...byVault.keys()].map((a) => getAddress(a)), ID_BATCH)) v2add("10 V2 receivers", { address: batch });
      const SWAP_EVENT = (v2Abis.poolManagerSwapEvent as readonly AbiEvent[])[0];
      for (const batch of chunks([...byPool.keys()] as Hex[], ID_BATCH)) v2add("10 V2 swaps", { address: v2.poolManager, event: SWAP_EVENT, args: { id: batch } });
      const TRANSFER_EVENT = (v2Abis.erc20 as readonly AbiEvent[]).find((x) => x.type === "event" && x.name === "Transfer")!;
      for (const batch of chunks([...byToken.values()].map((l) => l.token_address), ID_BATCH)) v2add("10 V2 transfers", { address: batch, event: TRANSFER_EVENT });
    }
  }
  return calls;
}

/** Leave out every other address and every topic-filtered (PoolManager) source, so the fallback answers part of each call. */
function partial(sources: LogSource[]): LogSource[] {
  return sources.filter((s) => !s.topics?.length).map((s) => ({ ...s, address: s.address.filter((_, i) => i % 2 === 1) }));
}

// This script makes far more requests than one pass (every call twice, plus the fallback run), and Cloudflare in
// front of the public RPC challenges an IP that keeps asking. A refusal pauses the limiter for 2 minutes; wait it out
// and redo the step, so both sides of every comparison come from the node itself (never from a fallback).
async function retryRefused<T>(label: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isRpcRefusal(err) || attempt >= 6) throw err;
      console.log(`  (${label}: RPC refused, waiting 150 s and redoing the step, attempt ${attempt})`);
      await new Promise((r) => setTimeout(r, 150_000));
    }
  }
}

const jsonish = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? `${v}n` : v instanceof Map ? [...v.entries()] : v));

async function verifyRange(fromBlock: bigint, toBlock: bigint) {
  console.log(`\n=== blocks ${fromBlock}-${toBlock} (${toBlock - fromBlock + 1n} blocks)`);
  const calls = await passCalls(fromBlock, toBlock);
  const direct = new Map<number, any[]>();
  for (const [i, c] of calls.entries()) direct.set(i, await retryRefused(`direct ${c.section}`, () => client.getLogs(c.params)));
  const perSection = new Map<string, number>();
  for (const [i, c] of calls.entries()) perSection.set(c.section, (perSection.get(c.section) ?? 0) + direct.get(i)!.length);
  console.log("logs per section:", Object.fromEntries(perSection));

  const result = {} as Record<"full" | "partial", { requests: number; served: number; direct: number }>;
  for (const mode of ["full", "partial"] as const) await retryRefused(mode, async () => {
    const cache = createLogCache(client);
    let sources = await passLogSources(cfg, chainDbId, supabase, { feeLockerAddress, toBlock, env: V2_ENV });
    if (mode === "partial") sources = partial(sources);
    await cache.prefetch(fromBlock, toBlock, sources);
    for (const [i, c] of calls.entries()) {
      const got = await cache.getLogs(c.params);
      assert.deepStrictEqual(got, direct.get(i), `${mode}: section ${c.section} differs`);
    }
    const s = cache.stats;
    result[mode] = { requests: s.prefetchRequests + s.direct, served: s.served, direct: s.direct };
    console.log(
      `${mode.padEnd(7)}: all ${calls.length} getLogs calls equal; eth_getLogs ${calls.length} -> ${s.prefetchRequests + s.direct}` +
        ` (${s.prefetchRequests} prefetch + ${s.direct} direct; ${s.served} answered from memory alone)`,
    );
  });

  // The whole V2 pass, into two in-memory stores (no database writes): direct logs vs the cache.
  if (v2 && toBlock >= v2.startBlock) await retryRefused("V2 pass", async () => {
    const seed = await supabaseV2Store(supabase).loadLaunches(chainDbId);
    const a = memoryV2Store(seed);
    const sa = await indexV2Range({ client: client as unknown as V2Client, store: a, chain: v2, chainDbId }, fromBlock, toBlock);
    const cache = createLogCache(client);
    await cache.prefetch(fromBlock, toBlock, await passLogSources(cfg, chainDbId, supabase, { feeLockerAddress, toBlock, env: V2_ENV }));
    const b = memoryV2Store(seed);
    const sb = await indexV2Range({ client: { ...client, getLogs: cache.getLogs } as unknown as V2Client, store: b, chain: v2, chainDbId }, fromBlock, toBlock);
    assert.deepStrictEqual(sb, sa, "V2 pass summary differs");
    assert.equal(jsonish(b.state), jsonish(a.state), "V2 pass store contents differ");
    console.log(`V2 pass: identical with and without the cache`, sa, `(cache: ${cache.stats.prefetchRequests} prefetch, ${cache.stats.direct} direct)`);
  });
  return { calls: calls.length, ...result };
}

// --- ranges: given on the command line, or recent interesting ones from the database --------------------------------
const head = (await retryRefused("head", () => client.getBlockNumber())) - 1n;
const SPAN = 4000n;
const around = (b: bigint): [bigint, bigint] => {
  const to = b + SPAN / 2n > head ? head : b + SPAN / 2n;
  return [to - SPAN, to];
};
let ranges: { why: string; range: [bigint, bigint] }[] = process.argv.slice(2).map((arg) => {
  const [f, t] = arg.split(":").map((x) => BigInt(x));
  return { why: "command line", range: [f, t] as [bigint, bigint] };
});
if (ranges.length === 0) {
  const { data: v2Launches } = await supabase.from("launches").select("id").eq("chain_id", chainDbId).eq("version", 2);
  const { data: v1Launches } = await supabase.from("launches").select("id").eq("chain_id", chainDbId).not("pool_address", "is", null);
  const latest = async (table: string, col: string, f: (q: any) => any) => {
    const { data } = await f(supabase.from(table).select(col)).not(col, "is", null).order(col, { ascending: false }).limit(1);
    return data?.[0]?.[col] != null ? BigInt(data[0][col]) : null;
  };
  const picks: [string, bigint | null][] = [
    ["latest V2 swap", await latest("swaps", "block_number", (q) => q.in("launch_id", (v2Launches ?? []).map((l) => l.id)))],
    ["latest V1 swap", await latest("swaps", "block_number", (q) => q.in("launch_id", (v1Launches ?? []).map((l) => l.id)))],
    ["latest V2 lock", await latest("token_locks", "lock_block_number", (q) => q.eq("chain_id", chainDbId).eq("locker", getAddress(cfg.tokenLockerV2Address!)))],
    ["latest unlock", await latest("token_locks", "unlock_block_number", (q) => q.eq("chain_id", chainDbId))],
    ["latest V1 lock", await latest("token_locks", "lock_block_number", (q) => q.eq("chain_id", chainDbId).eq("locker", getAddress(cfg.tokenLockerAddress!)))],
  ];
  for (const [why, b] of picks) if (b !== null) ranges.push({ why: `${why} (block ${b})`, range: around(b) });
  ranges.push({ why: "chain head", range: [head - SPAN, head] });
}

console.log(`public RPC ${cfg.rpcUrl}; ${ranges.length} ranges`);
const summary: string[] = [];
for (const { why, range } of ranges) {
  console.log(`\n# ${why}`);
  await new Promise((r) => setTimeout(r, 20_000)); // a breather for the public RPC between ranges
  const r = await verifyRange(range[0], range[1]);
  summary.push(`${why}: ${r.calls} getLogs -> ${r.full.requests} (full prefetch), ${r.partial.requests} (half the addresses left out)`);
}
console.log(`\nALL RANGES EQUAL\n${summary.join("\n")}`);
