// hooks/useTradesHistory.ts
import { useEffect, useId } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatEther } from "viem";
import { supabase } from "@/lib/supabase";
import { compareTradesDesc } from "@/lib/chainOrder";
import { mapV2Swap, type V2SwapDbRow } from "@/lib/v2/tokenPage";
import type { ChainUiConfig } from "@/config/chains";
import { getChainRowId } from "@/lib/chainRowId";
import { burnsFilter, requireChainRowId, swapsFilter } from "@/lib/historyFilters";

export type TradeType = "buy" | "sell" | "burn";

export interface TradeRow {
  type: TradeType;
  wallet: string;
  tokenAmount: number;      // project-token amount, always positive
  ethAmount: number | null; // WETH side of a swap; null for burns
  source?: "spontaneous" | "auto_claim"; // only set for burns
  txHash: string;
  timestamp: string;
  // The chain's own ordering key. `timestamp` is a BLOCK timestamp — whole
  // seconds, and this chain mines several blocks per second — so it cannot
  // order trades on its own. See lib/chainOrder.ts.
  blockNumber: string | null;
  logIndex: number | null;
  // Ignition X V2 swaps only: the pair-token side in the pair's own units (USDG, cbBTC or ETH; `ethAmount` is
  // its ETH value), and the launched tokens a snipe tax kept from a buy in its first three seconds.
  pairAmount?: number;
  snipeTaxTokens?: number;
}

/** How a V2 launch's swap rows are read: the launch's token side and its pair's decimals. */
export interface V2TradeShape {
  tokenIsCurrency0: boolean;
  pairDecimals: number;
}

// PostgREST's own per-request row cap (Supabase's default db-max-rows).
const PAGE_SIZE = 1000;
// A genuine safety ceiling, not a practical one — this used to be 5000,
// which silently truncated history for any real token past that count
// (confirmed live: STAG had 63,663 swap rows, BRACKETS 35,224 — both far
// past it, both missing ~90% of their trade history with zero indication
// anything was cut off). The loop below already fetches in cheap 1000-row
// pages in the background after the fast first page, so there's no reason
// to stop early for anything short of a truly pathological trade count;
// this just stops an infinite loop if something is badly wrong.
const FETCH_CAP = 200_000;
// Small enough to come back near-instantly, big enough to fill more than
// one page of the visible table right away.
const FIRST_PAGE_SIZE = 200;

type SwapDbRow = { wallet: string | null; amount0: string; amount1: string; tx_hash: string; timestamp: string; block_number: string | null; log_index: number | null; is_fee_liquidation?: boolean };
type BurnDbRow = { burner: string; amount: string; source: "spontaneous" | "auto_claim"; tx_hash: string; timestamp: string; block_number: string | null; log_index: number | null };

function mapSwapRow(s: SwapDbRow, projectTokenIsToken0: boolean): TradeRow | null {
  if (!s.wallet) return null;
  const tokenAmountRaw = projectTokenIsToken0 ? BigInt(s.amount0) : BigInt(s.amount1);
  const wethAmountRaw = projectTokenIsToken0 ? BigInt(s.amount1) : BigInt(s.amount0);
  // Negative project-token delta = pool sent tokens to the trader = buy.
  const type: TradeType = tokenAmountRaw < 0n ? "buy" : "sell";
  return {
    type,
    wallet: s.wallet, // the real trader, from PlatformFeeRouterV2's own SwapExecuted event
    tokenAmount: Number(formatEther(tokenAmountRaw < 0n ? -tokenAmountRaw : tokenAmountRaw)),
    ethAmount: Number(formatEther(wethAmountRaw < 0n ? -wethAmountRaw : wethAmountRaw)),
    txHash: s.tx_hash,
    timestamp: s.timestamp,
    blockNumber: s.block_number ?? null,
    logIndex: s.log_index ?? null,
  };
}

function mapBurnRow(b: BurnDbRow): TradeRow {
  return {
    type: "burn",
    wallet: b.burner,
    tokenAmount: Number(formatEther(BigInt(b.amount))),
    ethAmount: null,
    source: b.source,
    txHash: b.tx_hash,
    timestamp: b.timestamp,
    blockNumber: b.block_number ?? null,
    logIndex: b.log_index ?? null,
  };
}

// Newest first by (block number, log index) — NOT by timestamp, which ties
// constantly at this chain's block rate. See lib/chainOrder.ts for the
// measurements behind that.
function sortByTimeDesc(rows: TradeRow[]): TradeRow[] {
  return [...rows].sort(compareTradesDesc);
}

