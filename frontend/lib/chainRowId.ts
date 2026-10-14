// The chains-table id for a slug. It never changes, so it is fetched once per page load under the query key
// ["chainRow", slug] and shared by every hook that needs it (useLaunchesWithStats, the home page's hooks).
import type { QueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";

export const chainRowQueryKey = (slug: string | undefined) => ["chainRow", slug] as const;

export async function fetchChainRowId(slug: string): Promise<number | undefined> {
  const { data } = await supabase.from("chains").select("id").eq("slug", slug).single();
  return data?.id as number | undefined;
}

/** Resolves the id through the query cache: one request, however many hooks or polls ask for it. */
export function getChainRowId(queryClient: QueryClient, slug: string): Promise<number | undefined> {
  return queryClient.fetchQuery({ queryKey: chainRowQueryKey(slug), queryFn: () => fetchChainRowId(slug), staleTime: Infinity });
}
