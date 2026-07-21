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
    // V4 redeploy (2026-07-21) — adds StakingPoolFactory wiring, fixes the
    // Deploy.ts constructor-arg mismatch that predated it. Old factory
    // (0xF37C3fC6...) is abandoned; anything launched through it keeps
    // trading, but the new factory/StakingPoolFactory don't track it.
    factoryAddress: "0x1b28feDC889044fE937e3cbC02586D33bC6044Dd",
    wethAddress: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    confirmations: 1,
    startBlock: 15704000n, // shortly before the redeploy block (15704409 in the ignition journal)
  },
  {
    slug: "robinhood-testnet",
    chainId: 46630,
    name: "Robinhood Chain Testnet",
    rpcUrl: "https://rpc.testnet.chain.robinhood.com",
    // Same V4 redeploy, testnet side. Old factory (0x0707bdA4...) abandoned.
    factoryAddress: "0x368aD1716938b8738eF23e00a959FBB3832f996E",
    wethAddress: "0x6Eb06592E88B1E11c6c4fdA0b595d00D79Ae06A9",
    confirmations: 1,
    startBlock: 92067000n, // shortly before the redeploy block (92067655 in the ignition journal)
  },
];
