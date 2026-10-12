"use client";

// hooks/useOwnActivity.ts — what the connected wallet just did (its trades and the balance read right after, its
// staking position after a stake or unstake), kept for this browser session so the pages can show it before the
// indexer catches up.
//
// The store is the app's react-query cache under client-only keys (nothing is fetched and nothing is ever written
// to the database): the buy/sell panel adds to it once a receipt confirms, and the trades and holders lists read it
// and merge it over their indexed rows with lib/ownTrades.ts, which drops each entry once the indexed row exists.
// Keyed by token address rather than launch id, so a trade made while a just-launched token is still being
// indexed is still shown once its page switches to the indexed view.
import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useAccount } from "wagmi";
import type { TradeRow } from "@/hooks/useTradesHistory";
import type { HolderRow } from "@/hooks/useTokenHolders";
import { mergeOwnTrades, patchOwnHolding, type OwnHolding } from "@/lib/ownTrades";
import { PROJECT_SUPPLY } from "@/lib/launchConstants";
import { patchOwnStakePositions, type OwnStakePosition } from "@/lib/ownStake";

const tradesKey = (token: string | undefined) => ["ownActivity", "trades", token?.toLowerCase() ?? null] as const;
const holdingKey = (token: string | undefined) => ["ownActivity", "holding", token?.toLowerCase() ?? null] as const;

// Never fetched, never stale, never collected: the entries live as long as the tab does.
const LOCAL = { enabled: false, staleTime: Infinity, gcTime: Infinity } as const;
// An entry written before any list has mounted its query must not be collected after the default five minutes.
const keepForSession = (queryClient: QueryClient) => queryClient.setQueryDefaults(["ownActivity"], { staleTime: Infinity, gcTime: Infinity });

export function useOwnTrades(tokenAddress: string | undefined): TradeRow[] {
  const { data } = useQuery<TradeRow[]>({ queryKey: tradesKey(tokenAddress), queryFn: () => [], initialData: [], ...LOCAL });
  return data;
}

export function useOwnHolding(tokenAddress: string | undefined): OwnHolding | undefined {
  const { data } = useQuery<OwnHolding | null>({ queryKey: holdingKey(tokenAddress), queryFn: () => null, initialData: null, ...LOCAL });
  return data ?? undefined;
}

export function addOwnTrade(queryClient: QueryClient, tokenAddress: string, trade: TradeRow) {
  keepForSession(queryClient);
  queryClient.setQueryData<TradeRow[]>(tradesKey(tokenAddress), (old) => [...(old ?? []), trade]);
}

export function setOwnHolding(queryClient: QueryClient, tokenAddress: string, holding: OwnHolding) {
  keepForSession(queryClient);
  queryClient.setQueryData<OwnHolding | null>(holdingKey(tokenAddress), holding);
}

/**
 * Marks every balance the page reads from the chain as stale after the wallet's own transaction, so each one is
 * read again now (and any that is not on screen is read when it next is) rather than at its next poll: wallet
 * balances (useBalance), ERC-20 balanceOf reads, and multicalls that include one. Wagmi's query keys are
 * ["balance", …], ["readContract", { functionName, … }] and ["readContracts", { contracts, … }].
 */
export function refreshBalanceReads(queryClient: QueryClient) {
  return queryClient.invalidateQueries({
    predicate: (q) => {
      const [kind, opts] = q.queryKey as [unknown, any];
      if (kind === "balance") return true;
      if (kind === "readContract") return opts?.functionName === "balanceOf";
      if (kind === "readContracts") return Array.isArray(opts?.contracts) && opts.contracts.some((c: any) => c?.functionName === "balanceOf");
      return false;
    },
  });
}

/** Records a confirmed own trade and the wallet's balance after it, and refreshes the balances on the page. */
export function useRecordOwnTrade() {
  const queryClient = useQueryClient();
  return useCallback(
    (tokenAddress: string, trade: TradeRow | null, holding: OwnHolding | null) => {
      if (trade) addOwnTrade(queryClient, tokenAddress, trade);
      if (holding) setOwnHolding(queryClient, tokenAddress, holding);
      refreshBalanceReads(queryClient);
    },
    [queryClient],
  );
}

// The wallet's staking positions read after its own stake/unstake, by lower-cased token address (lib/ownStake.ts).
const stakeKey = ["ownActivity", "stakePositions"] as const;

export function useOwnStakePositions(): Record<string, OwnStakePosition> {
  const { data } = useQuery<Record<string, OwnStakePosition>>({ queryKey: stakeKey, queryFn: () => ({}), initialData: {}, ...LOCAL });
  return data;
}

export function setOwnStakePosition(queryClient: QueryClient, tokenAddress: string, position: OwnStakePosition) {
  keepForSession(queryClient);
  queryClient.setQueryData<Record<string, OwnStakePosition>>(stakeKey, (old) => ({ ...(old ?? {}), [tokenAddress.toLowerCase()]: position }));
}

/** The stake page's holdings with the connected wallet's own just-changed positions (see lib/ownStake.ts). */
export function useHoldingsWithOwnStake<T extends { token_address: string; balance: number; staked: number }>(rows: T[]): T[] {
  const own = useOwnStakePositions();
  const { address } = useAccount();
  return useMemo(() => patchOwnStakePositions(rows, own, address), [rows, own, address]);
}

/** The indexed trades plus the connected wallet's own trades not indexed yet (undefined while loading with nothing pending). */
export function useTradesWithOwn(indexed: TradeRow[] | undefined, tokenAddress: string | undefined): TradeRow[] | undefined {
  const own = useOwnTrades(tokenAddress);
  const { address } = useAccount();
  return useMemo(() => {
    const merged = mergeOwnTrades(indexed ?? [], own, address);
    return indexed === undefined && merged.length === 0 ? undefined : merged;
  }, [indexed, own, address]);
}

/** The indexed holders with the connected wallet's balance as read after its own trade, until the indexer agrees. */
export function useHoldersWithOwn(indexed: HolderRow[] | undefined, tokenAddress: string | undefined, limit: number): HolderRow[] | undefined {
  const own = useOwnHolding(tokenAddress);
  const { address } = useAccount();
  return useMemo(
    () => (indexed === undefined ? undefined : patchOwnHolding(indexed, own, address, limit, PROJECT_SUPPLY)),
    [indexed, own, address, limit],
  );
}
