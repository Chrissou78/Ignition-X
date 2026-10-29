import { zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import type { ChainUiConfig } from "@/config/chains";
import type { V2ChainConfig } from "@/config/v2";
import { chainConstants } from "@/config/chainConstants";
import type { LaunchRow } from "@/lib/api";
import { findRoute } from "@/lib/findRoute";
import { checkedPoolKey, zeroForOneFor } from "./math";
import { snipeBpsAtBlock } from "./tokenPage";
import { v2QuoterAbi } from "./swapErrors";
import type { PoolKey } from "./encode";

// The quote for a V2 launch traded from or into a token that is not its pair currency (lib/v2/hopEncode.ts): the
// V3 leg from the V3 Quoter (findRoute, the same routing the swap page uses for every other token) and the launch's
// V4 pool from the V4 Quoter, chained in the trade's order. Both are eth_calls; nothing is signed.

export interface HopQuote {
  amountOut: bigint;
  /** The V3 path for planV4Hop, or null when the other token is WETH against an ETH pair. */
  v3Path: Hex | null;
  key: PoolKey;
  /** The snipe rate the V4 leg was taxed at (buys only, from the quote block's time); 0 outside the window. */
  snipeBps: number;
}

export async function quoteV4Hop(args: {
  client: PublicClient;
  chain: ChainUiConfig;
  v2: V2ChainConfig;
  launch: LaunchRow;
  side: "buy" | "sell";
  other: { address: Address; isNative: boolean };
  amountIn: bigint;
}): Promise<HopQuote | null> {
  const { client, chain, v2, launch, side, other, amountIn } = args;
  const { key, error } = checkedPoolKey(launch, v2);
  if (!key) throw new Error(error);
  const pair = (launch.pair_currency ?? "").toLowerCase();
  const pairV3 = (pair === zeroAddress ? v2.weth : launch.pair_currency) as Address;
  const otherV3 = (other.isNative ? v2.weth : other.address) as Address;
  const needsV3 = pairV3.toLowerCase() !== otherV3.toLowerCase();
  const hubs = chainConstants(chain.slug).hubTokens;

  const block = await client.getBlock({ blockTag: "latest" });
  const v4 = async (exactAmount: bigint) => {
    const { result } = await client.simulateContract({
      address: v2.quoter,
      abi: v2QuoterAbi,
      functionName: "quoteExactInputSingle",
      args: [{ poolKey: key, zeroForOne: zeroForOneFor(key, launch.token_address, side), exactAmount, hookData: "0x" }],
      blockNumber: block.number,
    });
    return (result as readonly [bigint, bigint])[0];
  };
  const snipeBps = side === "buy" ? snipeBpsAtBlock(launch.timestamp, Number(block.timestamp)) : 0;

  if (side === "buy") {
    let mid = amountIn;
    let v3Path: Hex | null = null;
    if (needsV3) {
      const route = await findRoute(chain, otherV3, pairV3, amountIn, hubs);
      if (!route || route.amountOut <= 0n) return null;
      mid = route.amountOut;
      v3Path = route.path;
    }
    return { amountOut: await v4(mid), v3Path, key, snipeBps };
  }

  const mid = await v4(amountIn);
  if (!needsV3) return { amountOut: mid, v3Path: null, key, snipeBps };
  if (mid <= 0n) return null;
  const route = await findRoute(chain, pairV3, otherV3, mid, hubs);
  if (!route || route.amountOut <= 0n) return null;
  return { amountOut: route.amountOut, v3Path: route.path, key, snipeBps };
}
