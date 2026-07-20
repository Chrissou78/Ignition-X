import Image from "next/image";
import { ChainUiConfig } from "@/config/chains";
import { EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { formatUsd } from "@/lib/format";

export function MostWanted({ chain, launch }: { chain: ChainUiConfig; launch: EnrichedLaunch }) {
  const logoUrl = launch.launch_metadata?.logo_url;

  return (
    <a
      href={`/${chain.slug}/token/${launch.token_address}`}
      className="block border border-gold/60 rounded-panel bg-gradient-to-b from-bg-2 to-bg p-5 relative overflow-hidden transition-transform hover:-translate-y-1"
    >
      <div className="font-mono text-[11px] tracking-[0.2em] text-gold uppercase mb-3">🏹 Most Wanted</div>
      <div className="flex items-center gap-3">
        <div className="w-14 h-14 rounded-xl bg-bg-2 border border-line flex items-center justify-center overflow-hidden shrink-0">
          {logoUrl ? (
            <Image src={logoUrl} alt={launch.symbol} width={56} height={56} className="object-cover w-full h-full" unoptimized />
          ) : (
            <span className="font-display font-black text-lg text-gold">{launch.symbol.slice(0, 2)}</span>
          )}
        </div>
        <div>
          <h3 className="font-display font-bold text-xl uppercase tracking-wide">
            {launch.name} <span className="text-green text-base normal-case">${launch.symbol}</span>
          </h3>
          <p className="text-xs text-muted font-mono">
            {launch.marketCapUsd != null ? formatUsd(launch.marketCapUsd) : "—"} MC
            {launch.change24h != null && (
              <span className={launch.change24h >= 0 ? "text-green" : "text-down"}>
                {" "}· {launch.change24h >= 0 ? "+" : ""}{launch.change24h.toFixed(1)}%
              </span>
            )}
            {" "}· {launch.swapCount24h} trades/24h
          </p>
        </div>
      </div>
      <div className="mt-4">
        <div className="h-2 rounded-full bg-bg/70 border border-line overflow-hidden">
          <div className="h-full bg-grad-gold transition-[width] duration-700 ease-out" style={{ width: `${launch.bondingPct}%` }} />
        </div>
        <div className="text-xs text-muted mt-1">
          {launch.status === "graduated" ? "Graduated — trading live" : `${launch.bondingPct.toFixed(1)}% bonded`}
        </div>
      </div>
    </a>
  );
}
