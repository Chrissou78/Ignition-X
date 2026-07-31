"use client";

// Persistent per-side connection indicator for the cross-chain swap form.
// The "From" and "To" tokens can each sit on a different chain TYPE (EVM,
// Solana/SVM, Sui/Move) with its own independently-connected wallet — this
// makes which wallet (if any) is live for that side, and on which network,
// always visible instead of only surfacing a "connect" prompt once a quote
// is blocked on it.
function truncate(address: string): string {
  return address.length > 12 ? `${address.slice(0, 5)}…${address.slice(-4)}` : address;
}

export type WalletKind = "evm" | "solana" | "sui";

const KIND_LABEL: Record<WalletKind, string> = {
  evm: "EVM",
  solana: "Solana",
  sui: "Sui",
};

export function WalletStatus({
  side,
  kind,
  networkName,
  address,
  connecting = false,
  onConnect,
  onDisconnect,
}: {
  // Optional: the swap page's per-side rows pass "From"/"To" for "From
  // wallet (Solana)"-style text; the global multi-wallet dropdown omits it
  // and just shows the network/kind name plainly ("Solana"), since "side"
  // has no meaning outside a two-sided swap form.
  side?: "From" | "To";
  kind: WalletKind;
  networkName?: string;
  address?: string;
  connecting?: boolean;
  onConnect: () => void;
  onDisconnect?: () => void;
}) {
  const label = networkName ?? KIND_LABEL[kind];

  return (
    <div className="flex items-center justify-between text-xs mb-2 px-1">
      <span className="text-muted">
        {side ? (
          <>
            {side} wallet <span className="text-cream/70">({label})</span>
          </>
        ) : (
          label
        )}
      </span>
      {address ? (
        <button
          type="button"
          onClick={onDisconnect}
          disabled={!onDisconnect}
          title={address}
          className="font-mono px-2 py-0.5 rounded-full border border-green/40 bg-panel text-green-lite hover:border-green disabled:hover:border-green/40 transition-colors"
        >
          {truncate(address)}
        </button>
      ) : (
        <button
          type="button"
          onClick={onConnect}
          disabled={connecting}
          className="px-2 py-0.5 rounded-full border border-line text-amber-400 hover:border-amber-400 disabled:opacity-60 transition-colors"
        >
          {connecting ? "Connecting…" : "Connect"}
        </button>
      )}
    </div>
  );
}
