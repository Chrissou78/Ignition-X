import { tickToPrice } from "@/lib/uniswapMath";

export const TICK_LOWER_BELOW = -206800;
export const TICK_UPPER_BELOW = -46000;
export const TICK_LOWER_ABOVE = 46000;
export const TICK_UPPER_ABOVE = 206800;
export const PROJECT_SUPPLY = 1_000_000_000;

// Graduation is virtual: there's no on-chain migration event, the LP position
// is live and tradeable from launch. Net ETH collected crossing this
// threshold is simply the point we (the frontend) declare "graduated" — the
// tick bounds above are calibrated so this coincides with ~80% of
// PROJECT_SUPPLY sold, leaving ~20% still in the LP past this point.
export const GRADUATION_ETH_THRESHOLD = 4.2;
export const GRADUATION_MARKET_CAP_ETH = 21;

// Swaps moving less WETH than this are treated as dust (bot noise, dust
// sweeps, rounding trades) on the price chart — real enough to index, too
// small to represent genuine price action, and otherwise show up as noisy
// single-trade wicks.
export const DUST_TRADE_ETH_THRESHOLD = 0.00001;

// Bonding % is defined directly off ETH collected, not tick position — this
// guarantees it hits exactly 100% at GRADUATION_ETH_THRESHOLD by definition,
// regardless of where the tick bounds happen to sit.
export function bondingPercent(ethCollected: number): number {
  const pct = (ethCollected / GRADUATION_ETH_THRESHOLD) * 100;
  return Math.min(Math.max(pct, 0), 100);
}

export function initialMarketCapWeth(projectTokenIsToken0: boolean): number {
  const initialTick = projectTokenIsToken0 ? TICK_LOWER_BELOW : TICK_UPPER_ABOVE;
  return tickToPrice(initialTick, projectTokenIsToken0) * PROJECT_SUPPLY;
}

// Exact single-sided Uniswap V3 concentrated-liquidity swap math for the
// bonding curve's own tick range — NOT a QuoterV2 call, since the pool this
// quotes doesn't exist yet (it's seeded by the same launch tx). The two
// branches are mirror images of the same curve (see the TICK_*_BELOW /
// TICK_*_ABOVE pairs above), verified to agree exactly and to land at ~80%
// of PROJECT_SUPPLY sold at GRADUATION_ETH_THRESHOLD (4.2 ETH), matching the
// documented graduation design.
export function previewTokensOut(ethIn: number, projectTokenIsToken0: boolean): number {
  if (!Number.isFinite(ethIn) || ethIn <= 0) return 0;

  const sqrtPrice = (tick: number) => Math.pow(1.0001, tick / 2);

  if (projectTokenIsToken0) {
    // Position starts 100% project token (token0) at the lower bound.
    // Buying adds ETH (token1) to the pool, which pushes price up linearly
    // in sqrtP: sqrtP_new = sqrtP_old + ethIn / L.
    const sqrtPa = sqrtPrice(TICK_LOWER_BELOW);
    const sqrtPb = sqrtPrice(TICK_UPPER_BELOW);
    const L = (PROJECT_SUPPLY * sqrtPa * sqrtPb) / (sqrtPb - sqrtPa);
    const sqrtPNew = Math.min(sqrtPa + ethIn / L, sqrtPb);
    return L * (1 / sqrtPa - 1 / sqrtPNew);
  }

  // Position starts 100% project token (token1) at the upper bound. Buying
  // adds ETH (token0) to the pool, which is linear in 1/sqrtP instead:
  // 1/sqrtP_new = 1/sqrtP_old + ethIn / L.
  const sqrtPa = sqrtPrice(TICK_LOWER_ABOVE);
  const sqrtPb = sqrtPrice(TICK_UPPER_ABOVE);
  const L = PROJECT_SUPPLY / (sqrtPb - sqrtPa);
  const invSqrtPNew = 1 / sqrtPb + ethIn / L;
  const sqrtPNew = Math.max(1 / invSqrtPNew, sqrtPa);
  return L * (sqrtPb - sqrtPNew);
}
