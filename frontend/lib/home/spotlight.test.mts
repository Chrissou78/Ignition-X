// Run: npx tsx lib/home/spotlight.test.mts
import { pickSpotlight, topTrending, type SpotlightLaunch } from "./spotlight.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
let id = 1;
function S(o: Partial<SpotlightLaunch>): SpotlightLaunch {
  const n = id++;
  return { id: n, name: `C${n}`, symbol: `C${n}`, token_address: `0x${n}`, block_number: String(100 + n), version: 1, pair_symbol: null,
    base_dest: null, fee_mode: "stakers", creator_tax_bps: null, marketCapUsd: 1000, timestamp: "2026-10-01T00:00:00Z", status: null,
    swapCount24h: 0, lastActivityAt: "2026-10-01T00:00:00Z", bondingPct: 0, change24h: 0, totalBurned: 0, trendingScore: 0, ...o };
}
const a = S({ swapCount24h: 50, marketCapUsd: 9000, bondingPct: 30, trendingScore: 0.2 });
const b = S({ swapCount24h: 5, marketCapUsd: 90000, bondingPct: 95, trendingScore: 0.9, status: "graduated" });
const c = S({ swapCount24h: 9, marketCapUsd: 4000, bondingPct: 70, trendingScore: 0.5 });
const all = [a, b, c];

check("hot = most trades 24h", pickSpotlight(all, "hot")?.id === a.id);
check("largest = market cap", pickSpotlight(all, "largest")?.id === b.id);
check("newest = latest block", pickSpotlight(all, "newest")?.id === c.id);
check("graduation = highest bonding not yet graduated", pickSpotlight(all, "graduation")?.id === c.id);
check("empty list", pickSpotlight([], "hot") === null);
check("hot with no trades falls back to null", pickSpotlight([S({ swapCount24h: 0 })], "hot") === null);
check("top trending by score", topTrending(all).map((x) => x.id).join(",") === [b.id, c.id, a.id].join(","));
check("top trending caps n", topTrending(all, 2).length === 2);
check("top trending skips zero score", topTrending([S({ trendingScore: 0 })]).length === 0);

if (failures > 0) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log("spotlight: all ok");
