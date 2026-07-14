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
