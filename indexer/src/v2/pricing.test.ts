// pairToEth against a fake client: native ETH, a 6-decimal pair on either side of its reference pool,
// and the per-pair / per-block caches (the fake counts every read).
import type { Address } from "viem";
import { pairToEth, resetPairPriceCache, type PricingClient } from "./pricing.js";

let failures = 0;
const check = (n: string, c: boolean, detail = "") => { console.log(`${c ? "ok  " : "FAIL"} ${n}${!c && detail ? ` (${detail})` : ""}`); if (!c) failures++; };
const near = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 1e-12;

const FACTORY = "0x00000000000000000000000000000000000fac70" as Address;
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73" as Address;
// USDG-like: 6 decimals, an address below WETH so it is token0 of its pool.
const LOW = "0x0000000000000000000000000000000000001111" as Address;
// The same kind of token with an address above WETH, so it is token1 of its pool.
const HIGH = "0xfFfFfFFFfFFFFfFFFfFfffFfFFFFfFFFfFFF2222" as Address;
const POOL_LOW = "0x000000000000000000000000000000000000a001" as Address;
const POOL_HIGH = "0x000000000000000000000000000000000000a002" as Address;
const TICK = -200_000;
const TICK_HIGH = 200_000;

function fakeClient() {
  const calls: string[] = [];
  const pools: Record<string, { token0: Address; token1: Address; tick: number }> = {
    [POOL_LOW.toLowerCase()]: { token0: LOW, token1: WETH, tick: TICK },
    [POOL_HIGH.toLowerCase()]: { token0: WETH, token1: HIGH, tick: TICK_HIGH },
  };
  const decimals: Record<string, number> = { [WETH.toLowerCase()]: 18, [LOW.toLowerCase()]: 6, [HIGH.toLowerCase()]: 6 };
  const client: PricingClient = {
    async readContract({ address, functionName, args, blockNumber }) {
      calls.push(`${functionName}@${address}${blockNumber !== undefined ? `#${blockNumber}` : ""}`);
      const a = address.toLowerCase();
      if (functionName === "pairConfig") {
        const pair = String(args![0]).toLowerCase();
        return { enabled: true, decimals: 6, tickSpacing: 200, oraclePool: pair === LOW.toLowerCase() ? POOL_LOW : POOL_HIGH, minOracleLiquidity: 1n };
      }
      if (functionName === "token0") return pools[a].token0;
      if (functionName === "token1") return pools[a].token1;
      if (functionName === "slot0") return [0n, pools[a].tick, 0, 0, 0, 0, true];
      if (functionName === "decimals") return decimals[a];
      throw new Error(`unexpected read ${functionName}`);
    },
  };
  return { client, calls };
}

resetPairPriceCache();
const { client, calls } = fakeClient();

check("native ETH is exactly 1 and reads nothing", (await pairToEth(client, "0x0000000000000000000000000000000000000000", 5n, FACTORY)) === 1 && calls.length === 0);

const low = await pairToEth(client, LOW, 100n, FACTORY);
const expectedLow = Math.pow(1.0001, TICK) * 1e-12;
check("pair as token0 of its reference pool: 1.0001^T x 10^(6-18) ETH per whole token", near(low, expectedLow), `${low} vs ${expectedLow}`);
check("the reference pool comes from the factory's pairConfig", calls.includes(`pairConfig@${FACTORY}`));
check("slot0 is read at the requested block", calls.includes(`slot0@${POOL_LOW}#100`));

const high = await pairToEth(client, HIGH, 100n, FACTORY);
const expectedHigh = (1 / Math.pow(1.0001, TICK_HIGH)) * 1e-12;
check("pair as token1 gives the inverse: 1.0001^-T x 10^(6-18)", near(high, expectedHigh), `${high} vs ${expectedHigh}`);

const before = calls.length;
const again = await pairToEth(client, LOW, 100n, FACTORY);
check("a second call for the same pair and block is a cache hit (no reads)", again === low && calls.length === before);

const nextBlock = await pairToEth(client, LOW, 101n, FACTORY);
const newReads = calls.slice(before);
check("another block re-reads only slot0 (the reference pool and decimals are cached per pair)", nextBlock === low && newReads.length === 1 && newReads[0] === `slot0@${POOL_LOW}#101`);

// A failed read is not cached: the next pass must be able to try again.
resetPairPriceCache();
let fail = true;
const flaky: PricingClient = {
  async readContract(a) {
    if (fail) throw new Error("rpc down");
    return client.readContract(a);
  },
};
let threw = false;
try { await pairToEth(flaky, LOW, 7n, FACTORY); } catch { threw = true; }
fail = false;
check("a failed read throws and is not cached", threw && near(await pairToEth(flaky, LOW, 7n, FACTORY), expectedLow));

console.log(failures === 0 ? "\npricing: all checks passed" : `\npricing: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
