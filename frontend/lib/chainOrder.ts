// lib/chainOrder.ts
//
// One place that decides what "newest first" means for ANY list of
// on-chain events — trades, burns, NFT transfers, listings, launches,
// campaign investments.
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
// within the block. Both are indexed columns on every event table here;
// nothing was missing, they simply weren't being read.
//
// Tables written one-row-per-transaction (launches, nft_collections,
// nft_listings, token_locks) have a block number but no log index. Their
// tiebreaker is the row id — the indexer inserts in log order within a
// block, so id preserves that, and it is at minimum DETERMINISTIC, which
// a tied timestamp is not.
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

/** Raw database row, snake_case, as PostgREST returns it. Every field is
 *  optional so one comparator can serve tables that carry different
 *  subsets (no log_index, no id, and so on). */
export interface ChainRow {
  block_number?: string | number | null;
  log_index?: string | number | null;
  id?: string | number | null;
  timestamp?: string | null;
}

function toBig(v: string | number | null | undefined): bigint | null {
  if (v === null || v === undefined || v === "") return null;
  try {
    return BigInt(v);
  } catch {
    return null;
  }
}

/** Newest first for a raw event row: block number, then log index, then row
 *  id, falling back to the timestamp only when there is no block number to
 *  compare (a row selected before these columns were requested). */
export function compareChainRowsDesc(a: ChainRow, b: ChainRow): number {
  const ab = toBig(a.block_number);
  const bb = toBig(b.block_number);

  if (ab !== null && bb !== null) {
    if (ab !== bb) return ab > bb ? -1 : 1;
    const al = toBig(a.log_index);
    const bl = toBig(b.log_index);
    if (al !== null && bl !== null && al !== bl) return bl > al ? 1 : -1;
    const ai = toBig(a.id);
    const bi = toBig(b.id);
    if (ai !== null && bi !== null && ai !== bi) return bi > ai ? 1 : -1;
    return 0;
  }

  const at = a.timestamp ? new Date(a.timestamp).getTime() : NaN;
  const bt = b.timestamp ? new Date(b.timestamp).getTime() : NaN;
  if (!Number.isNaN(at) && !Number.isNaN(bt) && at !== bt) return bt - at;

  const ai = toBig(a.id);
  const bi = toBig(b.id);
  if (ai !== null && bi !== null && ai !== bi) return bi > ai ? 1 : -1;
  return 0;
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
