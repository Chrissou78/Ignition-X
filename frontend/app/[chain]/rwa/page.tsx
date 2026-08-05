"use client";

// RWA platform — admin-only scaffold for now (explicit product decision,
// not permanent; task #38). This is deliberately a thin landing/placeholder,
// not the full build (NFT-line generator, fractionalization, KYC/KYB) —
// that's a much larger piece of work that needs its own scoping pass (an
// existing reference build at rwa-expert.vercel.app was mentioned as a
// starting point). This page exists so the nav entry + routing have a real
// destination, and so the admin gate pattern is already in place once the
// real feature work starts.
//
// Same signed-message gate as /admin and the Launch Wizard
// (app/[chain]/launch/page.tsx) — the nav link itself stays visible to
// everyone, this page's content is what's actually restricted.
import { useState } from "react";
import { useParams } from "next/navigation";
import { useAccount, useSignMessage } from "wagmi";
import { getChainConfig } from "@/config/chains";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";

export default function RwaPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  const { address: sender } = useAccount();

  const { signMessageAsync } = useSignMessage();
  const [adminAuth, setAdminAuth] = useState<{ wallet: string; signature: string; timestamp: number } | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  async function handleUnlock() {
    if (!sender) return;
    setUnlocking(true);
    setUnlockError(null);
    try {
      const timestamp = Date.now();
      const message = `HoodXchange admin access\ntimestamp:${timestamp}`;
      const signature = await signMessageAsync({ message });
      setAdminAuth({ wallet: sender, signature, timestamp });
    } catch (err: any) {
      setUnlockError(err?.shortMessage ?? err?.message ?? "Failed to unlock");
    } finally {
      setUnlocking(false);
    }
  }

  if (!chainConfig) return null;

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-lg mx-auto px-4 pt-28 pb-16 space-y-6">
        <div className="text-center">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-green mb-2">Coming soon</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">RWA Platform</h1>
          <p className="text-muted text-sm mt-2">
            Tokenize and trade real-world assets — NFT-backed asset lines, fractionalization, and KYC/KYB-gated
            accounts. In active development.
          </p>
        </div>

        {!sender ? (
          <Panel>
            <div className="flex flex-col items-center gap-3 py-2">
              <p className="text-sm text-amber-400 text-center">Connect your wallet to check access.</p>
              <ConnectWalletButton size="lg" />
            </div>
          </Panel>
        ) : !adminAuth ? (
          <Panel>
            <div className="flex flex-col items-center gap-3 py-2">
              <p className="text-sm text-amber-400 text-center">The RWA platform is admin-only for now — sign to confirm access.</p>
              <Button onClick={handleUnlock} disabled={unlocking}>{unlocking ? "Confirm in wallet…" : "Unlock"}</Button>
              {unlockError && <p className="text-xs text-red-400">{unlockError}</p>}
            </div>
          </Panel>
        ) : (
          <Panel>
            <p className="text-sm text-muted text-center">
              Access confirmed. The RWA platform itself isn&rsquo;t built yet — this is a placeholder for the feature
              currently being scoped.
            </p>
          </Panel>
        )}
      </main>
    </PageChrome>
  );
}
