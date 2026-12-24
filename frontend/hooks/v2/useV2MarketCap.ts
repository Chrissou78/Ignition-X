"use client";

import { useMemo } from "react";
import { useReadContract } from "wagmi";
import type { Address } from "viem";
import type { LaunchRow } from "@/lib/api";
import { poolAbi } from "@/config/abis";
import { getV2Chain, v2Abis } from "@/config/v2";
import { getChainConfigByChainId } from "@/config/chains";
import { useCandles } from "@/hooks/useCandles";
import { ethPerPairFromMeanTick, pairPerTokenFromTick, TOTAL_SUPPLY } from "@/lib/v2/math";
import { isNativePair, resolveMarketCapEth } from "@/lib/v2/tokenPage";
import { useV2PoolState } from "./useV2PoolState";

const ZERO = "0x0000000000000000000000000000000000000000";

// Price and market cap of a V2 launch. The pair-token price is always the live V4 pool tick; the ETH value
// follows resolveMarketCapEth (lib/v2/tokenPage.ts): an ETH pair is exact from the tick, any other pair uses the
// indexer's latest candle close (already the ETH market cap) and, until the first candle exists, the live tick
// converted with the pair's reference V3 pool, factory.pairConfig(pair).oraclePool, read at its slot0. A row
// with no database id (the dev preview) reads no candles.
export function useV2MarketCap(row: LaunchRow | null | undefined, chainId: number | undefined) {
  const chain = chainId !== undefined ? getV2Chain(chainId) : undefined;
  const v2Row = row?.version === 2 ? row : undefined;
  const pool = useV2PoolState(v2Row, chainId);
  const native = isNativePair(v2Row?.pair_currency);
  const launchId = v2Row && v2Row.id > 0 ? v2Row.id : undefined;

  const { data: candles, isFetched: candlesFetched } = useCandles(getChainConfigByChainId(chainId), launchId, "1h");
  const candleClose = candles && candles.length > 0 ? candles[candles.length - 1].close : undefined;

  // The reference pool is only needed for a non-ETH pair that has no candle yet (or no database row).
  const needReference = !!chain && !!v2Row && !native && candleClose === undefined && (launchId === undefined || candlesFetched);
  const pair = v2Row?.pair_currency as Address | undefined;
  const { data: pairConfig } = useReadContract({
    address: chain?.factory,
    abi: v2Abis.factory,
    functionName: "pairConfig",
    args: pair ? [pair] : undefined,
    chainId: chain?.chainId,
    query: { enabled: needReference && !!pair },
  });
  const oraclePool = (pairConfig as { oraclePool?: Address } | undefined)?.oraclePool;
  const hasOracle = !!oraclePool && oraclePool.toLowerCase() !== ZERO;
  const { data: oracleSlot0 } = useReadContract({
    address: hasOracle ? oraclePool : undefined,
    abi: poolAbi,
    functionName: "slot0",
    chainId: chain?.chainId,
    query: { enabled: needReference && hasOracle, refetchInterval: 30_000 },
  });

  return useMemo(() => {
    if (!v2Row || !chain) {
      return { tick: undefined, pricePair: null, priceEth: null, marketCapEth: null, source: null, isLoading: false };
    }
    const decimals = v2Row.pair_decimals ?? 18;
    const refTick = oracleSlot0 ? Number((oracleSlot0 as readonly unknown[])[1]) : undefined;
    const refEthPerPair = refTick !== undefined && pair ? ethPerPairFromMeanTick(refTick, pair, chain.weth, decimals) : undefined;
    const { marketCapEth, source } = resolveMarketCapEth({ row: v2Row, tick: pool.tick, candleClose, refEthPerPair });
    const pricePair = pool.tick !== undefined ? pairPerTokenFromTick(pool.tick, !!v2Row.token_is_currency0, decimals) : null;
    return {
      tick: pool.tick,
      /** One launch token in the pair's own units, from the live pool. */
      pricePair,
      /** One launch token in ETH. */
      priceEth: marketCapEth !== null ? marketCapEth / TOTAL_SUPPLY : null,
      marketCapEth,
      source,
      isLoading: pool.isLoading,
    };
  }, [v2Row, chain, pool.tick, pool.isLoading, candleClose, oracleSlot0, pair]);
}
