"use client";

import { EyeOff, ListOrdered, ShieldCheck } from "lucide-react";
import { ChainUiConfig } from "@/config/chains";
import { Reveal } from "@/components/ui/Reveal";

/// The fairness pitch, and the one differentiator that isn't ours to build:
/// it comes from the chain underneath. Robinhood Chain has no public mempool
/// and orders transactions first come, first served, so the two attacks that
/// tax launches everywhere else — sandwiching, and gas-war sniping — have
/// nothing to operate on.
///
/// The headline states that flatly, as the product owner asked. The three
/// cards below carry the actual mechanism, so the claim survives a technical
/// reader: each one names what an attacker would need and why it isn't there.
/// Deliberately NOT claiming that being first to buy is impossible — someone
/// fast can still be first in line. What's gone is buying first BECAUSE you
/// saw someone else's order, or because you outbid them on fees.
export function FairLaunchBand({ chain }: { chain: ChainUiConfig }) {
  return (
    <section
      className="relative isolate border-t border-b border-line overflow-hidden py-16 md:py-24"
      style={{
        background:
          "radial-gradient(1000px 500px at 50% -10%, rgba(71,138,102,.10), transparent 60%), linear-gradient(180deg, #071510, #030C07)",
      }}
    >
      <div className="max-w-5xl mx-auto px-4">
        <Reveal className="text-center max-w-2xl mx-auto mb-10">
          <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-gold mb-2">
            Fair by construction · {chain.name}
          </div>
          <h2
            className="font-display font-black uppercase text-4xl md:text-6xl leading-[0.95]"
            style={{
              background: "linear-gradient(180deg, #8FD4A8, #66A983 52%, #357153)",
              WebkitBackgroundClip: "text",
              backgroundClip: "text",
              color: "transparent",
            }}
          >
            Sniping and sandwiching are impossible
          </h2>
          <p className="text-muted mt-4">
            Not a policy we enforce — a property of the chain underneath. {chain.name} has no public mempool and
            orders transactions first come, first served. The bots that tax every launch elsewhere have nothing to
            read and nothing to outbid.
          </p>
        </Reveal>

        <Reveal delayMs={100} className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-stretch">
          <FairnessCard
            icon={EyeOff}
            title="Nothing to watch"
            claim="No public mempool"
            desc="Your buy isn't broadcast to a waiting room first. Nobody sees it until it has already executed — so nothing can react to it."
          />
          <FairnessCard
            icon={ListOrdered}
            title="No queue to jump"
            claim="First come, first served"
            desc="Order is arrival order, not fee order. A bot can't pay a bigger tip to land in front of your trade."
            featured
          />
          <FairnessCard
            icon={ShieldCheck}
            title="Sandwich-proof"
            claim="Both halves need your trade"
            desc="A sandwich has to buy before you and sell after you. Both legs depend on seeing your order in advance, and there is no advance."
          />
        </Reveal>

        <Reveal delayMs={180} className="text-center mt-10">
          <p className="text-xs text-muted max-w-2xl mx-auto">
            Being early is still being early — someone can always send their transaction before yours. What can&rsquo;t
            happen is anyone getting in front of you <span className="text-cream">because</span> they saw your order,
            or because they paid more for the privilege.
          </p>
        </Reveal>
      </div>
    </section>
  );
}

function FairnessCard({
  icon: Icon, title, claim, desc, featured,
}: {
  icon: typeof EyeOff;
  title: string;
  claim: string;
  desc: string;
  featured?: boolean;
}) {
  if (featured) {
    return (
      <div
        className="border border-gold/55 rounded-2xl p-7 text-center sm:-translate-y-2 shadow-panel relative overflow-hidden"
        style={{ background: "linear-gradient(180deg, rgba(102,169,131,.14), rgba(102,169,131,.03)), rgba(5,19,12,.92)" }}
      >
        <Icon className="mx-auto mb-2 text-gold" size={30} strokeWidth={2} />
        <div className="font-display font-bold uppercase text-lg text-gold">{title}</div>
        <div
          className="font-display font-black uppercase text-sm mt-1"
          style={{ background: "linear-gradient(180deg, #8FD4A8, #66A983 60%, #357153)", WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent" }}
        >
          {claim}
        </div>
        <div className="text-muted text-xs mt-3">{desc}</div>
      </div>
    );
  }

  return (
    <div className="border border-green/30 rounded-2xl p-7 text-center bg-gradient-to-b from-[#0D1F16]/90 to-[#05130C]/90 shadow-panel">
      <Icon className="mx-auto mb-2 text-green" size={30} strokeWidth={2} />
      <div className="font-display font-bold uppercase text-lg">{title}</div>
      <div className="font-display font-black uppercase text-sm mt-1 text-green">{claim}</div>
      <div className="text-muted text-xs mt-3">{desc}</div>
    </div>
  );
}
