import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, http, formatEther, parseAbi } from "viem";
import { getChainConfig, toViemChain } from "@/config/chains";
import { positionManagerAbi } from "@/config/abis";
import { verifyAdmin } from "@/lib/adminAuth";

// NOTE: frontend/config/abis.ts's own `feeLockerAbi.positions` declares a
// narrower (5-field) return shape that does NOT match the real deployed
// contract — the indexer's verifyContracts.ts/feeClaimer.ts both use (and
// have confirmed working against real on-chain data) an 11-field version,
// reproduced here rather than importing the stale one and silently
// mis-decoding the response.
const feeLockerAbi = parseAbi([
  "function positions(uint256 positionId) view returns (uint256 tokenId, address projectToken, address weth, address stakingPool, bool exists, uint256 totalTokenBurned, uint256 burnCount, uint256 totalTokenClaimedToStaking, uint256 totalWethClaimedToStaking, uint256 totalWethClaimedToPlatform, uint256 claimCount)",
]);

const MAX_UINT128 = (1n << 128n) - 1n;
const MIN_CLAIM_WEI = 200_000_000_000_000n; // matches indexer/src/feeClaimer.ts

async function checkVerified(explorerUrl: string, address: string): Promise<boolean> {
  try {
    const res = await fetch(`${explorerUrl}/api/v2/smart-contracts/${address}`);
    if (!res.ok) return false;
    const json = (await res.json()) as { is_verified?: boolean };
    return Boolean(json.is_verified);
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp, chainSlug, tokenAddress, positionId, stakingPoolAddress } = body ?? {};
  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  const chainConfig = getChainConfig(chainSlug);
  if (!chainConfig || !tokenAddress || positionId === undefined) {
    return NextResponse.json({ error: "Missing/invalid chainSlug, tokenAddress, or positionId" }, { status: 400 });
  }

  const client = createPublicClient({ chain: toViemChain(chainConfig), transport: http(chainConfig.rpcUrl) });

  const pos = (await client.readContract({
    address: chainConfig.feeLockerAddress,
    abi: feeLockerAbi,
    functionName: "positions",
    args: [BigInt(positionId)],
  })) as readonly [bigint, `0x${string}`, `0x${string}`, `0x${string}`, boolean, bigint, bigint, bigint, bigint, bigint, bigint];

  const [tokenId, projectToken, weth, , exists, totalTokenBurned, burnCount, totalTokenClaimedToStaking, totalWethClaimedToStaking, totalWethClaimedToPlatform, claimCount] = pos;

  const result: Record<string, unknown> = {
    exists,
    lifetime: {
      totalTokenBurned: formatEther(totalTokenBurned),
      burnCount: burnCount.toString(),
      totalTokenClaimedToStaking: formatEther(totalTokenClaimedToStaking),
      totalWethClaimedToStaking: formatEther(totalWethClaimedToStaking),
      totalWethClaimedToPlatform: formatEther(totalWethClaimedToPlatform),
      claimCount: claimCount.toString(),
    },
  };

  if (exists) {
    try {
      const sim = (await client.simulateContract({
        address: chainConfig.positionManagerAddress,
        abi: positionManagerAbi,
        functionName: "collect",
        args: [{ tokenId, recipient: chainConfig.feeLockerAddress, amount0Max: MAX_UINT128, amount1Max: MAX_UINT128 }],
        account: chainConfig.feeLockerAddress,
      })) as { result: readonly [bigint, bigint] };
      const [amount0, amount1] = sim.result;
      const wethIsToken0 = BigInt(weth) < BigInt(projectToken);
      const wethPending = wethIsToken0 ? amount0 : amount1;
      const tokenPending = wethIsToken0 ? amount1 : amount0;

      result.pending = {
        weth: formatEther(wethPending),
        token: formatEther(tokenPending),
        aboveThreshold: wethPending >= MIN_CLAIM_WEI,
        thresholdEth: formatEther(MIN_CLAIM_WEI),
      };
    } catch (err: any) {
      result.pendingCheckFailed = err?.message ?? "collect() preview failed";
    }
  }

  const [tokenVerified, stakingPoolVerified] = await Promise.all([
    checkVerified(chainConfig.explorerUrl, tokenAddress),
    stakingPoolAddress ? checkVerified(chainConfig.explorerUrl, stakingPoolAddress) : Promise.resolve(false),
  ]);
  result.verification = { token: tokenVerified, stakingPool: stakingPoolAddress ? stakingPoolVerified : null };

  return NextResponse.json(result);
}
