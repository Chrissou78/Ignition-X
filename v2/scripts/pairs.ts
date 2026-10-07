// The pair tokens a V2 launch can be made against, and how each one is priced.
//
// No tick range is stored per pair. A stored range goes stale as the pair's price against ETH moves (and
// for every pair but ETH it moves, since ETH/USD moves too), so a launch on that pair would start at a
// different ETH value from an ETH launch. Instead LaunchFactoryV2 takes V1's ETH range [46000, 206800]
// (spacing 200, width 160,800) and, at each launch, shifts it by the pair's 30-minute mean price against
// WETH, read on-chain from a Uniswap V3 pool of {pair, WETH} chosen here: every launch then starts at
// about 1.045 ETH fully diluted and is fully bought at the same ETH value, whatever its pair (within one
// tick spacing, 2%).
//
// The factory refuses a launch when the reference pool cannot answer for the whole 30 minutes
// (OracleUnavailable) or holds less in-range liquidity than `minOracleLiquidity` (OracleTooThin); there
// is no fallback range. If a reference pool dries up or is abandoned, the owner (the Safe) points the
// pair at another {pair, WETH} pool, or lowers its minimum, with `setPair` (README-deploy.md, "Reference
// pools"); until then launches on that pair are refused and every other pair is unaffected.
//
// Only pair tokens that settle by exact balance difference may ever be listed: V4 accounts by balance,
// so a fee-on-transfer or rebasing token would break every pool against it. WETH itself cannot be a
// pair (there is no {WETH, WETH} pool to price it); launches against ETH use native ETH.

export const TICK_SPACING = 200;
/// The factory's constants, restated for the scripts and tests that check its output.
export const RANGE_WIDTH = 160_800;
export const ETH_TICK_LOWER = 46_000;
export const ETH_TICK_UPPER = 206_800;
export const TWAP_WINDOW = 1800;

export const NATIVE = "0x0000000000000000000000000000000000000000";

export type PairEntry = {
  symbol: string;
  /// The zero address for the chain's native currency.
  address: string;
  /// Must equal the token's on-chain `decimals()`: setPair checks it.
  decimals: number;
  /// A Uniswap V3 pool, deployed by the chain's V3 factory, whose two tokens are exactly this pair and
  /// the chain's WETH; the zero address for native ETH, which needs no price.
  oraclePool: string;
  /// The least in-range liquidity (`pool.liquidity()`, in the pool's own units) the reference pool must
  /// have for a launch to be priced from it; 0 for native ETH.
  minOracleLiquidity: bigint;
  /// Why this token is trusted as a pair, and anything the owner should know about its issuer or its
  /// reference pool.
  note: string;
};

/// The PairConfig struct `LaunchFactoryV2.setPair` takes.
export function pairConfig(p: PairEntry) {
  return {
    enabled: true,
    decimals: p.decimals,
    tickSpacing: TICK_SPACING,
    oraclePool: p.oraclePool,
    minOracleLiquidity: p.minOracleLiquidity,
  };
}

/// The range a launch gets for the launched token as currency1, from the reference pool's mean tick, as
/// LaunchFactoryV2 computes it: a V3 tick prices token1 in raw token0 units, so the pair's price in wei
/// per raw unit is the mean tick when the pair is token0 and its negation when it is token1; the ETH
/// range's lower tick is shifted by that and floored to the spacing, and the upper tick is a whole width
/// above. A token that sorts before the pair gets [-tickUpper, -tickLower].
export function rangeFromMeanTick(meanTick: number, pairIsToken0: boolean, spacing = TICK_SPACING) {
  const shift = pairIsToken0 ? meanTick : -meanTick;
  const tickLower = Math.floor((ETH_TICK_LOWER + shift) / spacing) * spacing;
  return { tickLower, tickUpper: tickLower + RANGE_WIDTH };
}

/// The arithmetic mean tick of a V3 pool's `observe([TWAP_WINDOW, 0])` cumulatives, rounded toward
/// negative infinity as Uniswap's OracleLibrary does.
export function meanTickFromCumulatives(older: bigint, newer: bigint, window = TWAP_WINDOW): number {
  const delta = newer - older;
  const w = BigInt(window);
  let mean = delta / w;
  if (delta < 0n && delta % w !== 0n) mean -= 1n;
  return Number(mean);
}

/// Robinhood Chain (4663). Every address, decimals value and pool token order was read on-chain; the
/// fork suite re-checks them.
export const PAIRS_4663: PairEntry[] = [
  {
    symbol: "ETH",
    address: NATIVE,
    decimals: 18,
    oraclePool: NATIVE,
    minOracleLiquidity: 0n,
    note: "Native ETH. Always V1's range [46000, 206800].",
  },
  {
    symbol: "USDG",
    address: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    decimals: 6,
    // Uniswap V3 USDG/WETH, 0.01% fee: about 4,400 WETH deep and recording up to 10,809 observations
    // (several hours at this chain's trading rate), so its 30-minute history is always there. WETH is
    // its token0. On 2026-10-07 its liquidity() was 3.79e18; the minimum is about 10% of that, low enough
    // that ordinary liquidity moves never stop USDG launches, high enough that a pool drained to a
    // fraction of today's depth (where thirty minutes of a manipulated price get cheap) is not trusted.
    oraclePool: "0x52e65B17fB6E5BA00Ed806f37Afcd2DaA50271Ca",
    minOracleLiquidity: 380_000_000_000_000_000n,
    note: "Global Dollar (Paxos). An upgradeable proxy whose issuer can freeze accounts (brief §8).",
  },
  {
    symbol: "cbBTC",
    address: "0xCEC185eB182c47d1bA1EFc84e6959e18cd620Be4",
    decimals: 8,
    // Uniswap V3 cbBTC/WETH, 0.3% fee: about 330 WETH deep, cardinality 1,350 (growing to 1,801), which
    // covers well over thirty minutes. WETH is its token0. On 2026-10-07 its liquidity() was 3.28e15;
    // the minimum is about 10% of that, for the same reasons as USDG's. It is the thinner of the two
    // reference pools, so it is the one most likely to need re-pointing if deeper cbBTC/WETH liquidity
    // appears elsewhere.
    oraclePool: "0xD30e44aaE604B42a63f6F9A8109FD0408F35b9fb",
    minOracleLiquidity: 330_000_000_000_000n,
    note:
      "Coinbase Wrapped BTC, bridged by Chainlink CCIP: name, symbol and 8 decimals read on-chain, listed as " +
      "cbBTC by the chain's Etherscan and in Pons's live pair list. A proxy whose issuer can pause and freeze (brief §8).",
  },
];