// (tx_hash, log_index) is the natural key of a log on any chain — the same
// pair the indexer upserts on. It used to include the timestamp, which made
// the key depend on how a given transport happened to format a date.
function rowKey(r: TradeRow): string {
  return `${r.type}-${r.txHash}-${r.logIndex ?? r.wallet}`;
}

// Union of this fetch's own rows and whatever's currently cached (which may
// hold realtime-arrived rows this fetch doesn't know about yet), deduped —
// see the comment where this is first called for why a plain overwrite was
// the actual bug.
function mergeRows(fetched: TradeRow[], cached: TradeRow[] | undefined): TradeRow[] {
  if (!cached || cached.length === 0) return fetched;
  const byKey = new Map(fetched.map((r) => [rowKey(r), r]));
  for (const r of cached) {
    if (!byKey.has(rowKey(r))) byKey.set(rowKey(r), r);
  }
  return sortByTimeDesc([...byKey.values()]);
}

// The V2 columns are only asked for on a V2 launch, so a V1 page's query is exactly what it was (and keeps
// working on a database the V2 migration has not reached).
const V1_SWAP_COLUMNS = "wallet, amount0, amount1, tx_hash, timestamp, block_number, log_index";
const V2_SWAP_COLUMNS = `${V1_SWAP_COLUMNS}, fee_platform, fee_base, fee_tax, snipe_tax_tokens, volume_eth`;

async function fetchSwapsPage(chainRowId: number, launchId: number, from: number, to: number, v2 = false): Promise<SwapDbRow[]> {
  const { data, error } = await supabase
    .from("swaps")
    .select(v2 ? V2_SWAP_COLUMNS : V1_SWAP_COLUMNS)
    // Chain, launch, and no router-internal fee liquidations (the platform selling its in-kind fee cut for WETH,
    // same tx as a real swap, so not trades) — see lib/historyFilters.ts.
    .match(swapsFilter(chainRowId, launchId))
    // Paging MUST use the same total order the table renders in, or a row
    // can sit on two pages (or none) as the pages are stitched together.
    .order("block_number", { ascending: false })
    .order("log_index", { ascending: false })
    .range(from, to);
  if (error) throw error;
  return (data ?? []) as unknown as SwapDbRow[];
}

async function fetchBurnsPage(chainRowId: number, launchId: number, from: number, to: number): Promise<BurnDbRow[]> {
  const { data, error } = await supabase
    .from("token_burns")
    .select("burner, amount, source, tx_hash, timestamp, block_number, log_index")
    .match(burnsFilter(chainRowId, launchId))
    .order("block_number", { ascending: false })
    .order("log_index", { ascending: false })
    .range(from, to);
  if (error) throw error;
  return (data ?? []) as BurnDbRow[];
}

