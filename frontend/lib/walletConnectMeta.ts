// Shared WalletConnect v2 app metadata — used by every WC-backed connector
// in this app (RainbowKit's EVM connector configures its own separately via
// getDefaultConfig's appName, but the Solana adapter and the custom Sui
// wallet below both take a raw SignClientTypes.Options-shaped metadata
// object directly, so this is the one place that shape needs to live).
export const WC_METADATA = {
  name: "HoodXchange",
  description: "Multi-chain token launchpad and swap",
  url: "https://hoodxchange.com",
  icons: ["https://hoodxchange.com/brand/ignitionx-logo-512.png"],
};

export const WALLETCONNECT_PROJECT_ID = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? "";
