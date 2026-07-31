import { useMemo } from "react";
import { useReadContract, useReadContracts } from "wagmi";
import { positionManagerAbi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";

export interface LpPosition {
  tokenId: bigint;
  fee: number;
  tickLower: number;
  tickUpper: number;
  liquidity: bigint;
  tokensOwed0: bigint;
  tokensOwed1: bigint;
}

// Every LP position mints into the shared, permissionless Uniswap V3
// NonfungiblePositionManager NFT — it holds positions for every pool on the
// chain, not just this app's tokens, so a wallet's positions have to be
// discovered (balanceOf + tokenOfOwnerByIndex) and then filtered down to
// just the token0/token1 pair this page cares about.
export function useLpPositions(
  chain: ChainUiConfig | undefined,
  owner: `0x${string}` | undefined,
  token0: `0x${string}` | undefined,
  token1: `0x${string}` | undefined
) {
  const { data: balance } = useReadContract({
    address: chain?.positionManagerAddress,
    abi: positionManagerAbi,
    functionName: "balanceOf",
    args: owner ? [owner] : undefined,
    chainId: chain?.chainId,
    query: { enabled: !!chain && !!owner },
  });
  const count = Number(balance ?? 0n);

  const { data: tokenIdResults } = useReadContracts({
    contracts: owner && chain && count > 0
      ? Array.from({ length: count }, (_, i) => ({
          address: chain.positionManagerAddress,
          abi: positionManagerAbi,
          functionName: "tokenOfOwnerByIndex" as const,
          args: [owner, BigInt(i)] as const,
          chainId: chain.chainId,
        }))
      : [],
    query: { enabled: !!owner && !!chain && count > 0 },
  });

  const tokenIds = useMemo(
    () => (tokenIdResults ?? []).filter((r) => r.status === "success").map((r) => r.result as bigint),
    [tokenIdResults]
  );

  const { data: positionResults, refetch: refetchPositions } = useReadContracts({
    contracts: chain && tokenIds.length > 0
      ? tokenIds.map((tokenId) => ({
          address: chain.positionManagerAddress,
          abi: positionManagerAbi,
          functionName: "positions" as const,
          args: [tokenId] as const,
          chainId: chain.chainId,
        }))
      : [],
    query: { enabled: !!chain && tokenIds.length > 0 },
  });

  const positions = useMemo((): LpPosition[] => {
    if (!positionResults || !token0 || !token1) return [];
    const out: LpPosition[] = [];
    positionResults.forEach((r, i) => {
      if (r.status !== "success") return;
      const p = r.result as readonly [bigint, `0x${string}`, `0x${string}`, `0x${string}`, number, number, number, bigint, bigint, bigint, bigint, bigint];
      const [, , posToken0, posToken1, fee, tickLower, tickUpper, liquidity, , , tokensOwed0, tokensOwed1] = p;
      if (posToken0.toLowerCase() !== token0.toLowerCase() || posToken1.toLowerCase() !== token1.toLowerCase()) return;
      out.push({ tokenId: tokenIds[i], fee, tickLower, tickUpper, liquidity, tokensOwed0, tokensOwed1 });
    });
    return out;
  }, [positionResults, tokenIds, token0, token1]);

  return { positions, refetch: refetchPositions };
}
