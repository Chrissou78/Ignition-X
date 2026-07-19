import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";

export interface CreatedLaunch {
  id: string;
  name: string;
  symbol: string;
  token_address: string;
  position_id: string;
  project_token_is_token0: boolean;
  [key: string]: any;
}

export interface InvestedHolding {
  launch_id: string;
  token_address: string;
  name: string;
  symbol: string;
  balance: number;
}

export function useWalletProfile(chain: ChainUiConfig | undefined, wallet: string | undefined) {
  const query = useQuery({
    queryKey: ["walletProfile", chain?.slug, wallet?.toLowerCase()],
    enabled: !!wallet && !!chain,
    queryFn: async (): Promise<{ created: CreatedLaunch[]; invested: InvestedHolding[] }> => {
      const { data: chainRow, error: chainErr } = await supabase.from("chains").select("id").eq("slug", chain!.slug).single();
      if (chainErr) throw chainErr;
      if (!chainRow) return { created: [], invested: [] };

      const { data: created } = await supabase
        .from("launches").select("*").eq("chain_id", chainRow.id).ilike("creator", wallet!);

      const { data: invested, error } = await supabase.rpc("get_wallet_holdings", {
        p_chain_id: chainRow.id, p_wallet: wallet,
      });
      if (error) throw error;

      return { created: (created ?? []) as CreatedLaunch[], invested: (invested ?? []) as InvestedHolding[] };
    },
  });
  return { created: query.data?.created ?? [], invested: query.data?.invested ?? [], isLoading: query.isLoading };
}
