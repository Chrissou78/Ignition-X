export interface ChainConfig {
  slug: string;
  chainId: number;
  name: string;
  rpcUrl: string;
  factoryAddress: `0x${string}`;
  wethAddress: `0x${string}`;
  confirmations: number;
  startBlock: bigint; // block the factory was deployed at — avoids scanning from genesis
}

export const chains: ChainConfig[] = [
  {
    slug: "robinhood",
    chainId: 4663,
    name: "Robinhood Chain",
    rpcUrl: "https://rpc.mainnet.chain.robinhood.com",
    // StakingUpgrade redeploy (2026-07-22) — StakingPool.sol now routes rewards
    // to treasury instead of queuing them when nobody is staked, which meant
    // StakingPoolFactory + LaunchFactory (immutable stakingPoolFactory) needed
    // fresh addresses. DisperseFee/PlatformFeeRouterV2/LiquidityFeeRouter were
    // untouched — only LaunchFactory itself moved. Old factory
    // (0x1b28feDC889044fE937e3cbC02586D33bC6044Dd) abandoned; anything
    // launched through it keeps trading, but this factory doesn't track it.
    factoryAddress: "0x540c33Ed3C0d24EE7E64c3f69562706aa99ABa95",
    wethAddress: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    confirmations: 1,
    startBlock: 16486000n, // shortly before the redeploy block (16486655 read at deploy time)
  },
  {
    slug: "robinhood-testnet",
    chainId: 46630,
    name: "Robinhood Chain Testnet",
    rpcUrl: "https://rpc.testnet.chain.robinhood.com",
    // StakingUpgrade redeploy (2026-07-22) — StakingPool.sol now routes rewards
    // to treasury instead of queuing them when nobody is staked, which meant
    // StakingPoolFactory + LaunchFactory (immutable stakingPoolFactory) needed
    // fresh addresses. DisperseFee/PlatformFeeRouterV2/LiquidityFeeRouter were
    // untouched — only LaunchFactory itself moved. Old factory
    // (0x368aD1716938b8738eF23e00a959FBB3832f996E) abandoned; anything
    // launched through it keeps trading, but this factory doesn't track it.
    factoryAddress: "0x8D2b7C51402ea42456a5bd3F8a0A78655aFb8698",
    wethAddress: "0x6Eb06592E88B1E11c6c4fdA0b595d00D79Ae06A9",
    confirmations: 1,
    startBlock: 92309000n, // shortly before the redeploy block (92309398 read at deploy time)
  },
];
