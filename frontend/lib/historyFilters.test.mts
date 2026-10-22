// Run: npx tsx lib/historyFilters.test.mts
import { burnsFilter, candlesFilter, parseAdminChainSlug, requireChainRowId, rewardEventsFilter, swapsByPoolFilter, swapsFilter } from "./historyFilters.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

check("swaps: chain, launch, no fee liquidations", same(swapsFilter(2, 7), { chain_id: 2, launch_id: 7, is_fee_liquidation: false }));
check("swaps by pool: checksummed and chain scoped",
  same(swapsByPoolFilter(2, "0x5c5c7264aee5be47fc2ec4ac2b5db475e8ae5342"), { chain_id: 2, pool_address: "0x5c5c7264AeE5bE47FC2ec4Ac2b5Db475e8ae5342" }));
check("burns: chain and launch", same(burnsFilter(3, 9), { chain_id: 3, launch_id: 9 }));
check("candles: chain, launch, interval", same(candlesFilter(2, 5, "1h"), { chain_id: 2, launch_id: 5, interval: "1h" }));
check("reward events (V1): no dest key", same(rewardEventsFilter(2, 5), { chain_id: 2, launch_id: 5 }));
check("reward events (V2): dest 0 kept", same(rewardEventsFilter(2, 5, 0), { chain_id: 2, launch_id: 5, dest: 0 }));
check("two chains never share a filter", !same(swapsFilter(1, 7), swapsFilter(2, 7)));
check("chain row id passes through", requireChainRowId(2, "robinhood") === 2);
let threw = false;
try { requireChainRowId(undefined, "robinhood"); } catch { threw = true; }
check("missing chain row id throws (never an unscoped query)", threw);

const live = ["robinhood", "base"];
check("admin chain filter: absent means every chain", same(parseAdminChainSlug(undefined, live), { ok: true, slug: undefined }));
check("admin chain filter: all means every chain", same(parseAdminChainSlug("all", live), { ok: true, slug: undefined }));
check("admin chain filter: a live slug passes", same(parseAdminChainSlug("base", live), { ok: true, slug: "base" }));
check("admin chain filter: an unknown slug is refused", same(parseAdminChainSlug("nope", live), { ok: false }));
check("admin chain filter: a non-string is refused", same(parseAdminChainSlug(2, live), { ok: false }));

if (failures > 0) { console.log(`${failures} failed`); process.exit(1); }
console.log("all passed");
