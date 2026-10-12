"use client";

// hooks/useOwnActivity.ts — what the connected wallet just did (its trades and the balance read at the trade's
// block, its staking position after a stake or unstake), kept for this browser session so the pages can show it
// before the indexer catches up.
//
// The store is the app's react-query cache under client-only keys (nothing is fetched and nothing is ever written
// to the database): the buy/sell panel adds to it once a receipt confirms, and the trades and holders lists read it
// and merge it over their indexed rows with lib/ownTrades.ts. Each entry carries its tx hash and block, and is
// retired for good once the indexed data has caught up with it (lib/ownTrades.ts, "Retirement"): the lists write
// the retirement into the store, so a retired entry can never come back, even if the indexed list later stops
// showing the row (a trade paged out, a holder list cut).
//
// Every key is scoped by chain id, so an entry made on one chain is never shown on another (the same token address
// can exist on both). Within a chain, keyed by token address rather than launch id, so a trade made while a
// just-launched token is still being indexed is still shown once its page switches to the indexed view.
import { useCallback, useEffect, useMemo } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useAccount } from "wagmi";
import type { TradeRow } from "@/hooks/useTradesHistory";
import type { HolderRow } from "@/hooks/useTokenHolders";
import {
  addOwnTradeEntry,
  holdingCaughtUp,
  indexedTradeProgress,
  mergeOwnTrades,
  nextOwnHolding,
  patchOwnHolding,
  progressCovers,
  retireOwnTrades,
  type OwnHolding,
  type OwnTrade,
} from "@/lib/ownTrades";
import { PROJECT_SUPPLY } from "@/lib/launchConstants";
import { nextOwnStake, patchOwnStakePositions, retireStakeEntries, stakeEntriesCaughtUp, type OwnStakePosition } from "@/lib/ownStake";

const scope = (chainId: number | undefined) => chainId ?? null;
const tradesKey = (chainId: number | undefined, token: string | undefined) =>
  ["ownActivity", scope(chainId), "trades", token?.toLowerCase() ?? null] as const;
const holdingKey = (chainId: number | undefined, token: string | undefined) =>
  ["ownActivity", scope(chainId), "holding", token?.toLowerCase() ?? null] as const;
// The wallet's staking positions read after its own stake/unstake, by lower-cased token address (lib/ownStake.ts).
const stakeKey = (chainId: number | undefined) => ["ownActivity", scope(chainId), "stakePositions"] as const;

// Never fetched, never stale, never collected: the entries live as long as the tab does.
const LOCAL = { enabled: false, staleTime: Infinity, gcTime: Infinity } as const;
// An entry written before any list has mounted its query must not be collected after the default five minutes.
const keepForSession = (queryClient: QueryClient) => queryClient.setQueryDefaults(["ownActivity"], { staleTime: Infinity, gcTime: Infinity });

export function useOwnTrades(chainId: number | undefined, tokenAddress: string | undefined): OwnTrade[] {
  const { data } = useQuery<OwnTrade[]>({ queryKey: tradesKey(chainId, tokenAddress), queryFn: () => [], initialData: [], ...LOCAL });
  return data;
}

export function useOwnHolding(chainId: number | undefined, tokenAddress: string | undefined): OwnHolding | undefined {
  const { data } = useQuery<OwnHolding | null>({ queryKey: holdingKey(chainId, tokenAddress), queryFn: () => null, initialData: null, ...LOCAL });
  return data ?? undefined;
}

export function addOwnTrade(queryClient: QueryClient, chainId: number, tokenAddress: string, trade: TradeRow) {
  keepForSession(queryClient);
  queryClient.setQueryData<OwnTrade[]>(tradesKey(chainId, tokenAddress), (old) => addOwnTradeEntry(old, trade));
}

