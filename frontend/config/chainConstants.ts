// Per-chain constants that are not part of a chain's identity (those come from the registry, config/chains/registry.json)
// and not its deployed addresses (config/chains.ts): swap-routing hubs, the third-party network ids the price chart
// and token lookups use, the fee Safe, which explorer API to read tokens from, and the graduation threshold.
//
// Everything here used to be a Robinhood literal scattered through the app. A chain with no entry, or a field left
// null/empty, simply has no such feature: callers must treat null as "skip", never fall back to another chain's value.
//
// Keyed by the INTERNAL slug (chains.slug), not the numeric route segment.

export interface ChainConstants {
  /** Extra intermediate tokens the swap router may try as a second hop, beyond the chain's wrapped native. */
  hubTokens: `0x${string}`[];
  /** GeckoTerminal network id (api.geckoterminal.com/api/v2/networks), or null when it does not index the chain. */
  geckoterminalNetwork: string | null;
  /** DexScreener chainId (what its API returns as `pair.chainId`), or null when it does not index the chain. */
  dexscreenerSlug: string | null;
  /** The platform fee Safe on this chain; the admin fee-wallets view reads its balances. */
  feeSafe: `0x${string}` | null;
  /** The server keeper wallet that pays the gas for the fee sweeps (indexer/src/feeClaimer.ts). A public address, not a
   *  secret; the admin view warns when its native balance runs low. Null: no keeper on this chain. */
  keeper: `0x${string}` | null;
  /** The explorer API the token list reads from. Only "blockscout" is implemented by the token list. */
  explorerApi: { kind: "blockscout" | "etherscan"; base: string } | null;
  /** Net native-currency value at which a launch graduates, or null to use the platform default (launchConstants). */
  graduationNative: number | null;
  /** Lower-case token addresses never to list on this chain: real, on-chain, but abandoned. */
  obsoleteTokens: string[];
}

const EMPTY: ChainConstants = {
  hubTokens: [],
  geckoterminalNetwork: null,
  dexscreenerSlug: null,
  feeSafe: null,
  keeper: null,
  explorerApi: null,
  graduationNative: null,
  obsoleteTokens: [],
};

/** A coming-soon chain: only the third-party network ids are known; each was confirmed against the service on
 *  2026-10-22 (GeckoTerminal /api/v2/networks pages 1-3; DexScreener /tokens/v1/<chainId>/<token> returns the token's
 *  pairs for a valid chain id and [] for an unknown one). Everything else is filled in when the chain goes live. */
const comingSoon = (geckoterminalNetwork: string, dexscreenerSlug: string): ChainConstants => ({
  ...EMPTY,
  geckoterminalNetwork,
  dexscreenerSlug,
});

const CONSTANTS: Record<string, ChainConstants> = {
  robinhood: {
    // USDG: what unlocks USDe on Robinhood chain, since USDe only pairs with USDG, never directly with WETH.
    hubTokens: ["0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"],
    geckoterminalNetwork: "robinhood",
    // DexScreener indexes this chain under its own slug "robinhood" (confirmed against api.dexscreener.com). Without
    // it, useDexPaid never fires and every token on the chain reports as unpaid.
    dexscreenerSlug: "robinhood",
    feeSafe: "0x72388d2b7ABaC743107a3251C6652B9d49C215C4",
    // Funded with 0.01 ETH once; that lasted about 2.5 months before the sweeps silently stopped.
    keeper: "0x3E34377f0e54E10814Dd84c05D545F8a5C976049",
    explorerApi: { kind: "blockscout", base: "https://robinhoodchain.blockscout.com" },
    graduationNative: 4.2,
    // $Stag (StagWifHood): abandoned first attempt, superseded by STAG at 0xcC142366735c882F7885d3c747db99e45E13E453.
    // Picked up by the explorer's top-tokens list because Blockscout does not flag it as scam.
    obsoleteTokens: ["0xcddb2d9838b7edab2f04af4943a6efe42c2f9f49"],
  },
  "robinhood-testnet": {
    ...EMPTY,
    explorerApi: { kind: "blockscout", base: "https://explorer.testnet.chain.robinhood.com" },
    graduationNative: 4.2,
  },
  base: comingSoon("base", "base"),
  arbitrum: comingSoon("arbitrum", "arbitrum"),
  optimism: comingSoon("optimism", "optimism"),
  unichain: comingSoon("unichain", "unichain"),
  ethereum: comingSoon("eth", "ethereum"),
  bsc: comingSoon("bsc", "bsc"),
  avalanche: comingSoon("avax", "avalanche"),
  polygon: comingSoon("polygon_pos", "polygon"),
  // Kinetiq's Hyperliquid L2 (gas in HYPE); both third-party ids confirmed against GeckoTerminal and DexScreener on
  // 2026-11-11. V4 only, so no hub tokens. The fee wallet is the interim plain wallet until safe.global supports the chain;
  // the keeper is the same wallet as on Robinhood. Its explorer's API is unconfirmed, so the token list has none.
  // Graduation: Robinhood's 4.2 ETH at HYPE = 0.035543 ETH on the deploy day is 118 HYPE.
  elysium: {
    hubTokens: [],
    geckoterminalNetwork: "elysium",
    dexscreenerSlug: "elysium",
    feeSafe: "0x25f39aE9329bA372D13b09E2Ae31A862dfB72be9",
    keeper: "0x3E34377f0e54E10814Dd84c05D545F8a5C976049",
    explorerApi: null,
    graduationNative: 118,
    obsoleteTokens: [],
  },
};

/** The constants for a chain slug. An unknown slug gets the all-empty defaults. */
export function chainConstants(slug: string): ChainConstants {
  return Object.hasOwn(CONSTANTS, slug) ? CONSTANTS[slug] : EMPTY;
}
