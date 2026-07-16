// frontend/hooks/useWalletProfile.ts
import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";

export function useWalletProfile(chain: ChainUiConfig, wallet: string | undefined) {
  const query = useQuery({
    queryKey: ["walletProfile", chain.slug, wallet?.toLowerCase()],
    enabled: !!wallet,
    queryFn: async () => {
      const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", chain.slug).single();
      if (!chainRow) return { created: [], invested: [] };

      const { data: created } = await supabase
        .from("launches").select("*").eq("chain_id", chainRow.id).ilike("creator", wallet!);

      const { data: invested, error } = await supabase.rpc("get_wallet_holdings", {
        p_chain_id: chainRow.id, p_wallet: wallet,
      });
      if (error) throw error;

      return { created: created ?? [], invested: invested ?? [] };
    },
  });
  return { created: query.data?.created ?? [], invested: query.data?.invested ?? [], isLoading: query.isLoading };
}
