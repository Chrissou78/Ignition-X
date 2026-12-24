import { v2Abis, v2Deployments } from "./generated.js";

export { v2Abis };

type Address = `0x${string}`;

export type V2ChainConfig = {
  chainId: number;
  factory: Address;
  hook: Address;
  escrow: Address;
  poolManager: Address;
  startBlock: bigint;
};

// Built from the generated deployment record so the addresses can never be re-typed by hand. The start block
// is a bigint because that is what viem's getLogs takes, and the generator can only emit it as a JSON number.
export const V2_CHAINS: Record<number, V2ChainConfig> = Object.fromEntries(
  Object.values(v2Deployments).map((d) => [
    d.chainId,
    {
      chainId: d.chainId,
      factory: d.factory,
      hook: d.hook,
      escrow: d.escrow,
      poolManager: d.poolManager,
      startBlock: BigInt(d.startBlock),
    } satisfies V2ChainConfig,
  ]),
);

// The one gate every V2 code path goes through. Only the exact string "true" turns V2 on, so a typo or a
// stray "1" leaves the indexer behaving exactly as it did before V2 existed.
export function isV2Enabled(chainId: number, env: Record<string, string | undefined> = process.env): boolean {
  return env.V2_ENABLED === "true" && chainId in V2_CHAINS;
}
