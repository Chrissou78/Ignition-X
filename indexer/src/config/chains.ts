import { REGISTRY } from "./chains.generated.js";

export interface ChainConfig {
  slug: string;
  chainId: number;
  name: string;
  rpcUrl: string;
  factoryAddress: `0x${string}`;
  wethAddress: `0x${string}`;
  platformFeeRouterV2Address: `0x${string}`;
  // Standalone contracts, never redeployed alongside any LaunchFactory
  // generation (unlike factoryAddress/feeLocker, which the fee-claimer
  // instead reads live off the factory itself — see feeClaimer.ts).
  liquidityFeeRouterAddress: `0x${string}`;
  disperseAddress: `0x${string}`;
  explorerUrl: string;
  confirmations: number;
  startBlock: bigint; // block the factory was deployed at — avoids scanning from genesis
  // NFT launchpad + marketplace (Phase 2) — optional because only
  // robinhood-testnet has these deployed so far; indexer.ts's NFT section
  // is skipped entirely for any chain where these are undefined, same
  // pattern as any other not-yet-deployed-on-this-chain contract.
  nftFactoryAddress?: `0x${string}`;
  nftMarketplaceAddress?: `0x${string}`;
  nftRevenueDistributorAddress?: `0x${string}`;
  // Music RWA (Phase 3) — optional, testnet only so far. Only the factory
  // address is needed here: every campaign's token/sale/distributor
  // contract is discovered dynamically from CampaignCreated, same pattern
  // as NFT collections being discovered from CollectionLaunched.
  // KYCVerifier itself needs no indexing (no on-chain events worth
  // mirroring beyond what the frontend already writes to kyc_applications).
  musicCampaignFactoryAddress?: `0x${string}`;
  // Token Locker (lock.ignition-x.com) — deployed via
  // ignition/modules/DeployTokenLocker.ts. One fixed contract per chain,
  // never redeployed per lock, same pattern as nftMarketplaceAddress.
  tokenLockerAddress?: `0x${string}`;
  tokenLockerV2Address?: `0x${string}`;
}

/** Identity fields (slug, chainId, name, rpcUrl, explorerUrl) come from the chain registry
 *  (config/chains/registry.json), never restated here. Everything else below is operational config. */
function identity(slug: string) {
  const r = REGISTRY.find((c) => c.slug === slug);
  if (!r) throw new Error(`chains.ts: "${slug}" is not in the chain registry`);
  return { slug: r.slug, chainId: r.chainId, name: r.name, rpcUrl: r.rpcUrl, explorerUrl: r.explorerUrl };
}

