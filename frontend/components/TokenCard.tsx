import Image from "next/image";
import { ChainUiConfig } from "@/config/chains";
import { LaunchListRow } from "@/lib/api";
import { MarketCapInfo } from "@/hooks/useTokenMarketCap";
import { formatNumber, formatUsd } from "@/lib/format";

function shortenAddress(addr: string) {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

function timeAgo(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function TokenCard({
  chain,
  launch,
  marketCap,
}: {
  chain: ChainUiConfig;
  launch: LaunchListRow;
  marketCap?: MarketCapInfo;
}) {
  const logoUrl = launch.launch_metadata?.logo_url;
  const description = launch.launch_metadata?.description;

  return (
    <a
      href={`/${chain.slug}/token/${launch.token_address}`}
      className="group flex gap-4 p-4 bg-grad-panel border border-line rounded-panel transition-all duration-300 hover:-translate-y-1 hover:border-gold hover:shadow-goldGlow"
    >
      <div className="w-16 h-16 shrink-0 rounded-xl overflow-hidden bg-bg-2 border border-line flex items-center justify-center">
        {logoUrl ? (
          <Image src={logoUrl} alt={launch.symbol} width={64} height={64} className="object-cover w-full h-full" unoptimized />
        ) : (
          <span className="font-display font-black text-lg text-gold">{launch.symbol.slice(0, 2)}</span>
        )}
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-baseline justify-between gap-2">
          <div className="font-display font-bold text-base truncate">
            {launch.name} <span className="text-gold">${launch.symbol}</span>
          </div>
          <span className="text-[11px] text-muted shrink-0">{timeAgo(launch.timestamp)}</span>
        </div>

        {description && <p className="text-xs text-muted mt-0.5 line-clamp-2">{description}</p>}

        <div className="flex items-center gap-3 mt-2 text-xs">
          <span className="text-muted">
            MC:{" "}
            <span className="text-gold-lite font-medium">
              {marketCap?.marketCapUsd != null
                ? formatUsd(marketCap.marketCapUsd)
                : marketCap?.marketCapWeth != null
                ? `${formatNumber(marketCap.marketCapWeth, 4)} WETH`
                : "…"}
            </span>
          </span>
          <span className="text-muted">
            Price:{" "}
            <span className="text-gold-lite font-medium">
              {marketCap?.priceWeth != null ? `${formatNumber(marketCap.priceWeth, 8)} WETH` : "…"}
            </span>
          </span>
        </div>

        <div className="text-[11px] text-muted mt-1.5 truncate">by {shortenAddress(launch.creator)}</div>
      </div>
    </a>
  );
}
