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
