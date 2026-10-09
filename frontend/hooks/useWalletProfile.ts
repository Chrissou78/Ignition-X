import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";
import { isV2Enabled } from "@/config/v2";
import { listFilter, visibleHoldings, withMigrationFallback } from "@/lib/v2/listing";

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
  staked: number;
}

export function useWalletProfile(chain: ChainUiConfig | undefined, wallet: string | undefined) {
  const query = useQuery({
    queryKey: ["walletProfile", chain?.slug, wallet?.toLowerCase()],
    enabled: !!wallet && !!chain,
    queryFn: async (): Promise<{ created: CreatedLaunch[]; invested: InvestedHolding[] }> => {
      const { data: chainRow, error: chainErr } = await supabase.from("chains").select("id").eq("slug", chain!.slug).single();
      if (chainErr) throw chainErr;
      if (!chainRow) return { created: [], invested: [] };

      // Both lists below go through listFilter (lib/v2/listing.ts): with the V2 switch off a V2 launch is left
      // out, with it on one still in its stealth window is (the token page, by direct link, is where a
      // stealth launch can be reached early).
      const v2Enabled = isV2Enabled(chain!.chainId);
      const { data: created, error: createdErr } = await withMigrationFallback(
        (on) => listFilter(supabase.from("launches").select("*").eq("chain_id", chainRow.id).ilike("creator", wallet!), on, Date.now()),
        v2Enabled,
      );
      // A failed read is an error to retry, not an empty list.
      if (createdErr) throw createdErr;

      const { data: invested, error } = await supabase.rpc("get_wallet_holdings", {
        p_chain_id: chainRow.id, p_wallet: wallet,
      });
      if (error) throw error;

      // get_wallet_holdings is not told about V2, so it also returns a V2 token the wallet holds. Keep only the
      // holdings whose launch the list rule lets through. visibleHoldings throws when that query fails (react-query
      // then retries), so a transient error never hides every holding.
      const holdings = (invested ?? []) as InvestedHolding[];
      let listed = holdings;
      if (holdings.length > 0) {
        const visible = await withMigrationFallback(
          (on) =>
            listFilter(supabase.from("launches").select("id").eq("chain_id", chainRow.id).in("id", holdings.map((h) => h.launch_id)), on, Date.now()),
          v2Enabled,
        );
        listed = visibleHoldings(holdings, visible);
      }

      // The RPC returns raw on-chain amounts (18 decimals, e.g.
      // 8.258672179239505e+26) — divide down to human-readable token counts
      // before they ever reach a component, same convention as
      // useTokenHolders.ts's percentage calc. `staked` is a wallet's own
      // StakingPool.userInfo().staked amount (see get_wallet_holdings) — a
      // holding can be staked-only (wallet balance 0) and still belongs here.
      const investedScaled = listed.map((h) => ({
        ...h,
        balance: h.balance / 1e18,
        staked: (h.staked ?? 0) / 1e18,
      }));

      return { created: (created ?? []) as CreatedLaunch[], invested: investedScaled };
    },
  });
  return {
    created: query.data?.created ?? [],
    invested: query.data?.invested ?? [],
    isLoading: query.isLoading,
    refetch: query.refetch,
  };
}
