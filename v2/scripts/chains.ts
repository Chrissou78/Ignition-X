// Everything chain-specific a V2 deployment needs, one entry per chain id. The contracts themselves are
// the same on every chain; adding a chain (Polygon, Avalanche, Base, Ethereum, BNB Chain are planned) is
// a new entry here, read on-chain the way the 4663 entry was, plus a network and a chain descriptor in
// hardhat.config.js. scripts/deploy.ts looks the entry up by the connected chain's id and refuses a chain
// that has none, so a deployment can never fall back to another chain's addresses.
//
// One thing is not configurable here: IgnitionXHook allowlists the two Robinhood Chain Universal Routers
// in its constructor (they are constants in the contract). On any other chain those addresses mean
// nothing, or something else, so the deploy script disables every constructor default that is not in the
// chain's `universalRouters`, and enables the ones that are.

import { PAIRS_4663, PAIRS_99901, type PairEntry } from "./pairs.js";
import { ARACHNID_CREATE2 } from "./lib/stack.js";

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export type ChainConfig = {
  chainId: number;
  name: string;
  /// The Uniswap V4 PoolManager every launch's pool lives on.
  poolManager: string;
  /// Routers trusted to name the real buyer through `msgSender()` for the snipe-window whitelist. Only
  /// routers verified to return the account that called them belong here (brief §3.8).
  universalRouters: string[];
  /// Not used by the contracts; recorded so the site, bots and the rehearsal use the same periphery.
  v4Quoter: string;
  permit2: string;
  /// The wrapped native token. Launches against ETH use the native currency itself (the zero address),
  /// but every other pair is priced against WETH: it is a LaunchFactoryV2 constructor argument, and each
  /// pair's reference pool must be a {pair, WETH} pool.
  weth: string;
  /// The chain's Uniswap V3 factory, a LaunchFactoryV2 constructor argument: a pair's reference pool is
  /// only accepted if it is the pool this factory deployed for {pair, WETH} at that pool's fee tier.
  v3Factory: string;
  /// The newest V1 LaunchFactory, whose tickers V2 reserves, or the zero address on a chain without V1.
  v1Factory: string;
  /// The CREATE2 deployer the hook address is mined against; it must exist on the chain with Arachnid's
  /// canonical runtime.
  create2Deployer: string;
  /// Receives the creation fees and the platform's share of every fee (in ETH among others), so it must
  /// accept plain ETH transfers: a Safe. The deploy refuses one that does not. The owner can change it
  /// later.
  feeWallet: string;
  /// The initial pair allowlist; more are added later by the owner with `setPair`.
  pairs: PairEntry[];
  /// LaunchFactoryV2's native settings, fixed at deployment, in the chain's native currency (wei units): the
  /// creation fee every launch pays, and the native range's lower tick (the upper is RANGE_WIDTH above it, a
  /// multiple of 200). A chain whose native is worth less than ETH shifts the range down by log_1.0001 of the
  /// native's price in ETH so a launch starts at the same money.
  creationFee: bigint;
  nativeTickLower: number;
  /// Must match the chain descriptor in hardhat.config.js, which is what hardhat-verify reads (a test
  /// checks that they agree).
  explorer: { name: string; url: string; apiUrl: string };
};

export const CHAINS: Record<number, ChainConfig> = {
  // Robinhood Chain mainnet. Every address was read on-chain (brief §2; the fork suite re-checks them).
  4663: {
    chainId: 4663,
    name: "Robinhood Chain",
    poolManager: "0x8366a39CC670B4001A1121B8F6A443A643e40951",
    universalRouters: ["0x8876789976dEcBfCbBbe364623C63652db8C0904", "0x204FAca1764B154221e35c0d20aBb3c525710498"],
    v4Quoter: "0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94",
    permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
    weth: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    // Read on-chain: the `factory()` of both reference pools, and its getPool(WETH, pair, fee) returns
    // each of them (USDG at 100, cbBTC at 3000). The fork suite re-checks it.
    v3Factory: "0x1f7d7550B1b028f7571E69A784071F0205FD2EfA",
    v1Factory: "0x29cdeC8A83cD4017eC1Ec94e71CaC200eFE4d38a",
    create2Deployer: ARACHNID_CREATE2,
    feeWallet: "0x72388d2b7ABaC743107a3251C6652B9d49C215C4",
    pairs: PAIRS_4663,
    creationFee: 5n * 10n ** 14n, // 0.0005 ETH
    nativeTickLower: 46_000,
    explorer: {
      name: "Robinhood Chain Explorer",
      url: "https://robinhoodchain.blockscout.com",
      apiUrl: "https://robinhoodchain.blockscout.com/api",
    },
  },
  // Elysium mainnet (Kinetiq's Hyperliquid L2; gas in HYPE). V4 only: no V1, and no V3 pair yet (see PAIRS_99901).
  // Uniswap's addresses from its sdk-core (Uniswap/sdks#782) and universal-router (#534) deployments, each checked
  // to hold code on 2026-11-11; both routers simulated with the site's V4 swap encoding and expose msgSender().
  99901: {
    chainId: 99901,
    name: "Elysium",
    poolManager: "0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1",
    // 2.1.2 (Uniswap's SDK's choice) and 2.2.0.
    universalRouters: ["0xA13f7611115752DEB2B13813BDDE16A5073e4b45", "0x1B341FDD55d56F8E08409A2C25DDFad93Eb03C1a"],
    v4Quoter: "0x379F556c5a748BD7Cc9baF0F7A344094Ac1814f5",
    permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
    weth: "0xbA876237B0F021A6c6D852d6c26E107997cC5E81", // WHYPE
    // Not traded through: a constructor argument the factory needs, and what a future pair's reference pool must
    // come from.
    v3Factory: "0x1707327F626496A7b5b3872e7E4d2879Df7d7a9f",
    v1Factory: ZERO_ADDRESS,
    create2Deployer: ARACHNID_CREATE2,
    // safe.global does not support Elysium yet (2026-11-11), so the fee wallet is, for now, the same plain wallet as
    // the owner (V2_OWNER_SAFE with V2_OWNER_IS_EOA=yes). When Safe supports the chain, the owner moves both to a
    // Safe: escrow.setFeeWallet, then transferOwnership and the Safe's acceptOwnership on each contract.
    feeWallet: "0x25f39aE9329bA372D13b09E2Ae31A862dfB72be9",
    pairs: PAIRS_99901,
    // Robinhood's 0.0005 ETH and ETH range at HYPE = 0.034402 ETH ($73.33 / $2,131.54, LI.FI, 2026-11-11), through
    // scripts/lib/nativeSettings.ts. Recompute from the day's prices just before deploying.
    creationFee: 15n * 10n ** 15n, // 0.015 HYPE
    nativeTickLower: 12_200,
    explorer: {
      name: "Elysium Explorer",
      url: "https://elysium.kinetiq.xyz/explorer",
      apiUrl: "https://elysium.kinetiq.xyz/explorer/api",
    },
  },
};

/// The configuration for a chain id; throws for a chain that has none.
export function chainConfig(chainId: number | bigint): ChainConfig {
  const cfg = CHAINS[Number(chainId)];
  if (cfg === undefined) {
    throw new Error(`no V2 deployment config for chain ${chainId}: add an entry to scripts/chains.ts first`);
  }
  return cfg;
}
