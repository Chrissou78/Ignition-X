import { createConfig, http } from "wagmi";
import { getDefaultConfig } from "@rainbow-me/rainbowkit";
import { chains } from "@/config/chains";

export const wagmiConfig = getDefaultConfig({
  appName: "HoodXchange",
  projectId: process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? "",
  chains: chains.map((c) => ({
    id: c.chainId,
    name: c.name,
    nativeCurrency: { name: c.nativeCurrencyLabel, symbol: c.nativeCurrencyLabel, decimals: 18 },
    rpcUrls: { default: { http: [c.rpcUrl] } },
  })) as any,
  transports: Object.fromEntries(chains.map((c) => [c.chainId, http(c.rpcUrl)])),
});