"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { LaunchRow } from "@/lib/api";
import { supabase } from "@/lib/supabase";
import type { ChainUiConfig } from "@/config/chains";
import { getChainRowId } from "@/lib/chainRowId";
import { requireChainRowId, swapsFilter } from "@/lib/historyFilters";
import { SNIPE_WINDOW_SECONDS, type V2SwapDbRow } from "@/lib/v2/tokenPage";

const REFRESH_WHILE_YOUNGER_MS = 5 * 60_000;

// The data behind a V2 launch's safety panel: its whitelist (launch_whitelist) and every trade in its first three
// seconds, the only window in which a snipe tax or a whitelist exemption can apply, so the query stays small
// however busy the token gets later. Nothing is read for a row with no database id (the dev preview).
export function useV2Safety(chain: ChainUiConfig, row: LaunchRow | null | undefined) {
  const queryClient = useQueryClient();
  const launchId = row?.version === 2 && row.id > 0 ? row.id : undefined;
  const launchMs = row ? new Date(row.timestamp).getTime() : 0;
  const windowEnd = row ? new Date(launchMs + SNIPE_WINDOW_SECONDS * 1000).toISOString() : undefined;

  return useQuery<{ whitelist: string[]; earlySwaps: V2SwapDbRow[] }>({
    queryKey: ["v2-safety", chain.slug, launchId],
    enabled: launchId !== undefined,
    // Whitelist rows land with the launch; early swaps can trail it by the indexer's lag, so a launch is re-read
    // while it is younger than REFRESH_WHILE_YOUNGER_MS. After that the data cannot change, and nothing is polled.
    refetchInterval: () => (Date.now() - launchMs < REFRESH_WHILE_YOUNGER_MS ? 15_000 : false),
    staleTime: 10_000,
    queryFn: async () => {
      const chainRowId = requireChainRowId(await getChainRowId(queryClient, chain.slug), chain.slug);
      const [wl, swaps] = await Promise.all([
        // launch_whitelist has no chain column; its launch does, so the chain is applied through that parent row.
        supabase.from("launch_whitelist").select("wallet, launches!inner(chain_id)").eq("launch_id", launchId as number).eq("launches.chain_id", chainRowId),
        supabase
          .from("swaps")
          .select("wallet, amount0, amount1, tx_hash, timestamp, block_number, log_index, is_fee_liquidation, fee_platform, fee_base, fee_tax, snipe_tax_tokens, volume_eth")
          .match(swapsFilter(chainRowId, launchId as number))
          .lt("timestamp", windowEnd as string)
          .order("block_number", { ascending: true })
          .order("log_index", { ascending: true })
          .limit(1000),
      ]);
      if (wl.error) throw wl.error;
      if (swaps.error) throw swaps.error;
      return {
        whitelist: (wl.data ?? []).map((r: { wallet: string }) => r.wallet),
        earlySwaps: (swaps.data ?? []) as unknown as V2SwapDbRow[],
      };
    },
  });
}
