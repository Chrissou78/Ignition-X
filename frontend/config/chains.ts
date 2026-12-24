import { defineChain, type Chain } from "viem";
import { REGISTRY } from "./chains.generated";
import { chainConstants } from "./chainConstants";

export interface ChainUiConfig {
  /** INTERNAL identity. This is the `chains.slug` value in Postgres and the
   *  slug the indexer uses, including for its RPC_URL_<SLUG> env override.
   *  It is deliberately NOT the public URL segment — see routeSlug. */
  slug: string;
  /** PUBLIC URL segment, the numeric EIP-155 chain id as a string.
   *
   *  Split from `slug` rather than renaming it. The slug is load-bearing in
   *  two places a URL change must not touch: `eq("slug", chain.slug)` against
   *  the chains table in ~10 query helpers, and the indexer's
   *  `RPC_URL_${slug.toUpperCase()}` env key, which would have become
   *  RPC_URL_4663. Decoupling the two costs one field and no migration.
   *
   *  The chain id is the right public identifier anyway: it is what a wallet
   *  actually switches to, it is unambiguous, and it is not a company's name. */
  routeSlug: string;
  name: string;
  chainId: number;
  rpcUrl: string;
  nativeCurrencyLabel: string;
  wethAddress: `0x${string}`;
  factoryAddress: `0x${string}`;
  feeLockerAddress: `0x${string}`;
  disperseAddress: `0x${string}`;
  swapRouterAddress: `0x${string}`;
  uniswapFactoryAddress: `0x${string}`;
  positionManagerAddress: `0x${string}`;
  liquidityFeeRouterAddress: `0x${string}`;
  quoterV2Address: `0x${string}`;
  explorerUrl: string;
  v4PoolManager: `0x${string}`;
  v4PositionManager: `0x${string}`;
  v4StateView: `0x${string}`;
  v4Quoter: `0x${string}`;
  permit2: `0x${string}`;
  platformFeeRouterV2Address: `0x${string}`;
  platformFeeRecipient: `0x${string}`;
  isTestnet: boolean;
  // Dexscreener's own chain slug (e.g. "ethereum", "base"), used to look up
  // paid Enhanced Token Info orders. Leave unset on chains Dexscreener
  // doesn't index — the lookup is skipped entirely rather than always
  // resolving to "not paid".
  dexscreenerSlug?: string;
  // Moontok's own chain slug, used in its URL path (moontok.io/en/<slug>/<token>).
  // Unset on chains it doesn't index — the lookup is then skipped entirely
  // rather than always answering "not listed". Confirmed on 2026-08-22 that
  // Moontok indexes Robinhood mainnet: 19 of its front-page pairs were on it.
  moontokSlug?: string;
  // no viemChain field here — removed
  // NFT launchpad + marketplace (Phase 2) — optional, only set on chains
  // where these are actually deployed (robinhood-testnet only so far).
  nftFactoryAddress?: `0x${string}`;
  nftMarketplaceAddress?: `0x${string}`;
  // Reward distribution for NFT holders — one shared contract, any
  // collection, any ERC-20 (or native ETH) as the reward. See
  // contracts/NFTRevenueDistributor.sol.
  nftRevenueDistributorAddress?: `0x${string}`;
  // Music RWA (Phase 3) — optional until KYCVerifier/etc. are deployed on a
  // given chain. usdgAddress is reserved for the REAL USDG token only (set
  // on mainnet, where it's already live and used elsewhere as a swap-routing
  // hub) — never point it at a mock. testnetMockUsdgAddress is the separate,
  // clearly-named field for the plain MockERC20 deployed alongside the
  // testnet Music RWA contracts purely for dev/testing (no peg to anything,
  // public mint) — see musicRwaPaymentTokenAddress() below for the one place
  // that's allowed to conflate the two.
  kycVerifierAddress?: `0x${string}`;
  usdgAddress?: `0x${string}`;
  testnetMockUsdgAddress?: `0x${string}`;
  musicCampaignFactoryAddress?: `0x${string}`;
  // Token Locker (lock.ignition-x.com) — one fixed contract per chain.
  tokenLockerAddress?: `0x${string}`;
  // TokenLockerV2 (v2/contracts/TokenLockerV2.sol). Unset until deployed; once set, new locks go here and the
  // original locker stays managed for the locks it already holds.
  tokenLockerV2Address?: `0x${string}`;
}


