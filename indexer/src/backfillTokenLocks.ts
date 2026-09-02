// One-time backfill for public.token_locks.
//
// WHY IT IS NEEDED. token_locks is empty while swaps and token_burns are
// current and the checkpoint is advancing normally — so the live locker
// section (indexer.ts section 9) is running and finding nothing, and the
// indexer only ever moves FORWARD. Anything it missed while that section was
// absent or pointed elsewhere is missed permanently; there was no recovery
// path for locks, unlike staking rewards (backfillStakingRewards.ts) and
// burns (backfillTokenBurns.ts), which both have one.
//
// Confirmed missing data: TokenLocker 0x6c4365dB… holds lock id 1 —
// 970,416.08 ToePix owned by 0x97abcaCd…, unlocking 2026-09-03 — and it does
// not appear in My Locks because the row was never written.
//
// Also a diagnostic: it prints how many Locked events the scan actually finds
// per range. If the count is non-zero here but the live table stays empty,
// the live section is at fault rather than the history.
//
// Safe to re-run: upserts on (chain_id, lock_id), the same key the indexer
// uses, so an overlapping range changes nothing.
//
//   npx tsx src/backfillTokenLocks.ts [chainSlug]
import "dotenv/config";
import { createPublicClient, http, getAddress, zeroAddress } from "viem";
import { chains } from "./config/chains.js";
import { supabase } from "./lib/supabase.js";
import { tokenLockerEventsAbi } from "./abis/lockerEvents.js";

// Same values as backfillStakingRewards.ts — the public Robinhood RPC 429s
// hard on a bulk historical scan, and the live indexer's own log shows
// RpcRequestError under load.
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
  if (!cfg.tokenLockerAddress) {
    console.log(`[${cfg.slug}] no TokenLocker deployed, skipping`);
    return;
  }

  const client = createPublicClient({ transport: http(cfg.rpcUrl) });

  const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", cfg.slug).maybeSingle();
  if (!chainRow) {
    console.log(`[${cfg.slug}] no chain row yet, skipping`);
    return;
  }

  // The locker cannot have emitted before it existed, so the scan starts at
  // its own deployment rather than at the chain's genesis or the earliest
  // launch — millions of empty windows otherwise.
  const deployBlock = await findDeploymentBlock(client, cfg.tokenLockerAddress);

  const latest = await client.getBlockNumber();
  const safeBlock = latest - BigInt(cfg.confirmations);

  console.log(`[${cfg.slug}] locker ${cfg.tokenLockerAddress}`);
  console.log(`[${cfg.slug}] scanning ${deployBlock} -> ${safeBlock}`);

  let locked = 0;
  let unlocked = 0;
  let windows = 0;

  for (let from = deployBlock; from <= safeBlock; from += MAX_BLOCK_RANGE + 1n) {
    const to = from + MAX_BLOCK_RANGE < safeBlock ? from + MAX_BLOCK_RANGE : safeBlock;
    windows++;

    const logs = await withRateLimitRetry(() =>
      client.getLogs({ address: cfg.tokenLockerAddress!, events: tokenLockerEventsAbi, fromBlock: from, toBlock: to })
    );
    await sleep(CHUNK_DELAY_MS);

    for (const log of logs) {
      const block = await withRateLimitRetry(() => client.getBlock({ blockNumber: log.blockNumber! }));

      if (log.eventName === "Locked") {
        const { lockId, token, owner, amount, unlockTime, stakingPool } = log.args as any;
        const { error } = await supabase.from("token_locks").upsert(
          {
            chain_id: chainRow.id,
            lock_id: (lockId as bigint).toString(),
            token_address: getAddress(token),
            owner: getAddress(owner),
            amount: (amount as bigint).toString(),
            unlock_time: new Date(Number(unlockTime) * 1000).toISOString(),
            staking_pool_address: getAddress(stakingPool) === zeroAddress ? null : getAddress(stakingPool),
            lock_tx_hash: log.transactionHash!,
            lock_block_number: Number(log.blockNumber!),
            lock_timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
          },
          { onConflict: "chain_id,lock_id" }
        );
        if (error) console.error(`[${cfg.slug}] token_locks upsert error:`, error);
        else {
          locked++;
          console.log(`  lock ${lockId} — ${owner} locked ${amount} of ${token} at block ${log.blockNumber}`);
        }
      }

      // Applied after the Locked rows in the same pass, and the scan runs in
      // block order, so a lock that was later withdrawn ends up correctly
      // marked rather than showing as still locked.
      if (log.eventName === "Unlocked") {
        const { lockId } = log.args as any;
        const { error } = await supabase
          .from("token_locks")
          .update({ withdrawn: true })
          .eq("chain_id", chainRow.id)
          .eq("lock_id", (lockId as bigint).toString());
        if (error) console.error(`[${cfg.slug}] token_locks unlock update error:`, error);
        else unlocked++;
      }
    }

    if (windows % 200 === 0) console.log(`  ...block ${to} (${locked} locks, ${unlocked} unlocks so far)`);
  }

  console.log(`[${cfg.slug}] done — ${locked} locks written, ${unlocked} marked withdrawn, ${windows} windows scanned`);
  if (locked === 0) {
    console.log(`[${cfg.slug}] NOTHING FOUND. Either this locker has genuinely never been used, or`);
    console.log(`[${cfg.slug}] the configured address is not the one that emitted. Check`);
    console.log(`[${cfg.slug}] tokenLockerAddress against the contract holding the locks.`);
  }
}

/**
 * Binary-search the first block at which the address has code.
 *
 * Cheaper than asking the explorer and works on any RPC: ~26 eth_getCode
 * calls over a 50-million-block chain, against the millions of empty
 * getLogs windows a genesis-start scan would need.
 */
async function findDeploymentBlock(
  client: ReturnType<typeof createPublicClient>,
  address: `0x${string}`
): Promise<bigint> {
  const head = await client.getBlockNumber();
  let low = 0n;
  let high = head;
  // If there is no code at head the address is not a contract; return head so
  // the scan is a no-op rather than sweeping the whole chain for nothing.
  const codeAtHead = await withRateLimitRetry(() => client.getCode({ address }));
  if (!codeAtHead || codeAtHead === "0x") return head;

  while (low < high) {
    const mid = (low + high) / 2n;
    const code = await withRateLimitRetry(() => client.getCode({ address, blockNumber: mid }));
    if (code && code !== "0x") high = mid;
    else low = mid + 1n;
  }
  return low;
}

async function main() {
  const slug = process.argv[2];
  const targets = slug ? chains.filter((c) => c.slug === slug) : chains;
  if (targets.length === 0) {
    console.error(`unknown chain: ${slug}`);
    process.exit(1);
  }
  for (const cfg of targets) await backfillChain(cfg);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
