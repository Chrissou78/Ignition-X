// frontend/lib/findRoute.ts
import { readContracts } from "wagmi/actions";
import { wagmiConfig as config } from "@/app/providers";
import { factoryAbi, poolAbi, quoterAbi } from "@/config/abis";
import { encodePath } from "./uniswapPath";
import type { ChainUiConfig } from "@/config/chains";

const FEE_TIERS = [500, 3000, 10000] as const;

export interface Route {
  hops: `0x${string}`[];   // [tokenIn, ...intermediate, tokenOut]
  fees: number[];          // one fewer than hops.length
  path: `0x${string}`;     // encoded for exactInput
  amountOut: bigint;
}

async function bestTierForPair(
  factory: `0x${string}`,
  a: `0x${string}`,
  b: `0x${string}`,
  chainId: number
): Promise<{ pool: `0x${string}`; fee: number } | null> {
  const pools = await readContracts(config, {
    contracts: FEE_TIERS.map((fee) => ({
      address: factory, abi: factoryAbi, functionName: "getPool" as const,
      args: [a, b, fee] as const,
      chainId,
    })),
  });
  const candidates = pools
    .map((r, i) => (r.status === "success" && r.result !== "0x0000000000000000000000000000000000000000"
      ? { pool: r.result as `0x${string}`, fee: FEE_TIERS[i] } : null))
    .filter(Boolean) as { pool: `0x${string}`; fee: number }[];
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  const liq = await readContracts(config, {
    contracts: candidates.map((c) => ({ address: c.pool, abi: poolAbi, functionName: "liquidity" as const, chainId })),
  });
  let best = candidates[0], bestLiq = 0n;
  liq.forEach((r, i) => {
    const l = r.status === "success" ? (r.result as bigint) : 0n;
    if (l > bestLiq) { bestLiq = l; best = candidates[i]; }
  });
  return bestLiq > 0n ? best : null;
}

/// Hub tokens tried for two-hop routing when no direct pair exists.
/// WETH first (cheapest, most liquid), then any chain-specific stable hubs.
export async function findRoute(
  chain: ChainUiConfig,
  tokenIn: `0x${string}`,
  tokenOut: `0x${string}`,
  amountIn: bigint,
  hubTokens: `0x${string}`[] = []
): Promise<Route | null> {
  const hubs = [chain.wethAddress, ...hubTokens].filter(
    (h) => h.toLowerCase() !== tokenIn.toLowerCase() && h.toLowerCase() !== tokenOut.toLowerCase()
  );

  const candidates: { hops: `0x${string}`[]; fees: number[] }[] = [];

  const direct = await bestTierForPair(chain.uniswapFactoryAddress, tokenIn, tokenOut, chain.chainId);
  if (direct) candidates.push({ hops: [tokenIn, tokenOut], fees: [direct.fee] });

  for (const hub of hubs) {
    const [legA, legB] = await Promise.all([
      bestTierForPair(chain.uniswapFactoryAddress, tokenIn, hub, chain.chainId),
      bestTierForPair(chain.uniswapFactoryAddress, hub, tokenOut, chain.chainId),
    ]);
    if (legA && legB) candidates.push({ hops: [tokenIn, hub, tokenOut], fees: [legA.fee, legB.fee] });
  }

  if (candidates.length === 0) return null;
  if (amountIn === 0n) {
    const c = candidates[0];
    return { hops: c.hops, fees: c.fees, path: encodePath(c.hops, c.fees), amountOut: 0n };
  }

  const paths = candidates.map((c) => encodePath(c.hops, c.fees));
  const quotes = await readContracts(config, {
    contracts: paths.map((path) => ({
      address: chain.quoterV2Address, abi: quoterAbi, functionName: "quoteExactInput" as const,
      args: [path, amountIn] as const,
      chainId: chain.chainId,
    })),
  });

  let bestIdx = -1, bestOut = -1n;
  quotes.forEach((r, i) => {
    if (r.status === "success") {
      const out = (r.result as readonly [bigint, ...unknown[]])[0];
      if (out > bestOut) { bestOut = out; bestIdx = i; }
    }
  });
  if (bestIdx === -1) return null;

  const c = candidates[bestIdx];
  return { hops: c.hops, fees: c.fees, path: paths[bestIdx], amountOut: bestOut };
}
