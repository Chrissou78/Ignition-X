// The per-chain native settings LaunchFactoryV2 and TokenLockerV2 take at deployment, worked out from the chain's
// native price in ETH so they are the same money as on Robinhood Chain: the native range's lower tick shifted by
// log_1.0001 of that price (a token per native tick drops by it when the native is worth less), floored to the
// native pair's spacing as every pair's range is, so a launch starts at most one spacing (2%) dearer and never
// cheaper; and the fees converted at that price, rounded to a readable amount.

import { ETH_TICK_LOWER, TICK_SPACING } from "../pairs.js";

/// The native range's lower tick for a native worth `nativeInEth` ETH (1 on an ETH chain).
export function nativeTickLowerFor(nativeInEth: number, spacing = TICK_SPACING): number {
  if (!(nativeInEth > 0) || !Number.isFinite(nativeInEth)) throw new Error(`invalid native price in ETH: ${nativeInEth}`);
  const shift = Math.log(nativeInEth) / Math.log(1.0001);
  return Math.floor((ETH_TICK_LOWER + shift) / spacing) * spacing;
}

/// `ethWei` worth of the native currency, in its wei, rounded to `significant` significant digits.
export function nativeAmountFor(ethWei: bigint, nativeInEth: number, significant = 2): bigint {
  if (!(nativeInEth > 0) || !Number.isFinite(nativeInEth)) throw new Error(`invalid native price in ETH: ${nativeInEth}`);
  const amount = Number(ethWei) / 1e18 / nativeInEth;
  // From the rounded decimal digits themselves, never through toFixed (0.015.toFixed(18) is 0.014999…): the
  // mantissa's digits times a power of ten.
  const m = /^(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(amount.toExponential(significant - 1));
  if (!m) throw new Error(`cannot convert ${amount}`);
  const digits = BigInt(m[1] + (m[2] ?? ""));
  const exp = Number(m[3]) - (m[2] ?? "").length + 18;
  return exp >= 0 ? digits * 10n ** BigInt(exp) : digits / 10n ** BigInt(-exp);
}
