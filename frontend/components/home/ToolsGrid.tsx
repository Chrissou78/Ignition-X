"use client";
// The platform's tools as a tile grid. RWA has no route yet and renders as a non-link "coming soon" tile.
import { Landmark, Send, Droplet, Image as ImageIcon, Calculator, Trophy, Lock, Building2, type LucideIcon } from "lucide-react";
import type { ChainUiConfig } from "@/config/chains";
import { Reveal } from "@/components/ui/Reveal";
import { featureHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";

const TOOLS: { icon: LucideIcon; title: string; desc: string; feature?: string }[] = [
  { icon: Landmark, title: "Bridge & swap", desc: "Bridge and swap from any chain, straight into any coin.", feature: "swap" },
  { icon: Send, title: "Multi-sender", desc: "Send tokens to many wallets in one transaction.", feature: "disperse" },
  { icon: Droplet, title: "LP pool", desc: "Add or remove liquidity and earn fees.", feature: "pool" },
  { icon: ImageIcon, title: "NFT launchpad", desc: "Mint fixed-price collections and trade them.", feature: "nft" },
  { icon: Calculator, title: "Profit calculator", desc: "Simulate your returns before you buy.", feature: "calculator" },
  { icon: Trophy, title: "Predictions", desc: "Bet on sports and markets.", feature: "bet" },
  { icon: Lock, title: "Token locker", desc: "Lock tokens and LP positions, earn while locked.", feature: "lock" },
  { icon: Building2, title: "RWA", desc: "Tokenize real-world assets. Coming soon." },
];

export function ToolsGrid({ chain }: { chain: ChainUiConfig }) {
  const subdomain = useSubdomain();
  return (
    <section className="border-t border-line py-14 md:py-16">
      <div className="max-w-6xl mx-auto px-4">
        <Reveal><h2 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.95] mb-8">Everything <span className="text-chrome">in one place.</span></h2></Reveal>
        <Reveal delayMs={80} className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {TOOLS.map((t) => {
            const inner = (
              <>
                <t.icon className="text-silver mb-1" size={26} strokeWidth={2} />
                <div className="font-display font-bold uppercase text-xs tracking-wide">{t.title}</div>
                <div className="text-[11px] text-muted leading-snug">{t.desc}</div>
              </>
            );
            if (!t.feature) return <div key={t.title} className="flex flex-col items-center text-center gap-1.5 p-4 rounded-panel border border-line bg-grad-panel opacity-70">{inner}</div>;
            const href = t.feature === "calculator" ? `/${chain.slug}/calculator` : featureHref(t.feature, chain.slug, subdomain);
            return (
              <a key={t.title} href={href} className="group flex flex-col items-center text-center gap-1.5 p-4 rounded-panel border border-line bg-grad-panel transition-all duration-300 hover:-translate-y-1 hover:border-silver hover:shadow-goldGlow">{inner}</a>
            );
          })}
        </Reveal>
      </div>
    </section>
  );
}
