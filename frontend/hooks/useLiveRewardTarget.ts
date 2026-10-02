// Which reward UI a launch should get, decided from the chain.
//
// creatorFeeVaultOf and stakingPoolOf are NOT mutually exclusive over time: a
// launch can be switched (RewardModePanel, or a community takeover) and both
// mappings then exist forever. What says who is paid TODAY is FeeLocker's
// position, so this reads positions(positionId).stakingPool — the slot the
// fees are sent to, whichever contract sits in it — through the locker this
// factory owns, and compares it with the two known contracts.
//
// The position must belong to this token: position ids are only unique within
// one factory generation, so a stored id can name another token's position,
// and trusting that would show the wrong panel. A mismatch reads as "unknown".
import { useReadContract } from "wagmi";
import { zeroAddress } from "viem";
import { feeLockerAbi, launchFactoryAbi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { positionMatchesToken } from "@/lib/cto";

export type LiveRewardMode = "staking" | "creator" | "unknown";

const isSet = (a: string | undefined): a is `0x${string}` => Boolean(a) && a!.toLowerCase() !== zeroAddress;

export function useLiveRewardTarget(
  chain: ChainUiConfig,
  tokenAddress: `0x${string}` | undefined,
  positionId: number | string | bigint | null | undefined
) {
  const hasToken = Boolean(tokenAddress);
  const hasPosition = positionId !== undefined && positionId !== null && positionId !== "";

  const { data: poolRaw, isLoading: poolLoading } = useReadContract({
    address: chain.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "stakingPoolOf",
    args: tokenAddress ? [tokenAddress] : undefined,
    chainId: chain.chainId,
    query: { enabled: hasToken },
  });
  const { data: vaultRaw, isLoading: vaultLoading } = useReadContract({
    address: chain.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "creatorFeeVaultOf",
    args: tokenAddress ? [tokenAddress] : undefined,
    chainId: chain.chainId,
    query: { enabled: hasToken },
  });
  const { data: lockerRaw, isLoading: lockerLoading } = useReadContract({
    address: chain.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "feeLocker",
    chainId: chain.chainId,
    query: { enabled: hasToken && hasPosition },
  });
  const locker = lockerRaw as `0x${string}` | undefined;
  const { data: positionRaw, isLoading: positionLoading } = useReadContract({
    address: locker,
    abi: feeLockerAbi,
    functionName: "positions",
    args: hasPosition ? [BigInt(positionId as string | number | bigint)] : undefined,
    chainId: chain.chainId,
    query: { enabled: hasPosition && Boolean(locker) },
  });

  const pool = isSet(poolRaw as string | undefined) ? (poolRaw as `0x${string}`) : undefined;
  const vault = isSet(vaultRaw as string | undefined) ? (vaultRaw as `0x${string}`) : undefined;
  const position = positionRaw as readonly unknown[] | undefined;

  let mode: LiveRewardMode = "unknown";
  if (position && tokenAddress && positionMatchesToken(String(position[1]), tokenAddress)) {
    const target = String(position[3]).toLowerCase();
    if (pool && target === pool.toLowerCase()) mode = "staking";
    else if (vault && target === vault.toLowerCase()) mode = "creator";
  }

  return {
    mode,
    pool,
    vault,
    vaultLoading,
    loading: poolLoading || vaultLoading || (hasPosition && (lockerLoading || positionLoading)),
  };
}

/** The decision both callers share: "pending" while the answer is still being
 *  read, otherwise which panel to render.
 *
 *  "pending" matters because an unsettled read looks exactly like "unknown",
 *  and the fallback for unknown is the creator panel — so rendering before the
 *  reads settle would flash the creator panel (and its claim button) on a
 *  project that has since been switched to stakers. `pending` lets a caller
 *  fold in loads of its own (the stake page's launch lookup).
 *
 *  Only once the reads HAVE settled and still prove nothing (a failed read, or
 *  a position that is not this token's) does the fallback apply: `ctoAt` says
 *  staking, and with no `ctoAt` the old vault-only behaviour. */
export function chooseRewardPanel(opts: {
  vault: unknown;
  mode: LiveRewardMode;
  loading: boolean;
  vaultLoading: boolean;
  ctoAt?: string | null;
  pending?: boolean;
}): "pending" | "creator" | "staking" {
  if (opts.vaultLoading || opts.pending) return "pending";
  // No vault at all: nothing else to wait for, it is a staking launch.
  if (!opts.vault) return "staking";
  if (opts.loading) return "pending";
  if (opts.mode === "creator") return "creator";
  if (opts.mode === "staking") return "staking";
  return opts.ctoAt ? "staking" : "creator";
}
