import { encodeFunctionData, isHex, size } from "viem";
import { v2Abis } from "../../config/v2";

// A V2 community takeover is not sent from the admin page: the hook's cto(poolId) is owner-only and the owner
// is the Safe, so the page shows what to run there (the target, the value and the calldata) and the indexer
// records the takeover when the hook's event lands. Returns null for a pool id that is not 32 bytes of hex,
// because calldata for a made-up id would read as a real instruction.
export function buildCtoInstruction(
  hook: `0x${string}`,
  poolId: string | null | undefined,
): { to: `0x${string}`; value: "0"; data: `0x${string}` } | null {
  if (!poolId || !isHex(poolId) || size(poolId) !== 32) return null;
  return {
    to: hook,
    // The call is non-payable, so a value in the Safe's transaction builder would make it revert.
    value: "0",
    data: encodeFunctionData({ abi: v2Abis.hook, functionName: "cto", args: [poolId] }),
  };
}
