// The board's filtering and sorting, kept pure so it can be tested without a browser. Tab semantics are the ones
// the page has always had: Trending ranks by trades in the last 24 h and All by last activity (both ignore the
// sort), the other tabs filter by status and then sort.
import { compareChainRowsDesc } from "../chainOrder";
import { launchFeeMode, type FeeMode } from "../feeModePill";
import type { BoardParams } from "./boardParams";

export interface BoardLaunch {
  id: number;
  name: string;
  symbol: string;
  token_address: string;
  block_number: string;
  version?: 1 | 2;
  pair_symbol?: string | null;
  base_dest?: number | null;
  fee_mode: FeeMode | "stakers" | "creator" | null;
  creator_tax_bps?: number | null;
  marketCapUsd: number | null;
  timestamp: string;
  status: "new" | "graduating" | "graduated" | null;
  swapCount24h: number;
  lastActivityAt: string;
  bondingPct: number;
  change24h: number | null;
  totalBurned: number;
}

/** A launch's pair as the board names it: launches without a pair currency trade against the chain's native currency
 *  (`native`: ETH, or HYPE on Elysium). */
export function pairOf(l: BoardLaunch, native = "ETH"): string {
  return l.version === 2 && l.pair_symbol ? l.pair_symbol : native;
}

/** The pairs used by the given launches, the native currency first, then alphabetical (case-insensitive). */
export function boardPairs(launches: BoardLaunch[], native = "ETH"): string[] {
  const set = new Set(launches.map((l) => pairOf(l, native)));
  set.delete(native);
  return [native, ...[...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))];
}

const HOUR = 3600_000;
const AGE_MS = { "24h": 24 * HOUR, "7d": 7 * 24 * HOUR, "30d": 30 * 24 * HOUR } as const;

function matches(l: BoardLaunch, p: BoardParams, now: number): boolean {
  if (p.pair !== "any" && pairOf(l) !== p.pair) return false;
  if (p.fee !== "any" && launchFeeMode(l as Parameters<typeof launchFeeMode>[0]) !== p.fee) return false;
  const tax = l.creator_tax_bps ?? 0;
  if (p.tax === "taxed" && !(tax > 0)) return false;
  if (p.tax === "none" && tax > 0) return false;
  if (p.mc !== "any") {
    const mc = l.marketCapUsd;
    if (mc == null) return false;
    if (p.mc === "lt10k" && !(mc < 10_000)) return false;
    if (p.mc === "10k-100k" && !(mc >= 10_000 && mc <= 100_000)) return false;
    if (p.mc === "gt100k" && !(mc > 100_000)) return false;
  }
  if (p.age !== "any" && !(now - Date.parse(l.timestamp) <= AGE_MS[p.age])) return false;
  const q = p.q.trim().toLowerCase();
  if (q) {
    if (!(l.name.toLowerCase().includes(q) || l.symbol.toLowerCase().includes(q) || l.token_address.toLowerCase().includes(q))) return false;
  }
  return true;
}

export function filterLaunches<T extends BoardLaunch>(launches: T[], p: BoardParams, now: number): T[] {
  let list = launches.filter((l) => matches(l, p, now));
  if (p.tab === "new") list = list.filter((l) => l.status === "new");
  else if (p.tab === "graduating") list = list.filter((l) => l.status === "graduating");
  else if (p.tab === "graduated") list = list.filter((l) => l.status === "graduated");

  if (p.tab === "trending") return [...list].sort((a, b) => b.swapCount24h - a.swapCount24h);
  if (p.tab === "all") return [...list].sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt));
  return [...list].sort((a, b) => {
    if (p.sort === "mc") return (b.marketCapUsd ?? 0) - (a.marketCapUsd ?? 0);
    if (p.sort === "age") return compareChainRowsDesc(a, b);
    if (p.sort === "bonding") return b.bondingPct - a.bondingPct;
    if (p.sort === "change") return (b.change24h ?? -Infinity) - (a.change24h ?? -Infinity);
    return b.totalBurned - a.totalBurned;
  });
}
