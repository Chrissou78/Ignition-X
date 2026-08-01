import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { getToken, TokenDetailRow } from "@/lib/api";
import { supabase } from "@/lib/supabase";

export function useToken(chain: ChainUiConfig | undefined, tokenAddress: string) {
  const queryClient = useQueryClient();
  const queryKey = ["token", chain?.slug, tokenAddress.toLowerCase()];

  const query = useQuery<TokenDetailRow | null>({
    queryKey,
    queryFn: () => getToken(chain as ChainUiConfig, tokenAddress),
    enabled: Boolean(chain),
    // Without this, react-query treats the data as stale immediately, so
    // every remount/window-refocus re-runs the whole query (launch row +
    // fee collections join + bounded swaps fetch) even though the realtime
    // subscription below already keeps `swaps` current in between — most of
    // what a full refetch would get you, for free, without the round trip.
    staleTime: 30_000,
  });

  useEffect(() => {
    if (!query.data) return;

    const channel = supabase
      .channel(`swaps-${query.data.id}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "swaps", filter: `launch_id=eq.${query.data.id}` },
        (payload) => {
          queryClient.setQueryData<TokenDetailRow | null>(queryKey, (old) => {
            if (!old) return old;
            return { ...old, swaps: [...old.swaps, payload.new as any] };
          });
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [query.data?.id]);

  return query;
}
