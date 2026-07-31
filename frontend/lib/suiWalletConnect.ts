"use client";

// A synthetic Sui Wallet Standard wallet backed by a WalletConnect v2
// session, for exactly the same reason the EVM side already has one:
// Telegram's WebView can't reach a real browser extension (Phantom, Sui
// Wallet, ...) at all, so a QR/deep-link-based connection is the only
// thing that works there. Unlike Solana (which has an official
// `@walletconnect/solana-adapter` implementing its Wallet Adapter
// interface), there's no equivalent ready-made package for Sui's Wallet
// Standard — this hand-rolls the same idea: connect via raw
// `@walletconnect/sign-client`, and register the result as a normal
// Wallet Standard entry via `getWallets().register(...)` so it shows up
// in lib/suiWallet.tsx's `wallets` list exactly like a real extension
// would, no changes needed there.
//
// Scope is deliberately narrow — only the features this app's own code
// actually calls (see lib/suiSigner.ts): `standard:connect`,
// `standard:disconnect`, and `sui:signTransaction`. `standard:events` is
// implemented for spec-compliance (the Wallet interface expects
// EventsFeature-shaped wallets to notify on change) but nothing in this
// app currently subscribes to it.
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount, WalletIcon } from "@wallet-standard/base";
import {
  StandardConnect,
  StandardDisconnect,
  StandardEvents,
  type StandardConnectFeature,
  type StandardConnectOutput,
  type StandardDisconnectFeature,
  type StandardEventsFeature,
  type StandardEventsChangeProperties,
} from "@wallet-standard/features";
import { SuiSignTransaction, type SuiSignTransactionFeature, type SuiSignTransactionInput, type SignedTransaction } from "@mysten/wallet-standard";
import { WC_METADATA, WALLETCONNECT_PROJECT_ID } from "@/lib/walletConnectMeta";

const SUI_CHAIN = "sui:mainnet" as const;
const SUI_METHODS = ["sui_signTransaction", "sui_signPersonalMessage"] as const;

// Generic wallet glyph — WalletIcon requires a data URI and this app has no
// dedicated WalletConnect-for-Sui asset. Never read by this app's own code,
// only ever displayed by whatever picker UI eventually lists this wallet
// alongside real extensions.
const ICON: WalletIcon =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0iIzY2QTk4MyI+PHBhdGggZD0iTTIgNmEyIDIgMCAwIDEgMi0yaDE0YTIgMiAwIDAgMSAyIDJ2MTJhMiAyIDAgMCAxLTIgMkg0YTIgMiAwIDAgMS0yLTJWNnptMTggMkg0djEwaDE2Vjh6bTAtNEg0djJoMTZWNHptLTQgOWEyIDIgMCAxIDAgMCA0IDIgMiAwIDAgMCAwLTR6Ii8+PC9zdmc+";

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function toWalletAccount(caip10Account: string): WalletAccount {
  // CAIP-10 format: "sui:mainnet:0xADDRESS" — the address is always the
  // last colon-separated segment.
  const address = caip10Account.split(":").pop() ?? caip10Account;
  return {
    address,
    // WalletConnect's Sui session approval doesn't hand back a raw public
    // key alongside the address (only a separate sui_getAccounts call
    // would) — this app never reads WalletAccount.publicKey (only
    // .address, via lib/suiWallet.tsx and lib/suiSigner.ts), so an empty
    // key satisfies the type without claiming a value we don't have.
    publicKey: new Uint8Array(),
    chains: [SUI_CHAIN],
    features: [SuiSignTransaction],
  };
}

type SignClientInstance = Awaited<ReturnType<typeof import("@walletconnect/sign-client").SignClient.init>>;
type ModalInstance = InstanceType<typeof import("@walletconnect/modal").WalletConnectModal>;

let signClientPromise: Promise<SignClientInstance> | null = null;
async function getSignClient(): Promise<SignClientInstance> {
  if (!signClientPromise) {
    signClientPromise = import("@walletconnect/sign-client").then(({ SignClient }) =>
      SignClient.init({ projectId: WALLETCONNECT_PROJECT_ID, metadata: WC_METADATA })
    );
  }
  return signClientPromise;
}

