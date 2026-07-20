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
    factoryAddress: "0xb735Cc26f0DC03373cE0d5518752f75964F783a7",
    feeLockerAddress: "0x4C6e4BFf02bbDF76c6eD2251E438AC5BF918fE82",
    disperseAddress: "0xcEfc3Bc6950A67B8Ab8ecD20EB9d93f84B8EaB56",
    swapRouterAddress: "0xCaf681a66D020601342297493863E78C959E5cb2",
    uniswapFactoryAddress: "0x1f7d7550B1b028f7571E69A784071F0205FD2EfA",
    positionManagerAddress: "0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3",
    liquidityFeeRouterAddress: "0x367677ABe0c895A772A2Ab0D2e97AFBae84A319a",
    quoterV2Address: "0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7",
    explorerUrl: "https://robinhoodchain.blockscout.com",
    v4PoolManager: "0x8366a39CC670B4001A1121B8F6A443A643e40951",
    v4PositionManager: "0x58daec3116aae6D93017bAAea7749052E8a04fA7",
    v4StateView: "0xF3334192D15450CdD385c8B70e03f9A6bD9E673b",
    v4Quoter: "0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94",
    permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
    platformFeeRouterV2Address: "0x82ba2c1083E748f3A9b280A57D5047Ac57a468a9",
    platformFeeRecipient: "0x620f1934A9106FaA21878C05Fe9cb518B94E7a1e",
    isTestnet: false,
  },

  {
    slug: "robinhood-testnet",
    name: "Robinhood Testnet",
    chainId: 46630,
    rpcUrl: "https://rpc.testnet.chain.robinhood.com",
    nativeCurrencyLabel: "ETH",
    wethAddress: "0x6Eb06592E88B1E11c6c4fdA0b595d00D79Ae06A9",
    factoryAddress: "0x687CD5c8f4B60C2b85Ac7B663DFFAA5E4adbEB6b",
    feeLockerAddress: "0xB1b5DaE291bA6dE3265105322C70BB260bAfa549",
    disperseAddress: "0xC29008F1c8978a1aABC2FD4B056800656EeEe18d",
    swapRouterAddress: "0x11B486c5cA62331F06C21cc84AB15Fd2676035d0",
    uniswapFactoryAddress: "0x19af36108D7c16026e37e7973274a0Ba1FD46380",
    positionManagerAddress: "0x7C9A1a734CC321B2fA96064733a2b74d748EFa2e",
    liquidityFeeRouterAddress: "0xaA83828D9f198fbBF367CEc21Fc930168f5Eb410",
    quoterV2Address: "0x5d5704D1aA18e1CE570cA697BE6230b47b9f65De",
    explorerUrl: "https://explorer.testnet.chain.robinhood.com",
    v4PoolManager: "0x0000000000000000000000000000000000000000",
    v4PositionManager: "0x0000000000000000000000000000000000000000",
    v4StateView: "0x0000000000000000000000000000000000000000",
    v4Quoter: "0x0000000000000000000000000000000000000000",
    permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
    platformFeeRouterV2Address: "0x57675D23EDB032DfE04cf5C1D459857bf5647f3e",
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
