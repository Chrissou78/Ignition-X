import { Zap } from "lucide-react";
import { PairLogo } from "@/components/v2/PairChoice";

// Marks an Ignition X V2 launch (a Uniswap V4 pool) and names the currency it trades against, so a USDG or
// cbBTC pair is never mistaken for an ETH one. Brand blue, as every V2 badge is.
export function V2Badge({ pairSymbol, size = "md" }: { pairSymbol: string; size?: "sm" | "md" }) {
  const pad = size === "sm" ? "px-2 py-0.5 text-[10px]" : "px-2.5 py-1 text-[11px]";
  return (
    <span className="inline-flex items-center gap-1.5" title={`Ignition X V2 launch, trading against ${pairSymbol} on Uniswap V4`}>
      <span className={`inline-flex items-center gap-1 font-bold uppercase tracking-wide text-ignite border border-ignite/45 bg-ignite/[0.08] rounded-full ${pad}`}>
        <Zap size={size === "sm" ? 10 : 11} /> V2
      </span>
      <span className={`inline-flex items-center gap-1 font-bold tracking-wide text-cream/90 border border-line bg-white/[0.04] rounded-full ${pad}`}>
        <PairLogo symbol={pairSymbol} size={size === "sm" ? 11 : 13} /> {pairSymbol} pair
      </span>
    </span>
  );
}
