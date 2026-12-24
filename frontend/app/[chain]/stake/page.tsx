// frontend/app/[chain]/stake/page.tsx — formerly the "profile" route; this
// is the actual token-staking wallet page (stake/unstake/claim/convert).
// The Uniswap V3 liquidity-provision page that used to live at "stake"
// moved to "pool" (frontend/app/[chain]/pool/page.tsx), since that's what
// it actually does.
"use client";
import { useAccount } from "wagmi";
import { notFound, useParams } from "next/navigation";
import { getChainConfig, ChainUiConfig } from "@/config/chains";
import { useWalletProfile } from "@/hooks/useWalletProfile";
import { useHoldingsWithOwnStake } from "@/hooks/useOwnActivity";
import { useToggleSet } from "@/hooks/useToggleSet";
import { PageChrome } from "@/components/ui/PageChrome";
import { Reveal } from "@/components/ui/Reveal";
import { Nav } from "@/components/Nav";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";
import { StakingPanel } from "@/components/stake/StakingPanel";
import { RewardPanel } from "@/components/stake/RewardPanel";
import { CreatorServicesPanel } from "@/components/stake/CreatorServicesPanel";
import { Skeleton } from "@/components/ui/Skeleton";
import type { LaunchRow } from "@/lib/api";

function ProfileRowSkeleton() {
  return (
    <div className="border border-line rounded-panel bg-grad-panel p-4 flex items-center justify-between">
      <Skeleton className="h-4 w-40" />
      <Skeleton className="h-3 w-16" />
    </div>
  );
}

export default function StakePage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  const { address, isConnected } = useAccount();
  const { created, invested: indexedInvested, isLoading, refetch } = useWalletProfile(chainConfig as ChainUiConfig, address);
  // A stake or unstake made in a panel below shows on its row at once (balance, "Staked", "+N staked"), from the
  // position the panel read on chain after the receipt, until the indexed row agrees (lib/ownStake.ts).
  const invested = useHoldingsWithOwnStake(indexedInvested, chainConfig?.chainId);
  const { isOpen, toggle } = useToggleSet();

  if (!chainConfig) return notFound();

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-4xl mx-auto px-4 pt-32 pb-16 space-y-10">
        <div className="text-center">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-ignite mb-2">Your wallet</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">Staking</h1>
        </div>

        {!isConnected && (
          <div className="text-center py-16 border border-line rounded-panel bg-grad-panel">
            <p className="text-muted mb-4">Connect your wallet to see your staking.</p>
            <ConnectWalletButton size="lg" />
          </div>
        )}
        {isConnected && (
          <>
            {/* Only shown to wallets that have actually launched something —
                a non-creator has no project to order services for. */}
            {!isLoading && created.length > 0 && (
              <Reveal>
                <CreatorServicesPanel />
              </Reveal>
            )}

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
                  <div key={l.id} className="border border-line rounded-panel bg-grad-panel p-4 transition-all duration-200 hover:border-silver/50">
                    <div className="flex items-center justify-between">
                      <span className="font-bold">
                        {l.name} <span className="text-ignite">${l.symbol}</span>
                      </span>
                      <button onClick={() => toggle(l.id)} className="text-xs text-muted hover:text-gold transition-colors">
                        {isOpen(l.id) ? "Hide staking ▾" : "Stake ▸"}
                      </button>
                    </div>
                    {isOpen(l.id) && (
                      <RewardPanel chain={chainConfig} launchId={l.id} tokenAddress={l.token_address as `0x${string}`} symbol={l.symbol} ctoAt={l.cto_at} positionId={l.position_id} launchRow={l as unknown as LaunchRow} onChange={refetch} />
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
                  <div key={h.launch_id} className="border border-line rounded-panel bg-grad-panel p-3 transition-all duration-200 hover:border-silver/50">
                    <div className="flex justify-between items-center">
                      <div className="flex-1 flex justify-between items-center">
                        <span>
                          {h.name} <span className="text-ignite-lite text-sm">${h.symbol}</span>
                          {h.staked > 0 && (
                            <span className="ml-2 text-[10px] font-bold uppercase tracking-wide text-gold border border-gold/45 bg-gold/[0.07] rounded-full px-2 py-0.5 align-middle">
                              Staked
                            </span>
                          )}
                        </span>
                        <span className="text-right mr-3">
                          <span className="block font-mono text-sm text-ignite-lite">
                            {h.balance.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                          </span>
                          {h.staked > 0 && (
                            <span className="block font-mono text-[11px] text-gold-lite">
                              +{h.staked.toLocaleString(undefined, { maximumFractionDigits: 0 })} staked
                            </span>
                          )}
                        </span>
                      </div>
                      <button onClick={() => toggle(h.launch_id)} className="text-xs text-muted hover:text-gold transition-colors">
                        {isOpen(h.launch_id) ? "Hide staking ▾" : "Stake ▸"}
                      </button>
                    </div>
                    {isOpen(h.launch_id) && (
                      <RewardPanel chain={chainConfig} launchId={h.launch_id} tokenAddress={h.token_address as `0x${string}`} symbol={h.symbol} onChange={refetch} />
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
