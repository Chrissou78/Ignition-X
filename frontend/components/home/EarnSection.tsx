"use client";
// Two ways to earn: staking (paid in the coin's pair currency) and the token locker (yield while locked, LP
// position locks keep collecting fees). Reuses RewardsGrid for the live staking figures.
import { Gift, Lock, ArrowRight } from "lucide-react";
import type { ChainUiConfig } from "@/config/chains";
import { Button } from "@/components/ui/Button";
import { Reveal } from "@/components/ui/Reveal";
import { RewardsGrid } from "@/components/RewardsGrid";
import { featureHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";

export function EarnSection({ chain }: { chain: ChainUiConfig }) {
  const subdomain = useSubdomain();
  return (
    <section className="border-t border-line py-14 md:py-16">
      <div className="max-w-6xl mx-auto px-4">
        <Reveal>
          <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-gold mb-2 inline-flex items-center gap-1.5"><Gift size={13} /> Earn</div>
          <h2 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.95] mb-8">Hold coins. <span className="text-gold">Get paid.</span></h2>
        </Reveal>
        <div className="grid md:grid-cols-2 gap-3 mb-6">
          <div className="p-5 rounded-panel border border-line bg-grad-panel">
            <Gift size={22} className="text-gold mb-2" />
            <h3 className="font-display font-bold uppercase tracking-wide mb-1">Staking</h3>
            <p className="text-sm text-muted mb-4">Stake a coin and earn its pair currency ({chain.nativeCurrencyLabel}, USDG, …) from every trade, on coins whose fees go to stakers.</p>
            <Button href={featureHref("stake", chain.slug, subdomain)} variant="ghost" size="sm">Stake <ArrowRight size={14} /></Button>
          </div>
          <div className="p-5 rounded-panel border border-line bg-grad-panel">
            <Lock size={22} className="text-silver mb-2" />
            <h3 className="font-display font-bold uppercase tracking-wide mb-1">Token locker</h3>
            <p className="text-sm text-muted mb-4">Lock tokens, plain or vesting, and keep earning yield while they are locked. Lock Uniswap V3 and V4 LP positions and keep collecting their fees.</p>
            <Button href={featureHref("lock", chain.slug, subdomain)} variant="ghost" size="sm">Lock <ArrowRight size={14} /></Button>
          </div>
        </div>
        <RewardsGrid chain={chain} />
      </div>
    </section>
  );
}
