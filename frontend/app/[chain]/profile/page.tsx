// frontend/app/[chain]/profile/page.tsx
"use client";
import { useAccount } from "wagmi";
import { notFound, useParams } from "next/navigation";
import { getChainConfig } from "@/config/chains";
import { useWalletProfile } from "@/hooks/useWalletProfile";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { CreatorFeeSettings } from "@/components/profile/CreatorFeeSettings";

export default function ProfilePage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();
  const { address, isConnected } = useAccount();
  const { created, invested, isLoading } = useWalletProfile(chainConfig, address);

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-4xl mx-auto px-4 pt-32 pb-16 space-y-10">
        {!isConnected && <p className="text-muted">Connect your wallet to see your profile.</p>}
        {isConnected && (
          <>
            <section>
              <h2 className="font-display font-bold text-xl mb-4">Projects you've created</h2>
              {isLoading && <p className="text-muted text-sm">Loading…</p>}
              {!isLoading && created.length === 0 && <p className="text-muted text-sm">You haven't launched anything yet.</p>}
              <div className="space-y-4">
                {created.map((l) => (
                  <div key={l.id} className="border border-line rounded-panel bg-grad-panel p-4">
                    <a href={`/${chainConfig.slug}/token/${l.token_address}`} className="font-bold hover:text-gold">{l.name} <span className="text-gold">${l.symbol}</span></a>
                    <CreatorFeeSettings chain={chainConfig} launch={l} />
                  </div>
                ))}
              </div>
            </section>

            <section>
              <h2 className="font-display font-bold text-xl mb-4">Projects you're invested in</h2>
              {!isLoading && invested.length === 0 && <p className="text-muted text-sm">No holdings found yet.</p>}
              <div className="space-y-2">
                {invested.map((h: { launch_id: string; token_address: string; name: string; symbol: string; balance: number }) => (
                  <a key={h.launch_id} href={`/${chainConfig.slug}/token/${h.token_address}`}
                    className="flex justify-between items-center border border-line rounded-panel bg-grad-panel p-3 hover:border-gold transition-colors">
                    <span>{h.name} <span className="text-gold-lite text-sm">${h.symbol}</span></span>
                    <span className="font-mono text-sm text-gold-lite">{h.balance.toLocaleString(undefined, { maximumFractionDigits: 0 })}</span>
                  </a>
                ))}
              </div>
            </section>
          </>
        )}
      </main>
    </PageChrome>
  );
}
