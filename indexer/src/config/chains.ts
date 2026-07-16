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
    factoryAddress: "0xF37C3fC6424E7E1E85De458a075cF01A515B313b", // new LaunchFactory (204200 ticks + first-buy)
    wethAddress: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    confirmations: 1,
    startBlock: 0n, // set below — replace with actual deploy block
  },
  {
    slug: "robinhood-testnet",
    chainId: 46630,
    name: "Robinhood Chain Testnet",
    rpcUrl: "https://rpc.testnet.chain.robinhood.com",
    factoryAddress: "0x0707bdA41A6AEFe96Bfd7050BCb64ab2d021DbEd",
    wethAddress: "0x6Eb06592E88B1E11c6c4fdA0b595d00D79Ae06A9",
    confirmations: 1,
    startBlock: 89896000n,
  },
];
