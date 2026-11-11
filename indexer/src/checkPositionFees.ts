// Diagnostic: shows a FeeLocker position's lifetime-claimed totals AND its
// currently-pending (uncollected) WETH-side amount, via the exact same
// collect() preview simulation feeClaimer.ts uses — for figuring out
// whether a position with real trading volume but zero recorded
// collections is genuinely still under MIN_CLAIM_WEI, or something else
// is silently failing.
// Usage: npx tsx src/checkPositionFees.ts <chainSlug> <positionId>
import "dotenv/config";
import { createPublicClient, http, formatEther, parseAbi } from "viem";
import { chains } from "./config/chains.js";
import { requireV1Factory } from "./lib/v1Stack.js";

const launchFactoryAbi = parseAbi([
  "function feeLocker() view returns (address)",
  "function positionManager() view returns (address)",
]);
const feeLockerAbi = parseAbi([
  "function positions(uint256 positionId) view returns (uint256 tokenId, address projectToken, address weth, address stakingPool, bool exists, uint256 totalTokenBurned, uint256 burnCount, uint256 totalTokenClaimedToStaking, uint256 totalWethClaimedToStaking, uint256 totalWethClaimedToPlatform, uint256 claimCount)",
]);
const positionManagerAbi = parseAbi([
  "function collect((uint256 tokenId, address recipient, uint128 amount0Max, uint128 amount1Max) params) returns (uint256 amount0, uint256 amount1)",
]);
const MAX_UINT128 = (1n << 128n) - 1n;
const MIN_CLAIM_WEI = 200_000_000_000_000n; // matches feeClaimer.ts

async function main() {
  const [chainSlug, positionIdStr] = process.argv.slice(2);
  if (!chainSlug || !positionIdStr) {
    console.error("Usage: npx tsx src/checkPositionFees.ts <chainSlug> <positionId>");
    process.exit(1);
  }
  const cfg = chains.find((c) => c.slug === chainSlug);
  if (!cfg) {
    console.error(`Unknown chain slug: ${chainSlug}`);
    process.exit(1);
  }
  const positionId = BigInt(positionIdStr);

  const client = createPublicClient({ transport: http(cfg.rpcUrl) });

  requireV1Factory(cfg);
  const feeLockerAddress = (await client.readContract({
    address: cfg.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "feeLocker",
  })) as `0x${string}`;
  const positionManagerAddress = (await client.readContract({
    address: cfg.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "positionManager",
  })) as `0x${string}`;

  const pos = (await client.readContract({
    address: feeLockerAddress,
    abi: feeLockerAbi,
    functionName: "positions",
    args: [positionId],
  })) as readonly [bigint, `0x${string}`, `0x${string}`, `0x${string}`, boolean, bigint, bigint, bigint, bigint, bigint, bigint];

  const [tokenId, projectToken, weth, stakingPool, exists, totalTokenBurned, burnCount, totalTokenClaimedToStaking, totalWethClaimedToStaking, totalWethClaimedToPlatform, claimCount] = pos;

  console.log(`FeeLocker: ${feeLockerAddress}`);
  console.log(`Position ${positionId}: exists=${exists}, tokenId=${tokenId}, projectToken=${projectToken}, stakingPool=${stakingPool}`);
  console.log(`Lifetime claimed so far:`);
  console.log(`  totalTokenBurned:              ${formatEther(totalTokenBurned)}`);
  console.log(`  burnCount:                     ${burnCount}`);
  console.log(`  totalTokenClaimedToStaking:    ${formatEther(totalTokenClaimedToStaking)}`);
  console.log(`  totalWethClaimedToStaking:     ${formatEther(totalWethClaimedToStaking)} ${cfg.slug === "robinhood" ? "ETH" : ""}`);
  console.log(`  totalWethClaimedToPlatform:    ${formatEther(totalWethClaimedToPlatform)} ${cfg.slug === "robinhood" ? "ETH" : ""}`);
  console.log(`  claimCount:                    ${claimCount}`);

  if (!exists) {
    console.log("Position does not exist — nothing more to check.");
    return;
  }

  try {
    const result = (await client.simulateContract({
      address: positionManagerAddress,
      abi: positionManagerAbi,
      functionName: "collect",
      args: [{ tokenId, recipient: feeLockerAddress, amount0Max: MAX_UINT128, amount1Max: MAX_UINT128 }],
      account: feeLockerAddress,
    })) as { result: readonly [bigint, bigint] };
    const [amount0, amount1] = result.result;
    const wethIsToken0 = BigInt(weth) < BigInt(projectToken);
    const wethAmount = wethIsToken0 ? amount0 : amount1;
    const tokenAmount = wethIsToken0 ? amount1 : amount0;

    console.log(`\nCurrently PENDING (uncollected) right now:`);
    console.log(`  WETH-side:  ${formatEther(wethAmount)} (threshold to auto-claim: ${formatEther(MIN_CLAIM_WEI)})`);
    console.log(`  Token-side: ${formatEther(tokenAmount)}`);
    console.log(wethAmount >= MIN_CLAIM_WEI
      ? "\n>>> This is ABOVE the auto-claim threshold — the fee-claimer should pick it up on its next run. If it's been sitting like this across multiple runs, something else is failing silently."
      : "\n>>> This is BELOW the auto-claim threshold — genuinely not enough accrued yet, this is expected/normal.");
  } catch (err) {
    console.error("\ncollect() preview FAILED — this is likely why the fee-claimer has been silently skipping this position:", err);
  }
}

main();
