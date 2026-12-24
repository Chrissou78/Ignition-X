// Run: npx tsx lib/home/filterLaunches.test.mts
import { filterLaunches, boardPairs, pairOf, type BoardLaunch } from "./filterLaunches.js";
import { DEFAULT_BOARD_PARAMS } from "./boardParams.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

const NOW = Date.parse("2026-10-14T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString();
let nextId = 1;
function L(over: Partial<BoardLaunch>): BoardLaunch {
  const id = nextId++;
  return {
    id, name: `Coin ${id}`, symbol: `C${id}`, token_address: `0x${String(id).padStart(40, "0")}`, block_number: String(1000 + id),
    version: 1, pair_symbol: null, base_dest: null, fee_mode: "stakers", creator_tax_bps: null,
    marketCapUsd: 5000, timestamp: hoursAgo(48), status: null, swapCount24h: 0,
    lastActivityAt: hoursAgo(1), bondingPct: 10, change24h: 0, totalBurned: 0, ...over,
  };
}

const eth1 = L({ name: "Alpha", symbol: "ALP", marketCapUsd: 50_000, swapCount24h: 9, bondingPct: 40, change24h: 5, totalBurned: 10 });
const usdg = L({ version: 2, pair_symbol: "USDG", base_dest: 2, fee_mode: null, creator_tax_bps: 300, marketCapUsd: 200_000, swapCount24h: 3, timestamp: hoursAgo(2), status: "new", totalBurned: 900 });
const cb = L({ version: 2, pair_symbol: "cbBTC", base_dest: 1, fee_mode: null, creator_tax_bps: 0, marketCapUsd: 8_000, status: "graduating", timestamp: hoursAgo(24 * 10), change24h: -3 });
const old = L({ marketCapUsd: null, status: "graduated", timestamp: hoursAgo(24 * 40), lastActivityAt: hoursAgo(100) });
const all = [eth1, usdg, cb, old];
const ids = (xs: BoardLaunch[]) => xs.map((x) => x.id).join(",");
const P = (o: Partial<typeof DEFAULT_BOARD_PARAMS>) => ({ ...DEFAULT_BOARD_PARAMS, ...o });

check("pairOf: first-generation launch is ETH", pairOf(eth1) === "ETH");
check("pairOf: pair symbol", pairOf(usdg) === "USDG");
check("pairOf: missing pair symbol on a pair launch is ETH", pairOf(L({ version: 2, pair_symbol: null })) === "ETH");
check("boardPairs: ETH first then alphabetical", boardPairs(all).join(",") === "ETH,cbBTC,USDG", boardPairs(all).join(","));

check("trending sorts by trades 24h", ids(filterLaunches(all, P({ tab: "trending" }), NOW)) === ids([eth1, usdg, cb, old]));
check("new tab", ids(filterLaunches(all, P({ tab: "new" }), NOW)) === ids([usdg]));
check("near graduation tab", ids(filterLaunches(all, P({ tab: "graduating" }), NOW)) === ids([cb]));
check("graduated tab", ids(filterLaunches(all, P({ tab: "graduated" }), NOW)) === ids([old]));
check("all tab sorts by last activity", ids(filterLaunches(all, P({ tab: "all" }), NOW))[0] === String(eth1.id));

check("pair filter", ids(filterLaunches(all, P({ tab: "all", pair: "USDG" }), NOW)) === ids([usdg]));
check("pair filter ETH keeps first-generation coins", ids(filterLaunches(all, P({ tab: "all", pair: "ETH" }), NOW)).split(",").sort().join(",") === [eth1.id, old.id].sort().join(","));
check("fee filter burn", ids(filterLaunches(all, P({ tab: "all", fee: "burn" }), NOW)) === ids([usdg]));
check("fee filter creator", ids(filterLaunches(all, P({ tab: "all", fee: "creator" }), NOW)) === ids([cb]));
check("fee filter stakers (fee_mode)", ids(filterLaunches(all, P({ tab: "all", fee: "stakers" }), NOW)).split(",").sort().join(",") === [eth1.id, old.id].sort().join(","));
check("tax filter taxed", ids(filterLaunches(all, P({ tab: "all", tax: "taxed" }), NOW)) === ids([usdg]));
check("tax filter none", !filterLaunches(all, P({ tab: "all", tax: "none" }), NOW).includes(usdg));
check("mc under 10k excludes unknown cap", ids(filterLaunches(all, P({ tab: "all", mc: "lt10k" }), NOW)) === ids([cb]));
check("mc 10k-100k", ids(filterLaunches(all, P({ tab: "all", mc: "10k-100k" }), NOW)) === ids([eth1]));
check("mc over 100k", ids(filterLaunches(all, P({ tab: "all", mc: "gt100k" }), NOW)) === ids([usdg]));
check("launched 24h", ids(filterLaunches(all, P({ tab: "all", age: "24h" }), NOW)) === ids([usdg]));
check("launched 30d excludes the 40-day coin", !filterLaunches(all, P({ tab: "all", age: "30d" }), NOW).includes(old));
check("search by name", ids(filterLaunches(all, P({ tab: "all", q: "alp" }), NOW)) === ids([eth1]));
check("search by address", ids(filterLaunches(all, P({ tab: "all", q: usdg.token_address.slice(-6) }), NOW)) === ids([usdg]));

const troll = L({ name: "TrollCat", symbol: "TROLLCAT" });
check("search is trimmed where matched", filterLaunches([troll], P({ tab: "all", q: "  tro  " }), NOW).length === 1);
check("search with an inner space matches only if the text has it", filterLaunches([troll], P({ tab: "all", q: "tro x" }), NOW).length === 0);
check("blank search matches everything", filterLaunches([troll], P({ tab: "all", q: "   " }), NOW).length === 1);

const sorted = (sort: typeof DEFAULT_BOARD_PARAMS.sort) => ids(filterLaunches([eth1, usdg, cb], P({ tab: "new", sort }), NOW).length ? filterLaunches([eth1, usdg, cb].map((x) => ({ ...x, status: "new" as const })), P({ tab: "new", sort }), NOW) : []);
check("sort mc", sorted("mc") === ids([usdg, eth1, cb]));
check("sort bonding", sorted("bonding").startsWith(String(eth1.id)));
check("sort change", sorted("change") === ids([eth1, usdg, cb]));
check("sort burned", sorted("burned") === ids([usdg, eth1, cb]));
check("sort age newest first (block order)", sorted("age") === ids([cb, usdg, eth1]));

check("does not mutate input", ids(all) === ids([eth1, usdg, cb, old]));

if (failures > 0) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log("filterLaunches: all ok");
