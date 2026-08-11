// lib/tradeOrder.ts
//
// One place that decides what "newest first" means for a trade list.
//
// It can't be the timestamp. `swaps.timestamp` / `token_burns.timestamp`
// are BLOCK timestamps, whole seconds, and this chain produces several
// blocks per second — so a plain timestamp sort leaves every trade in a
// tied second in whatever order the database happened to return. Measured
// on live data: one token had 378 of its last 1000 trades sharing a second
// with another trade, and 358 rows sat in the wrong position, including
// block 33818279 displayed ABOVE block 33818286 — a trade shown as newer
// than one that actually happened after it.
//
// The real order is the chain's own: block number first, then log index
// within the block. Both are indexed columns on both tables; nothing was
// missing, they simply weren't being read.
export interface OrderedTrade {
  blockNumber: string | number | bigint | null;
  logIndex: number | null;
  timestamp: string;
}

function blockOf(t: OrderedTrade): bigint {
  // A row from before these columns were selected (or a realtime payload
  // missing them) falls back to -1 so it sorts by timestamp alone rather
  // than crashing the comparator.
  if (t.blockNumber === null || t.blockNumber === undefined) return -1n;
  try {
    return BigInt(t.blockNumber);
  } catch {
    return -1n;
  }
}

/** Newest first: block number desc, then log index desc, timestamp last. */
export function compareTradesDesc(a: OrderedTrade, b: OrderedTrade): number {
  const ab = blockOf(a);
  const bb = blockOf(b);
  if (ab >= 0n && bb >= 0n && ab !== bb) return ab > bb ? -1 : 1;

  if (ab >= 0n && bb >= 0n && ab === bb) {
    const al = a.logIndex ?? -1;
    const bl = b.logIndex ?? -1;
    if (al !== bl) return bl - al;
  }

  // Only reachable when a block number is missing on one side, or two rows
  // are genuinely the same log — the timestamp is all that's left.
  const at = new Date(a.timestamp).getTime();
  const bt = new Date(b.timestamp).getTime();
  if (Number.isNaN(at) || Number.isNaN(bt)) return 0;
  return bt - at;
}

/** Ascending twin, for anything that wants oldest-first (PnL walks a
 *  wallet's trades in the order they happened). */
export function compareTradesAsc(a: OrderedTrade, b: OrderedTrade): number {
  return -compareTradesDesc(a, b);
}

/** Sort key for a table column, monotonic with compareTradesAsc — block
 *  number and log index packed into one number so the generic
 *  numeric-compare path in a sortable table stays correct. Log index is
 *  bounded well under 100k in practice; the multiply keeps blocks dominant.
 *  Falls back to the timestamp when there's no block number to use. */
export function tradeOrderValue(t: OrderedTrade): number {
  const b = blockOf(t);
  if (b < 0n) return new Date(t.timestamp).getTime();
  return Number(b) * 100_000 + (t.logIndex ?? 0);
}