const CHAIN_DEFS: ChainConfig[] = [
  {
    ...identity("robinhood"),
    // BondingCurveUpgrade redeploy (2026-07-28) — recalibrated bonding-curve
    // tick bounds (owner-adjustable now via setBondingCurveTicks) so 80% of
    // PROJECT_SUPPLY sold lines up with the 4.2 ETH graduation threshold.
    // Reused the existing StakingPoolFactory (untouched). Previous factory
    // (0xF37C3fC6424E7E1E85De458a075cF01A515B313b) abandoned for NEW
    // launches; anything already launched through it keeps trading — this
    // config only controls what the indexer watches for new TokenLaunched
    // events (section 1 in indexer.ts scans `cfg.factoryAddress` directly,
    // not the DB-stored value) and what the frontend's create-token flow
    // calls, per frontend/config/chains.ts.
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
    wethAddress: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    // Never redeployed alongside any factory generation — confirmed against
    // live swap data, still the router every trade routes through.
    platformFeeRouterV2Address: "0x7BF89f4ae3c5Ff6296e10c742ED83dd836D75e22",
    liquidityFeeRouterAddress: "0x1422E1716CA79c7377A2FC604AD204d853f6a2d7",
    disperseAddress: "0x8D514Bd53F46c49C3EE906a3C234EFD419a3E361",
    confirmations: 1,
    startBlock: 21708110n, // block BondingCurveUpgrade#LaunchFactory was deployed at
    // NFT launchpad — see frontend/config/chains.ts's comment on these.
    // V4 (mint modes), deployed 2026-08-17. This MUST move whenever the
    // frontend's does: the indexer watches this address for CollectionLaunched,
    // so a stale value here means collections created through the new factory
    // are never indexed and never appear on the site, with nothing failing
    // loudly to say so. Superseded: 0x9c8071ce94c31b5D842471Bf2644A6D885fA0fE4
    // (no history lost — mainnet held zero collections at the switch).
    nftFactoryAddress: "0x271baFcC798EAEe64F4FE3603A33261afe02570a",
    nftMarketplaceAddress: "0xb65dFEcFdB2658534eE0770CC25c7852152EF1AC",
    nftRevenueDistributorAddress: "0xC2773a6aA55aEaAfd465D5eDdb91Ec6c27Ed595C",
    // TokenLocker (lock.ignition-x.com) V3 — see frontend/config/chains.ts's
    // comment on the same field. Mainnet's first and only deployment.
    tokenLockerAddress: "0x6c4365dBBAdc7dd4148603Df027d1C1EdC0fE2EF",
    // TokenLockerV2 (v2/scripts/deployed-locker.robinhood.json), deployed at block 85782999.
    tokenLockerV2Address: "0x56956E3A7dB5d13D890be9eDC934Ef5f3FFa675d",
  },
  // Elysium: V2 on Uniswap V4 only. The V1 factory and fee routers are the zero address, so every V1 read is skipped
  // (lib/v1Stack.ts) and launches come from the V2 pass. Start block: the first deployment transaction
  // (v2/scripts/deployed.elysium.json).
  {
    ...identity("elysium"),
    factoryAddress: "0x0000000000000000000000000000000000000000",
    wethAddress: "0xbA876237B0F021A6c6D852d6c26E107997cC5E81",
    platformFeeRouterV2Address: "0x0000000000000000000000000000000000000000",
    liquidityFeeRouterAddress: "0x0000000000000000000000000000000000000000",
    disperseAddress: "0x7db80640948252c7cd340790e1fc1c46fc79d2c0",
    confirmations: 1,
    startBlock: 4904178n,
    tokenLockerV2Address: "0xf04413Db6acfE9d75ac42589Ff62b093b7d90675",
  },
  {
    ...identity("robinhood-testnet"),
    // Same caveat as mainnet above — must match production's live factory,
    // confirmed against the database directly, not this repo's own redeploys.
    factoryAddress: "0x0707bdA41A6AEFe96Bfd7050BCb64ab2d021DbEd",
    wethAddress: "0x6Eb06592E88B1E11c6c4fdA0b595d00D79Ae06A9",
    platformFeeRouterV2Address: "0x2a250840f6204a581a34541249e635345aEA330B",
    liquidityFeeRouterAddress: "0x8D5b95E3C9cA9D20A0b78992c039E625bB0A17Ae",
    disperseAddress: "0x2f97b69b60c279C0BbaE5682352Dc2610882FB1c",
    confirmations: 1,
    startBlock: 92309000n, // only used if this chain's row doesn't exist yet in prod — it does, so unused in practice
    // Phase 2 NFT launchpad — deployed via ignition/modules/DeployNFT.ts,
    // testnet only for now (mainnet not deployed yet).
    // V4 (mint modes) — see frontend/config/chains.ts's comment on the same
    // fields for the superseded factory addresses. Only CollectionLaunched is
    // read from the factory itself, so collections created by an older factory
    // keep being indexed from their own contract addresses.
    nftFactoryAddress: "0x4179c6EF51D38D5Da90027Fb256eC22F68841147",
    nftMarketplaceAddress: "0xA6CF790F29Ab9eE8dFb852C1e882Fc2ee33704dc",
    nftRevenueDistributorAddress: "0x253E6C31c93Fb5Fa2C58B4680be03af5B50bF501",
    // Phase 3 Music RWA — deployed via ignition/modules/DeployMusicRWA.ts.
    musicCampaignFactoryAddress: "0xF3525Dca5b6f55E1a54d77a9a083506f4e4A71CF",
    // Token Locker — deployed via ignition/modules/DeployTokenLocker.ts.
    // V4 (adds vesting schedules) — see frontend/config/chains.ts.
    tokenLockerAddress: "0xb29382ba9208056bf9b2F64F64d5A7E1b0C24fC9",
  },
];

// Every live registry chain must be configured here and vice versa (the indexer indexes live chains only).
{
  const live = REGISTRY.filter((c) => c.status === "live").map((c) => c.slug).sort().join(",");
  const configured = CHAIN_DEFS.map((c) => c.slug).sort().join(",");
  if (live !== configured) {
    throw new Error(`chains.ts: live registry chains [${live}] do not match configured chains [${configured}]`);
  }
  for (const c of CHAIN_DEFS) {
    const wrapped = REGISTRY.find((r) => r.slug === c.slug)?.wrappedNative;
    if (wrapped?.toLowerCase() !== c.wethAddress.toLowerCase()) {
      throw new Error(`chains.ts: ${c.slug} wethAddress ${c.wethAddress} does not match the registry's wrappedNative ${wrapped}`);
    }
  }
}

/**
 * Per-chain RPC override, from the environment.
 *
 * Applied to the exported config rather than at each call site, so the
 * indexer, the fee claimer and every backfill pick it up without changes.
 *
 * The public Robinhood RPC rate-limits hard on any bulk historical scan —
 * backfillStakingRewards spent most of its time in 429 backoff — and the live
 * indexer's own log shows RpcRequestError under normal load. A private
 * endpoint fixes both.
 *
 *   RPC_URL_ROBINHOOD=https://robinhood-mainnet.g.alchemy.com/v2/<key>
 *   RPC_URL_ROBINHOOD_TESTNET=...
 *
 * Falls back to the public URL when unset, so nothing breaks without it.
 */
function envRpcUrl(slug: string): string | undefined {
  const key = `RPC_URL_${slug.toUpperCase().replace(/-/g, "_")}`;
  const value = process.env[key]?.trim();
  return value ? value : undefined;
}

export const chains: ChainConfig[] = CHAIN_DEFS.map((c) => {
  const override = envRpcUrl(c.slug);
  return override ? { ...c, rpcUrl: override } : c;
});

/** True when this chain is talking to a private endpoint — lets a bulk scan
 *  drop its self-throttling, which only exists for the public one. */
export function hasPrivateRpc(slug: string): boolean {
  return envRpcUrl(slug) !== undefined;
}