// `v2` is set for an Ignition X V2 launch only: its swap rows are V4 swapper deltas with a fee and snipe tax
// (see lib/v2/tokenPage.ts mapV2Swap), not V1's V3 pool deltas. Without it everything below is V1 as before.
export function useTradesHistory(chain: ChainUiConfig, launchId: number | undefined, projectTokenIsToken0: boolean, v2?: V2TradeShape) {
  const queryClient = useQueryClient();
  const instanceId = useId();
  const queryKey = v2
    ? ["trades", chain.slug, launchId, projectTokenIsToken0, "v2", v2.tokenIsCurrency0, v2.pairDecimals]
    : ["trades", chain.slug, launchId, projectTokenIsToken0];
  const mapSwap = (s: SwapDbRow): TradeRow | null =>
    v2 ? mapV2Swap(s as V2SwapDbRow, v2.tokenIsCurrency0, v2.pairDecimals) : mapSwapRow(s, projectTokenIsToken0);

  const query = useQuery<TradeRow[]>({
    queryKey,
    enabled: launchId !== undefined,
    // Realtime (below) patches new rows straight into cache, so a plain
    // remount/refocus doesn't need to redo the whole paginated fetch.
    staleTime: 30_000,
    queryFn: async () => {
      const id = launchId as number;
      const chainRowId = requireChainRowId(await getChainRowId(queryClient, chain.slug), chain.slug);

      // First page fetched alone and pushed into the cache immediately —
      // this is what makes the table show real rows almost instantly
      // instead of waiting on the full (potentially many-page) history.
      const [firstSwaps, firstBurns] = await Promise.all([
        fetchSwapsPage(chainRowId, id, 0, FIRST_PAGE_SIZE - 1, !!v2),
        fetchBurnsPage(chainRowId, id, 0, FIRST_PAGE_SIZE - 1),
      ]);
      let rows = sortByTimeDesc([
        ...firstSwaps.map(mapSwap).filter((r): r is TradeRow => r !== null),
        ...firstBurns.map(mapBurnRow),
      ]);
      // Merge with whatever's already in cache rather than overwriting it —
      // a realtime INSERT (see the subscription below) could have already
      // patched in a brand-new trade before this first page even resolved.
      // Every later setQueryData call in this queryFn does the same merge,
      // for the same reason: this loop's own `rows` is only ever a snapshot
      // of what THIS fetch has paged through, and blindly overwriting the
      // cache with it was silently erasing any realtime row that arrived
      // mid-fetch — exactly the "trades disappear after a while" bug on any
      // token active enough to need more than one background page.
      queryClient.setQueryData<TradeRow[]>(queryKey, (old) => mergeRows(rows, old));

      // Neither source needs more pages if its first page came back short.
      let needMoreSwaps = firstSwaps.length === FIRST_PAGE_SIZE;
      let needMoreBurns = firstBurns.length === FIRST_PAGE_SIZE;
      const allSwaps = [...firstSwaps];
      const allBurns = [...firstBurns];

      // Continue loading the rest in the background, in same-size pages,
      // merging + re-rendering after every page so the table keeps filling
      // in rather than jumping once at the very end.
      for (let offset = FIRST_PAGE_SIZE; offset < FETCH_CAP && (needMoreSwaps || needMoreBurns); offset += PAGE_SIZE) {
        const pageEnd = Math.min(offset + PAGE_SIZE, FETCH_CAP) - 1;
        const [swapsPage, burnsPage] = await Promise.all([
          needMoreSwaps ? fetchSwapsPage(chainRowId, id, offset, pageEnd, !!v2) : Promise.resolve([]),
          needMoreBurns ? fetchBurnsPage(chainRowId, id, offset, pageEnd) : Promise.resolve([]),
        ]);
        if (needMoreSwaps) {
          allSwaps.push(...swapsPage);
          needMoreSwaps = swapsPage.length === pageEnd - offset + 1;
        }
        if (needMoreBurns) {
          allBurns.push(...burnsPage);
          needMoreBurns = burnsPage.length === pageEnd - offset + 1;
        }
        rows = sortByTimeDesc([
          ...allSwaps.map(mapSwap).filter((r): r is TradeRow => r !== null),
          ...allBurns.map(mapBurnRow),
        ]);
        queryClient.setQueryData<TradeRow[]>(queryKey, (old) => mergeRows(rows, old));
      }

      // Whatever the cache actually ended up holding (this fetch's rows PLUS
      // any realtime arrivals merged in along the way) is the correct
      // final value — not just this closure's own `rows`, which never
      // learns about a realtime row on its own.
      return queryClient.getQueryData<TradeRow[]>(queryKey) ?? rows;
    },
  });

  useEffect(() => {
    if (launchId === undefined) return;

    // Patches new rows straight into cache instead of invalidating (which
    // would re-run the whole paginated fetch above on every single trade).
    // Same pattern useToken.ts's swaps channel already uses successfully —
    // this is also what fixes the "chart updates after sleep, trades list
    // doesn't" bug: invalidate-then-refetch is a second async round trip
    // that a just-woken tab's websocket reconnect can leave hanging, while
    // a direct cache patch has nothing further to wait on.
    const channel = supabase
      .channel(`trades-${launchId}-${instanceId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "swaps", filter: `launch_id=eq.${launchId}` },
        (payload) => {
          const row = payload.new as SwapDbRow;
          if (row.is_fee_liquidation) return;
          const mapped = mapSwap(row);
          if (!mapped) return;
          queryClient.setQueryData<TradeRow[]>(queryKey, (old) => sortByTimeDesc([mapped, ...(old ?? [])]));
        }
      )
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "token_burns", filter: `launch_id=eq.${launchId}` },
        (payload) => {
          const mapped = mapBurnRow(payload.new as BurnDbRow);
          queryClient.setQueryData<TradeRow[]>(queryKey, (old) => sortByTimeDesc([mapped, ...(old ?? [])]));
        }
      )
      .subscribe();

    // Belt-and-suspenders for the sleep/resume case: force a full resync
    // when the tab becomes visible again, in case the realtime channel's
    // reconnect silently dropped events while it was suspended. react-query
    // already does something like this via refetchOnWindowFocus, but that
    // depends on the browser firing a focus/visibilitychange event the way
    // it's expected to — this doesn't rely on that alone.
    const handleVisible = () => {
      if (document.visibilityState === "visible") {
        queryClient.invalidateQueries({ queryKey });
      }
    };
    document.addEventListener("visibilitychange", handleVisible);

    return () => {
      supabase.removeChannel(channel);
      document.removeEventListener("visibilitychange", handleVisible);
    };
  }, [launchId, projectTokenIsToken0, instanceId, v2?.tokenIsCurrency0, v2?.pairDecimals]);

  return query;
}
