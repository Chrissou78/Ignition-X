import { useReadContract, useSimulateContract } from "wagmi";
import { launchFactoryAbi, feeLockerAbi, positionManagerAbi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";

const MAX_UINT128 = (2n ** 128n) - 1n;

export function usePendingFees(
  chain: ChainUiConfig | undefined,
  positionId: bigint | number | string | undefined,
  projectTokenIsToken0: boolean | null
) {
  const { data: feeLockerAddress } = useReadContract({
    address: chain?.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "feeLocker",
    chainId: chain?.chainId,
    query: { enabled: !!chain },
  });

  const { data: position } = useReadContract({
    address: feeLockerAddress as `0x${string}` | undefined,
    abi: feeLockerAbi,
    functionName: "positions",
    args: positionId !== undefined ? [BigInt(positionId)] : undefined,
    chainId: chain?.chainId,
    query: { enabled: !!feeLockerAddress && positionId !== undefined },
  });

  const tokenId = position ? (position as any)[0] as bigint : undefined;

  const { data: collectSim, refetch } = useSimulateContract({
    address: chain?.positionManagerAddress,
    abi: positionManagerAbi,
    functionName: "collect",
    args: tokenId !== undefined && feeLockerAddress ? [{
      tokenId,
      recipient: feeLockerAddress as `0x${string}`,
      amount0Max: MAX_UINT128,
      amount1Max: MAX_UINT128,
    }] : undefined,
    account: feeLockerAddress as `0x${string}` | undefined,
    chainId: chain?.chainId,
    query: {
      enabled: !!feeLockerAddress && tokenId !== undefined && projectTokenIsToken0 !== null,
      refetchInterval: 20000,
    },
  });

  if (!collectSim?.result || projectTokenIsToken0 === null) {
    return {
      pendingToken: null as bigint | null,
      pendingWeth: null as bigint | null,
      feeLockerAddress: feeLockerAddress as `0x${string}` | undefined,
      refetch,
    };
  }

  const [amount0, amount1] = collectSim.result as [bigint, bigint];
  const pendingToken = projectTokenIsToken0 ? amount0 : amount1;
  const pendingWeth = projectTokenIsToken0 ? amount1 : amount0;

  return {
    pendingToken,
    pendingWeth,
    feeLockerAddress: feeLockerAddress as `0x${string}` | undefined,
    refetch,
  };
}
