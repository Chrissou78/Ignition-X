// frontend/app/[chain]/profile/page.tsx
"use client";
import { useAccount } from "wagmi";
import { notFound, useParams } from "next/navigation";
import Link from "next/link";
import { getChainConfig, ChainUiConfig } from "@/config/chains";
import { useWalletProfile } from "@/hooks/useWalletProfile";
import { useToggleSet } from "@/hooks/useToggleSet";
import { PageChrome } from "@/components/ui/PageChrome";
import { Reveal } from "@/components/ui/Reveal";
import { Nav } from "@/components/Nav";
import { StakingPanel } from "@/components/profile/StakingPanel";
import { Skeleton } from "@/components/ui/Skeleton";

function ProfileRowSkeleton() {
  return (
    <div className="border border-line rounded-panel bg-grad-panel p-4 flex items-center justify-between">
      <Skeleton className="h-4 w-40" />
      <Skeleton className="h-3 w-16" />
    </div>
  );
}

export default function ProfilePage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  const { address, isConnected } = useAccount();
  const { created, invested, isLoading } = useWalletProfile(chainConfig as ChainUiConfig, address);
  const { isOpen, toggle } = useToggleSet();

  if (!chainConfig) return notFound();

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-4xl mx-auto px-4 pt-32 pb-16 space-y-10">
        <div className="text-center">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-green mb-2">Your wallet</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">Profile</h1>
        </div>

        {!isConnected && (
          <div className="text-center py-16 border border-line rounded-panel bg-grad-panel">
            <p className="text-muted">Connect your wallet to see your profile.</p>
          </div>
        )}
        {isConnected && (
          <>
            <Reveal>
              <h2 className="font-display font-bold uppercase tracking-wide text-xl mb-4">Projects you've created</h2>
              {isLoading && (
                <div className="space-y-4">
                  <ProfileRowSkeleton />
                  <ProfileRowSkeleton />
                </div>
              )}
              {!isLoading && created.length === 0 && <p className="text-muted text-sm">You haven't launched anything yet.</p>}
              <div className="space-y-4">
                {created.map((l) => (
                  <div key={l.id} className="border border-line rounded-panel bg-grad-panel p-4 transition-all duration-200 hover:border-green/50">
                    <div className="flex items-center justify-between">
                      <Link href={`/${chainConfig.slug}/token/${l.token_address}`} className="font-bold hover:text-green">
                        {l.name} <span className="text-green">${l.symbol}</span>
                      </Link>
                      <button onClick={() => toggle(l.id)} className="text-xs text-muted hover:text-gold transition-colors">
                        {isOpen(l.id) ? "Hide staking ▾" : "Stake ▸"}
                      </button>
                    </div>
                    {isOpen(l.id) && (
                      <StakingPanel chain={chainConfig} tokenAddress={l.token_address as `0x${string}`} symbol={l.symbol} />
                    )}
                  </div>
                ))}
              </div>
            </Reveal>

            <Reveal delayMs={80}>
              <h2 className="font-display font-bold uppercase tracking-wide text-xl mb-4">Projects you're invested in</h2>
              {isLoading && (
                <div className="space-y-2">
                  <ProfileRowSkeleton />
                  <ProfileRowSkeleton />
                </div>
              )}
              {!isLoading && invested.length === 0 && <p className="text-muted text-sm">No holdings found yet.</p>}
              <div className="space-y-2">
                {invested.map((h) => (
                  <div key={h.launch_id} className="border border-line rounded-panel bg-grad-panel p-3 transition-all duration-200 hover:border-green/50">
                    <div className="flex justify-between items-center">
                      <Link href={`/${chainConfig.slug}/token/${h.token_address}`}
                        className="flex-1 flex justify-between items-center hover:text-green transition-colors">
                        <span>
                          {h.name} <span className="text-green-lite text-sm">${h.symbol}</span>
                          {h.staked > 0 && (
                            <span className="ml-2 text-[10px] font-bold uppercase tracking-wide text-gold border border-gold/45 bg-gold/[0.07] rounded-full px-2 py-0.5 align-middle">
                              Staked
                            </span>
                          )}
                        </span>
                        <span className="text-right mr-3">
                          <span className="block font-mono text-sm text-green-lite">
                            {h.balance.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                          </span>
                          {h.staked > 0 && (
                            <span className="block font-mono text-[11px] text-gold-lite">
                              +{h.staked.toLocaleString(undefined, { maximumFractionDigits: 0 })} staked
                            </span>
                          )}
                        </span>
                      </Link>
                      <button onClick={() => toggle(h.launch_id)} className="text-xs text-muted hover:text-gold transition-colors">
                        {isOpen(h.launch_id) ? "Hide staking ▾" : "Stake ▸"}
                      </button>
                    </div>
                    {isOpen(h.launch_id) && (
                      <StakingPanel chain={chainConfig} tokenAddress={h.token_address as `0x${string}`} symbol={h.symbol} />
                    )}
                  </div>
                ))}
              </div>
            </Reveal>
          </>
        )}
      </main>
    </PageChrome>
  );
}
