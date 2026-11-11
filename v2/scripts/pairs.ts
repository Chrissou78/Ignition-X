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
export function rangeFromMeanTick(meanTick: number, pairIsToken0: boolean, spacing = TICK_SPACING, nativeTickLower = ETH_TICK_LOWER) {
  const shift = pairIsToken0 ? meanTick : -meanTick;
  const tickLower = Math.floor((nativeTickLower + shift) / spacing) * spacing;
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
  // Robinhood stock tokens, added 2026-10-09 (enabled by the Safe with setPair). All five are BeaconProxy
  // copies of one verified `Stock` implementation; addresses match the QuickNode and SQD Robinhood Chain
  // stock-token lists. They settle by exact balance difference: no transfer fee, and splits/dividends are a
  // UI-only multiplier (balanceOfUI), so raw balances never change under the PoolManager. The issuer can
  // upgrade, pause (per token and globally), block addresses and adminBurn from any address, all through
  // single-key wallets: a pause or block stops trading against that pair while it lasts. In every
  // reference pool WETH is token0 and observe([1800, 0]) answered; minimums are about 10% of liquidity()
  // read on 2026-10-09, as for USDG and cbBTC.
  {
    symbol: "SPY",
    address: "0x117cc2133c37B721F49dE2A7a74833232B3B4C0C",
    decimals: 18,
    // Uniswap V3 SPY/WETH 0.05%, about 494 WETH deep, cardinality 5,331; liquidity() 1.167e22.
    oraclePool: "0xDDCBBa3666f578E3F09516f21Ff85BFee859AB5e",
    minOracleLiquidity: 1_170_000_000_000_000_000_000n,
    note: "Robinhood stock token (SPDR S&P 500 ETF): beacon proxy, issuer can upgrade, pause, block and adminBurn.",
  },
  {
    symbol: "NVDA",
    address: "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC",
    decimals: 18,
    // Uniswap V3 NVDA/WETH 0.05%, about 210 WETH deep, cardinality 7,871; liquidity() 7.92e21.
    oraclePool: "0x62AB521f71431f78ac374CdbadC6cda3c8916b6C",
    minOracleLiquidity: 790_000_000_000_000_000_000n,
    note: "Robinhood stock token (NVIDIA): beacon proxy, issuer can upgrade, pause, block and adminBurn.",
  },
  {
    symbol: "COIN",
    address: "0x6330D8C3178a418788dF01a47479c0ce7CCF450b",
    decimals: 18,
    // Uniswap V3 COIN/WETH 0.3%, about 154 WETH deep, cardinality 2,000; liquidity() 1.776e22.
    oraclePool: "0x6707aeAc7D0e519B083219d27BB427364363183A",
    minOracleLiquidity: 1_780_000_000_000_000_000_000n,
    note: "Robinhood stock token (Coinbase): beacon proxy, issuer can upgrade, pause, block and adminBurn.",
  },
  {
    symbol: "TSLA",
    address: "0x322F0929c4625eD5bAd873c95208D54E1c003b2d",
    decimals: 18,
    // Uniswap V3 TSLA/WETH 0.3%, about 109 WETH deep (thin), cardinality 2,400; liquidity() 2.10e21.
    oraclePool: "0xA953CA88ff430e9487c60cA34d757414f4efdA07",
    minOracleLiquidity: 210_000_000_000_000_000_000n,
    note: "Robinhood stock token (Tesla): beacon proxy, issuer can upgrade, pause, block and adminBurn. Thin reference pool: re-point if a deeper TSLA/WETH appears.",
  },
  {
    symbol: "AAPL",
    address: "0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9",
    decimals: 18,
    // Uniswap V3 AAPL/WETH 0.05%, about 67 WETH deep (thinnest), cardinality 14,400; liquidity() 3.64e21.
    oraclePool: "0x8bb3514e2204E1cDF3Ac149EFEe7Ff04D91B719f",
    minOracleLiquidity: 360_000_000_000_000_000_000n,
    note: "Robinhood stock token (Apple): beacon proxy, issuer can upgrade, pause, block and adminBurn. Thinnest reference pool: re-point if a deeper AAPL/WETH appears.",
  },
  // Four more Robinhood stock tokens, added 2026-10-14. Same beacon (0xe10b6f6b275de231345c20d14ab812db62151b00) and
  // verified `Stock` implementation (0xb35490d6f9163DE4F80d88dc75c3516eb64C5aE2) as the five above, so the same
  // exact-balance transfers and the same issuer powers. Name, symbol and decimals read on-chain; in every reference
  // pool WETH is token0 and observe([1800, 0]) answered; minimums are about 10% of liquidity() read on 2026-10-14.
  // All four pools are deeper than AAPL's.
  {
    symbol: "META",
    address: "0xc0D6457C16Cc70d6790Dd43521C899C87ce02f35",
    decimals: 18,
    // Uniswap V3 META/WETH 0.3%, about 149 WETH deep, cardinality 2,400; liquidity() 5.02e21.
    oraclePool: "0xa4BdB396a69617eb7F70E2cc1EF526f7340b1B0d",
    minOracleLiquidity: 502_000_000_000_000_000_000n,
    note: "Robinhood stock token (Meta Platforms): beacon proxy, issuer can upgrade, pause, block and adminBurn.",
  },
  {
    symbol: "MSTR",
    address: "0xec262a75e413fAfD0dF80480274532C79D42da09",
    decimals: 18,
    // Uniswap V3 MSTR/WETH 1%, about 100 WETH deep, cardinality 2,400; liquidity() 1.109e22. (The 0.3% pool holds
    // only about 16 WETH.)
    oraclePool: "0x70504a6FafdbfB75fE971FAA4dD716e79aC5624c",
    minOracleLiquidity: 1_110_000_000_000_000_000_000n,
    note: "Robinhood stock token (Strategy Inc.): beacon proxy, issuer can upgrade, pause, block and adminBurn.",
  },
  {
    symbol: "SPCX",
    address: "0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa",
    decimals: 18,
    // Uniswap V3 SPCX/WETH 0.05%, about 92 WETH deep, cardinality 8,014; liquidity() 5.41e21.
    oraclePool: "0xC3c9F0171490Ef0F4536fe493F3b0EbB5ee0CB5e",
    minOracleLiquidity: 542_000_000_000_000_000_000n,
    note: "Robinhood stock token (Space Exploration Technologies Corp. Class A): beacon proxy, issuer can upgrade, pause, block and adminBurn.",
  },
  {
    symbol: "QQQ",
    address: "0xD5f3879160bc7c32ebb4dC785F8a4F505888de68",
    decimals: 18,
    // Uniswap V3 QQQ/WETH 0.3%, about 80 WETH deep, cardinality 2,000; liquidity() 2.62e21.
    oraclePool: "0xA40D00a55d43bA2d188039DCF88bD68f4F133E78",
    minOracleLiquidity: 262_000_000_000_000_000_000n,
    note: "Robinhood stock token (Invesco QQQ): beacon proxy, issuer can upgrade, pause, block and adminBurn.",
  },
];

/// Elysium (99901): native HYPE only. Every other pair needs a deep Uniswap V3 {pair, WHYPE} pool as its price
/// reference, and on 2026-11-11 the only stablecoin one (USDCe/WHYPE, 1%) held about $0.15, which anyone could move
/// for cents. The Safe adds a pair later with `setPair` once such a pool exists; no redeploy is needed.
export const PAIRS_99901: PairEntry[] = [
  {
    symbol: "HYPE",
    address: NATIVE,
    decimals: 18,
    oraclePool: NATIVE,
    minOracleLiquidity: 0n,
    note: "The chain's native currency (Elysium's gas token); needs no reference pool.",
  },
];
