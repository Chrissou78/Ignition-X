"use client";

import { useState } from "react";
import { useAccount, useSignMessage } from "wagmi";
import { buildAdminSignPayload } from "@/lib/adminAuth";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";

// Shared client-side gate for features that are admin-only for now (dev/test
// mode) — same signed-message pattern as app/[chain]/launch/page.tsx, but
// with one addition: those other admin-gated pages get their REAL
// enforcement from every subsequent API call re-running verifyAdmin()
// server-side, so their own "sign to unlock" step is cosmetic (any wallet
// can click through the UI). NFT/RWA pages have no equivalent backend
// calls — writes go straight to the chain via wagmi — so this gate calls
// /api/admin/verify itself right after signing, and only unlocks for a
// wallet actually in ADMIN_WALLETS.
export function AdminGate({
  message = "This feature is admin-only for now — sign to confirm access.",
  children,
}: {
  message?: string;
  children: React.ReactNode;
}) {
  const { address: sender } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [adminAuth, setAdminAuth] = useState<{ wallet: string; signature: string; timestamp: number } | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  const handleUnlock = async () => {
    if (!sender) return;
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
      setUnlockError(err?.shortMessage ?? err?.message ?? "Failed to unlock");
    } finally {
      setUnlocking(false);
    }
  };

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

  if (!adminAuth) {
    return (
      <Panel>
        <div className="flex flex-col items-center gap-3 py-2">
          <p className="text-sm text-amber-400 text-center">{message}</p>
          <Button onClick={handleUnlock} disabled={unlocking}>{unlocking ? "Confirm in wallet…" : "Unlock"}</Button>
          {unlockError && <p className="text-xs text-red-400">{unlockError}</p>}
        </div>
      </Panel>
    );
  }

  return <>{children}</>;
}