export function setOwnHolding(queryClient: QueryClient, chainId: number, tokenAddress: string, holding: OwnHolding) {
  keepForSession(queryClient);
  queryClient.setQueryData<OwnHolding | null>(holdingKey(chainId, tokenAddress), (old) => nextOwnHolding(old, holding));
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

/** Records a confirmed own trade and the wallet's balance at its block, and refreshes the balances on the page. */
export function useRecordOwnTrade() {
  const queryClient = useQueryClient();
  return useCallback(
    (chainId: number, tokenAddress: string, trade: TradeRow | null, holding: OwnHolding | null) => {
      if (trade) addOwnTrade(queryClient, chainId, tokenAddress, trade);
      if (holding) setOwnHolding(queryClient, chainId, tokenAddress, holding);
      refreshBalanceReads(queryClient);
    },
    [queryClient],
  );
}

export function useOwnStakePositions(chainId: number | undefined): Record<string, OwnStakePosition> {
  const { data } = useQuery<Record<string, OwnStakePosition>>({ queryKey: stakeKey(chainId), queryFn: () => ({}), initialData: {}, ...LOCAL });
  return data;
}

export function setOwnStakePosition(queryClient: QueryClient, chainId: number, tokenAddress: string, position: OwnStakePosition) {
  keepForSession(queryClient);
  const key = tokenAddress.toLowerCase();
  queryClient.setQueryData<Record<string, OwnStakePosition>>(stakeKey(chainId), (old) => {
    const store = old ?? {};
    const next = nextOwnStake(store[key], position);
    return next === store[key] ? store : { ...store, [key]: next };
  });
}

/** The stake page's holdings with the connected wallet's own just-changed positions (see lib/ownStake.ts). */
export function useHoldingsWithOwnStake<T extends { token_address: string; balance: number; staked: number }>(
  rows: T[],
  chainId: number | undefined,
): T[] {
  const queryClient = useQueryClient();
  const own = useOwnStakePositions(chainId);
  const { address } = useAccount();
  // Retire every entry the indexed rows have agreed with once, for good.
  useEffect(() => {
    const done = stakeEntriesCaughtUp(rows, own, address);
    if (done.length === 0) return;
    queryClient.setQueryData<Record<string, OwnStakePosition>>(stakeKey(chainId), (old) => retireStakeEntries(old ?? {}, done));
  }, [rows, own, address, chainId, queryClient]);
  return useMemo(() => patchOwnStakePositions(rows, own, address), [rows, own, address]);
}

/** The indexed trades plus the connected wallet's own trades not indexed yet (undefined while loading with nothing pending). */
export function useTradesWithOwn(
  indexed: TradeRow[] | undefined,
  chainId: number | undefined,
  tokenAddress: string | undefined,
): TradeRow[] | undefined {
  const queryClient = useQueryClient();
  const own = useOwnTrades(chainId, tokenAddress);
  const holding = useOwnHolding(chainId, tokenAddress);
  const { address } = useAccount();
  const progress = useMemo(() => indexedTradeProgress(indexed), [indexed]);
  // Retire, for good, the trades (and the holding read after one) the indexed trades have caught up with.
  useEffect(() => {
    if (!progress) return;
    if (retireOwnTrades(own, progress) !== own) {
      queryClient.setQueryData<OwnTrade[]>(tradesKey(chainId, tokenAddress), (old) => retireOwnTrades(old, progress));
    }
    if (holding && !holding.retired && progressCovers(progress, holding.txHash, holding.blockNumber)) {
      queryClient.setQueryData<OwnHolding | null>(holdingKey(chainId, tokenAddress), (old) =>
        old && !old.retired && progressCovers(progress, old.txHash, old.blockNumber) ? { ...old, retired: true } : old ?? null,
      );
    }
  }, [progress, own, holding, chainId, tokenAddress, queryClient]);
  return useMemo(() => {
    const merged = mergeOwnTrades(indexed ?? [], own, address);
    return indexed === undefined && merged.length === 0 ? undefined : merged;
  }, [indexed, own, address]);
}

/** The indexed holders with the connected wallet's balance as read after its own trade, until the indexer agrees. */
export function useHoldersWithOwn(
  indexed: HolderRow[] | undefined,
  chainId: number | undefined,
  tokenAddress: string | undefined,
  limit: number,
): HolderRow[] | undefined {
  const queryClient = useQueryClient();
  const own = useOwnHolding(chainId, tokenAddress);
  const { address } = useAccount();
  // Retire the holding for good once the indexed list has agreed with it.
  useEffect(() => {
    if (!indexed || !own || own.retired || !address || own.wallet.toLowerCase() !== address.toLowerCase()) return;
    if (!holdingCaughtUp(indexed, own)) return;
    queryClient.setQueryData<OwnHolding | null>(holdingKey(chainId, tokenAddress), (old) =>
      old && old.txHash.toLowerCase() === own.txHash.toLowerCase() ? { ...old, retired: true } : old ?? null,
    );
  }, [indexed, own, address, chainId, tokenAddress, queryClient]);
  return useMemo(
    () => (indexed === undefined ? undefined : patchOwnHolding(indexed, own, address, limit, PROJECT_SUPPLY)),
    [indexed, own, address, limit],
  );
}