/** Identity fields (slug, routeSlug, name, chainId, rpcUrl, explorerUrl, isTestnet, native symbol) come from the chain
 *  registry (config/chains/registry.json), never restated here, plus the DexScreener chain id
 *  (config/chainConstants.ts). Everything else below is operational config. */
function identity(slug: string) {
  const r = REGISTRY.find((c) => c.slug === slug);
  if (!r) throw new Error(`chains.ts: "${slug}" is not in the chain registry`);
  return {
    slug: r.slug,
    routeSlug: r.routeSlug,
    name: r.name,
    chainId: r.chainId,
    rpcUrl: r.rpcUrl,
    explorerUrl: r.explorerUrl,
    isTestnet: r.isTestnet,
    nativeCurrencyLabel: r.native.symbol,
    // DexScreener's chain id lives in config/chainConstants.ts; unset (not null) where it does not index the chain.
    dexscreenerSlug: chainConstants(slug).dexscreenerSlug ?? undefined,
  };
}

export const chains: ChainUiConfig[] = [
  {
    ...identity("robinhood"),
    wethAddress: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    // CreatorFeeUpgrade (2026-09-06). Launches now choose at creation whether
    // LP fees fund a StakingPool or accrue to the creator in a CreatorFeeVault
    // (contracts/CreatorFeeVault.sol). Superseded: 0xD5F6c6Ab9B74Ef7211B683904FE85BF1f69C3d9A.
    //
    // This redeploy did NOT create a new FeeLocker, unlike every previous one.
    // The constructor adopts the live locker (0x38719AEe...) and the outgoing
    // factory handed ownership over, so all nine existing positions, their
    // lifetime totals and their staking pools are untouched and feeLockerAddress
    // below is unchanged. The handover is two calls because FeeLocker is
    // Ownable2Step: transferFeeLockerOwnership only offers, acceptFeeLockerOwnership
    // completes. Verified on-chain that all nine tokens still resolve through
    // this factory's stakingPoolOf fallback to the superseded one before it ran.
    // Position ids are keys into the ADOPTED locker's mapping, so this factory
    // starts its counter at 10 — the outgoing factory's high-water mark.
    // 0x07cb4c21... was deployed first and started at 0 while position 0 was in
    // use; its first launch would have overwritten that live position instead of
    // failing. It never launched anything and was replaced before it could.
    // Adds the owner passthroughs a StakingPool and a CreatorFeeVault need:
    // both are owned by the factory, so any onlyOwner function on them with
    // no passthrough here is unreachable by anyone, permanently. The vault
    // fee recipient and the staking pool rescue hatch were both in that
    // state. Superseded 0xB742cDD9CB4b1d845233599c83366fCfC7d03145, which was correct but sealed.
    factoryAddress: "0x29cdeC8A83cD4017eC1Ec94e71CaC200eFE4d38a",
    feeLockerAddress: "0x38719AEe4C5F127ED8761790911a75d67049561E",
    disperseAddress: "0x8D514Bd53F46c49C3EE906a3C234EFD419a3E361",
    swapRouterAddress: "0xCaf681a66D020601342297493863E78C959E5cb2",
    uniswapFactoryAddress: "0x1f7d7550B1b028f7571E69A784071F0205FD2EfA",
    positionManagerAddress: "0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3",
    liquidityFeeRouterAddress: "0x1422E1716CA79c7377A2FC604AD204d853f6a2d7",
    quoterV2Address: "0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7",
    v4PoolManager: "0x8366a39CC670B4001A1121B8F6A443A643e40951",
    v4PositionManager: "0x58daec3116aae6D93017bAAea7749052E8a04fA7",
    v4StateView: "0xF3334192D15450CdD385c8B70e03f9A6bD9E673b",
    v4Quoter: "0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94",
    permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
    platformFeeRouterV2Address: "0x7BF89f4ae3c5Ff6296e10c742ED83dd836D75e22",
    platformFeeRecipient: "0x72388d2b7ABaC743107a3251C6652B9d49C215C4",
    // Already live and used as a swap-routing hub (see hubTokens in
    // config/chainConstants.ts) — the Music RWA plan's chosen investment/payout currency.
    usdgAddress: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    // dexscreenerSlug comes from config/chainConstants.ts (via identity() above).
    moontokSlug: "robinhood",
    // NFT launchpad + marketplace + holder rewards — mainnet's first
    // deployment, carrying every audit fix made on testnet (V2 factory/
    // marketplace hardening, LaunchNFT's setBaseURI/freezeMetadata, and
    // NFTRevenueDistributor's tokenId bound). Fee recipient set in the
    // constructor, so no post-deploy setter call was needed.
    // V4 — mint modes (Ordered / Random / Premint), deployed 2026-08-17 via
    // ignition/modules/DeployNFTV4.ts together with its own LaunchNFT clone
    // implementation (0xa7125455A4ee16689D92a737599874c11A263Db2); a factory
    // hardcodes the implementation it clones, so the two always move
    // together. Both verified on Blockscout.
    //
    // Supersedes 0x9c8071ce94c31b5D842471Bf2644A6D885fA0fE4, which had no
    // mint-mode argument at all — confirmed against its on-chain ABI. Never
    // createCollection against it again. Nothing was stranded by the switch:
    // mainnet held zero collections at the time, which is exactly why it was
    // done then rather than later.
    nftFactoryAddress: "0x271baFcC798EAEe64F4FE3603A33261afe02570a",
    nftMarketplaceAddress: "0xb65dFEcFdB2658534eE0770CC25c7852152EF1AC",
    nftRevenueDistributorAddress: "0xC2773a6aA55aEaAfd465D5eDdb91Ec6c27Ed595C",
    // TokenLocker (lock.ignition-x.com) — mainnet's first and only
    // TokenLocker deployment. This comment used to say "V3"; it is in fact
    // V5, confirmed on 2026-08-15 by diffing Blockscout's verified source
    // against contracts/TokenLocker.sol — byte-identical, 31,294 characters
    // each, so what is deployed IS the current file, vesting schedules and
    // the 10%-on-any-reward-withdrawal rule included. See the testnet entry
    // below for the version history.
    tokenLockerAddress: "0x6c4365dBBAdc7dd4148603Df027d1C1EdC0fE2EF",
    // TokenLockerV2: every new lock goes here (v2/scripts/deployed-locker.robinhood.json).
    tokenLockerV2Address: "0x56956E3A7dB5d13D890be9eDC934Ef5f3FFa675d",
  },

  // Elysium (Kinetiq's Hyperliquid L2, gas in HYPE): V2 launches on Uniswap V4 only. Every V1/V3 address is the zero
  // address: no V1 factory, fee locker, V3 router or platform fee router (the swap page routes through LI.FI there,
  // lib/swapRouting.ts). Deployed 2026-11-12 (v2/scripts/deployed*.elysium.json); Uniswap's V4 periphery from its SDK.
  {
    ...identity("elysium"),
    wethAddress: "0xbA876237B0F021A6c6D852d6c26E107997cC5E81", // WHYPE
    factoryAddress: "0x0000000000000000000000000000000000000000",
    feeLockerAddress: "0x0000000000000000000000000000000000000000",
    disperseAddress: "0x7db80640948252c7cd340790e1fc1c46fc79d2c0",
    swapRouterAddress: "0x0000000000000000000000000000000000000000",
    uniswapFactoryAddress: "0x0000000000000000000000000000000000000000",
    // Uniswap's V3 position manager: TokenLockerV2 accepts its positions, so the lock page can list them.
    positionManagerAddress: "0xF025e0Fe9E331A0eF05c2ad3C4E9C64b625cda6f",
    liquidityFeeRouterAddress: "0x0000000000000000000000000000000000000000",
    quoterV2Address: "0x0000000000000000000000000000000000000000",
    v4PoolManager: "0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1",
    v4PositionManager: "0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518",
    v4StateView: "0x27eD73aE0652fdCf71d6793412A7525f32bE9dfE",
    v4Quoter: "0x379F556c5a748BD7Cc9baF0F7A344094Ac1814f5",
    permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
    platformFeeRouterV2Address: "0x0000000000000000000000000000000000000000",
    // The interim fee wallet until safe.global supports Elysium (v2/scripts/chains.ts).
    platformFeeRecipient: "0x25f39aE9329bA372D13b09E2Ae31A862dfB72be9",
    tokenLockerV2Address: "0xf04413Db6acfE9d75ac42589Ff62b093b7d90675",
  },

  {
    ...identity("robinhood-testnet"),
    wethAddress: "0x6Eb06592E88B1E11c6c4fdA0b595d00D79Ae06A9",
    // The factory the indexer watches and the one that has launched tokens (nextPositionId 2, checked on-chain
    // 2026-10-21). This file used to say 0x8D2b7C51402ea42456a5bd3F8a0A78655aFb8698, a LaunchFactory that is
    // deployed but has never launched anything (nextPositionId 0); tokens created through it would not have been
    // indexed. feeLockerAddress is the locker THIS factory owns (factory.feeLocker()); the old value,
    // 0xE60D3dC16c633ac150Aa7e9d1d45F9d7A8277C89, belonged to the unused factory.
    factoryAddress: "0x0707bdA41A6AEFe96Bfd7050BCb64ab2d021DbEd",
    feeLockerAddress: "0x5359Fc85bbE1C5d79FbAE0707FEd89788aa650c5",
    disperseAddress: "0x2f97b69b60c279C0BbaE5682352Dc2610882FB1c",
    swapRouterAddress: "0x11B486c5cA62331F06C21cc84AB15Fd2676035d0",
    uniswapFactoryAddress: "0x19af36108D7c16026e37e7973274a0Ba1FD46380",
    positionManagerAddress: "0x7C9A1a734CC321B2fA96064733a2b74d748EFa2e",
    liquidityFeeRouterAddress: "0x8D5b95E3C9cA9D20A0b78992c039E625bB0A17Ae",
    quoterV2Address: "0x5d5704D1aA18e1CE570cA697BE6230b47b9f65De",
    v4PoolManager: "0x0000000000000000000000000000000000000000",
    v4PositionManager: "0x0000000000000000000000000000000000000000",
    v4StateView: "0x0000000000000000000000000000000000000000",
    v4Quoter: "0x0000000000000000000000000000000000000000",
    permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
    platformFeeRouterV2Address: "0x2a250840f6204a581a34541249e635345aEA330B",
    platformFeeRecipient: "0x620f1934A9106FaA21878C05Fe9cb518B94E7a1e",
    // V4 (mint modes: Ordered / Random / Premint). Deployed via
    // ignition/modules/DeployNFTV4.ts, together with a new LaunchNFT clone
    // implementation (0x9a041467Cc2d6788130E4B6ed6533ab3df4f5209) — a
    // factory hardcodes the implementation it clones, so the two always move
    // together. Superseded factories, never createCollection against them
    // again: V3 0xF37f0955743E130a838CAb093bA64B5BEA7A3893 (identical
    // behaviour, abandoned only because a source-comment change moved its
    // metadata hash), V2 0x6E121546D99ECcC619D7263874f87f6414035edB, V1
    // 0x219ecc6D9Bd696233Cd6055D3Da6035Fc4DBbb7D. Collections already created
    // by those keep working — a clone is bound to the implementation it was
    // created against, so nothing already minted changes.
    nftFactoryAddress: "0x4179c6EF51D38D5Da90027Fb256eC22F68841147",
    nftMarketplaceAddress: "0xA6CF790F29Ab9eE8dFb852C1e882Fc2ee33704dc",
    nftRevenueDistributorAddress: "0x253E6C31c93Fb5Fa2C58B4680be03af5B50bF501",
    // Music RWA (Phase 3). testnetMockUsdgAddress is a plain MockERC20
    // (public mint, no peg to anything) deployed specifically for testing
    // this flow — testnet has no real USDG, and usdgAddress itself stays
    // unset here deliberately (that field means "the real USDG token", per
    // its doc comment above; see musicRwaPaymentTokenAddress() for the one
    // place code is allowed to fall back to this mock). Deploy record in
    // ignition/deployments/chain-46630.
    testnetMockUsdgAddress: "0x2567bDdaaAEd2Ee4951b87665ae4967E6aBf5d30",
    kycVerifierAddress: "0x1e5683Fd353d5F2cc4aDbDcdfFb67Ad89cA4A7AD",
    musicCampaignFactoryAddress: "0xF3525Dca5b6f55E1a54d77a9a083506f4e4A71CF",
    // Token Locker — deployed via ignition/modules/DeployTokenLocker.ts.
    // V3 (audit hardening on top of V2's LP-NFT locking + flat 0.001 ETH
    // lock fee): lock() now records the actual amount received rather than
    // the requested amount — fixes a fee-on-transfer/deflationary-token
    // principal mismatch that could leave a later unlock() unable to pay
    // out in full — and _harvest()'s external calls are try/catch-wrapped
    // so a misbehaving staking pool can never block unlock() from
    // returning principal. Also corrects feeRecipient to the real
    // platform fee wallet. Deployed via
    // ignition/modules/DeployTokenLockerV3.ts.
    // V4 adds vesting schedules (lockVesting: N equal tranches in one tx for
    // one flat fee) and is the address below. V1
    // (0x1f565aCa7fFF7254922b94A7A842D54bB5B4D2f1), V2
    // (0x0446649e23f0D16d8EB28F3188992fC034AA9640) and V3
    // (0x5a7bFfEAEF9f2B9b326020636c4d2Fb3AFAb192F) are all superseded —
    // never lock() a token against any of them again. Safe to supersede
    // outright: all three held zero locks when V4 was deployed.
    tokenLockerAddress: "0xb29382ba9208056bf9b2F64F64d5A7E1b0C24fC9",
  },
];