let modalPromise: Promise<ModalInstance> | null = null;
async function getModal(): Promise<ModalInstance> {
  if (!modalPromise) {
    modalPromise = import("@walletconnect/modal").then(
      ({ WalletConnectModal }) => new WalletConnectModal({ projectId: WALLETCONNECT_PROJECT_ID, chains: [SUI_CHAIN] })
    );
  }
  return modalPromise;
}

class SuiWalletConnectWallet implements Wallet {
  readonly version = "1.0.0" as const;
  readonly name = "WalletConnect";
  readonly icon = ICON;
  readonly chains = [SUI_CHAIN];

  private topic: string | null = null;
  private walletAccounts: WalletAccount[] = [];
  private listeners = new Set<(properties: StandardEventsChangeProperties) => void>();

  get accounts(): readonly WalletAccount[] {
    return this.walletAccounts;
  }

  get features(): StandardConnectFeature & StandardDisconnectFeature & StandardEventsFeature & SuiSignTransactionFeature {
    return {
      [StandardConnect]: { version: "1.0.0", connect: this.connect },
      [StandardDisconnect]: { version: "1.0.0", disconnect: this.disconnect },
      [StandardEvents]: { version: "1.0.0", on: this.on },
      [SuiSignTransaction]: { version: "2.0.0", signTransaction: this.signTransaction },
    };
  }

  private emit(properties: StandardEventsChangeProperties) {
    for (const listener of this.listeners) listener(properties);
  }

  private connect = async (): Promise<StandardConnectOutput> => {
    const client = await getSignClient();
    const { uri, approval } = await client.connect({
      requiredNamespaces: {
        sui: { methods: [...SUI_METHODS], chains: [SUI_CHAIN], events: [] },
      },
    });
    const modal = await getModal();
    try {
      if (uri) await modal.openModal({ uri });
      const session = await approval();
      this.topic = session.topic;
      const caip10Accounts = session.namespaces.sui?.accounts ?? [];
      this.walletAccounts = caip10Accounts.map(toWalletAccount);
      this.emit({ accounts: this.walletAccounts });
      return { accounts: this.walletAccounts };
    } finally {
      modal.closeModal();
    }
  };

  private disconnect = async (): Promise<void> => {
    if (this.topic) {
      const client = await getSignClient();
      await client
        .disconnect({ topic: this.topic, reason: { code: 6000, message: "User disconnected." } })
        .catch(() => {});
    }
    this.topic = null;
    this.walletAccounts = [];
    this.emit({ accounts: [] });
  };

  private on = (event: "change", listener: (properties: StandardEventsChangeProperties) => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private signTransaction = async (input: SuiSignTransactionInput): Promise<SignedTransaction> => {
    if (!this.topic) throw new Error("Sui WalletConnect session isn't connected.");
    const client = await getSignClient();
    // `input.transaction` is typed narrowly by the Wallet Standard feature
    // signature as just `{ toJSON(): Promise<string> }`, but the real
    // object passed through by @mysten/wallet-standard's signTransaction()
    // helper (see lib/suiSigner.ts) is a full @mysten/sui Transaction
    // instance — its own .build() gives the raw BCS bytes WalletConnect's
    // sui_signTransaction method expects (toJSON() is a different,
    // non-BCS, human-readable serialization).
    const buildable = input.transaction as unknown as { build: () => Promise<Uint8Array> };
    const bytes = await buildable.build();
    const result = await client.request<{ signature: string; transactionBytes: string }>({
      topic: this.topic,
      chainId: SUI_CHAIN,
      request: {
        method: "sui_signTransaction",
        params: { transaction: uint8ArrayToBase64(bytes), address: input.account.address },
      },
    });
    return { bytes: result.transactionBytes, signature: result.signature };
  };
}

let registered = false;

// Idempotent — React strict mode double-invokes effects in dev, and this
// also needs to survive remounts of whatever provider calls it; registering
// the same wallet twice would show two identical "WalletConnect" entries.
export function registerSuiWalletConnect() {
  if (registered || typeof window === "undefined") return;
  registered = true;
  getWallets().register(new SuiWalletConnectWallet());
}
