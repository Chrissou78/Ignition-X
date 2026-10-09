// pairToEth / pairToEthTwap against a fake chain that counts every read: native ETH, a 6-decimal pair on
// either side of its reference pool, the per-block caches, a pair re-pointed at another pool and one
// disabled by the owner (reads are at the swap's block), reverts (unpriced) versus pruned state and
// transport errors (thrown), and the graduation TWAP (mean tick, rounding, liquidity floor, short history).
import type { Address } from "viem";
import { GRADUATION_TWAP_SECONDS, isPermanentPrunedStateError, isPrunedStateError, meanTick, pairToEth, pairToEthTwap, resetPairPriceCache, type PricingClient } from "./pricing.js";

let failures = 0;
const check = (n: string, c: boolean, detail = "") => { console.log(`${c ? "ok  " : "FAIL"} ${n}${!c && detail ? ` (${detail})` : ""}`); if (!c) failures++; };
const near = (a: number | null, b: number) => a !== null && Math.abs(a - b) <= Math.abs(b) * 1e-12;

const FACTORY = "0x00000000000000000000000000000000000fac70" as Address;
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73" as Address;
// USDG-like: 6 decimals, an address below WETH so it is token0 of its pool.
const LOW = "0x0000000000000000000000000000000000001111" as Address;
// The same kind of token with an address above WETH, so it is token1 of its pool.
const HIGH = "0xfFfFfFFFfFFFFfFFFfFfffFfFFFFfFFFfFFF2222" as Address;
const POOL_LOW = "0x000000000000000000000000000000000000a001" as Address;
const POOL_LOW_2 = "0x000000000000000000000000000000000000a003" as Address;
const POOL_HIGH = "0x000000000000000000000000000000000000a002" as Address;
const TICK = -200_000;
const TICK_HIGH = 200_000;
const TICK_LOW_2 = -190_000;
const MEAN_LOW = -200_400; // the TWAP sits away from the spot, as after a one-block push

type PoolState = { token0: Address; token1: Address; tick: number; mean: number; liquidity: bigint };
type Options = {
  /** The pair config's reference pool for LOW at a block (re-pointing and disabling). */
  lowPoolAt?: (block: bigint) => Address;
  minLiquidity?: bigint;
  fail?: (fn: string, block?: bigint) => Error | null;
};

