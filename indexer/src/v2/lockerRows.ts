// token_locks rows from TokenLocker events (V1 and V2 share Locked; V2's Unlocked/RewardsClaimed carry per-
// currency amounts, summed into rewards_claimed as { "<currency>": "<raw amount>" }).
// rewards_claimed is what the owner actually received: the Unlocked/RewardsClaimed amounts, minus any reward
// leg that failed to transfer (RewardOwed), plus what was later withdrawn (OwedPaid).
import { getAddress, zeroAddress } from "viem";

export type LockedArgs = { lockId: bigint; token: string; owner: string; amount: bigint; unlockTime: bigint; stakingPool: string };
export type EventMeta = { txHash: string; blockNumber: bigint; timestamp: bigint };

export function lockedRow(chainDbId: number, locker: string, a: LockedArgs, m: EventMeta) {
  const pool = getAddress(a.stakingPool);
  return {
    chain_id: chainDbId,
    locker: getAddress(locker),
    lock_id: a.lockId.toString(),
    token_address: getAddress(a.token),
    owner: getAddress(a.owner),
    amount: a.amount.toString(),
    unlock_time: new Date(Number(a.unlockTime) * 1000).toISOString(),
    staking_pool_address: pool === zeroAddress ? null : pool,
    lock_tx_hash: m.txHash,
    lock_block_number: Number(m.blockNumber),
    lock_timestamp: new Date(Number(m.timestamp) * 1000).toISOString(),
  };
}

// Balances are signed decimal strings and are never clamped: within one transaction RewardOwed (a subtraction)
// is emitted before the Unlocked/RewardsClaimed that reports the full reward, so a balance can be briefly
// negative. A balance that lands on exactly zero is dropped.
function adjust(prev: Record<string, string>, currency: string, delta: bigint): Record<string, string> {
  const out: Record<string, string> = { ...prev };
  if (delta === 0n) return out;
  const key = currency.toLowerCase();
  const next = BigInt(out[key] ?? "0") + delta;
  if (next === 0n) delete out[key];
  else out[key] = next.toString();
  return out;
}

/** Adds one event's owner amounts to what a lock has been paid so far, per currency (zeros skipped). Also used for OwedPaid. */
export function mergeRewards(prev: Record<string, string>, currencies: string[], rewards: bigint[]): Record<string, string> {
  let out: Record<string, string> = { ...prev };
  currencies.forEach((c, i) => {
    out = adjust(out, c, rewards[i] ?? 0n);
  });
  return out;
}

/** Takes back an amount the owner was reported as receiving but did not (RewardOwed). */
export function subtractRewards(prev: Record<string, string>, currency: string, amount: bigint): Record<string, string> {
  return adjust(prev, currency, -amount);
}

/** Whether an event at (blockNumber, logIndex) was already merged, given the stored "<block>:<logIndex>" (`__last`). */
export function isApplied(prevLast: string | undefined, blockNumber: bigint, logIndex: number): boolean {
  if (!prevLast) return false;
  const [b, i] = prevLast.split(":").map((x) => BigInt(x));
  return blockNumber < b || (blockNumber === b && BigInt(logIndex) <= i);
}
