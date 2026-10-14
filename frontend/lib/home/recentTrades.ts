// Recent trades across all coins for the home page feed. A first-generation swap row holds the pool's deltas
// (negative token amount = the pool paid tokens out = a buy; the WETH leg is the value), the same reading as
// hooks/useTradesHistory.ts. A pair launch's row holds the swapper's deltas and is read by mapV2Swap.
import { formatEther } from "viem";
import { mapV2Swap, type V2SwapDbRow } from "../v2/tokenPage.js";

export interface RecentSwapRow extends V2SwapDbRow {
  launch_id: number;
  launches: {
    token_address: string;
    symbol: string;
    version: number | null;
    token_is_currency0: boolean | null;
    pair_decimals: number | null;
  } | null;
}

export interface HomeTrade {
  key: string;
  tokenAddress: string;
  symbol: string;
  side: "buy" | "sell";
  /** ETH value of the trade, or null when the indexer had no ETH price for the pair. */
  valueEth: number | null;
  timestamp: string;
  txHash: string;
}

export function mapRecentTrade(row: RecentSwapRow, weth: string): HomeTrade | null {
  const l = row.launches;
  if (!l || !row.wallet || row.is_fee_liquidation) return null;
  const key = `${row.tx_hash}:${row.log_index ?? 0}`;
  if (l.version === 2) {
    const t = mapV2Swap(row, Boolean(l.token_is_currency0), l.pair_decimals ?? 18);
    if (!t) return null;
    return { key, tokenAddress: l.token_address, symbol: l.symbol, side: t.type, valueEth: t.ethAmount, timestamp: row.timestamp, txHash: row.tx_hash };
  }
  const tokenIsToken0 = l.token_address.toLowerCase() < weth.toLowerCase();
  const tokenRaw = BigInt(tokenIsToken0 ? row.amount0 : row.amount1);
  const wethRaw = BigInt(tokenIsToken0 ? row.amount1 : row.amount0);
  return {
    key,
    tokenAddress: l.token_address,
    symbol: l.symbol,
    side: tokenRaw < 0n ? "buy" : "sell",
    valueEth: Number(formatEther(wethRaw < 0n ? -wethRaw : wethRaw)),
    timestamp: row.timestamp,
    txHash: row.tx_hash,
  };
}

export type TradeSize = "any" | "100" | "1000";

export function meetsSize(t: HomeTrade, size: TradeSize, ethUsd: number | undefined): boolean {
  if (size === "any") return true;
  if (t.valueEth == null || !ethUsd) return false;
  return t.valueEth * ethUsd >= Number(size);
}
