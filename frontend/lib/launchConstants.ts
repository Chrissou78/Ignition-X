import { tickToPrice } from "@/lib/uniswapMath";

export const TICK_LOWER_BELOW = -204200;
export const TICK_UPPER_BELOW = -46000;
export const TICK_LOWER_ABOVE = 46000;
export const TICK_UPPER_ABOVE = 204200;
export const PROJECT_SUPPLY = 1_000_000_000;

// Bonding direction flips depending on which side of the pool the project
// token landed on — see MarketCapBar's original bug for why this can't be
// a single symmetric formula.
export function bondingPercent(tick: number, projectTokenIsToken0: boolean): number {
  const pct = projectTokenIsToken0
    ? ((tick - TICK_LOWER_BELOW) / (TICK_UPPER_BELOW - TICK_LOWER_BELOW)) * 100
    : ((TICK_UPPER_ABOVE - tick) / (TICK_UPPER_ABOVE - TICK_LOWER_ABOVE)) * 100;
  return Math.min(Math.max(pct, 0), 100);
}

export function initialMarketCapWeth(projectTokenIsToken0: boolean): number {
  const initialTick = projectTokenIsToken0 ? TICK_LOWER_BELOW : TICK_UPPER_ABOVE;
  return tickToPrice(initialTick, projectTokenIsToken0) * PROJECT_SUPPLY;
}
