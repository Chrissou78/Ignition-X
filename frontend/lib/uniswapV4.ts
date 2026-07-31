import { encodeAbiParameters, encodePacked, keccak256, parseAbiParameters, type Address } from "viem";

export const Actions = {
  MINT_POSITION: 0x02,
  SETTLE_PAIR: 0x0d,
} as const;

export interface PoolKey {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
}

export function sortCurrencies(a: Address, b: Address): [Address, Address] {
  return a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
}

export function getPoolId(key: PoolKey): `0x${string}` {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters("address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks"),
      [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]
    )
  );
}

export function encodeMintPosition(params: {
  poolKey: PoolKey;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
  amount0Max: bigint;
  amount1Max: bigint;
  recipient: Address;
}) {
  const actions = encodePacked(["uint8", "uint8"], [Actions.MINT_POSITION, Actions.SETTLE_PAIR]);

  const mintParams = encodeAbiParameters(
    parseAbiParameters(
      "(address,address,uint24,int24,address) poolKey, int24 tickLower, int24 tickUpper, uint256 liquidity, uint256 amount0Max, uint256 amount1Max, address recipient, bytes hookData"
    ),
    [
      [
        params.poolKey.currency0,
        params.poolKey.currency1,
        params.poolKey.fee,
        params.poolKey.tickSpacing,
        params.poolKey.hooks,
      ],
      params.tickLower,
      params.tickUpper,
      params.liquidity,
      params.amount0Max,
      params.amount1Max,
      params.recipient,
      "0x",
    ]
  );

  const settleParams = encodeAbiParameters(
    parseAbiParameters("address currency0, address currency1"),
    [params.poolKey.currency0, params.poolKey.currency1]
  );

  const unlockData = encodeAbiParameters(
    parseAbiParameters("bytes actions, bytes[] params"),
    [actions, [mintParams, settleParams]]
  );

  return unlockData;
}

// Standard fee tiers -> required tickSpacing
export const FEE_TIERS = [
  { fee: 100, tickSpacing: 1, label: "0.01%" },
  { fee: 500, tickSpacing: 10, label: "0.05%" },
  { fee: 3000, tickSpacing: 60, label: "0.3%" },
  { fee: 10000, tickSpacing: 200, label: "1%" },
] as const;

export function priceToSqrtPriceX96(price: number): bigint {
  return BigInt(Math.floor(Math.sqrt(price) * 2 ** 96));
}

const MIN_TICK = -887272;
const MAX_TICK = 887272;

export function nearestUsableTick(tick: number, tickSpacing: number): number {
  const rounded = Math.round(tick / tickSpacing) * tickSpacing;
  if (rounded < MIN_TICK) return rounded + tickSpacing;
  if (rounded > MAX_TICK) return rounded - tickSpacing;
  return rounded;
}

export function fullRangeTicks(tickSpacing: number) {
  return {
    tickLower: nearestUsableTick(MIN_TICK, tickSpacing),
    tickUpper: nearestUsableTick(MAX_TICK, tickSpacing),
  };
}

export function priceToTick(price: number, tickSpacing: number): number {
  const tick = Math.log(price) / Math.log(1.0001);
  return nearestUsableTick(Math.round(tick), tickSpacing);
}

export function tickToPrice(tick: number): number {
  return Math.pow(1.0001, tick);
}

export function estimateLiquidity(amount0: bigint, amount1: bigint, sqrtPriceX96: bigint): bigint {
  const Q96 = 2n ** 96n;
  const liquidity0 = (amount0 * sqrtPriceX96) / Q96;
  const liquidity1 = (amount1 * Q96) / sqrtPriceX96;
  return liquidity0 < liquidity1 ? liquidity0 : liquidity1;
}

