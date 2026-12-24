// hooks/useLaunchesWithStats.ts
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { LaunchListRow } from "@/lib/api";
import { supabase } from "@/lib/supabase";
import { chainRowQueryKey, fetchChainRowId } from "@/lib/chainRowId";
import { useLaunches } from "@/hooks/useLaunches";
import { useTokenMarketCaps, MarketCapInfo } from "@/hooks/useTokenMarketCap";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import { useEthCollected } from "@/hooks/useEthCollected";
import { useTrendingStats } from "@/hooks/useTrendingStats";
import { useV2ListStats } from "@/hooks/v2/useV2ListStats";
import { useRecentBuyFlashes } from "@/hooks/useRecentBuyFlashes";
import { bondingPercent, graduationThreshold } from "@/lib/launchConstants";
import { tickToPrice } from "@/lib/uniswapMath";
import { v2ListBonding } from "@/lib/v2/tokenPage";

export type LaunchStatus = "new" | "graduating" | "graduated" | null;

export interface EnrichedLaunch extends LaunchListRow {
  marketCapUsd: number | null;
  bondingPct: number;
  ethCollected: number | null;
  lastActivityAt: string;
  change24h: number | null;
  swapCount24h: number;
  status: LaunchStatus;
  isHot: boolean;
  // Briefly true right after a real buy comes in for this launch — see
  // useRecentBuyFlashes.ts. Drives the card's highlight halo.
  isFlashing: boolean;
  // All-time aggregates backing the Top Ignitor trending score (and the project
  // leaderboard) — see migrations/2026-08-05-launch-trending-stats.sql.
  // athMcapEth is in the same ETH-market-cap terms candles already use.
  totalVolumeWeth: number;
  totalTrades: number;
  athMcapEth: number;
  // Wallets holding at least a millionth of supply — NOT every wallet with a
  // non-zero balance. See migrations/2026-08-15-koth-real-holders-and-
  // recency.sql for the live numbers that forced that floor.
  holderCount: number;
  totalBurned: number;
  totalVolume7dWeth: number;
  totalTrades7d: number;
  // 0-1, weighted average of each metric normalized against whatever the
  // platform's current highest value for that metric is — the basis for
  // picking Top Ignitor and ranking the leaderboard. See TOP_IGNITOR_WEIGHTS.
  trendingScore: number;
}

// Status thresholds, per the actual product definitions: new = launched in
// the last 24h, graduating = passed 2 ETH net contribution (still live/
// reversible — see the status derivation below), graduated = sticky, tracked
// server-side (launch.graduated), never re-derived from a live ETH reading.
const NEW_THRESHOLD_HOURS = 24;
const GRADUATING_ETH_THRESHOLD = 2;
const HOT_SWAP_THRESHOLD = 5;

// What the crown is for. Half the score is the last seven days and half is
// the lifetime record, so Top Ignitor is a contest a new launch can actually win
// rather than a hall of fame the first big project holds forever.
//
// All-time trade COUNT is deliberately absent: it tracks all-time volume so
// closely that including both just weights the same fact twice.
const TOP_IGNITOR_WEIGHTS = {
  volume7d: 0.3,
  trades7d: 0.2,
  volumeAllTime: 0.2,
  athMcap: 0.15,
  holders: 0.15,
} as const;

