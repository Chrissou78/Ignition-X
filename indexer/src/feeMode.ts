// Where a launch's LP fees go right now, read from the chain.
//
// FeeLocker holds each launch's locked position and pays its fees to one
// reward target. LaunchFactory records which contract is the launch's staking
// pool and which is its creator vault; comparing the live target with those
// two says the mode. An address that is neither is reported as null rather
// than guessed — a wrong "Stakers" pill would be a claim about someone's money.
import { getAddress, type PublicClient } from "viem";

const ZERO = "0x0000000000000000000000000000000000000000";

export type FeeMode = "stakers" | "creator";

export function feeModeFor(target: string, stakingPool: string, vault: string): FeeMode | null {
  const t = target.toLowerCase();
  if (t === ZERO) return null;
  if (stakingPool.toLowerCase() !== ZERO && t === stakingPool.toLowerCase()) return "stakers";
  if (vault.toLowerCase() !== ZERO && t === vault.toLowerCase()) return "creator";
  return null;
}

// Output order mirrors FeeLocker.sol's Position struct exactly; the tuple is
// positional, so a reordered or missing field would silently shift every read.
const feeLockerPositionsAbi = [
  {
    type: "function", name: "positions", stateMutability: "view",
    inputs: [{ name: "", type: "uint256" }],
    outputs: [
      { name: "tokenId", type: "uint256" }, { name: "projectToken", type: "address" }, { name: "weth", type: "address" },
      { name: "stakingPool", type: "address" }, { name: "exists", type: "bool" },
      { name: "totalTokenBurned", type: "uint256" }, { name: "burnCount", type: "uint256" },
      { name: "totalTokenClaimedToStaking", type: "uint256" }, { name: "totalWethClaimedToStaking", type: "uint256" },
      { name: "totalWethClaimedToPlatform", type: "uint256" }, { name: "claimCount", type: "uint256" },
    ],
  },
] as const;

const factoryTargetsAbi = [
  { type: "function", name: "stakingPoolOf", stateMutability: "view", inputs: [{ name: "token", type: "address" }], outputs: [{ type: "address" }] },
  { type: "function", name: "creatorFeeVaultOf", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ type: "address" }] },
] as const;

export async function resolveFeeMode(
  client: PublicClient,
  factory: `0x${string}`,
  feeLocker: `0x${string}`,
  positionId: bigint
): Promise<{ token: `0x${string}`; mode: FeeMode | null; target: string }> {
  const pos = await client.readContract({ address: feeLocker, abi: feeLockerPositionsAbi, functionName: "positions", args: [positionId] });
  const token = getAddress(pos[1]) as `0x${string}`;
  const target = pos[3];
  const [pool, vault] = await Promise.all([
    client.readContract({ address: factory, abi: factoryTargetsAbi, functionName: "stakingPoolOf", args: [token] }),
    // Factories from before creator mode have no creatorFeeVaultOf; treat a
    // failed read as "no vault", which is true for them.
    client.readContract({ address: factory, abi: factoryTargetsAbi, functionName: "creatorFeeVaultOf", args: [token] }).catch(() => ZERO),
  ]);
  return { token, mode: feeModeFor(target, pool as string, vault as string), target };
}