export function liquidityForAmounts(
  amount0: bigint,
  amount1: bigint,
  sqrtPriceX96: bigint,
  sqrtPriceLowerX96: bigint,
  sqrtPriceUpperX96: bigint
): bigint {
  const Q96 = 2n ** 96n;
  let sqrtPa = sqrtPriceLowerX96;
  let sqrtPb = sqrtPriceUpperX96;
  if (sqrtPa > sqrtPb) [sqrtPa, sqrtPb] = [sqrtPb, sqrtPa];
  if (sqrtPb === sqrtPa) return 0n;

  if (sqrtPriceX96 <= sqrtPa) {
    // Current price at/below range: position is 100% token0.
    return (amount0 * sqrtPa * sqrtPb) / (Q96 * (sqrtPb - sqrtPa));
  }
  if (sqrtPriceX96 >= sqrtPb) {
    // Current price at/above range: position is 100% token1.
    return (amount1 * Q96) / (sqrtPb - sqrtPa);
  }
  // Current price inside the range: both tokens contribute, take the binding side.
  const l0 = sqrtPb === sqrtPriceX96 ? 0n : (amount0 * sqrtPriceX96 * sqrtPb) / (Q96 * (sqrtPb - sqrtPriceX96));
  const l1 = sqrtPriceX96 === sqrtPa ? 0n : (amount1 * Q96) / (sqrtPriceX96 - sqrtPa);
  return l0 < l1 ? l0 : l1;
}

// Given ONE side of a two-sided liquidity deposit, derives the other side's
// required amount for the same tick range — standard Uniswap V3 math (treat
// the known side as the sole binding constraint to back out the implied
// liquidity, then re-derive both amounts from that liquidity). Used to
// auto-fill whichever amount field the user hasn't typed into yet, for
// full-range and custom (two-sided) positions — single-sided mode already
// zeroes the unused side deliberately and has no "other side" to compute.
export function amountsForLiquidityGivenOneSide(
  knownAmount: bigint,
  knownIsAmount0: boolean,
  sqrtPriceX96: bigint,
  sqrtPriceLowerX96: bigint,
  sqrtPriceUpperX96: bigint
): { amount0: bigint; amount1: bigint } {
  let sqrtPa = sqrtPriceLowerX96;
  let sqrtPb = sqrtPriceUpperX96;
  if (sqrtPa > sqrtPb) [sqrtPa, sqrtPb] = [sqrtPb, sqrtPa];
  if (knownAmount <= 0n || sqrtPb <= sqrtPa) return { amount0: 0n, amount1: 0n };

  const Q96 = 2n ** 96n;

  if (sqrtPriceX96 <= sqrtPa) {
    // Current price at/below the range: position is 100% token0 — the other
    // side (token1) genuinely needs 0, not an auto-computed amount.
    return knownIsAmount0 ? { amount0: knownAmount, amount1: 0n } : { amount0: 0n, amount1: 0n };
  }
  if (sqrtPriceX96 >= sqrtPb) {
    // Current price at/above the range: position is 100% token1.
    return knownIsAmount0 ? { amount0: 0n, amount1: 0n } : { amount0: 0n, amount1: knownAmount };
  }

  const liquidity = knownIsAmount0
    ? (knownAmount * sqrtPriceX96 * sqrtPb) / (Q96 * (sqrtPb - sqrtPriceX96))
    : (knownAmount * Q96) / (sqrtPriceX96 - sqrtPa);
  if (liquidity <= 0n) return { amount0: 0n, amount1: 0n };

  const amount0 = (liquidity * Q96 * (sqrtPb - sqrtPriceX96)) / (sqrtPriceX96 * sqrtPb);
  const amount1 = (liquidity * (sqrtPriceX96 - sqrtPa)) / Q96;
  return knownIsAmount0 ? { amount0: knownAmount, amount1 } : { amount0, amount1: knownAmount };
}

export function ratioToHumanPrice(ratio: number, decimals0: number, decimals1: number, wethIsToken0: boolean): number {
  const adjusted = ratio / 10 ** (decimals0 - decimals1);
  return wethIsToken0 ? adjusted : 1 / adjusted;
}
