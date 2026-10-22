import { tickToPrice } from "@/lib/uniswapMath";
import { chainConstants } from "../config/chainConstants";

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
//
// This is Robinhood's value (config/chainConstants.ts holds it per chain) and the platform default. The V1 maths below
// (bondingPercent, tokensRemainingToGraduation) only ever run on Robinhood, so they keep using it directly; V2 and the
// calculator ask graduationThreshold(slug).
export const GRADUATION_ETH_THRESHOLD: number = chainConstants("robinhood").graduationNative ?? 4.2;

/** The graduation threshold, in the chain's native currency, for a chain slug: its own value, else the default. */
export function graduationThreshold(slug: string): number {
  return chainConstants(slug).graduationNative ?? GRADUATION_ETH_THRESHOLD;
}

// Swaps moving less WETH than this are treated as dust (bot noise, dust
// sweeps, rounding trades) on the price chart — real enough to index, too
// small to represent genuine price action, and otherwise show up as noisy
// single-trade wicks.
export const DUST_TRADE_ETH_THRESHOLD = 0.00001;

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

// Bonding % is defined off TOKENS SOLD, not raw ETH collected. The curve is
// a concentrated-liquidity Uniswap V3 position, so it's convex: most of the
// PROJECT_SUPPLY sells cheaply in the first ETH or two, then price rises
// steeply for the last, thin slice near the tick boundary. A linear
// ethCollected/GRADUATION_ETH_THRESHOLD version of this used to make a token
// that's 76% sold-through (95% of the way to the ~80%-sold terminal point)
// display as only 81% — technically consistent with ETH-in, but a worse
// proxy for "how close is this to graduating" than tokens-sold is. Both
// previewTokensOut branches are mirror images of each other (verified to
// agree exactly), so which one we call here doesn't matter —
// projectTokenIsToken0 isn't needed just for this ratio.
const TERMINAL_TOKENS_SOLD = previewTokensOut(GRADUATION_ETH_THRESHOLD, true);

// Market cap in ETH terms at the exact point where 80% of PROJECT_SUPPLY has
// left the curve — i.e. the SPOT price at that point (not the average price
// paid to get there) times total supply. This used to be a hand-set
// constant (21 ETH) that silently drifted out of sync after the tick bounds
// above were last recalibrated: the curve is convex, so its actual spot
// price at the 80%-sold mark runs noticeably higher than a naive
// ethCollected-based estimate — confirmed live, the constant was
// undercounting the real graduation market cap by about 20% (a token
// graduating around $50K displayed as ~$40K). Derived directly from the
// same tick math previewTokensOut uses so it can never drift again.
function marketCapEthAtFractionSold(fraction: number): number {
  const sqrtPrice = (tick: number) => Math.pow(1.0001, tick / 2);
  const sqrtPa = sqrtPrice(TICK_LOWER_BELOW);
  const sqrtPb = sqrtPrice(TICK_UPPER_BELOW);
  const L = (PROJECT_SUPPLY * sqrtPa * sqrtPb) / (sqrtPb - sqrtPa);

  // Invert previewTokensOut's tokensOut = L*(1/sqrtPa - 1/sqrtPNew) to solve
  // for the sqrtP at which exactly `fraction` of PROJECT_SUPPLY has sold.
  const targetSold = fraction * PROJECT_SUPPLY;
  const invSqrtPNew = 1 / sqrtPa - targetSold / L;
  const sqrtPNew = 1 / invSqrtPNew;

  const spotPriceEth = sqrtPNew * sqrtPNew; // token1(ETH)-per-token0(project token), decimals equal
  return spotPriceEth * PROJECT_SUPPLY;
}
export const GRADUATION_MARKET_CAP_ETH = marketCapEthAtFractionSold(0.8);

export function bondingPercent(ethCollected: number): number {
  const tokensSold = previewTokensOut(Math.min(ethCollected, GRADUATION_ETH_THRESHOLD), true);
  const pct = (tokensSold / TERMINAL_TOKENS_SOLD) * 100;
  return Math.min(Math.max(pct, 0), 100);
}

// Tokens still left to sell before the curve hits its graduation point (not
// the same as "tokens left in PROJECT_SUPPLY" — ~20% of supply is never
// sold on the curve at all, it seeds the post-graduation LP directly).
export function tokensRemainingToGraduation(ethCollected: number): number {
  const tokensSold = previewTokensOut(Math.min(ethCollected, GRADUATION_ETH_THRESHOLD), true);
  return Math.max(0, TERMINAL_TOKENS_SOLD - tokensSold);
}