// Every live registry chain must have an operational config here, and every config here must be in the registry, so a
// chain cannot be marked live without its addresses (or the reverse) and slip through.
{
  const live = REGISTRY.filter((c) => c.status === "live").map((c) => c.slug).sort().join(",");
  const configured = chains.map((c) => c.slug).sort().join(",");
  if (live !== configured) {
    throw new Error(`chains.ts: live registry chains [${live}] do not match configured chains [${configured}]`);
  }
  for (const c of chains) {
    const wrapped = REGISTRY.find((r) => r.slug === c.slug)?.wrappedNative;
    if (wrapped?.toLowerCase() !== c.wethAddress.toLowerCase()) {
      throw new Error(`chains.ts: ${c.slug} wethAddress ${c.wethAddress} does not match the registry's wrappedNative ${wrapped}`);
    }
  }
}

// The one place allowed to conflate real USDG with the testnet mock — every
// Music RWA page/hook that needs "the token MusicRevenueSale/
// DividendDistributor actually deal in on this chain" should call this
// instead of reading chain.usdgAddress directly, so that field stays
// strictly "the real USDG token" per its own doc comment.
export function musicRwaPaymentTokenAddress(chain: ChainUiConfig): `0x${string}` | undefined {
  return chain.usdgAddress ?? chain.testnetMockUsdgAddress;
}

