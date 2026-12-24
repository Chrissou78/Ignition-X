"use client";

import { useEffect, useRef, useState } from "react";
import { useAccount, useSignMessage } from "wagmi";
import { buildAdminSignPayload } from "@/lib/adminAuth";
import { useIsAdminWallet } from "@/hooks/useIsAdminWallet";
import { Panel } from "@/components/ui/Panel";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";

// Shared client-side gate for features that are admin-only for now (dev/test
// mode) — same signed-message pattern as app/admin/page.tsx, but
// with two differences:
//   - Auto-authenticates: a recognized admin wallet (useIsAdminWallet,
//     asked of the server's ADMIN_WALLETS) gets signed in the moment
//     it connects, no "Unlock" button to notice and click. Everyone else
//     sees no admin UI at all — no button that would just fail anyway.
//   - Actually enforces it server-side too: those other admin-gated pages
//     get their REAL enforcement from every subsequent API call re-running
//     verifyAdmin(), so their own gate is cosmetic (any wallet can click
//     through). NFT/RWA pages have no equivalent backend calls — writes go
//     straight to the chain via wagmi — so this gate calls /api/admin/verify
//     itself right after signing, and only unlocks for a wallet the SERVER
//     (checked against the real, private ADMIN_WALLETS) confirms is valid.
export function AdminGate({
  message = "This feature is admin-only for now.",
  children,
}: {
  message?: string;
  children: React.ReactNode;
}) {
  const { address: sender, status } = useAccount();
  const isAdmin = useIsAdminWallet(sender);
  const { signMessageAsync } = useSignMessage();
  const [adminAuth, setAdminAuth] = useState<{ wallet: string; signature: string; timestamp: number } | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  // Guards against wagmi re-firing the effect (e.g. a re-render while the
  // signature prompt is still open) from spawning a second concurrent
  // signMessageAsync call for the same wallet.
  const attemptedFor = useRef<string | null>(null);

  useEffect(() => {
    // Only once wagmi says "connected". While it is still "reconnecting" from
    // the saved session the address is already there but the connector is the
    // plain object restored from storage, and signing throws
    // "connector.getChainId is not a function".
    if (status !== "connected") return;
    if (!sender || !isAdmin) return;
    if (adminAuth?.wallet === sender) return;
    if (attemptedFor.current === sender) return;
    attemptedFor.current = sender;

    (async () => {
      setUnlocking(true);
      setUnlockError(null);
      try {
        const timestamp = Date.now();
        const message = buildAdminSignPayload(timestamp);
        const signature = await signMessageAsync({ message });
        const res = await fetch("/api/admin/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ wallet: sender, signature, timestamp }),
        });
        const data = await res.json().catch(() => ({ ok: false }));
        if (!data.ok) {
          setUnlockError("This wallet isn't authorized for admin access.");
          return;
        }
        setAdminAuth({ wallet: sender, signature, timestamp });
      } catch (err: any) {
        setUnlockError(err?.shortMessage ?? err?.message ?? "Failed to confirm access");
        attemptedFor.current = null; // let a retry (e.g. after a rejected signature) try again
      } finally {
        setUnlocking(false);
      }
    })();
  }, [sender, status, adminAuth, signMessageAsync, isAdmin]);

  if (!sender) {
    return (
      <Panel>
        <div className="flex flex-col items-center gap-3 py-2">
          <p className="text-sm text-amber-400 text-center">Connect your wallet to continue.</p>
          <ConnectWalletButton size="lg" />
        </div>
      </Panel>
    );
  }

  if (adminAuth?.wallet === sender) return <>{children}</>;

  // Recognized admin wallet, still confirming (or a signature failed) — show
  // status, never a manual button. Anyone else (the overwhelming majority of
  // visitors) sees this same neutral message with nothing to click, since a
  // button here would only ever fail server-side anyway.
  return (
    <Panel>
      <div className="flex flex-col items-center gap-3 py-2">
        <p className="text-sm text-amber-400 text-center">
          {isAdmin ? "Confirming access…" : message}
        </p>
        {unlockError && <p className="text-xs text-red-400">{unlockError}</p>}
      </div>
    </Panel>
  );
}
