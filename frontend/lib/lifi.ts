// LI.FI cross-chain swap aggregator — headless SDK wiring.
//
// Three provider packages bridge LI.FI's execution engine to the wallets
// this app already manages: EthereumProvider drives EVM steps through wagmi
// (getWalletClient/switchChain, same actions used elsewhere in the app),
// SolanaProvider drives SVM steps through whichever Wallet Standard wallet
// is currently connected via @solana/wallet-adapter-react (see
// setConnectedSolanaWalletName below — adapter-react's Adapter isn't the
// Wallet Standard `Wallet` LI.FI expects, so we resolve the standard wallet
// by name via @wallet-standard/app's registry instead of handing over the
// adapter object directly). SuiProvider drives Sui (Move VM) steps through
// lib/suiSigner.ts's WalletStandardSuiSigner, which bridges a connected Sui
// Wallet Standard wallet (tracked via lib/suiWallet.tsx + lib/lifiSuiWallet.ts,
// the same name+registry-lookup pattern as Solana) into the `Signer` shape
// LI.FI's Sui provider expects.
//
// routeOptions.fee applies an integrator fee to every route LI.FI returns —
// forwarded automatically on execution, no manual claiming. Capped at 0.25%
// (25 bps) here, not the same-chain router's 0.3%: LI.FI's free/unverified
// integrator tier caps the fee an unverified integrator string can charge,
// and ours isn't verified yet. Raise this to 0.003 once the integrator is
// verified on LI.FI's partner dashboard (portal.li.fi).
import { solanaRpcEndpoint } from "@/lib/solanaRpc";
import { createClient, ChainId } from "@lifi/sdk";
import { EthereumProvider } from "@lifi/sdk-provider-ethereum";
import { SolanaProvider } from "@lifi/sdk-provider-solana";
import { SuiProvider } from "@lifi/sdk-provider-sui";
import { SuiJsonRpcClient } from "@mysten/sui/jsonRpc";
import { SUI_MAINNET_CHAIN } from "@mysten/wallet-standard";
import { getWallets } from "@wallet-standard/app";
import type { Wallet } from "@wallet-standard/base";
import { getWalletClient, switchChain } from "wagmi/actions";
import { wagmiConfig } from "@/app/providers";
import { getChainConfigByChainId } from "@/config/chains";
import { BACKUP_RPC_CHAIN_IDS, browserRpcUrls } from "@/lib/evmRpcProxy";
import { getConnectedSolanaWalletName } from "@/lib/lifiSolanaWallet";
import { getConnectedSuiWallet } from "@/lib/lifiSuiWallet";
import { WalletStandardSuiSigner } from "@/lib/suiSigner";
import type { WalletWithSuiFeatures } from "@mysten/wallet-standard";

export const LIFI_PLATFORM_FEE = 0.0025;

// Without this, LI.FI falls back to its own default (public) Solana RPC for
// every internal call it makes itself — including checkBalance(), which
// retries reading the wallet's balance up to 6 times over 10s before
// throwing BalanceError("Could not read wallet balance.") during a real
// execute(), not just the quote step. Same rate-limit risk the wallet-
// adapter's own connection already works around (see app/providers.tsx) —
// reusing the same endpoint means both go through the same paid RPC.
// Through the same /api/rpc/solana proxy as the wallet connection, so the paid key stays server-side.
const SOLANA_RPC_URL = solanaRpcEndpoint();

// createClient()'s own `rpcUrls` defaults to `{}` with no built-in fallback
// per chain — @lifi/sdk-provider-sui's getBalance() calls
// client.getRpcUrlsByChainId(ChainId.SUI), which THROWS if nothing is
// configured here (confirmed in its source: `if (!chainRpcUrls?.length)
// throw`). That error is swallowed a few layers up, so the Sui balance
// silently never populates and the UI is stuck showing 0. Same fix shape as
// the Solana case above — just needs a URL, not a signer/executor (that's
// what getSuiClient() below is for).
//
// NOT Sui Foundation's own public fullnode (fullnode.mainnet.sui.io) —
// confirmed live (2026-08-05) that its JSON-RPC surface already rejects
// suix_getBalance with "Method not found... JSON-RPC on public fullnodes
// has been deprecated", full decommission planned ~Oct 2026. publicnode's
// mirror still serves the legacy JSON-RPC surface real wallet code here
// needs (SuiJsonRpcClient below, and LI.FI's own internal balance checks).
const SUI_RPC_URL = process.env.NEXT_PUBLIC_SUI_RPC_URL ?? "https://sui-rpc.publicnode.com";

function resolveStandardSolanaWallet(): Wallet | undefined {
  const name = getConnectedSolanaWalletName();
  if (!name) return undefined;
  return getWallets()
    .get()
    .find((w) => w.name === name);
}

let suiClient: SuiJsonRpcClient | null = null;
function getSuiClient(): SuiJsonRpcClient {
  if (!suiClient) {
    // Was getJsonRpcFullnodeUrl("mainnet") (Sui Foundation's own public
    // fullnode) — silently ignored SUI_RPC_URL entirely and points at the
    // now-deprecated JSON-RPC surface described above. Using the same
    // SUI_RPC_URL as the LI.FI client's own rpcUrls config keeps this one
    // source of truth instead of two independently-broken defaults.
    suiClient = new SuiJsonRpcClient({ url: SUI_RPC_URL, network: "mainnet" });
  }
  return suiClient;
}

// LI.FI reads EVM chains through its own clients, not wagmi's, so the backup route in app/providers.tsx does not cover
// it: with a chain's public RPC unreachable (domain blocked on the visitor's network, or 429) the balance check before
// every bridge failed with "Could not read wallet balance.". LI.FI appends its own list to whatever is set here.
const EVM_RPC_URLS: Record<number, string[]> = Object.fromEntries(
  [...BACKUP_RPC_CHAIN_IDS].flatMap((id) => {
    const chain = getChainConfigByChainId(id);
    return chain && typeof window !== "undefined" ? [[id, browserRpcUrls(id, chain.rpcUrl, window.location.origin)]] : [];
  })
);

export const lifi = createClient({
  integrator: process.env.NEXT_PUBLIC_LIFI_INTEGRATOR || "hoodxchange",
  // The LI.FI API key stays on the server: requests go to this site's /api/lifi proxy, which adds it.
  apiUrl: typeof window === "undefined" ? "https://li.quest/v1" : `${window.location.origin}/api/lifi`,
  routeOptions: {
    fee: LIFI_PLATFORM_FEE,
    integrator: process.env.NEXT_PUBLIC_LIFI_INTEGRATOR || "hoodxchange",
  },
  rpcUrls: {
    ...EVM_RPC_URLS,
    [ChainId.SOL]: [SOLANA_RPC_URL],
    [ChainId.SUI]: [SUI_RPC_URL],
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
    SuiProvider({
      getClient: async () => getSuiClient(),
      getSigner: async () => {
        const connected = getConnectedSuiWallet();
        if (!connected) throw new Error("No Sui wallet connected");
        const wallet = getWallets()
          .get()
          .find((w) => w.name === connected.walletName) as WalletWithSuiFeatures | undefined;
        if (!wallet) throw new Error("No Sui wallet connected");
        return new WalletStandardSuiSigner(wallet, connected.account, SUI_MAINNET_CHAIN);
      },
    }),
  ],
});
