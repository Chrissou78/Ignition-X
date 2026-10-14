// How many wallets each launch whitelisted (public table launch_whitelist, at most ten per launch). One query for
// all the launches on the page; launches with no whitelist are absent from the map.
import { useQuery } from "@tanstack/react-query";
import type { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";

export function useWhitelistCounts(chain: ChainUiConfig, launchIds: number[]): Map<number, number> {
  const ids = [...launchIds].sort((a, b) => a - b);
  const q = useQuery({
    queryKey: ["whitelistCounts", chain.slug, ids.join(",")],
    enabled: ids.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase.from("launch_whitelist").select("launch_id").in("launch_id", ids);
      if (error) throw error;
      const m = new Map<number, number>();
      for (const r of (data ?? []) as { launch_id: number }[]) m.set(Number(r.launch_id), (m.get(Number(r.launch_id)) ?? 0) + 1);
      return m;
    },
    staleTime: 5 * 60_000,
  });
  return q.data ?? new Map();
}
