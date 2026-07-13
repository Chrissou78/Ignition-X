export interface ChainUiConfig {
  slug: string;
  chainId: number;
  name: string;
  nativeCurrencyLabel: string;
  rpcUrl: string;
  explorerUrl: string;
  factoryAddress: `0x${string}`;
  wethAddress: `0x${string}`;
  apiBaseUrl: string;
  logo: string; // path under /public
  accentColor: string; // for per-chain theming
}

export const chains: ChainUiConfig[] = [
  {
    slug: "robinhood-testnet",
    chainId: 46630,
    name: "Robinhood Chain Testnet",
    nativeCurrencyLabel: "ETH",
    rpcUrl: "https://rpc.testnet.chain.robinhood.com",
    explorerUrl: "https://explorer.testnet.chain.robinhood.com",
    factoryAddress: "0x0707bdA41A6AEFe96Bfd7050BCb64ab2d021DbEd",
    wethAddress: "0x6Eb06592E88B1E11c6c4fdA0b595d00D79Ae06A9",
    apiBaseUrl: process.env.NEXT_PUBLIC_INDEXER_API_ROBINHOOD_TESTNET ?? "http://localhost:4000",
    logo: "/chains/robinhood.svg",
    accentColor: "#00C805",
  },
  // Add future chains here — one entry each. Routing, theming, and data
  // fetching all key off this array with no other code changes needed.
];

export function getChainConfig(slug: string): ChainUiConfig | undefined {
  return chains.find((c) => c.slug === slug);
}
