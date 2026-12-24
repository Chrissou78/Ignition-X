"use client";
// Where the fees go: 1% of every trade in the pair token, 0.5% to the platform and 0.5% to the destination the
// creator chose, plus an optional creator tax. Tabs switch the destination shown.
import { useState } from "react";
import { Reveal } from "@/components/ui/Reveal";
import { FEE, bpsToPercent, feeSplit } from "@/lib/home/feeRouting";

const DESTS = {
  stakers: { label: "Stakers", text: "paid to everyone who stakes the coin, in the pair currency, while someone is staking" },
  creator: { label: "Creator", text: "paid to the creator's vault, claimable any time" },
  burn: { label: "Burn", text: "used to buy the coin back and burn it" },
} as const;
type Dest = keyof typeof DESTS;

export function FeeRoutingDiagram({ nativeLabel }: { nativeLabel: string }) {
  const [dest, setDest] = useState<Dest>("stakers");
  const s = feeSplit(0);
  return (
    <section className="border-t border-line py-14 md:py-16">
      <div className="max-w-6xl mx-auto px-4">
        <Reveal>
          <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-steel mb-2">Where the fees go</div>
          <h2 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.95] mb-6">{bpsToPercent(FEE.BASE_BPS)} per trade. <span className="text-chrome">Fixed in code.</span></h2>
        </Reveal>
        <div className="flex gap-2 mb-5">
          {(Object.keys(DESTS) as Dest[]).map((d) => (
            <button key={d} aria-pressed={dest === d} onClick={() => setDest(d)} className={`px-3 py-1 rounded-full text-xs font-bold border ${dest === d ? "bg-grad-chrome text-[#06110B] border-transparent" : "border-line text-muted hover:text-cream"}`}>{DESTS[d].label}</button>
          ))}
        </div>
        <div className="grid md:grid-cols-[1fr_auto_1fr] gap-4 items-stretch">
          <div className="p-5 rounded-panel border border-line bg-grad-panel">
            <div className="font-display font-black text-4xl text-chrome">{bpsToPercent(s.totalBps)}</div>
            <p className="text-sm text-muted mt-1">of every buy and sell, taken in the pair token ({nativeLabel}, USDG, …).</p>
          </div>
          <div className="hidden md:grid place-items-center text-muted text-2xl">→</div>
          <div className="grid gap-3">
            <div className="p-4 rounded-panel border border-line bg-grad-panel">
              <div className="font-display font-black text-2xl">{bpsToPercent(s.platformBps)} <span className="text-sm font-bold text-muted uppercase">Platform</span></div>
              <p className="text-xs text-muted">Fixed in the contract. Nobody can raise it.</p>
            </div>
            <div className="p-4 rounded-panel border border-ignite/40 bg-grad-panel">
              <div className="font-display font-black text-2xl text-ignite">{bpsToPercent(s.destinationBps)} <span className="text-sm font-bold uppercase">{DESTS[dest].label}</span></div>
              <p className="text-xs text-muted">{DESTS[dest].text}. The creator chooses this at launch; the platform can hand it to stakers once, in a community takeover.</p>
            </div>
          </div>
        </div>
        <p className="text-sm text-muted mt-5">Plus an optional creator tax of 0–{bpsToPercent(FEE.MAX_TAX_BPS)} on top, with its own destination, chosen at launch (a community takeover can move it to stakers).</p>
        <p className="text-xs text-muted mt-1">Coins launched before 8 October 2026 keep their original fee split, shown on each token&rsquo;s page.</p>
      </div>
    </section>
  );
}
