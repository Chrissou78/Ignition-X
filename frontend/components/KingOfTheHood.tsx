import Image from "next/image";
import { Crown, MessageCircle, Lock, Trophy, Droplet, BadgeCheck } from "lucide-react";
import { ChainUiConfig } from "@/config/chains";
import { EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { formatUsd, withProtocol } from "@/lib/format";
import { Skeleton } from "@/components/ui/Skeleton";
import { TimeAgo } from "@/components/TimeAgo";

export function KingOfTheHoodSkeleton() {
  return (
    <div className="flex gap-4 items-center p-4 rounded-panel border border-line bg-grad-panel">
      <Skeleton className="w-[100px] h-[100px] shrink-0 rounded-xl" />
      <div className="min-w-0 flex-1 flex flex-col gap-2">
        <Skeleton className="h-3 w-1/4" />
        <Skeleton className="h-5 w-1/3" />
        <div className="flex items-center gap-3.5 mt-1">
          <Skeleton className="h-3.5 w-16" />
          <Skeleton className="h-3.5 w-20" />
          <Skeleton className="h-3.5 w-14" />
        </div>
      </div>
    </div>
  );
}

function shortenAddress(addr: string) {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

/// Full-width "king of the hill" bar — the board's top slot, sitting above
/// the token grid. Mirrors the mockup's .koth: big thumb, name+badge line,
/// description, and a footer row of mcap / change / trades / lock status.
export function KingOfTheHood({
  chain, launch, wethUsdPrice,
}: {
  chain: ChainUiConfig;
  launch: EnrichedLaunch;
  wethUsdPrice?: number;
}) {
  const logoUrl = launch.launch_metadata?.logo_url;
  const bannerUrl = launch.launch_metadata?.banner_url;
  const description = launch.launch_metadata?.description;
  const dexPaid = Boolean(launch.launch_metadata?.dex_paid);
  const up = launch.change24h != null && launch.change24h >= 0;
  const athUsd = launch.athMcapEth > 0 && wethUsdPrice ? launch.athMcapEth * wethUsdPrice : null;
  const volumeUsd = launch.totalVolumeWeth > 0 && wethUsdPrice ? launch.totalVolumeWeth * wethUsdPrice : null;

  return (
    <a
      href={`/${chain.slug}/token/${launch.token_address}`}
      className={`flex gap-4 items-center p-4 rounded-panel border relative overflow-hidden transition-all duration-150 hover:-translate-y-0.5 hover:shadow-goldGlow ${
        launch.isFlashing ? "border-green shadow-greenGlow animate-pulse" : "border-gold/40"
      }`}
      style={{
        background: bannerUrl
          ? `linear-gradient(135deg, rgba(111,184,141,.20), rgba(102,169,131,.08)), linear-gradient(180deg, rgba(13,31,22,.88), rgba(5,19,12,.94)), url(${withProtocol(bannerUrl)}) center/cover`
          : "linear-gradient(135deg, rgba(111,184,141,.12), rgba(102,169,131,.04)), linear-gradient(180deg, #0D1F16, #05130C)",
      }}
    >
      <span className="absolute top-3 right-4 inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-gold" title="King of the Hood">
        <Crown size={13} strokeWidth={2.5} /> KotH
      </span>

      <div className="w-[100px] h-[100px] shrink-0 rounded-xl overflow-hidden bg-bg-2 border border-line grid place-items-center">
        {logoUrl ? (
          <Image src={logoUrl} alt={launch.symbol} width={100} height={100} className="object-cover w-full h-full" unoptimized />
        ) : (
          <span className="font-display font-black text-3xl text-gold">{launch.symbol.slice(0, 2)}</span>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="text-xs text-muted">
          created by <b className="text-cream">{shortenAddress(launch.creator)}</b> · <TimeAgo iso={launch.timestamp} /> ago
        </div>
        <div className="font-display font-bold text-xl uppercase tracking-wide truncate mt-0.5">
          {launch.name} <span className="text-green text-base normal-case font-mono">${launch.symbol}</span>
        </div>
        {description && <p className="text-[13px] text-cream/80 leading-snug line-clamp-2 mt-1 max-w-[60ch]">{description}</p>}
        <div className="flex items-center gap-3.5 flex-wrap text-[13px] mt-2">
          <span className="text-green font-bold font-mono">{launch.marketCapUsd != null ? formatUsd(launch.marketCapUsd) : "—"} mcap</span>
          {launch.change24h != null && (
            <span className={`font-bold text-xs px-2 py-0.5 rounded-md ${up ? "bg-green/10 text-green" : "bg-down/10 text-down"}`}>
              {up ? "▲" : "▼"} {Math.abs(launch.change24h).toFixed(1)}%
            </span>
          )}
          <span className="text-muted inline-flex items-center gap-1">
            <MessageCircle size={13} /> {launch.swapCount24h} trades/24h
          </span>
          {launch.status === "graduated" ? (
            <span className="text-gold font-bold inline-flex items-center gap-1">
              <Lock size={13} /> LP locked
            </span>
          ) : (
            <span className="text-gold font-bold">{launch.bondingPct.toFixed(1)}% bonded</span>
          )}
        </div>
        {(athUsd != null || volumeUsd != null || dexPaid) && (
          <div className="flex items-center gap-3.5 flex-wrap text-[11.5px] text-muted mt-1.5">
            {athUsd != null && (
              <span className="inline-flex items-center gap-1" title="All-time high market cap">
                <Trophy size={12} className="text-gold" /> {formatUsd(athUsd)} ATH
              </span>
            )}
            {volumeUsd != null && (
              <span className="inline-flex items-center gap-1" title="All-time trading volume">
                <Droplet size={12} /> {formatUsd(volumeUsd)} volume
              </span>
            )}
            {dexPaid && (
              <span className="inline-flex items-center gap-1 text-green font-bold" title="Enhanced Token Info paid for on Dexscreener">
                <BadgeCheck size={12} /> Dex Paid
              </span>
            )}
          </div>
        )}
      </div>
    </a>
  );
}
