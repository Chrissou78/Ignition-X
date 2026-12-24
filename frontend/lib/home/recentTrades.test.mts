// Run: npx tsx lib/home/recentTrades.test.mts
import { mapRecentTrade, meetsSize, type RecentSwapRow } from "./recentTrades.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
const base = { tx_hash: "0xt", timestamp: "2026-10-14T00:00:00Z", block_number: "10", log_index: 3, launch_id: 1 };

// First generation, token sorts before WETH: amount0 = token, amount1 = WETH (pool deltas). Pool sent tokens out -> buy.
const v1Buy: RecentSwapRow = { ...base, wallet: "0xA", amount0: "-1000000000000000000", amount1: "2000000000000000000",
  launches: { token_address: "0x0000000000000000000000000000000000000001", symbol: "ONE", version: 1, token_is_currency0: null, pair_decimals: null } };
const t1 = mapRecentTrade(v1Buy, WETH);
check("v1 buy side", t1?.side === "buy");
check("v1 value is the WETH leg", t1?.valueEth === 2, String(t1?.valueEth));
check("key is tx:log", t1?.key === "0xt:3");

// Token sorts after WETH: amount0 = WETH, amount1 = token. Pool received tokens -> sell.
const v1Sell: RecentSwapRow = { ...base, wallet: "0xB", amount0: "-500000000000000000", amount1: "7",
  launches: { token_address: "0xFFfFfFffFFfffFFfFfFFFFFffFFFffffFfFFFfF", symbol: "FF", version: 1, token_is_currency0: null, pair_decimals: null } };
const t2 = mapRecentTrade(v1Sell, WETH);
check("v1 sell side (token after WETH)", t2?.side === "sell");
check("v1 sell value", t2?.valueEth === 0.5, String(t2?.valueEth));

// Pair launch (V4 swapper deltas): token positive = buy. Value from volume_eth.
const v2Buy: RecentSwapRow = { ...base, wallet: "0xC", amount0: "1000", amount1: "-1000000", volume_eth: "0.25",
  launches: { token_address: "0x00000000000000000000000000000000000000A3", symbol: "PAIR", version: 2, token_is_currency0: true, pair_decimals: 6 } };
const t3 = mapRecentTrade(v2Buy, WETH);
check("v2 buy side", t3?.side === "buy");
check("v2 value present", t3 !== null && t3.valueEth !== null && t3.valueEth > 0, String(t3?.valueEth));

check("no wallet (buy-back) is not a trade", mapRecentTrade({ ...v1Buy, wallet: null }, WETH) === null);
check("fee liquidation is not a trade", mapRecentTrade({ ...v1Buy, is_fee_liquidation: true }, WETH) === null);
check("missing launch is not a trade", mapRecentTrade({ ...v1Buy, launches: null }, WETH) === null);

check("any size always", meetsSize({ ...t1!, valueEth: null }, "any", undefined));
check("$100 with price", meetsSize({ ...t1!, valueEth: 0.05 }, "100", 2500)); // $125
check("under $100", !meetsSize({ ...t1!, valueEth: 0.03 }, "100", 2500)); // $75
check("$1k", meetsSize({ ...t1!, valueEth: 0.5 }, "1000", 2500)); // $1,250
check("unknown value hidden by a size filter", !meetsSize({ ...t1!, valueEth: null }, "100", 2500));
check("no ETH price hides sized trades", !meetsSize({ ...t1!, valueEth: 10 }, "100", undefined));

if (failures > 0) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log("recentTrades: all ok");
