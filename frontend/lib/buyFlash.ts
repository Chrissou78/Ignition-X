import { formatEther } from "viem";
import type { LaunchRow } from "./api";

// Which inserted swap rows count as a buy for the main page's flash halo (hooks/useRecentBuyFlashes.ts), and
// how much ETH each paid. Kept pure so both row shapes are tested without a realtime channel.
//
// The two versions store their swap amounts with opposite signs. A V1 row is a Uniswap V3 Swap: the POOL's
// deltas, so a negative launched-token amount means the pool sent tokens out, a buy, and the WETH side is the
// other field (the pool is always token/WETH). A V2 row is a Uniswap V4 Swap: the TRADER's deltas, so a buy is
// a POSITIVE launched-token amount, the token's side is the row's token_is_currency0 (not an address compare
// against WETH: the pair can be USDG or cbBTC), and the pair side is not ETH in general. For V2 the paid amount
// is the row's volume_eth, the trade's gross pair amount valued in ETH by the indexer; a swap the indexer could
// not price (null) does not flash.

export type FlashLaunch = Pick<LaunchRow, "id" | "token_address" | "version" | "token_is_currency0">;

export type FlashSwapRow = {
  launch_id: number;
  amount0: string;
  amount1: string;
  is_fee_liquidation?: boolean;
  volume_eth?: number | string | null;
};

/** The ETH a swap row paid for a buy, or null when it is not a buy (a sell, a fee liquidation, a buy-back, unknown). */
export function buyEthOf(swap: FlashSwapRow, launch: FlashLaunch, wethAddress: string): number | null {
  if (swap.is_fee_liquidation) return null;

  if (launch.version === 2) {
    if (launch.token_is_currency0 == null) return null;
    const tokenDelta = BigInt(launch.token_is_currency0 ? swap.amount0 : swap.amount1);
    if (tokenDelta <= 0n) return null; // the trader paid tokens in: a sell
    const eth = swap.volume_eth === null || swap.volume_eth === undefined ? NaN : Number(swap.volume_eth);
    return Number.isFinite(eth) && eth > 0 ? eth : null;
  }

  // V1: Uniswap orders a pool's tokens by raw address, so the launched token is token0 when it sorts below WETH.
  const projectTokenIsToken0 = BigInt(launch.token_address) < BigInt(wethAddress);
  const tokenAmountRaw = BigInt(projectTokenIsToken0 ? swap.amount0 : swap.amount1);
  if (tokenAmountRaw >= 0n) return null; // the pool received tokens: a sell
  const wethAmountRaw = BigInt(projectTokenIsToken0 ? swap.amount1 : swap.amount0);
  return Number(formatEther(wethAmountRaw < 0n ? -wethAmountRaw : wethAmountRaw));
}
