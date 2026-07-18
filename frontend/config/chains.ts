import { defineChain, type Chain } from "viem";

export interface ChainUiConfig {
  slug: string;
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
  platformFeeRouterAddress: `0x${string}`;
  platformFeeRouterV2Address: `0x${string}`;
  platformFeeRecipient: `0x${string}`;
  isTestnet: boolean;
  // no viemChain field here — removed
}


export const chains: ChainUiConfig[] = [
  {
    slug: "robinhood",
    name: "Robinhood",
    chainId: 4663,
    rpcUrl: "https://rpc.mainnet.chain.robinhood.com",
    nativeCurrencyLabel: "ETH",
    wethAddress: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    factoryAddress: "0x4941b86617F196d91927a1d0AAee31F1bEC65302", // v3 — burn-enabled FeeLocker
    feeLockerAddress: "0x5c59F9D69036DE21EFb7F436CBCE85DfdaB30af3", // deployed alongside v3 factory above
    disperseAddress: "0xaA2114E24E67635555e0f252E30Fc89f4300D1f1",
    swapRouterAddress: "0xCaf681a66D020601342297493863E78C959E5cb2",
    uniswapFactoryAddress: "0x1f7d7550B1b028f7571E69A784071F0205FD2EfA",
    positionManagerAddress: "0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3",
    liquidityFeeRouterAddress: "0x3F665EA774D90b3F0159D4d7De6775F7D1E8A95f",
    quoterV2Address: "0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7",
    explorerUrl: "https://robinhoodchain.blockscout.com",
    // Uniswap V4
    v4PoolManager: "0x8366a39CC670B4001A1121B8F6A443A643e40951",
    v4PositionManager: "0x58daec3116aae6D93017bAAea7749052E8a04fA7",
    v4StateView: "0xF3334192D15450CdD385c8B70e03f9A6bD9E673b",
    v4Quoter: "0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94",
    permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
    // Platform fees
    platformFeeRouterAddress: "0xCA8eD933fB09762d36b6dA017b226A395C778408",
    platformFeeRouterV2Address: "0xF6edebFF92116dAF5AcB2F57b72D41842281c686",
    platformFeeRecipient: "0x620f1934A9106FaA21878C05Fe9cb518B94E7a1e",
    isTestnet: false,
  },

  {
    slug: "robinhood-testnet",
    name: "Robinhood Testnet",
    chainId: 46630,
    rpcUrl: "https://rpc.testnet.chain.robinhood.com",
    nativeCurrencyLabel: "ETH",
    wethAddress: "0x6Eb06592E88B1E11c6c4fdA0b595d00D79Ae06A9", // fill in with your actual testnet WETH address
    factoryAddress: "0x547971ab372309d02a78aF67b2d57c839fC0C15A",
    feeLockerAddress: "0x1942386A07B70fAf2C79381c9Ab1b68D35250e51", // fill in once a v3 factory is deployed on testnet too
    disperseAddress: "0x9D561F8Faf4C78Eb0C6951A2256a43Bce0c1cf23",
    swapRouterAddress: "0x11B486c5cA62331F06C21cc84AB15Fd2676035d0",
    uniswapFactoryAddress: "0x19af36108D7c16026e37e7973274a0Ba1FD46380",
    positionManagerAddress: "0x7C9A1a734CC321B2fA96064733a2b74d748EFa2e",
    liquidityFeeRouterAddress: "0x0000000000000000000000000000000000000000",
    quoterV2Address: "0x5d5704D1aA18e1CE570cA697BE6230b47b9f65De",
    explorerUrl: "https://explorer.testnet.chain.robinhood.com",
    // Uniswap V4 — not yet deployed/verified on testnet, placeholders
    v4PoolManager: "0x0000000000000000000000000000000000000000",
    v4PositionManager: "0x0000000000000000000000000000000000000000",
    v4StateView: "0x0000000000000000000000000000000000000000",
    v4Quoter: "0x0000000000000000000000000000000000000000",
    permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
    // Platform fees — not yet deployed on testnet
    platformFeeRouterAddress: "0x0000000000000000000000000000000000000000",
    platformFeeRouterV2Address: "0x0000000000000000000000000000000000000000",
    platformFeeRecipient: "0x620f1934A9106FaA21878C05Fe9cb518B94E7a1e",
    isTestnet: true,
  },
];

export function getChainConfig(slug: string | undefined): ChainUiConfig | undefined {
  return chains.find((c) => c.slug === slug);
}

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
