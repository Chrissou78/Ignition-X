// LI.FI cross-chain swap aggregator — headless SDK wiring.
//
// Two provider packages bridge LI.FI's execution engine to the wallets this
// app already manages: EthereumProvider drives EVM steps through wagmi
// (getWalletClient/switchChain, same actions used elsewhere in the app),
// SolanaProvider drives SVM steps through whichever Wallet Standard wallet
// is currently connected via @solana/wallet-adapter-react (see
// setConnectedSolanaWalletName below — adapter-react's Adapter isn't the
// Wallet Standard `Wallet` LI.FI expects, so we resolve the standard wallet
// by name via @wallet-standard/app's registry instead of handing over the
// adapter object directly).
//
// routeOptions.fee applies an integrator fee to every route LI.FI returns —
// forwarded automatically on execution, no manual claiming. Capped at 0.25%
// (25 bps) here, not the same-chain router's 0.3%: LI.FI's free/unverified
// integrator tier caps the fee an unverified integrator string can charge,
// and ours isn't verified yet. Raise this to 0.003 once the integrator is
// verified on LI.FI's partner dashboard (portal.li.fi).
import { createClient } from "@lifi/sdk";
import { EthereumProvider } from "@lifi/sdk-provider-ethereum";
import { SolanaProvider } from "@lifi/sdk-provider-solana";
import { getWallets } from "@wallet-standard/app";
import type { Wallet } from "@wallet-standard/base";
import { getWalletClient, switchChain } from "wagmi/actions";
import { wagmiConfig } from "@/app/providers";
import { getConnectedSolanaWalletName } from "@/lib/lifiSolanaWallet";

export const LIFI_PLATFORM_FEE = 0.0025;

function resolveStandardSolanaWallet(): Wallet | undefined {
  const name = getConnectedSolanaWalletName();
  if (!name) return undefined;
  return getWallets()
    .get()
    .find((w) => w.name === name);
}

export const lifi = createClient({
  integrator: process.env.NEXT_PUBLIC_LIFI_INTEGRATOR || "hoodxchange",
  apiKey: process.env.NEXT_PUBLIC_LIFI_API_KEY || undefined,
  routeOptions: {
    fee: LIFI_PLATFORM_FEE,
    integrator: process.env.NEXT_PUBLIC_LIFI_INTEGRATOR || "hoodxchange",
  },
  providers: [
    EthereumProvider({
      getWalletClient: () => getWalletClient(wagmiConfig),
      switchChain: async (chainId) => {
        await switchChain(wagmiConfig, { chainId });
        return getWalletClient(wagmiConfig, { chainId });
      },
    }),
    SolanaProvider({
      getWallet: async () => {
        const wallet = resolveStandardSolanaWallet();
        if (!wallet) throw new Error("No Solana wallet connected");
        return wallet;
      },
    }),
  ],
});
