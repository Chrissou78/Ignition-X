// Reading a pair's reference pool the way LaunchFactoryV2 does, but in TypeScript and straight from the
// Uniswap V3 pool: the rehearsal and the fork tests compare what the factory did with this, so the
// expected range never comes from the contract under test. Read-only.

import { ETH_TICK_LOWER, NATIVE, RANGE_WIDTH, TWAP_WINDOW, meanTickFromCumulatives, rangeFromMeanTick, type PairEntry } from "../pairs.js";
import { sameAddress } from "./stack.js";

export const V3_ORACLE_ABI = [
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function liquidity() view returns (uint128)",
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function observe(uint32[] secondsAgos) view returns (int56[] tickCumulatives, uint160[] secondsPerLiquidityCumulativeX128s)",
];

export type OracleRange = {
  /// The range for the launched token as currency1.
  tickLower: number;
  tickUpper: number;
  /// The reference pool's 30-minute mean tick, in its own token order (0 for native ETH).
  meanTick: number;
  /// Whether the pair is the reference pool's token0 (false for native ETH).
  pairIsToken0: boolean;
};

/// The range a launch against `p` gets in block `blockTag` (the latest block when omitted): the reference
/// pool's `observe([1800, 0])` as of that block, its mean tick, and the shifted ETH range.
export async function oracleRange(ethers: any, p: PairEntry, blockTag?: number, nativeTickLower = ETH_TICK_LOWER): Promise<OracleRange> {
  if (sameAddress(p.address, NATIVE)) return { tickLower: nativeTickLower, tickUpper: nativeTickLower + RANGE_WIDTH, meanTick: 0, pairIsToken0: false };
  const pool = new ethers.Contract(p.oraclePool, V3_ORACLE_ABI, ethers.provider);
  const overrides = blockTag === undefined ? {} : { blockTag };
  const [cumulatives] = await pool.observe([TWAP_WINDOW, 0], overrides);
  const meanTick = meanTickFromCumulatives(cumulatives[0], cumulatives[1]);
  const pairIsToken0 = sameAddress(await pool.token0(overrides), p.address);
  return { ...rangeFromMeanTick(meanTick, pairIsToken0, undefined, nativeTickLower), meanTick, pairIsToken0 };
}

/// The ETH a launched token's whole supply is worth at a pool tick, from the reference pool's mean tick:
/// the price of one whole token in wei per raw pair unit, converted to ETH. `startTick` is the tick for
/// the token as currency1 (tokens per pair unit, raw); 1e27 raw units is the whole supply.
export function supplyValueEth(startTick: number, r: OracleRange): number {
  const weiPerPairRawTicks = r.pairIsToken0 ? r.meanTick : -r.meanTick;
  // wei per raw token = 1.0001^(weiPerPairRawTicks - startTick); times 1e27 raw tokens, over 1e18 wei.
  return 1.0001 ** (weiPerPairRawTicks - startTick) * 1e9;
}
