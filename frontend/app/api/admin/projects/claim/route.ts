import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getChainConfig, toViemChain } from "@/config/chains";
import { verifyAdmin } from "@/lib/adminAuth";

// Same 11-field FeeLocker ABI used by fees/route.ts and the indexer's
// feeClaimer.ts/verifyContracts.ts — frontend/config/abis.ts's copy is stale,
// see the comment in fees/route.ts for the full explanation.
const feeLockerAbi = parseAbi([
  "function positions(uint256 positionId) view returns (uint256 tokenId, address projectToken, address weth, address stakingPool, bool exists, uint256 totalTokenBurned, uint256 burnCount, uint256 totalTokenClaimedToStaking, uint256 totalWethClaimedToStaking, uint256 totalWethClaimedToPlatform, uint256 claimCount)",
  "function collectAndDistribute(uint256 positionId) external",
]);

function getKeeperAccount() {
  const pk = process.env.FEE_CLAIMER_PRIVATE_KEY;
  if (!pk) throw new Error("FEE_CLAIMER_PRIVATE_KEY is not set");
  return privateKeyToAccount((pk.startsWith("0x") ? pk : `0x${pk}`) as `0x${string}`);
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp, chainSlug, positionId } = body ?? {};
  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  const chainConfig = getChainConfig(chainSlug);
  if (!chainConfig || positionId === undefined) {
    return NextResponse.json({ error: "Missing/invalid chainSlug or positionId" }, { status: 400 });
  }

  const publicClient = createPublicClient({ chain: toViemChain(chainConfig), transport: http(chainConfig.rpcUrl) });

  const pos = (await publicClient.readContract({
    address: chainConfig.feeLockerAddress,
    abi: feeLockerAbi,
    functionName: "positions",
    args: [BigInt(positionId)],
  })) as readonly [bigint, `0x${string}`, `0x${string}`, `0x${string}`, boolean, bigint, bigint, bigint, bigint, bigint, bigint];
  const exists = pos[4];
  if (!exists) {
    return NextResponse.json({ error: "Position does not exist on FeeLocker" }, { status: 404 });
  }

  let account;
  try {
    account = getKeeperAccount();
  } catch (err: any) {
    return NextResponse.json({ error: err?.message ?? "Keeper wallet not configured" }, { status: 500 });
  }

  // Uses the same keeper wallet as the automatic 4-hourly fee-claimer
  // (indexer/src/feeClaimer.ts) to force an out-of-band collectAndDistribute
  // call — same on-chain effect, just triggered manually instead of waiting
  // for the scheduled run.
  const walletClient = createWalletClient({ account, chain: toViemChain(chainConfig), transport: http(chainConfig.rpcUrl) });

  try {
    const hash = await walletClient.writeContract({
      address: chainConfig.feeLockerAddress,
      abi: feeLockerAbi,
      functionName: "collectAndDistribute",
      args: [BigInt(positionId)],
      account,
      chain: toViemChain(chainConfig),
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    return NextResponse.json({ hash, status: receipt.status });
  } catch (err: any) {
    return NextResponse.json({ error: err?.shortMessage ?? err?.message ?? "Claim transaction failed" }, { status: 502 });
  }
}
