export interface ChainConfig {
  slug: string;
  chainId: number;
  name: string;
  rpcUrl: string;
  factoryAddress: `0x${string}`;
  wethAddress: `0x${string}`;
  platformFeeRouterV2Address: `0x${string}`;
  confirmations: number;
  startBlock: bigint; // block the factory was deployed at — avoids scanning from genesis
}

export const chains: ChainConfig[] = [
  {
    slug: "robinhood",
    chainId: 4663,
    name: "Robinhood Chain",
    rpcUrl: "https://rpc.mainnet.chain.robinhood.com",
    // This MUST match whatever factory address production's own `chains`
    // table row already has — section 1 below scans `cfg.factoryAddress`
    // directly rather than the DB-stored value, so a mismatch here silently
    // stops new-launch detection instead of erroring. Confirmed directly
    // against the live production database (2026-07-22), not derived from
    // this repo's own (unrelated, never-deployed) redeploy history.
    factoryAddress: "0xF37C3fC6424E7E1E85De458a075cF01A515B313b",
    wethAddress: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    // Never redeployed alongside any factory generation — confirmed against
    // live swap data, still the router every trade routes through.
    platformFeeRouterV2Address: "0x7BF89f4ae3c5Ff6296e10c742ED83dd836D75e22",
    confirmations: 1,
    startBlock: 16486000n, // only used if this chain's row doesn't exist yet in prod — it does, so unused in practice
  },
  {
    slug: "robinhood-testnet",
    chainId: 46630,
    name: "Robinhood Chain Testnet",
    rpcUrl: "https://rpc.testnet.chain.robinhood.com",
    // Same caveat as mainnet above — must match production's live factory,
    // confirmed against the database directly, not this repo's own redeploys.
    factoryAddress: "0x0707bdA41A6AEFe96Bfd7050BCb64ab2d021DbEd",
    wethAddress: "0x6Eb06592E88B1E11c6c4fdA0b595d00D79Ae06A9",
    platformFeeRouterV2Address: "0x2a250840f6204a581a34541249e635345aEA330B",
    confirmations: 1,
    startBlock: 92309000n, // only used if this chain's row doesn't exist yet in prod — it does, so unused in practice
  },
];
