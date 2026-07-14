export function sqrtPriceX96ToPrice(
  sqrtPriceX96: bigint,
  projectTokenIsToken0: boolean,
  decimals0 = 18,
  decimals1 = 18
): number {
  // price of token1 in terms of token0 = (sqrtPriceX96 / 2^96)^2
  const Q96 = 2 ** 96;
  const sqrtPrice = Number(sqrtPriceX96) / Q96;
  const priceToken1PerToken0 = sqrtPrice * sqrtPrice * 10 ** (decimals0 - decimals1);

  // We always want "price of the project token, denominated in WETH"
  return projectTokenIsToken0 ? priceToken1PerToken0 : 1 / priceToken1PerToken0;
}
