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
    slug: "robinhood-testnet",
    chainId: 46630,
    name: "Robinhood Chain Testnet",
    rpcUrl: "https://rpc.testnet.chain.robinhood.com",
    factoryAddress: "0x0707bdA41A6AEFe96Bfd7050BCb64ab2d021DbEd",
    wethAddress: "0x6Eb06592E88B1E11c6c4fdA0b595d00D79Ae06A9",
    confirmations: 1,
    startBlock: 89896000n, // slightly before your first known deployment block
  },
  // Add future chains here — one entry each, nothing else in this file changes.
];
