export interface ChainUiConfig {
  slug: string;
  name: string;
  chainId: number;
  rpcUrl: string;
  nativeCurrencyLabel: string;
  wethAddress: `0x${string}`;
  factoryAddress: `0x${string}`;
  disperseAddress: `0x${string}`;
  swapRouterAddress: `0x${string}`;
  uniswapFactoryAddress: `0x${string}`;
  positionManagerAddress: `0x${string}`;
  quoterV2Address: `0x${string}`;
  explorerUrl: string;
  isTestnet: boolean;
}

export const chains: ChainUiConfig[] = [
  {
    slug: "robinhood",
    name: "Robinhood Chain",
    chainId: 4663,
    rpcUrl: "https://rpc.mainnet.chain.robinhood.com",
    nativeCurrencyLabel: "ETH",
    wethAddress: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    factoryAddress: "0xf04413Db6acfE9d75ac42589Ff62b093b7d90675",
    disperseAddress: "0xaA2114E24E67635555e0f252E30Fc89f4300D1f1",
    swapRouterAddress: "0xCaf681a66D020601342297493863E78c959e5CB2",
    uniswapFactoryAddress: "0x1f7d7550b1b028f7571e69a784071f0205fd2efa",
    positionManagerAddress: "0x73991a25c818bf1f1128deaab1492d45638de0d3",
    quoterV2Address: "0x33e885Ed0Ec9BF04ECFB19341582AAdCB4c8a9e7",
    explorerUrl: "https://robinhoodchain.blockscout.com",
    isTestnet: false,
  },
  {
    slug: "robinhood-testnet",
    name: "Robinhood Testnet",
    chainId: 46630,
    rpcUrl: "https://rpc.testnet.chain.robinhood.com",
    nativeCurrencyLabel: "ETH",
    wethAddress: "0x0000000000000000000000000000000000000000", // fill in with your actual testnet WETH address
    factoryAddress: "0x0707bdA41A6AEFe96Bfd7050BCb64ab2d021DbEd",
    disperseAddress: "0x9D561F8Faf4C78Eb0C6951A2256a43Bce0c1cf23",
    swapRouterAddress: "0x11B486c5cA62331F06C21cc84AB15Fd2676035d0",
    uniswapFactoryAddress: "0x19af36108D7c16026e37e7973274a0Ba1FD46380",
    positionManagerAddress: "0x7C9A1a734CC321B2fA96064733a2b74d748EFa2e",
    quoterV2Address: "0x5d5704D1aA18e1CE570cA697BE6230b47b9f65De",
    explorerUrl: "https://explorer.testnet.chain.robinhood.com",
    isTestnet: true,
  },
];

export function getChainConfig(slug: string | undefined): ChainUiConfig | undefined {
  return chains.find((c) => c.slug === slug);
}