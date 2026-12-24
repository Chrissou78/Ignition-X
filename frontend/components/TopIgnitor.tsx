import Image from "next/image";
import { Crown, MessageCircle, Lock, Trophy, Droplet, BadgeCheck } from "lucide-react";
import { ChainUiConfig } from "@/config/chains";
import { EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { formatUsd, withProtocol } from "@/lib/format";
import { FeeModePill, CtoTag } from "@/components/FeeModePill";
import { LpFeeStackBadge, TaxStackBadge, V2StackBadge } from "@/components/v2/V2Badge";
import { launchFeeMode } from "@/lib/feeModePill";
import { Skeleton } from "@/components/ui/Skeleton";
import { TimeAgo } from "@/components/TimeAgo";

export function TopIgnitorSkeleton() {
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

/// Full-width "Top Ignitor" bar — the board's top slot, sitting above
/// the token grid. Mirrors the mockup's .koth: big thumb, name+badge line,
/// description, and a footer row of mcap / change / trades / lock status.
export function TopIgnitor({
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
  // A V2 launch has no V3 pool, so no bonding progress is read for it here (its token page has it, from the V4 pool).
  const isV2 = launch.version === 2;
  const athUsd = launch.athMcapEth > 0 && wethUsdPrice ? launch.athMcapEth * wethUsdPrice : null;
  const volumeUsd = launch.totalVolumeWeth > 0 && wethUsdPrice ? launch.totalVolumeWeth * wethUsdPrice : null;

  return (
    <a
      href={`/${chain.slug}/token/${launch.token_address}`}
      className={`flex gap-4 items-center p-4 rounded-panel border relative overflow-hidden transition-all duration-150 hover:-translate-y-0.5 hover:shadow-goldGlow ${
        // The flash marks a real buy just landed (useRecentBuyFlashes): a buy signal, so green, not the blue brand accent.
        launch.isFlashing ? "border-green shadow-greenGlow animate-pulse" : "border-gold/40"
      }`}
      style={{
        background: bannerUrl
          ? `linear-gradient(180deg, rgba(10,13,17,.82), rgba(10,13,17,.92)), url(${withProtocol(bannerUrl)}) center/cover`
          : "linear-gradient(135deg, rgba(201,208,214,.10), rgba(201,208,214,.02)), linear-gradient(180deg, #181D23, #12161B)",
      }}
    >
      {/* Top-right column: the crown first, then Dex Paid, the fee mode and
          the CTO tag stacked under it. */}
      <div className="absolute top-3 right-4 w-[92px] flex flex-col items-stretch gap-1">
        <span className="inline-flex items-center justify-end gap-1 text-[11px] font-bold uppercase tracking-wide text-award-gold" title="Top Ignitor">
          <Crown size={13} strokeWidth={2.5} /> Top Ignitor
        </span>
        {dexPaid && (
          <span
            className="inline-flex items-center justify-center gap-0.5 text-[9.5px] font-bold uppercase tracking-wide border rounded-md px-1 py-[1px] w-full text-ignite border-ignite/45 bg-ignite/[0.08]"
            title="Enhanced Token Info paid for on Dexscreener"
          >
            <BadgeCheck size={9} /> Dex Paid
          </span>
        )}
        {isV2 && <V2StackBadge pairSymbol={launch.pair_symbol ?? chain.nativeCurrencyLabel} />}
        {isV2 && <LpFeeStackBadge feeMode={launchFeeMode(launch)} />}
        {isV2 && <TaxStackBadge bps={launch.creator_tax_bps ?? 0} />}
        <FeeModePill feeMode={launchFeeMode(launch)} />
        <CtoTag ctoAt={launch.cto_at} ctoReason={launch.cto_reason} />
      </div>

      <div className="w-[100px] h-[100px] shrink-0 rounded-xl overflow-hidden bg-bg-2 border border-line grid place-items-center">
        {logoUrl ? (
          <Image src={logoUrl} alt={launch.symbol} width={100} height={100} className="object-cover w-full h-full" />
        ) : (
          <span className="font-display font-black text-3xl text-gold">{launch.symbol.slice(0, 2)}</span>
        )}
      </div>

      <div className="min-w-0 flex-1">
        {/* Only these lines are padded clear of the tag stack in the corner;
            the stats rows below start under it and keep their full width,
            which matters at phone width. */}
        <div className="pr-24">
          <div className="text-xs text-muted">
            created by <b className="text-cream">{shortenAddress(launch.creator)}</b> · <TimeAgo iso={launch.timestamp} /> ago
          </div>
          <div className="font-display font-bold text-xl uppercase tracking-wide truncate mt-0.5">
            {launch.name} <span className="text-ignite text-base normal-case font-mono">${launch.symbol}</span>
          </div>
          {description && <p className="text-[13px] text-cream/80 leading-snug line-clamp-2 mt-1 max-w-[60ch]">{description}</p>}
        </div>
        <div className="flex items-center gap-3.5 flex-wrap text-[13px] mt-2">
          <span className="text-ignite font-bold font-mono">{launch.marketCapUsd != null ? formatUsd(launch.marketCapUsd) : "—"} mcap</span>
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
          ) : isV2 ? null : (
            <span className="text-gold font-bold">{launch.bondingPct.toFixed(1)}% bonded</span>
          )}
        </div>
        {(athUsd != null || volumeUsd != null) && (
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
          </div>
        )}
      </div>
    </a>
  );
}
