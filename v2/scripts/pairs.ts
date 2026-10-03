// The pair tokens a V2 launch can be made against, and the tick range each one gets (brief §5).
//
// Every pair uses V1's range width (160,800 ticks, spacing 200), so the bonding curve has the same shape
// on every pair; only its position moves. The position is chosen so that a launch starts at the same
// fully-diluted value in dollars as a V1 launch against ETH: V1's ETH range [46000, 206800] starts a
// token at about 1.045 ETH FDV, and at the brief's reference ETH price of $2,695 that is about $2.8k.
// For a pair worth `usdPrice` dollars with `decimals` decimals, the same start price in raw units is
// (usdPrice / ethUsd) * 10^(18 - decimals) times V1's, which is log_1.0001 of that many ticks higher.
// The result is rounded up to the tick spacing, which starts the token very slightly cheaper rather than
// dearer than the target; that reproduces brief §5's table exactly.
//
// The ranges are for the launched token as currency1 (the pair is currency0, as native ETH always is);
// the factory mirrors them to [-tickUpper, -tickLower] when the token sorts first. A range only applies
// to launches made after it is set: the owner (the Safe) can re-peg a pair with `setPair` when its price
// has moved a long way, and disable a pair with `enabled = false`.
//
// Only pair tokens that settle by exact balance difference may ever be listed: V4 accounts by balance,
// so a fee-on-transfer or rebasing token would break every pool against it.

export const TICK_SPACING = 200;
export const RANGE_WIDTH = 160_800;
/// V1's ETH range: the reference every other pair is positioned against.
export const ETH_TICK_UPPER = 206_800;
/// The ETH price brief §5 calibrated the dollar target with. Only the ratio of a pair's price to this
/// one matters, so a pair's range stays correct relative to ETH launches whatever ETH trades at.
export const REFERENCE_ETH_USD = 2_695;

export const NATIVE = "0x0000000000000000000000000000000000000000";

export type PairEntry = {
  symbol: string;
  /// The zero address for the chain's native currency.
  address: string;
  /// Must equal the token's on-chain `decimals()`: setPair checks it, because the range is calibrated
  /// for them.
  decimals: number;
  /// The dollar price the range was computed for, recorded so a later re-peg can see what was assumed.
  assumedUsdPrice: number;
  tickLower: number;
  tickUpper: number;
  /// Why this token is trusted as a pair, and anything the owner should know about its issuer.
  note: string;
};

/// The upper tick (launched token as currency1) for a pair, per the rule above.
export function tickUpperFor(decimals: number, usdPrice: number, ethUsd: number = REFERENCE_ETH_USD): number {
  const ratio = (usdPrice / ethUsd) * 10 ** (18 - decimals);
  const ticks = Math.log(ratio) / Math.log(1.0001);
  // A tiny epsilon keeps a ratio of exactly 1 (ETH itself) from rounding up a whole spacing on float noise.
  return Math.ceil((ETH_TICK_UPPER + ticks - 1e-9) / TICK_SPACING) * TICK_SPACING;
}

function pair(symbol: string, address: string, decimals: number, assumedUsdPrice: number, note: string): PairEntry {
  const tickUpper = tickUpperFor(decimals, assumedUsdPrice);
  return { symbol, address, decimals, assumedUsdPrice, tickLower: tickUpper - RANGE_WIDTH, tickUpper, note };
}

/// The PairConfig struct `LaunchFactoryV2.setPair` takes.
export function pairConfig(p: PairEntry) {
  return { enabled: true, decimals: p.decimals, tickSpacing: TICK_SPACING, tickLower: p.tickLower, tickUpper: p.tickUpper };
}

/// Robinhood Chain (4663). Every address and decimals value was read on-chain.
export const PAIRS_4663: PairEntry[] = [
  pair("ETH", NATIVE, 18, REFERENCE_ETH_USD, "Native ETH. Gives V1's range [46000, 206800] by construction."),
  pair(
    "USDG",
    "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    6,
    1,
    "Global Dollar (Paxos). An upgradeable proxy whose issuer can freeze accounts (brief §8).",
  ),
  pair(
    "cbBTC",
    "0xCEC185eB182c47d1bA1EFc84e6959e18cd620Be4",
    8,
    // Brief §5's assumption. BTC traded near $83k when this was written, which would put the range about
    // 1,800 ticks lower; at $100k a cbBTC launch starts at roughly $2.3k FDV instead of $2.8k, which is
    // close enough not to re-peg before launch. The Safe can re-peg it with setPair at any time.
    100_000,
    "Coinbase Wrapped BTC, bridged by Chainlink CCIP: name, symbol and 8 decimals read on-chain, listed as " +
      "cbBTC by the chain's Etherscan and in Pons's live pair list. A proxy whose issuer can pause and freeze (brief §8).",
  ),
];
