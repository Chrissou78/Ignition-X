// lib/ownLocks.ts — a lock the connected wallet just created, shown under "My locks" the moment its receipt
// confirms instead of a minute or two later when the indexer writes it to token_locks.
//
// The rows are built from the receipt's own Locked / VestingScheduleCreated events with the locker's ABI, so they
// carry the same values the indexer will write (lockedRow in indexer/src/v2/lockerRows.ts and the V1 handler in
// indexer/src/indexer.ts). Each one is dropped as soon as the query returns a row for the same (locker, lock_id),
// so a lock is never listed twice. Pure functions only (no React, no Supabase), so they can be tested with fixtures.
import { getAddress, parseEventLogs, zeroAddress, type Abi, type Log } from "viem";
import type { TokenLockRow } from "./tokenLockerApi";

// Each locker numbers its own locks from 1, so a lock is identified by locker AND id (same key as the lock page).
export const lockKey = (l: Pick<TokenLockRow, "locker" | "lock_id">) => `${(l.locker ?? "").toLowerCase()}:${l.lock_id}`;

type ReceiptLike = {
  transactionHash: `0x${string}`;
  blockNumber: bigint;
  logs: readonly Log[];
};

/**
 * The lock rows a confirmed lock()/lockVesting() transaction created, in the shape token_locks rows have.
 *
 * A vesting schedule is N Locked events (one per tranche, emitted in tranche order by _recordLock) followed by
 * VestingScheduleCreated; the contract's getScheduleLockIds — what the indexer tags schedule_index from — lists
 * the same ids in the same order, so the i-th Locked of a schedule is its tranche i.
 *
 * `id` is negative (no database row can have it) and unique per lock, so React keys never collide with real rows.
 */
export function locksFromReceipt(
  receipt: ReceiptLike,
  opts: { locker: `0x${string}`; abi: Abi | readonly unknown[]; chainDbId?: number | null; now?: Date },
): TokenLockRow[] {
  const locker = getAddress(opts.locker);
  const ownLogs = receipt.logs.filter((l) => l.address.toLowerCase() === locker.toLowerCase());
  const events = parseEventLogs({
    abi: opts.abi as Abi,
    logs: ownLogs as Log[],
    eventName: ["Locked", "VestingScheduleCreated"],
    strict: true,
  }) as unknown as Array<{ eventName: string; args: Record<string, any>; logIndex: number }>;

  const timestamp = (opts.now ?? new Date()).toISOString();
  const rows: TokenLockRow[] = [];
  // Locked rows not yet claimed by a VestingScheduleCreated that follows them.
  let untagged: TokenLockRow[] = [];
  for (const e of [...events].sort((a, b) => a.logIndex - b.logIndex)) {
    if (e.eventName === "Locked") {
      const a = e.args;
      const pool = getAddress(a.stakingPool as string);
      const row: TokenLockRow = {
        id: -(Number(receipt.blockNumber % 1_000_000_000n) * 1000 + e.logIndex),
        // The database's chains.id (token_locks.chain_id), as the indexed row will carry it; 0 only if it could not be read.
        chain_id: opts.chainDbId ?? 0,
        lock_id: (a.lockId as bigint).toString(),
        token_address: getAddress(a.token as string),
        owner: getAddress(a.owner as string),
        amount: (a.amount as bigint).toString(),
        unlock_time: new Date(Number(a.unlockTime as bigint) * 1000).toISOString(),
        staking_pool_address: pool === zeroAddress ? null : pool,
        withdrawn: false,
        weth_reward: "0",
        token_reward: "0",
        weth_fee: "0",
        token_fee: "0",
        lock_tx_hash: receipt.transactionHash,
        lock_block_number: Number(receipt.blockNumber),
        lock_timestamp: timestamp,
        unlock_tx_hash: null,
        unlock_timestamp: null,
        schedule_id: null,
        schedule_index: null,
        locker,
        rewards_claimed: null,
      };
      rows.push(row);
      untagged.push(row);
    } else if (e.eventName === "VestingScheduleCreated") {
      const tranches = Number(e.args.tranches as bigint);
      // The schedule's tranches are the last `tranches` Locked events before it.
      const parts = untagged.slice(Math.max(0, untagged.length - tranches));
      parts.forEach((r, i) => {
        r.schedule_id = (e.args.scheduleId as bigint).toString();
        r.schedule_index = i;
      });
      untagged = untagged.slice(0, untagged.length - parts.length);
    }
  }
  return rows;
}

/**
 * The locks to show under "My locks": the indexed rows, plus every lock this wallet created in this session that
 * the indexer has not written yet. Only the connected wallet's own locks are added (a lock made by another wallet
 * on this browser stays out), and one whose (locker, lock_id) the query already returned is dropped, so the real
 * row always wins and nothing is listed twice. Newest first, like the query.
 */
export function mergeOwnLocks(indexed: TokenLockRow[], own: TokenLockRow[], owner: string | undefined): TokenLockRow[] {
  if (!owner || own.length === 0) return indexed;
  const have = new Set(indexed.map(lockKey));
  const seen = new Set<string>();
  const extra = own
    .filter((r) => r.owner.toLowerCase() === owner.toLowerCase())
    .filter((r) => {
      const k = lockKey(r);
      if (have.has(k) || seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => (b.lock_block_number ?? 0) - (a.lock_block_number ?? 0) || Number(BigInt(b.lock_id) - BigInt(a.lock_id)));
  return extra.length === 0 ? indexed : [...extra, ...indexed];
}