export function useLaunchesWithStats(chain: ChainUiConfig | undefined) {
  // Resolved once and cached forever (chain slug -> row id never changes) —
  // fetched before useLaunches so its id can be handed straight to
  // getLaunches (see useLaunches' knownChainId param), instead of
  // getLaunches repeating the exact same chains-table lookup on every call
  // with no way for react-query to dedupe it against this cached copy.
  const chainRowQuery = useQuery({
    queryKey: chainRowQueryKey(chain?.slug),
    queryFn: () => fetchChainRowId(chain!.slug),
    enabled: !!chain,
    staleTime: Infinity,
  });
  const chainId = chainRowQuery.data;

  const { data: launches, isLoading, isError } = useLaunches(chain, chainId);

  const { data: prices } = useTokenPrices(
    launches ? [{ address: chain!.wethAddress, decimals: 18, symbol: "WETH", isNative: false, name: "WETH" } as any] : []
  );
  const wethUsdPrice = prices?.[chain!.wethAddress.toLowerCase()];

  const marketCaps = useTokenMarketCaps(chain, launches, wethUsdPrice);
  const ethCollectedMap = useEthCollected(chain, launches);
  const { data: trendingStats } = useTrendingStats(chainId);
  // A V2 launch has no V3 pool, so its market cap and 24h change come from the indexer's candles instead (see
  // lib/v2/listStats.ts). Empty, and no query sent, while V2 is off or the list has no V2 launch.
  const { data: v2Stats } = useV2ListStats(chain, launches);

  const baselineQuery = useQuery({
    queryKey: ["baselineTicks", chainId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_24h_baseline_ticks", { p_chain_id: chainId });
      if (error) throw error;
      return new Map<number, number>((data ?? []).map((r: any) => [r.launch_id, r.tick]));
    },
    enabled: chainId !== undefined,
    // Without this, mount/focus forces an immediate extra fetch on top of
    // the 30s poll — staleTime matching refetchInterval means a
    // remount/refocus within that window just reuses the still-fresh data
    // instead of doubling up on it.
    staleTime: 30000,
    refetchInterval: 30000,
  });

  const swapCountQuery = useQuery({
    queryKey: ["swapCounts24h", chainId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_24h_swap_counts", { p_chain_id: chainId });
      if (error) throw error;
      return new Map<number, number>((data ?? []).map((r: any) => [r.launch_id, Number(r.swap_count)]));
    },
    enabled: chainId !== undefined,
    staleTime: 30000,
    refetchInterval: 30000,
  });

  // New: last-activity timestamp per launch, used to rank the "All" tab.
  const lastActivityQuery = useQuery({
    queryKey: ["lastActivity", chainId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_last_activity", { p_chain_id: chainId });
      if (error) throw error;
      return new Map<number, string>((data ?? []).map((r: any) => [r.launch_id, r.last_activity_at]));
    },
    enabled: chainId !== undefined,
    staleTime: 30000,
    refetchInterval: 30000,
  });

  const enriched = useMemo<EnrichedLaunch[]>(() => {
    if (!launches) return [];

    // First pass: everything that doesn't depend on knowing the platform's
    // maxima yet (trendingScore needs those, computed in the second pass
    // below).
    const withRawStats = launches.map((launch) => {
      const mc: MarketCapInfo | undefined = marketCaps.get(launch.token_address.toLowerCase());
      const v2 = launch.version === 2 ? v2Stats?.get(launch.id) : undefined;
      const ethCollected = ethCollectedMap.get(launch.id) ?? null;
      // Pinned at 100 once sticky-graduated (see launch.graduated's own doc
      // comment) — the live pool balance ethCollected reads from is
      // reversible (net sells pull it back down), but the bonding curve
      // itself is a one-way, permanent milestone once crossed.
      // A V2 row has no pool balance to read: its figure is the indexer's running total over 4.2 ETH, the same
      // progress the token page's bar shows (lib/v2/tokenPage.ts v2ListBonding). V1 rows are unchanged.
      const v2Bonding = launch.version === 2 ? v2ListBonding(launch, GRADUATING_ETH_THRESHOLD, graduationThreshold(chain!.slug)) : null;
      const bondingPct = v2Bonding ? v2Bonding.bondingPct : launch.graduated ? 100 : ethCollected !== null ? bondingPercent(ethCollected) : 0;

      const baselineTick = baselineQuery.data?.get(launch.id);
      let change24h: number | null = null;
      if (baselineTick !== undefined && mc?.priceWeth != null && mc?.projectTokenIsToken0 !== null) {
        const price24hAgo = tickToPrice(baselineTick, mc!.projectTokenIsToken0 as boolean);
        if (price24hAgo > 0) change24h = ((mc.priceWeth! - price24hAgo) / price24hAgo) * 100;
      }

      const swapCount24h = swapCountQuery.data?.get(launch.id) ?? 0;
      const lastActivityAt = lastActivityQuery.data?.get(launch.id) ?? launch.timestamp;

      const ageHours = (Date.now() - new Date(launch.timestamp).getTime()) / 3_600_000;
      // "graduated" is sticky (launch.graduated, tracked server-side from
      // full swap history — see migrations/2026-08-08-sticky-graduation.sql)
      // and NEVER re-derived from the live, reversible ethCollected reading
      // below — that was the actual bug: a token that crossed the threshold
      // and later saw net sells could flip back to "graduating" or "new".
      // "graduating"/"new" are fine to stay live; neither claims permanence.
      let status: LaunchStatus = null;
      if (launch.graduated) status = "graduated";
      else if (v2Bonding ? v2Bonding.graduating : ethCollected !== null && ethCollected >= GRADUATING_ETH_THRESHOLD) status = "graduating";
      else if (ageHours <= NEW_THRESHOLD_HOURS) status = "new";

      const trend = trendingStats?.get(launch.id);

      return {
        ...launch,
        // For V2 the candle's ETH market cap is priced with the same ETH/USD the page already uses.
        marketCapUsd: launch.version === 2 ? (v2 && wethUsdPrice ? v2.marketCapEth * wethUsdPrice : null) : (mc?.marketCapUsd ?? null),
        bondingPct,
        ethCollected,
        lastActivityAt,
        change24h: launch.version === 2 ? (v2?.change24h ?? null) : change24h,
        swapCount24h,
        status,
        isHot: swapCount24h >= HOT_SWAP_THRESHOLD,
        totalVolumeWeth: trend?.totalVolumeWeth ?? 0,
        totalTrades: trend?.totalTrades ?? 0,
        athMcapEth: trend?.athMcapEth ?? 0,
        holderCount: trend?.holderCount ?? 0,
        totalBurned: trend?.totalBurned ?? 0,
        totalVolume7dWeth: trend?.volume7dWeth ?? 0,
        totalTrades7d: trend?.trades7d ?? 0,
      };
    });

    // Second pass: trendingScore — the TOP_IGNITOR_WEIGHTS blend, each metric
    // normalized against whichever launch currently has the highest value
    // for that one metric. A launch that's #1 on every metric scores 1.0;
    // one with no activity at all scores 0.
    //
    // Normalising against the maximum means a single outlier flattens
    // everyone else on that metric, which is exactly how a wallet count of
    // 41,041-against-329 came to decide the crown by itself. The floor now
    // applied to holderCount in SQL is the fix for that; the weights below
    // are what stop any one metric being worth a quarter of the score.
    const maxVolume = Math.max(1, ...withRawStats.map((l) => l.totalVolumeWeth));
    const maxAth = Math.max(1, ...withRawStats.map((l) => l.athMcapEth));
    const maxHolders = Math.max(1, ...withRawStats.map((l) => l.holderCount));
    const maxVolume7d = Math.max(1e-9, ...withRawStats.map((l) => l.totalVolume7dWeth));
    const maxTrades7d = Math.max(1, ...withRawStats.map((l) => l.totalTrades7d));

    return withRawStats.map((l) => {
      const trendingScore =
        (l.totalVolume7dWeth / maxVolume7d) * TOP_IGNITOR_WEIGHTS.volume7d +
        (l.totalTrades7d / maxTrades7d) * TOP_IGNITOR_WEIGHTS.trades7d +
        (l.totalVolumeWeth / maxVolume) * TOP_IGNITOR_WEIGHTS.volumeAllTime +
        (l.athMcapEth / maxAth) * TOP_IGNITOR_WEIGHTS.athMcap +
        (l.holderCount / maxHolders) * TOP_IGNITOR_WEIGHTS.holders;
      return { ...l, trendingScore, isFlashing: false };
    });
  }, [chain?.slug, launches, marketCaps, ethCollectedMap, baselineQuery.data, swapCountQuery.data, lastActivityQuery.data, trendingStats, v2Stats, wethUsdPrice]);

  // Kept separate from `enriched` above on purpose — a flash starting/
  // ending updates this on its own ~2.5s cadence per launch, and re-running
  // the whole enriched computation (market caps, trending score maxima
  // across every launch, etc.) on every flash tick would be wasteful.
  const flashingIds = useRecentBuyFlashes(chainId, launches, chain?.wethAddress, wethUsdPrice);
  const enrichedWithFlash = useMemo(() => {
    if (flashingIds.size === 0) return enriched;
    return enriched.map((l) => (flashingIds.has(l.id) ? { ...l, isFlashing: true } : l));
  }, [enriched, flashingIds]);

  // Highest trendingScore wins — see the comment on its computation above
  // for what goes into it (volume/trades/ATH mcap/holders, weighted per
  // TOP_IGNITOR_WEIGHTS — 7d volume counts most).
  const topIgnitor = useMemo(() => {
    if (enrichedWithFlash.length === 0) return null;
    return [...enrichedWithFlash].sort((a, b) => b.trendingScore - a.trendingScore)[0];
  }, [enrichedWithFlash]);

  return { launches: enrichedWithFlash, topIgnitor, isLoading, isError, wethUsdPrice };
}
