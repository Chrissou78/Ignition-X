// One-time backfill for public.staking_reward_events — the live indexer only
// started tracking RewardNotified going forward (see indexer.ts section 5);
// this re-scans full on-chain history per staking pool to fill in everything
// that happened before that fix. Safe to re-run: upserts on (tx_hash, log_index).
//
// Same rate-limit handling as backfillTokenBurns.ts — the public Robinhood
// RPC 429s hard on a bulk historical scan.
import "dotenv/config";
import { createPublicClient, http, getAddress } from "viem";
import { chains } from "./config/chains.js";
import { supabase } from "./lib/supabase.js";
import { stakingPoolEventsAbi } from "./abis/events.js";

const MAX_BLOCK_RANGE = 5000n;
const CHUNK_DELAY_MS = 1500;
const MAX_429_RETRIES = 8;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withRateLimitRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      const is429 = err?.code === 429 || err?.details === "Too Many Requests" || err?.cause?.code === 429;
      if (!is429 || attempt >= MAX_429_RETRIES) throw err;
      const backoffMs = 1000 * 2 ** attempt;
      console.warn(`  rate-limited, retrying in ${backoffMs}ms (attempt ${attempt + 1}/${MAX_429_RETRIES})`);
      await sleep(backoffMs);
    }
  }
}

async function backfillChain(cfg: (typeof chains)[number]) {
  const client = createPublicClient({ transport: http(cfg.rpcUrl) });

  const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", cfg.slug).maybeSingle();
  if (!chainRow) {
    console.log(`[${cfg.slug}] no chain row yet, skipping`);
    return;
  }

  const { data: launches } = await supabase.from("launches").select("id, block_number").eq("chain_id", chainRow.id);
  if (!launches || launches.length === 0) {
    console.log(`[${cfg.slug}] no launches yet, nothing to backfill`);
    return;
  }

  const { data: positionRows } = await supabase
    .from("fee_locker_positions")
    .select("launch_id, staking_pool_address")
    .in(
      "launch_id",
      launches.map((l) => l.id)
    )
    .not("staking_pool_address", "is", null);

  const poolToLaunchId = new Map((positionRows ?? []).map((r) => [getAddress(r.staking_pool_address as string), r.launch_id]));
  const poolAddresses = Array.from(poolToLaunchId.keys()) as `0x${string}`[];
  if (poolAddresses.length === 0) {
    console.log(`[${cfg.slug}] no staking pools yet, nothing to backfill`);
    return;
  }

  const earliestLaunchBlock = launches.reduce(
    (min, l) => (BigInt(l.block_number) < min ? BigInt(l.block_number) : min),
    BigInt(launches[0].block_number)
  );

  const latest = await client.getBlockNumber();
  const safeBlock = latest - BigInt(cfg.confirmations);

  let inserted = 0;
  let scanned = 0;
  for (let from = earliestLaunchBlock; from <= safeBlock; from += MAX_BLOCK_RANGE + 1n) {
    const to = from + MAX_BLOCK_RANGE < safeBlock ? from + MAX_BLOCK_RANGE : safeBlock;
    const logs = await withRateLimitRetry(() =>
      client.getLogs({ address: poolAddresses, events: stakingPoolEventsAbi, fromBlock: from, toBlock: to })
    );
    scanned += logs.length;
    await sleep(CHUNK_DELAY_MS);

    for (const log of logs) {
      if (log.eventName !== "RewardNotified") continue;
      const launchId = poolToLaunchId.get(getAddress(log.address));
      if (!launchId) continue;

      const { wethAmount, tokenToRewards, tokenToBonusReserve } = log.args as any;
      const block = await withRateLimitRetry(() => client.getBlock({ blockNumber: log.blockNumber! }));

      const { error } = await supabase.from("staking_reward_events").upsert(
        {
          chain_id: chainRow.id,
          launch_id: launchId,
          staking_pool_address: getAddress(log.address),
          weth_amount: (wethAmount as bigint).toString(),
          token_to_rewards: (tokenToRewards as bigint).toString(),
          token_to_bonus_reserve: (tokenToBonusReserve as bigint).toString(),
          tx_hash: log.transactionHash!,
          log_index: log.logIndex!,
          block_number: log.blockNumber!.toString(),
          timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
        },
        { onConflict: "tx_hash,log_index" }
      );
      if (error) {
        console.error(`[${cfg.slug}] staking_reward_events upsert failed for ${log.transactionHash}:`, error);
      } else {
        inserted++;
      }
    }
  }
  console.log(`[${cfg.slug}] scanned ${scanned} log(s), upserted ${inserted} reward event row(s)`);
}

async function main() {
  for (const cfg of chains) {
    try {
      await backfillChain(cfg);
    } catch (err) {
      console.error(`[${cfg.slug}] backfill failed:`, err);
    }
  }
  console.log("Backfill complete.");
}

main();
