// Split out of lib/lifi.ts to avoid a circular import: lifi.ts needs
// wagmiConfig from app/providers.tsx, and providers.tsx needs to report the
// connected Solana wallet's name back to lifi.ts — this module has no
// dependency on either, so both can import it one-directionally.
let connectedSolanaWalletName: string | null = null;

export function setConnectedSolanaWalletName(name: string | null) {
  connectedSolanaWalletName = name;
}

export function getConnectedSolanaWalletName(): string | null {
  return connectedSolanaWalletName;
}