// Resolves EITHER identifier. Public URLs carry routeSlug ("4663"), but the
// legacy name slug stays valid so old links, bookmarks and anything already
// indexed keep resolving rather than 404-ing — middleware redirects those to
// the canonical routeSlug form.
/**
 * Server-side RPC override, mirroring indexer/src/config/chains.ts.
 *
 * The API routes that read contracts (save-metadata, admin/fee-wallets, …) do
 * so from the VPS, over the same public endpoint the indexer is hammering from
 * that same IP — so a route's single read can be throttled while everything
 * else looks fine, and it fails in a way that has nothing to do with the token
 * being read. This lets the server be pointed somewhere with headroom without
 * a code change:
 *
 *   RPC_URL_ROBINHOOD=https://…
 *
 * NOT prefixed NEXT_PUBLIC, deliberately: it resolves to undefined in the
 * browser bundle, so the client keeps using the public URL and a private
 * endpoint is never shipped to visitors.
 */
export function serverRpcOverride(slug: string): string | undefined {
  if (typeof window !== "undefined") return undefined;
  const key = `RPC_URL_${slug.toUpperCase().replace(/-/g, "_")}`;
  const value = process.env[key]?.trim();
  return value ? value : undefined;
}

/** The URL server-side reads should use for this chain. Client code keeps
 *  using `chain.rpcUrl`, which wagmi is configured with. */
