import { readContracts } from "wagmi/actions";
import { wagmiConfig as config } from "@/app/providers";
import { factoryAbi } from "../config/abis";

export const FEE_TIERS = [500, 3000, 10000] as const;

export async function findPool(
  factoryAddress: `0x${string}`,
  tokenA: `0x${string}`,
  tokenB: `0x${string}`,
  chainId?: number
): Promise<{ pool: `0x${string}`; fee: number } | null> {
  const results = await readContracts(config, {
    contracts: FEE_TIERS.map((fee) => ({
      address: factoryAddress,
      abi: factoryAbi,
      functionName: "getPool",
      args: [tokenA, tokenB, fee],
      chainId,
    })),
  });

  for (let i = 0; i < FEE_TIERS.length; i++) {
    const r = results[i];
    if (r.status === "success" && r.result !== "0x0000000000000000000000000000000000000000") {
      return { pool: r.result as `0x${string}`, fee: FEE_TIERS[i] };
    }
  }
  return null;
}
