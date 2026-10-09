// Market cap and 24 hour change for Ignition X V2 launches on the list pages (home board, Top Ignitor, calculator),
// from the candles the indexer already stores. A V2 launch has no V3 pool to read a price from, and the board must
// not read a V4 pool per card, so the indexer's candle close (already the market cap in ETH, whichever pair the launch
// trades against) is the price: the newest 1h close now, and the newest 1h close at least 24 hours old as the baseline.

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** How far back the hourly query reaches: a day of change plus a day of slack for a launch that trades rarely. */
export const V2_LIST_HOURLY_WINDOW_MS = 2 * DAY_MS;

export interface V2CandleDbRow {
  launch_id: number;
  bucket_start: string;
  close: number | string;
}

export interface V2ListStat {
  /** The latest known market cap in ETH. */
  marketCapEth: number;
  /** Percent against the last close at least 24 hours old; null while the launch has no such close (it is younger). */
  change24h: number | null;
}

function toNumber(v: number | string): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// `hourly` holds 1h candles from the last V2_LIST_HOURLY_WINDOW_MS, `daily` the 1d candles of the launches the hourly
// query returned nothing for (a launch quiet for two days keeps its last price; with no trade in the window its price
// did not move, so its change is 0). Rows may arrive in any order. A launch with neither has no entry.
export function mapV2ListStats(hourly: V2CandleDbRow[], daily: V2CandleDbRow[], now: number): Map<number, V2ListStat> {
  const out = new Map<number, V2ListStat>();

  const byLaunch = new Map<number, { at: number; close: number }[]>();
  for (const r of hourly) {
    const at = Date.parse(r.bucket_start);
    const close = toNumber(r.close);
    if (!Number.isFinite(at) || close === null) continue;
    const list = byLaunch.get(r.launch_id) ?? [];
    list.push({ at, close });
    byLaunch.set(r.launch_id, list);
  }
  for (const [id, list] of byLaunch) {
    list.sort((a, b) => b.at - a.at); // newest first
    const latest = list[0];
    // A bucket's close is its last price, known once the bucket has ended, so the baseline is the newest bucket that
    // ended at or before 24 hours ago.
    const baseline = list.find((c) => c.at + HOUR_MS <= now - DAY_MS);
    const change24h = baseline && baseline.close > 0 ? ((latest.close - baseline.close) / baseline.close) * 100 : null;
    out.set(id, { marketCapEth: latest.close, change24h });
  }

  const newestDaily = new Map<number, { at: number; close: number }>();
  for (const r of daily) {
    if (out.has(r.launch_id)) continue;
    const at = Date.parse(r.bucket_start);
    const close = toNumber(r.close);
    if (!Number.isFinite(at) || close === null) continue;
    const have = newestDaily.get(r.launch_id);
    if (!have || at > have.at) newestDaily.set(r.launch_id, { at, close });
  }
  for (const [id, c] of newestDaily) out.set(id, { marketCapEth: c.close, change24h: 0 });

  return out;
}
