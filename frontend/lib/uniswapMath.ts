export function sqrtPriceX96ToPrice(
  sqrtPriceX96: bigint,
  projectTokenIsToken0: boolean,
  decimals0 = 18,
  decimals1 = 18
): number {
  const Q96 = 2 ** 96;
  const sqrtPrice = Number(sqrtPriceX96) / Q96;
  const priceToken1PerToken0 = sqrtPrice * sqrtPrice * 10 ** (decimals0 - decimals1);
  return projectTokenIsToken0 ? priceToken1PerToken0 : 1 / priceToken1PerToken0;
}

// Precision-safe alternative — use this everywhere instead of the function
// above. tick fits comfortably in a normal JS number, so there's no bigint
// truncation like there is with raw sqrtPriceX96 near the edges of the
// single-sided liquidity range.
export function tickToPrice(
  tick: number,
  projectTokenIsToken0: boolean,
  decimals0 = 18,
  decimals1 = 18
): number {
  const priceToken1PerToken0 = Math.pow(1.0001, tick) * 10 ** (decimals0 - decimals1);
  return projectTokenIsToken0 ? priceToken1PerToken0 : 1 / priceToken1PerToken0;
}