function fakeClient(opts: Options = {}) {
  const calls: string[] = [];
  const pools: Record<string, PoolState> = {
    [POOL_LOW.toLowerCase()]: { token0: LOW, token1: WETH, tick: TICK, mean: MEAN_LOW, liquidity: 10n ** 18n },
    [POOL_LOW_2.toLowerCase()]: { token0: LOW, token1: WETH, tick: TICK_LOW_2, mean: TICK_LOW_2, liquidity: 10n ** 18n },
    [POOL_HIGH.toLowerCase()]: { token0: WETH, token1: HIGH, tick: TICK_HIGH, mean: TICK_HIGH, liquidity: 10n ** 18n },
  };
  const decimals: Record<string, number> = { [WETH.toLowerCase()]: 18, [LOW.toLowerCase()]: 6, [HIGH.toLowerCase()]: 6 };
  const client: PricingClient = {
    async readContract({ address, functionName, args, blockNumber }) {
      calls.push(`${functionName}@${address}${blockNumber !== undefined ? `#${blockNumber}` : ""}`);
      const err = opts.fail?.(functionName, blockNumber);
      if (err) throw err;
      const a = address.toLowerCase();
      if (functionName === "pairConfig") {
        const pair = String(args![0]).toLowerCase();
        const pool = pair === LOW.toLowerCase() ? (opts.lowPoolAt?.(blockNumber!) ?? POOL_LOW) : POOL_HIGH;
        return { enabled: BigInt(pool) !== 0n, decimals: 6, tickSpacing: 200, oraclePool: pool, minOracleLiquidity: opts.minLiquidity ?? 1n };
      }
      const p = pools[a];
      if (functionName === "token0") return p.token0;
      if (functionName === "token1") return p.token1;
      if (functionName === "slot0") return [0n, p.tick, 0, 0, 0, 0, true];
      if (functionName === "liquidity") return p.liquidity;
      if (functionName === "observe") {
        const [then, now] = args![0] as number[];
        // Cumulatives consistent with a constant mean tick over the window.
        const base = 1_000_000_000n;
        return [[base + BigInt(p.mean) * BigInt(-then), base + BigInt(p.mean) * BigInt(-now)], [0n, 0n]];
      }
      if (functionName === "decimals") return decimals[a];
      throw new Error(`unexpected read ${functionName}`);
    },
  };
  return { client, calls };
}

const lowAt = (tick: number) => Math.pow(1.0001, tick) * 1e-12;
const reverted = () => Object.assign(new Error('The contract function "observe" reverted with the following reason:\nOLD'), { shortMessage: "execution reverted: OLD" });
const pruned = () => Object.assign(new Error("missing trie node 1234abcd (path ) state 0x... is not available"), { details: "missing trie node" });

// Silence and count the once-per-pair "unpriced" warnings.
const warnings: string[] = [];
const warn = console.warn;
console.warn = (...a: unknown[]) => { warnings.push(a.map(String).join(" ")); };

// ---- Spot, orientation, caches ----
resetPairPriceCache();
{
  const { client, calls } = fakeClient();
  check("native ETH is exactly 1 (spot and TWAP) and reads nothing",
    (await pairToEth(client, "0x0000000000000000000000000000000000000000", 5n, FACTORY)) === 1 &&
    (await pairToEthTwap(client, "0x0000000000000000000000000000000000000000", 5n, FACTORY)) === 1 && calls.length === 0);

  const low = await pairToEth(client, LOW, 100n, FACTORY);
  check("pair as token0 of its reference pool: 1.0001^T x 10^(6-18) ETH per whole token", near(low, lowAt(TICK)), `${low}`);
  check("the pair config is read AT THE BLOCK", calls.includes(`pairConfig@${FACTORY}#100`));
  check("slot0 is read at the block", calls.includes(`slot0@${POOL_LOW}#100`));

  const high = await pairToEth(client, HIGH, 100n, FACTORY);
  check("pair as token1 gives the inverse: 1.0001^-T x 10^(6-18)", near(high, (1 / Math.pow(1.0001, TICK_HIGH)) * 1e-12), `${high}`);

  const before = calls.length;
  const again = await pairToEth(client, LOW, 100n, FACTORY);
  check("a second call for the same pair and block is a cache hit (no reads)", again === low && calls.length === before);

  await pairToEth(client, LOW, 101n, FACTORY);
  const newReads = calls.slice(before);
  check("another block re-reads the pair config and slot0 only (the pool's tokens and decimals are cached per pool)",
    newReads.length === 2 && newReads.includes(`pairConfig@${FACTORY}#101`) && newReads.includes(`slot0@${POOL_LOW}#101`), newReads.join());
}

// ---- Re-pointed and disabled pairs ----
resetPairPriceCache();
{
  // The owner re-points LOW at a new pool from block 200, and disables it (oraclePool zero) from block 300.
  const lowPoolAt = (b: bigint) => (b < 200n ? POOL_LOW : b < 300n ? POOL_LOW_2 : ("0x0000000000000000000000000000000000000000" as Address));
  const { client } = fakeClient({ lowPoolAt });
  warnings.length = 0;
  const later = await pairToEth(client, LOW, 250n, FACTORY);
  const earlier = await pairToEth(client, LOW, 150n, FACTORY);
  check("re-pointed pair: a later swap is valued against the new pool", near(later, lowAt(TICK_LOW_2)), `${later}`);
  check("re-pointed pair: history is still valued against the pool that was the reference then", near(earlier, lowAt(TICK)), `${earlier}`);
  const disabled = await pairToEth(client, LOW, 350n, FACTORY);
  const disabledAgain = await pairToEth(client, LOW, 351n, FACTORY);
  check("disabled pair (oraclePool zero): unpriced, no throw", disabled === null && disabledAgain === null);
  check("disabled pair: its TWAP is unpriced too", (await pairToEthTwap(client, LOW, 350n, FACTORY)) === null);
  check("the unpriced pair is logged once, not per swap", warnings.filter((w) => w.includes(LOW) && w.includes("spot")).length === 1, warnings.join(" / "));
  check("a pair priced before it was disabled keeps those prices", near(await pairToEth(client, LOW, 150n, FACTORY), lowAt(TICK)));
}

// ---- Failures: revert = unpriced; pruned state and transport = thrown, not cached ----
resetPairPriceCache();
{
  let mode: "revert" | "pruned" | "network" | "ok" = "revert";
  const { client } = fakeClient({
    fail: (fn) => (fn !== "slot0" || mode === "ok" ? null : mode === "revert" ? reverted() : mode === "pruned" ? pruned() : new Error("fetch failed: ECONNRESET")),
  });
  check("a reverting reference read is unpriced (null), not an error", (await pairToEth(client, LOW, 7n, FACTORY)) === null);
  mode = "pruned";
  let prunedErr: unknown = null;
  try { await pairToEth(client, LOW, 8n, FACTORY); } catch (e) { prunedErr = e; }
  check("a pruned-state read (non-archive node) throws, and isPrunedStateError recognises it", prunedErr !== null && isPrunedStateError(prunedErr));
  mode = "network";
  let netErr: unknown = null;
  try { await pairToEth(client, LOW, 9n, FACTORY); } catch (e) { netErr = e; }
  check("a transport failure throws (the pass retries) and is not taken for pruning", netErr !== null && !isPrunedStateError(netErr));
  mode = "ok";
  check("a thrown read is not cached: the retry prices it", near(await pairToEth(client, LOW, 9n, FACTORY), lowAt(TICK)));
  check("isPrunedStateError: other phrasings", isPrunedStateError(new Error("header not found")) && isPrunedStateError({ details: "historical state 0xabc is not available" }) && !isPrunedStateError(new Error("execution reverted")));
  // The live indexer gives up on a range at once only for state that is gone for good; "header not found" is
  // usually a lagging backend near the head and keeps the retry rule (guardV2Pass in ingest.ts).
  check("isPermanentPrunedStateError: missing trie node and historical state yes, header not found and transport errors no",
    isPermanentPrunedStateError(prunedErr) && isPermanentPrunedStateError({ cause: { details: "historical state 0xabc is not available" } }) &&
    !isPermanentPrunedStateError(new Error("header not found")) && !isPermanentPrunedStateError(netErr) && !isPermanentPrunedStateError(new Error("execution reverted")));
}

// ---- Graduation TWAP ----
resetPairPriceCache();
{
  const { client, calls } = fakeClient();
  const spot = await pairToEth(client, LOW, 400n, FACTORY);
  const twap = await pairToEthTwap(client, LOW, 400n, FACTORY);
  check("TWAP and spot diverge after a push: the TWAP is the mean tick's price", near(twap, lowAt(MEAN_LOW)) && near(spot, lowAt(TICK)) && twap !== spot, `${twap} vs ${spot}`);
  check(`observe is asked for [${GRADUATION_TWAP_SECONDS}, 0] at the block, and liquidity at the block`, calls.includes(`observe@${POOL_LOW}#400`) && calls.includes(`liquidity@${POOL_LOW}#400`) && GRADUATION_TWAP_SECONDS === 300);
  check("meanTick rounds toward negative infinity, as LaunchFactoryV2._meanTick does", meanTick(0n, -301n, 300) === -2 && meanTick(0n, -300n, 300) === -1 && meanTick(0n, 301n, 300) === 1 && meanTick(0n, 599n, 300) === 1);
}
resetPairPriceCache();
{
  const { client } = fakeClient({ minLiquidity: 10n ** 19n });
  check("a pool thinner than the pair's minOracleLiquidity: no graduation price", (await pairToEthTwap(client, LOW, 400n, FACTORY)) === null);
  check("its spot price is still there for candles", near(await pairToEth(client, LOW, 400n, FACTORY), lowAt(TICK)));
}
resetPairPriceCache();
{
  const { client } = fakeClient({ fail: (fn) => (fn === "observe" ? reverted() : null) });
  check("observe reverting (not enough history): no graduation price", (await pairToEthTwap(client, LOW, 400n, FACTORY)) === null);
}

console.warn = warn;
console.log(failures === 0 ? "\npricing: all checks passed" : `\npricing: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
