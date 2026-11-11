"use client";
// The eight launch options, each in one sentence, with the creation fee and a call to action. Anchor target of the
// hero's "How it works" button.
import { Coins, ShieldCheck, Lock, Route, Percent, ListChecks, EyeOff, Rocket, ArrowRight, type LucideIcon } from "lucide-react";
import type { ChainUiConfig } from "@/config/chains";
import { Button } from "@/components/ui/Button";
import { Reveal } from "@/components/ui/Reveal";
import { featureHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { FEE, bpsToPercent } from "@/lib/home/feeRouting";
import { chainConstants } from "@/config/chainConstants";

// The pair copy is Robinhood's (ETH, USDG, cbBTC, tokenized stocks). A chain whose native is not ETH (Elysium: HYPE)
// launches against its native currency only, with the graduation threshold its chain constants set.
const options = (native: string, graduation: number | null): { icon: LucideIcon; title: string; desc: string }[] => [
  { icon: Coins, title: "Pick your pair", desc: native === "ETH" ? "ETH, USDG, cbBTC or a tokenized stock such as SPY, QQQ, NVDA, TSLA, META or SPCX. Every launch starts at the same ETH value and graduates at 4.2 ETH of value." : `Your token trades against ${native}. Every launch starts at the same value${graduation ? ` and graduates at ${graduation} ${native} of value` : ""}.` },
  { icon: ShieldCheck, title: "Fair from block one", desc: "No mempool and first-come ordering, so nobody can see a buy coming and get in front of it. A snipe tax on buys starts at 99% and falls to 0 within 3 seconds." },
  { icon: Lock, title: "Liquidity locked for good", desc: "The whole supply goes into the pool at launch and the liquidity can never be withdrawn." },
  { icon: Route, title: "Route your fees", desc: "The creator chooses at launch where their share of every trade goes: stakers (the default), the creator, or buying back and burning the token. The platform can hand a coin's fees to its stakers once, in a community takeover." },
  { icon: Percent, title: "Optional creator tax", desc: `Up to ${bpsToPercent(FEE.MAX_TAX_BPS)} on top of the base fee, with its own destination, chosen at launch.` },
  { icon: ListChecks, title: "Public whitelist", desc: "Up to 10 wallets exempt from the snipe tax, listed on the token page with what each one bought." },
  { icon: EyeOff, title: "Stealth", desc: "Keep the coin off Ignition X's lists for up to 60 minutes. It is public on chain throughout and its page works by direct link." },
  { icon: Rocket, title: "First buy", desc: "The creator buys in the launch transaction itself, before anyone else can trade." },
];

export function LaunchYourWay({ chain }: { chain: ChainUiConfig }) {
  const subdomain = useSubdomain();
  return (
    <section id="how-it-works" className="border-t border-line py-14 md:py-16 scroll-mt-20">
      <div className="max-w-6xl mx-auto px-4">
        <Reveal>
          <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-steel mb-2">How it works</div>
          <h2 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.95] mb-8">Launch <span className="text-chrome">your way.</span></h2>
        </Reveal>
        <Reveal delayMs={80} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {options(chain.nativeCurrencyLabel, chainConstants(chain.slug).graduationNative).map((o) => (
            <div key={o.title} className="p-4 rounded-panel border border-line bg-grad-panel transition-all duration-300 hover:-translate-y-1 hover:border-silver hover:shadow-goldGlow">
              <o.icon size={22} className="text-silver mb-2" />
              <h3 className="font-display font-bold uppercase tracking-wide text-sm mb-1">{o.title}</h3>
              <p className="text-xs text-muted leading-relaxed">{o.desc}</p>
            </div>
          ))}
        </Reveal>
        <div className="mt-6 flex items-center gap-4 flex-wrap">
          <Button href={featureHref("create", chain.slug, subdomain)} variant="green">Launch a token <ArrowRight size={16} /></Button>
          <span className="text-sm text-muted">{chain.nativeCurrencyLabel === "ETH" ? "0.0005 ETH creation fee + gas." : `${chain.nativeCurrencyLabel} creation fee + gas.`}</span>
        </div>
      </div>
    </section>
  );
}
