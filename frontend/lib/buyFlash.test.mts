// Run: cd frontend && npx tsx lib/buyFlash.test.mts
import { buyEthOf, type FlashLaunch, type FlashSwapRow } from "./buyFlash.js";
import { PREVIEW_LAUNCH_A as A, PREVIEW_SWAPS_A as SWAPS } from "./v2/previewFixture.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

// Robinhood Chain's WETH (config/chains.ts). Launch A's token sorts above it, so V1's address rule would call the
// token "token1", which happens to be the V4 pool's order too: exactly the case where V1's sign rule flips.
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
const v2A: FlashLaunch = { id: A.id, token_address: A.token_address, version: 2, token_is_currency0: A.token_is_currency0 };
const row = (s: (typeof SWAPS)[number]): FlashSwapRow => ({ launch_id: A.id, amount0: s.amount0, amount1: s.amount1, is_fee_liquidation: s.is_fee_liquidation, volume_eth: s.volume_eth });

// --- V2: the trader's deltas -----------------------------------------------------------------------------------
const buys = SWAPS.filter((s) => BigInt(s.amount1) > 0n);
const sell = SWAPS.find((s) => BigInt(s.amount1) < 0n)!;
check("every V2 buy of the fixture flashes, with its gross ETH (volume_eth)", buys.length === 6 && buys.every((s) => buyEthOf(row(s), v2A, WETH) === s.volume_eth));
check("the V2 sell does not flash", buyEthOf(row(sell), v2A, WETH) === null);
check("read with V1's rules that sell would have flashed as a buy (the bug this guards)",
  buyEthOf(row(sell), { ...v2A, version: 1 }, WETH) !== null);
check("a V2 buy the indexer could not price (volume_eth null) does not flash", buyEthOf({ ...row(buys[0]), volume_eth: null }, v2A, WETH) === null);
check("PostgREST's numeric as a string is read", buyEthOf({ ...row(buys[0]), volume_eth: "0.01" }, v2A, WETH) === 0.01);
check("a V2 buy-back (fee liquidation) does not flash", buyEthOf({ ...row(buys[0]), is_fee_liquidation: true }, v2A, WETH) === null);
check("a V2 launch row without token_is_currency0 does not flash", buyEthOf(row(buys[0]), { ...v2A, token_is_currency0: null }, WETH) === null);
{
  // A USDG pair with the token as currency0: the buy is a positive amount0, whatever WETH's address is.
  const usdgLaunch: FlashLaunch = { id: 9, token_address: "0xffff000000000000000000000000000000000001", version: 2, token_is_currency0: true };
  const usdgBuy: FlashSwapRow = { launch_id: 9, amount0: "5000000000000000000000", amount1: "-99000000", volume_eth: 0.03 };
  const usdgSell: FlashSwapRow = { launch_id: 9, amount0: "-5000000000000000000000", amount1: "98000000", volume_eth: 0.03 };
  check("a currency0 token in a USDG pair: buy flashes with volume_eth, sell does not", buyEthOf(usdgBuy, usdgLaunch, WETH) === 0.03 && buyEthOf(usdgSell, usdgLaunch, WETH) === null);
}

// --- V1: the pool's deltas, unchanged ----------------------------------------------------------------------------
{
  const below: FlashLaunch = { id: 1, token_address: "0x0000000000000000000000000000000000000001", version: 1, token_is_currency0: null };
  const above: FlashLaunch = { id: 2, token_address: "0xffff000000000000000000000000000000000001" };
  // Token as token0: the pool sends tokens out (amount0 < 0) and takes WETH in (amount1 > 0).
  check("V1 buy, token0: pays the WETH amount", buyEthOf({ launch_id: 1, amount0: "-1000", amount1: "20000000000000000" }, below, WETH) === 0.02);
  check("V1 sell, token0: no flash", buyEthOf({ launch_id: 1, amount0: "1000", amount1: "-20000000000000000" }, below, WETH) === null);
  check("V1 buy, token1 (a row without a version column is V1)", buyEthOf({ launch_id: 2, amount0: "30000000000000000", amount1: "-1000" }, above, WETH) === 0.03);
  check("V1 fee liquidation: no flash", buyEthOf({ launch_id: 2, amount0: "30000000000000000", amount1: "-1000", is_fee_liquidation: true }, above, WETH) === null);
}

console.log(failures === 0 ? "\nAll buy-flash checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
