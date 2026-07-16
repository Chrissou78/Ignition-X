import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { LaunchListRow } from "@/lib/api";
import { supabase } from "@/lib/supabase";
import { useLaunches } from "@/hooks/useLaunches";
import { useTokenMarketCaps, MarketCapInfo } from "@/hooks/useTokenMarketCap";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import { bondingPercent } from "@/lib/launchConstants";
import { tickToPrice } from "@/lib/uniswapMath";

export type LaunchStatus = "new" | "graduating" | "graduated" | null;

export interface EnrichedLaunch extends LaunchListRow {
  marketCapUsd: number | null;
  bondingPct: number;
  change24h: number | null;
  swapCount24h: number;
  status: LaunchStatus;
  isHot: boolean;
}

const NEW_THRESHOLD_HOURS = 6;
const GRADUATING_THRESHOLD_PCT = 70;
const HOT_SWAP_THRESHOLD = 5;

export function useLaunchesWithStats(chain: ChainUiConfig | undefined) {
  const { data: launches, isLoading, isError } = useLaunches(chain);

  const { data: prices } = useTokenPrices(
    launches ? [{ address: chain!.wethAddress, decimals: 18, symbol: "WETH", isNative: false, name: "WETH" } as any] : []
  );
  const wethUsdPrice = prices?.[chain!.wethAddress.toLowerCase()];

  const marketCaps = useTokenMarketCaps(chain, launches, wethUsdPrice);

  // Chain row id is needed for both RPCs below — small extra round trip,
  // cached hard since it never changes for a given slug.
  const chainRowQuery = useQuery({
    queryKey: ["chainRow", chain?.slug],
    queryFn: async () => {
      const { data } = await supabase.from("chains").select("id").eq("slug", chain!.slug).single();
      return data?.id as number | undefined;
    },
    enabled: !!chain,
    staleTime: Infinity,
  });
  const chainId = chainRowQuery.data;

  const baselineQuery = useQuery({
    queryKey: ["baselineTicks", chainId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_24h_baseline_ticks", { p_chain_id: chainId });
      if (error) throw error;
      return new Map<number, number>((data ?? []).map((r: any) => [r.launch_id, r.tick]));
    },
    enabled: chainId !== undefined,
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
    refetchInterval: 30000,
  });

  const enriched = useMemo<EnrichedLaunch[]>(() => {
    if (!launches) return [];

    return launches.map((launch) => {
      const mc: MarketCapInfo | undefined = marketCaps.get(launch.token_address.toLowerCase());
      const bondingPct = mc?.tick !== null && mc?.tick !== undefined && mc?.projectTokenIsToken0 !== null
        ? bondingPercent(mc.tick, mc!.projectTokenIsToken0 as boolean)
        : 0;

      const baselineTick = baselineQuery.data?.get(launch.id);
      let change24h: number | null = null;
      if (baselineTick !== undefined && mc?.priceWeth != null && mc?.projectTokenIsToken0 !== null) {
        const price24hAgo = tickToPrice(baselineTick, mc!.projectTokenIsToken0 as boolean);
        if (price24hAgo > 0) change24h = ((mc.priceWeth! - price24hAgo) / price24hAgo) * 100;
      }

      const swapCount24h = swapCountQuery.data?.get(launch.id) ?? 0;

      const ageHours = (Date.now() - new Date(launch.timestamp).getTime()) / 3_600_000;
      let status: LaunchStatus = null;
      if (bondingPct >= 99.9) status = "graduated";
      else if (bondingPct >= GRADUATING_THRESHOLD_PCT) status = "graduating";
      else if (ageHours <= NEW_THRESHOLD_HOURS) status = "new";

      return {
        ...launch,
        marketCapUsd: mc?.marketCapUsd ?? null,
        bondingPct,
        change24h,
        swapCount24h,
        status,
        isHot: swapCount24h >= HOT_SWAP_THRESHOLD,
      };
    });
  }, [launches, marketCaps, baselineQuery.data, swapCountQuery.data]);

  const mostWanted = useMemo(() => {
    if (enriched.length === 0) return null;
    return [...enriched].sort((a, b) => {
      if (b.swapCount24h !== a.swapCount24h) return b.swapCount24h - a.swapCount24h;
      return (b.marketCapUsd ?? 0) - (a.marketCapUsd ?? 0);
    })[0];
  }, [enriched]);

  return { launches: enriched, mostWanted, isLoading, isError };
}