export function serverRpcUrl(config: ChainUiConfig): string {
  return serverRpcOverride(config.slug) ?? config.rpcUrl;
}

export function getChainConfig(slugOrRouteSlug: string | undefined): ChainUiConfig | undefined {
  return chains.find((c) => c.slug === slugOrRouteSlug || c.routeSlug === slugOrRouteSlug);
}

// The registry-aware routeSlugFor / isLegacyChainSlug live in lib/chainRegistry.ts (they must also know coming-soon
// chains; getChainConfig above only knows live ones).

export function getChainConfigByChainId(chainId: number | undefined): ChainUiConfig | undefined {
  return chains.find((c) => c.chainId === chainId);
}

const viemChainCache = new Map<number, Chain>();

export function toViemChain(config: ChainUiConfig): Chain {
  const cached = viemChainCache.get(config.chainId);
  if (cached) return cached;

  const chain = defineChain({
    id: config.chainId,
    name: config.name,
    nativeCurrency: { decimals: 18, name: "Ether", symbol: config.nativeCurrencyLabel },
    rpcUrls: { default: { http: [config.rpcUrl] } },
    blockExplorers: { default: { name: "Explorer", url: config.explorerUrl } },
    testnet: config.isTestnet,
  });

  viemChainCache.set(config.chainId, chain);
  return chain;
}
