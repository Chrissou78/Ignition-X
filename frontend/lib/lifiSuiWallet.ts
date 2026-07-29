// Mirrors lib/lifiSolanaWallet.ts's role: keeps lib/lifi.ts's module-level
// client (created once, outside React) in sync with whichever Sui wallet is
// currently connected, without lib/lifi.ts importing React or the provider
// component importing lib/lifi.ts directly (circular-import avoidance).
import type { WalletAccount } from "@wallet-standard/base";

export interface ConnectedSuiWallet {
  walletName: string;
  account: WalletAccount;
}

let connected: ConnectedSuiWallet | null = null;

export function setConnectedSuiWallet(next: ConnectedSuiWallet | null) {
  connected = next;
}

export function getConnectedSuiWallet(): ConnectedSuiWallet | null {
  return connected;
}
