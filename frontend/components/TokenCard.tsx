"use client";

import Image from "next/image";
import { Lock, Flame, MessageCircle, Trophy, Droplet, BadgeCheck } from "lucide-react";
import { FeeModePill, CtoTag } from "@/components/FeeModePill";
import { LpFeeStackBadge, TaxStackBadge, V2StackBadge } from "@/components/v2/V2Badge";
import { launchFeeMode } from "@/lib/feeModePill";
import { ChainUiConfig } from "@/config/chains";
import { EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { formatUsd, formatCompactNumber, withProtocol } from "@/lib/format";
import { TokenTvlInfo } from "@/hooks/useTvlStats";
import { tokenHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { Skeleton } from "@/components/ui/Skeleton";
import { TimeAgo } from "@/components/TimeAgo";
import { PROJECT_SUPPLY } from "@/lib/launchConstants";

// Mirrors TokenCard's actual shape (70x70 logo, three text lines, footer
// row, bonding bar) so the board doesn't jump/reflow once real data lands.
export function TokenCardSkeleton() {
  return (
    <div className="flex gap-3 p-3 bg-grad-panel border border-line rounded-panel">
      <Skeleton className="w-[70px] h-[70px] shrink-0 rounded-xl" />
      <div className="min-w-0 flex-1 flex flex-col gap-1.5">
        <Skeleton className="h-2.5 w-2/5" />
        <Skeleton className="h-3.5 w-3/5" />
        <div className="mt-auto pt-1.5 flex items-center gap-2.5">
          <Skeleton className="h-3 w-14" />
          <Skeleton className="h-3 w-8" />
          <Skeleton className="h-3 w-10 ml-auto" />
        </div>
        <Skeleton className="mt-1.5 h-1 w-full rounded-full" />
      </div>
    </div>
  );
}

function shortenAddress(addr: string) {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

function Badge({ launch }: { launch: EnrichedLaunch }) {
  if (launch.status === "graduated") {
    return (
      <span className="absolute top-2.5 right-3 inline-flex items-center gap-0.5 text-[9px] font-mono uppercase tracking-wide text-ignite">
        <Lock size={10} /> live
      </span>
    );
  }
  if (launch.isHot) {
    return <Flame size={14} className="absolute top-2.5 right-3 text-down animate-pulse" />;
  }
  if (launch.status === "new") {
    return <span className="absolute top-2.5 right-3 text-[9px] font-bold text-ignite border border-ignite rounded px-1 py-px">NEW</span>;
  }
  return null;
}

export function TokenCard({
  chain, launch, wethUsdPrice, tvl, whitelistCount,
}: {
  chain: ChainUiConfig;
  launch: EnrichedLaunch;
  wethUsdPrice?: number;
  /** This launch's own LP composition. Comes from the page's existing
   *  useTvlStats call, so showing it here costs no extra reads. */
  tvl?: TokenTvlInfo;
  /** Wallets the creator exempted from the launch snipe tax; the whitelist line only shows when this is above zero. */
  whitelistCount?: number;
}) {
  const subdomain = useSubdomain();
  const logoUrl = launch.launch_metadata?.logo_url;
  const bannerUrl = launch.launch_metadata?.banner_url;
  const description = launch.launch_metadata?.description;
  const dexPaid = Boolean(launch.launch_metadata?.dex_paid);
  const up = launch.change24h != null && launch.change24h >= 0;
  // An Ignition X V2 launch has no V3 pool to read, so its market cap and bonding progress are not on this card
  // (the token page has them, from the V4 pool): a dash, not a loading ellipsis that never resolves, and no
  // empty progress bar.
  const isV2 = launch.version === 2;
  // athMcapEth is already a market-cap figure (see migrations/2026-08-05-
  // launch-trending-stats.sql) — just needs a live ETH/USD rate, not a
  // further multiply by supply.
  const athUsd = launch.athMcapEth > 0 && wethUsdPrice ? launch.athMcapEth * wethUsdPrice : null;
  const volumeUsd = launch.totalVolumeWeth > 0 && wethUsdPrice ? launch.totalVolumeWeth * wethUsdPrice : null;

  return (
    <a
      href={tokenHref(chain.slug, launch.token_address, subdomain)}
      className={`group flex gap-3 p-3 bg-grad-panel border rounded-panel relative overflow-hidden transition-all duration-150 hover:-translate-y-0.5 hover:border-silver hover:shadow-goldGlow ${
        // The flash marks a real buy just landed (useRecentBuyFlashes): a buy signal, so green, not the blue brand accent.
        launch.isFlashing ? "border-green shadow-greenGlow animate-pulse" : "border-line"
      }`}
      style={
        bannerUrl
          ? {
              backgroundImage: `linear-gradient(rgba(10,13,17,0.82), rgba(10,13,17,0.92)), url(${withProtocol(bannerUrl)})`,
              backgroundSize: "cover",
              backgroundPosition: "center",
            }
          : undefined
      }
    >
      <Badge launch={launch} />

      {/* The logo column: Dex Paid, the fee mode and the CTO tag stack under
          the logo, in that order, so the stats rows keep to numbers. */}
      <div className="w-[70px] shrink-0 flex flex-col items-stretch gap-1">
        <div className="w-[70px] h-[70px] shrink-0 rounded-xl overflow-hidden bg-bg-2 border border-line grid place-items-center">
          {logoUrl ? (
            <Image src={logoUrl} alt={launch.symbol} width={70} height={70} className="object-cover w-full h-full" />
          ) : (
            <span className="font-display font-black text-lg text-ignite">{launch.symbol.slice(0, 2)}</span>
          )}
        </div>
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

      <div className="min-w-0 flex-1 flex flex-col">
        <div className="text-[10.5px] text-muted truncate">
          by <b className="text-cream">{shortenAddress(launch.creator)}</b> · <TimeAgo iso={launch.timestamp} /> ago
        </div>
        <div className="font-bold text-[14.5px] truncate">
          {launch.name} <span className="text-muted font-mono text-[11.5px] font-bold">${launch.symbol}</span>
        </div>
        {description && <p className="text-[11.5px] text-cream/80 leading-tight line-clamp-2 mt-0.5">{description}</p>}
        {launchFeeMode(launch) === "burn" && launch.totalBurned > 0 && (
          <div className="text-[10.5px] text-gold mt-0.5">
            {((launch.totalBurned / PROJECT_SUPPLY) * 100).toFixed(launch.totalBurned / PROJECT_SUPPLY >= 0.1 ? 0 : 2)}% burned
          </div>
        )}
        {whitelistCount != null && whitelistCount > 0 && (
          <div className="text-[10.5px] text-muted mt-0.5 leading-tight">
            Whitelist used: the creator exempted {whitelistCount} wallet{whitelistCount === 1 ? "" : "s"} from the launch snipe tax.
          </div>
        )}

        <div className="mt-auto pt-2 flex items-center gap-2.5 text-[11.5px]">
          <span className="text-ignite font-bold font-mono">{launch.marketCapUsd != null ? formatUsd(launch.marketCapUsd) : isV2 ? "—" : "…"}</span>
          <span className="text-muted inline-flex items-center gap-1">
            <MessageCircle size={12} /> {launch.swapCount24h}
          </span>
          <span
            className={`ml-auto font-bold text-[10.5px] px-1.5 py-0.5 rounded-md ${
              launch.change24h == null ? "text-muted" : up ? "bg-green/10 text-green" : "bg-down/10 text-down"
            }`}
          >
            {launch.change24h == null ? "—" : `${up ? "▲" : "▼"} ${Math.abs(launch.change24h).toFixed(1)}%`}
          </span>
        </div>

        {/* This launch's LP, in units. The amounts come straight from the
            pool's balances and need no price, so they show even for a token
            with no quote yet — the value alongside them is what disappears in
            that case, not the composition. */}
        {(tvl?.wethInPool != null || tvl?.tokenInPool != null) && (
          <div className="mt-1 flex items-center gap-2 text-[10px] text-muted flex-wrap" title="Liquidity in this project's pool">
            <span className="uppercase tracking-wide font-bold text-[9px]">LP</span>
            {tvl?.wethInPool != null && (
              <span className="font-mono">{formatCompactNumber(tvl.wethInPool, 3)} {chain.nativeCurrencyLabel}</span>
            )}
            {tvl?.tokenInPool != null && (
              <span className="font-mono">· {formatCompactNumber(tvl.tokenInPool, 1)} {launch.symbol}</span>
            )}
          </div>
        )}

        {(athUsd != null || volumeUsd != null) && (
          <div className="mt-1 flex items-center gap-2.5 text-[10px] text-muted flex-wrap">
            {athUsd != null && (
              <span className="inline-flex items-center gap-1" title="All-time high market cap">
                <Trophy size={10} className="text-gold" /> {formatUsd(athUsd)}
              </span>
            )}
            {volumeUsd != null && (
              <span className="inline-flex items-center gap-1" title="All-time trading volume">
                <Droplet size={10} /> {formatUsd(volumeUsd)}
              </span>
            )}
          </div>
        )}

        {launch.status !== "graduated" && !isV2 && (
          <div className="mt-1.5 h-1 rounded-full bg-bg/70 border border-line/60 overflow-hidden">
            <div className="h-full bg-grad-gold transition-[width] duration-700 ease-out" style={{ width: `${launch.bondingPct}%` }} />
          </div>
        )}
      </div>
    </a>
  );
}
