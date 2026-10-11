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
// Safe to re-run: upserts on (chain_id, locker, lock_id), the same key the indexer
// uses, so an overlapping range changes nothing. V1 locker only (cfg.tokenLockerAddress);
// the TokenLocker V2 is indexed live by indexer.ts section 9b. It writes the `locker`
// column, so it must NOT be run against a database that has not had
// migrations/2026-10-10-token-locker-v2.sql applied (every write would fail).
//
//   npx tsx src/backfillTokenLocks.ts [chainSlug]
import "dotenv/config";
import { createPublicClient, http, getAddress, zeroAddress } from "viem";
import { chains } from "./config/chains.js";
import { supabase } from "./lib/supabase.js";
import { tokenLockerEventsAbi } from "./abis/lockerEvents.js";
import { scanTuning, scanRange, scanBounds, blockTimestampCache, withRateLimitRetry } from "./lib/scanTuning.js";

async function backfillChain(cfg: (typeof chains)[number]) {
  if (!cfg.tokenLockerAddress) {
    console.log(`[${cfg.slug}] no TokenLocker deployed, skipping`);
    return;
  }

  const client = createPublicClient({ transport: http(cfg.rpcUrl) });
  const locker = getAddress(cfg.tokenLockerAddress);

  const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", cfg.slug).maybeSingle();
  if (!chainRow) {
    console.log(`[${cfg.slug}] no chain row yet, skipping`);
    return;
  }

  const latest = await client.getBlockNumber();
  const safeBlock = latest - BigInt(cfg.confirmations);

  const tuning = scanTuning(cfg.slug);
  const timestampOf = blockTimestampCache(client);

  // Only hunt for the deployment block when nothing better is available.
  // BACKFILL_FROM_BLOCK / BACKFILL_LAST_BLOCKS already say where to start, and
  // the hunt costs ~26 historical eth_getCode calls that a pruned node cannot
  // answer at all — this RPC returns "metadata is not found" for any state
  // query below its retention. Doing it unconditionally meant a bounded scan
  // failed for a reason that had nothing to do with the range it was given.
  const boundsGiven = Boolean(process.env.BACKFILL_FROM_BLOCK || process.env.BACKFILL_LAST_BLOCKS);
  const defaultFrom = boundsGiven
    ? cfg.startBlock
    : (await findDeploymentBlock(client, cfg.tokenLockerAddress)) ?? cfg.startBlock;

  const bounds = scanBounds(defaultFrom, safeBlock);
  console.log(`[${cfg.slug}] locker ${cfg.tokenLockerAddress}`);
  console.log(
    `[${cfg.slug}] scanning ${bounds.from} -> ${bounds.to} (${bounds.to - bounds.from} blocks, ${bounds.note}) ` +
      `via ${tuning.label}: ${tuning.maxBlockRange}-block windows, ${tuning.chunkDelayMs}ms between`
  );

  let locked = 0;
  let unlocked = 0;
  let windows = 0;

  await scanRange(bounds.from, bounds.to, tuning, async (from, to) => {
    windows++;
    const logs = await client.getLogs({
      address: cfg.tokenLockerAddress!,
      events: tokenLockerEventsAbi,
      fromBlock: from,
      toBlock: to,
    });

    for (const log of logs) {
      if (log.eventName === "Locked") {
        const { lockId, token, owner, amount, unlockTime, stakingPool } = log.args as any;
        const { error } = await supabase.from("token_locks").upsert(
          {
            chain_id: chainRow.id,
            locker,
            lock_id: (lockId as bigint).toString(),
            token_address: getAddress(token),
            owner: getAddress(owner),
            amount: (amount as bigint).toString(),
            unlock_time: new Date(Number(unlockTime) * 1000).toISOString(),
            staking_pool_address: getAddress(stakingPool) === zeroAddress ? null : getAddress(stakingPool),
            lock_tx_hash: log.transactionHash!,
            lock_block_number: Number(log.blockNumber!),
            lock_timestamp: await timestampOf(log.blockNumber!),
          },
          { onConflict: "chain_id,locker,lock_id" }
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
          .eq("locker", locker)
          .eq("lock_id", (lockId as bigint).toString());
        if (error) console.error(`[${cfg.slug}] token_locks unlock update error:`, error);
        else unlocked++;
      }
    }

    if (windows % 200 === 0) console.log(`  ...block ${to} (${locked} locks, ${unlocked} unlocks so far)`);
  });

  console.log(`[${cfg.slug}] done — ${locked} locks written, ${unlocked} marked withdrawn, ${windows} windows scanned`);
  if (locked === 0) {
    console.log(`[${cfg.slug}] NOTHING FOUND. Either this locker has genuinely never been used, or`);
    console.log(`[${cfg.slug}] the configured address is not the one that emitted. Check`);
    console.log(`[${cfg.slug}] tokenLockerAddress against the contract holding the locks.`);
  }
}

/**
 * Binary-search the first block at which the address has code, or null if the
 * node cannot answer.
 *
 * ~26 eth_getCode calls over a 50-million-block chain, against the millions of
 * empty getLogs windows a genesis-start scan would need — WHEN it works. It
 * needs historical state, which a pruned node does not keep: this chain's
 * public RPC answers "metadata is not found" below its retention window.
 *
 * So a failure returns null rather than throwing, and the caller falls back to
 * the chain's configured start block. A slightly wider scan is a far better
 * outcome than a backfill that refuses to run.
 */
async function findDeploymentBlock(
  client: ReturnType<typeof createPublicClient>,
  address: `0x${string}`
): Promise<bigint | null> {
  try {
    const head = await client.getBlockNumber();
    // No code at head means this is not a contract — nothing to scan for.
    const codeAtHead = await withRateLimitRetry(() => client.getCode({ address }));
    if (!codeAtHead || codeAtHead === "0x") return head;

    let low = 0n;
    let high = head;
    while (low < high) {
      const mid = (low + high) / 2n;
      const code = await withRateLimitRetry(() => client.getCode({ address, blockNumber: mid }));
      if (code && code !== "0x") high = mid;
      else low = mid + 1n;
    }
    return low;
  } catch (err: any) {
    console.warn(
      `  could not locate the deployment block (${err?.details ?? err?.shortMessage ?? err?.message}) — ` +
        `this RPC does not serve historical state. Falling back to the configured start block; ` +
        `pass BACKFILL_LAST_BLOCKS to narrow the scan.`
    );
    return null;
  }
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
