// hooks/useTradesHistory.ts
import { useEffect, useId } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatEther } from "viem";
import { supabase } from "@/lib/supabase";

export type TradeType = "buy" | "sell" | "burn";

export interface TradeRow {
  type: TradeType;
  wallet: string;
  tokenAmount: number;      // project-token amount, always positive
  ethAmount: number | null; // WETH side of a swap; null for burns
  source?: "spontaneous" | "auto_claim"; // only set for burns
  txHash: string;
  timestamp: string;
}

// PostgREST's own per-request row cap (Supabase's default db-max-rows) —
// pages of this size are fetched in a loop until exhausted, so the trade
// list isn't capped at any fixed count.
const PAGE_SIZE = 1000;

async function fetchAll<T>(
  table: string,
  select: string,
  launchId: number,
  extra?: (q: any) => any
): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    let q = supabase.from(table).select(select).eq("launch_id", launchId).order("timestamp", { ascending: false });
    if (extra) q = extra(q);
    const { data, error } = await q.range(offset, offset + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...((data ?? []) as T[]));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return rows;
}

export function useTradesHistory(launchId: number | undefined, projectTokenIsToken0: boolean) {
  const queryClient = useQueryClient();
  const instanceId = useId();
  const queryKey = ["trades", launchId, projectTokenIsToken0];

  const query = useQuery<TradeRow[]>({
    queryKey,
    enabled: launchId !== undefined,
    queryFn: async () => {
      const [swaps, burns] = await Promise.all([
        fetchAll<{ wallet: string | null; amount0: string; amount1: string; tx_hash: string; timestamp: string }>(
          "swaps",
          "wallet, amount0, amount1, tx_hash, timestamp",
          launchId as number,
          // Router-internal fee liquidations aren't trades — they're the
          // platform selling its in-kind fee cut for WETH, same tx as a real
          // swap. Excluded here rather than at display time so they can never
          // leak into a count.
          (q) => q.eq("is_fee_liquidation", false)
        ),
        fetchAll<{ burner: string; amount: string; source: "spontaneous" | "auto_claim"; tx_hash: string; timestamp: string }>(
          "token_burns",
          "burner, amount, source, tx_hash, timestamp",
          launchId as number
        ),
      ]);

      const swapRows: TradeRow[] = (swaps ?? [])
        .filter((s) => s.wallet)
        .map((s) => {
          const tokenAmountRaw = projectTokenIsToken0 ? BigInt(s.amount0) : BigInt(s.amount1);
          const wethAmountRaw = projectTokenIsToken0 ? BigInt(s.amount1) : BigInt(s.amount0);
          // Negative project-token delta = pool sent tokens to the trader = buy.
          const type: TradeType = tokenAmountRaw < 0n ? "buy" : "sell";
          return {
            type,
            wallet: s.wallet as string, // the real trader, from PlatformFeeRouterV2's own SwapExecuted event
            tokenAmount: Number(formatEther(tokenAmountRaw < 0n ? -tokenAmountRaw : tokenAmountRaw)),
            ethAmount: Number(formatEther(wethAmountRaw < 0n ? -wethAmountRaw : wethAmountRaw)),
            txHash: s.tx_hash,
            timestamp: s.timestamp,
          };
        });

      const burnRows: TradeRow[] = (burns ?? []).map((b) => ({
        type: "burn",
        wallet: b.burner,
        tokenAmount: Number(formatEther(BigInt(b.amount))),
        ethAmount: null,
        source: b.source,
        txHash: b.tx_hash,
        timestamp: b.timestamp,
      }));

      return [...swapRows, ...burnRows].sort(
        (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
      );
    },
  });

  useEffect(() => {
    if (launchId === undefined) return;
    const channel = supabase
      .channel(`trades-${launchId}-${instanceId}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "swaps", filter: `launch_id=eq.${launchId}` }, () =>
        queryClient.invalidateQueries({ queryKey })
      )
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "token_burns", filter: `launch_id=eq.${launchId}` }, () =>
        queryClient.invalidateQueries({ queryKey })
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [launchId, projectTokenIsToken0, instanceId]);

  return query;
}
