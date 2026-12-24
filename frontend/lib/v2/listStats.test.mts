import { mapV2ListStats, V2_LIST_HOURLY_WINDOW_MS, type V2CandleDbRow } from "./listStats.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

const now = Date.parse("2026-10-09T12:30:00.000Z");
const H = 3_600_000;
const at = (hoursAgo: number) => new Date(Math.floor(now / H) * H - hoursAgo * H).toISOString();
const row = (launch_id: number, hoursAgo: number, close: number | string): V2CandleDbRow => ({ launch_id, bucket_start: at(hoursAgo), close });

// Launch 1: price 10 -> 12 over the day. Closes: 30h ago 10, 25h ago 10.5 (the newest bucket that ended 24h+ ago is
// the 25h-ago one, which ended 24h before the current hour start, and that is before "now - 24h" at 12:30), 3h ago 11.5, 0h ago 12.
const hourly = [row(1, 0, 12), row(1, 3, "11.5"), row(1, 25, 10.5), row(1, 30, 10), row(2, 2, 5)];
const m = mapV2ListStats(hourly, [], now);
check("latest close is the market cap in ETH", m.get(1)?.marketCapEth === 12);
check("change is against the newest close that ended at least 24h ago", Math.abs((m.get(1)?.change24h ?? 0) - ((12 - 10.5) / 10.5) * 100) < 1e-9, String(m.get(1)?.change24h));
check("a launch with no close that old has no change yet (not 0)", m.get(2)?.marketCapEth === 5 && m.get(2)?.change24h === null);
const sorted = (x: Map<number, unknown>) => JSON.stringify([...x].sort((a, b) => a[0] - b[0]));
check("rows in any order give the same answer", sorted(mapV2ListStats([...hourly].reverse(), [], now)) === sorted(m));
check("string closes (numeric columns arrive as text) are read", mapV2ListStats([row(3, 1, "0.25")], [], now).get(3)?.marketCapEth === 0.25);

// The bucket that ended exactly 24h ago counts; one ending a moment later does not.
const exact = mapV2ListStats([row(4, 0, 20), { launch_id: 4, bucket_start: new Date(now - 25 * H).toISOString(), close: 10 }], [], now);
check("a bucket that ended exactly 24h ago is the baseline", exact.get(4)?.change24h === 100, String(exact.get(4)?.change24h));
const notYet = mapV2ListStats([row(5, 0, 20), { launch_id: 5, bucket_start: new Date(now - 25 * H + 1).toISOString(), close: 10 }], [], now);
check("a bucket that ends after 24h ago is not", notYet.get(5)?.change24h === null);

check("a zero baseline gives no change rather than infinity", mapV2ListStats([row(6, 0, 3), row(6, 30, 0)], [], now).get(6)?.change24h === null);
check("a fall is negative", (mapV2ListStats([row(7, 0, 5), row(7, 30, 10)], [], now).get(7)?.change24h ?? 0) === -50);

// A launch quiet for the whole window keeps its last daily close, unchanged.
const quiet = mapV2ListStats([], [row(8, 100, 7), row(8, 200, 3), row(1, 0, 99)], now);
check("a quiet launch falls back to its newest daily close with no change", quiet.get(8)?.marketCapEth === 7 && quiet.get(8)?.change24h === 0);
check("a daily row never overrides an hourly result", mapV2ListStats(hourly, [row(1, 0, 99)], now).get(1)?.marketCapEth === 12);
check("a launch with no candles has no entry", !mapV2ListStats(hourly, [], now).has(9));
check("junk rows are ignored", mapV2ListStats([{ launch_id: 10, bucket_start: "nope", close: 1 }, { launch_id: 10, bucket_start: at(0), close: "x" }], [], now).size === 0);
check("the hourly window is two days", V2_LIST_HOURLY_WINDOW_MS === 48 * H);

// A launch younger than a day measures from its first candle's open (its first traded price).
const youngRows: V2CandleDbRow[] = [{ ...row(11, 0, 30), open: 25 }, { ...row(11, 5, 12), open: 10 }];
const young = mapV2ListStats(youngRows, [], now, new Map([[11, now - 6 * H]]));
check("a launch under a day old shows its change since its first price", young.get(11)?.change24h === 200, String(young.get(11)?.change24h));
check("without its launch time the same rows still have no change", mapV2ListStats(youngRows, [], now).get(11)?.change24h === null);
check("a launch older than a day never measures from an in-window open", mapV2ListStats(youngRows, [], now, new Map([[11, now - 40 * H]])).get(11)?.change24h === null);
check("a 24h-old close still wins for a launch that has one", mapV2ListStats([...hourly, { ...row(1, 30, 10), open: 1 }], [], now, new Map([[1, now - 31 * H]])).get(1)?.change24h === m.get(1)?.change24h);
check("a missing open gives no change rather than a wrong one", mapV2ListStats([row(12, 0, 30)], [], now, new Map([[12, now - H]])).get(12)?.change24h === null);

console.log(failures === 0 ? "\nAll V2 list stats checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
