import { v2Abis, v2Deployments } from "./v2.generated";
import { getChainConfigByChainId } from "./chains";

export { v2Abis };

type Address = `0x${string}`;

export type V2Pair = { symbol: string; address: Address; decimals: number };

export type V2ChainConfig = {
  chainId: number;
  factory: Address;
  hook: Address;
  escrow: Address;
  poolManager: Address;
  startBlock: bigint;
  universalRouter: Address;
  /** Every Universal Router in the deployment record (the first is the default above). */
  universalRouters: readonly Address[];
  quoter: Address;
  stateView: Address;
  permit2: Address;
  weth: Address;
  // The pair currencies the factory's deployment record lists (native ETH is the zero address). Whether each is
  // enabled right now is the factory's say, read by useV2Pairs.
  pairs: readonly V2Pair[];
};

// The Quoter, StateView and Permit2 are the same contracts V1's chain config already points at, so they are
// read from there rather than duplicated. The first Universal Router in the deployment record is the default.
function build(chainId: number): V2ChainConfig | undefined {
  // One record per chain, all the same shape; indexed by number since the chain id is only known at run time.
  const d = (v2Deployments as Record<number, (typeof v2Deployments)[keyof typeof v2Deployments]>)[chainId];
  const ui = getChainConfigByChainId(chainId);
  if (!d || !ui) return undefined;
  return {
    chainId: d.chainId,
    factory: d.factory,
    hook: d.hook,
    escrow: d.escrow,
    poolManager: d.poolManager,
    startBlock: BigInt(d.startBlock),
    universalRouter: d.universalRouters[0],
    universalRouters: d.universalRouters,
    quoter: ui.v4Quoter,
    stateView: ui.v4StateView,
    permit2: ui.permit2,
    weth: d.weth,
    pairs: d.pairs.map((x) => ({ symbol: x.symbol, address: x.address, decimals: x.decimals })),
  };
}

export const V2_CHAINS: Record<number, V2ChainConfig> = Object.fromEntries(
  Object.keys(v2Deployments).flatMap((id) => {
    const c = build(Number(id));
    return c ? [[Number(id), c]] : [];
  }),
);

// The one gate every V2 code path goes through. It reads the env at call time (Next inlines the literal
// NEXT_PUBLIC_ reference at build) and only the exact string "true" turns V2 on, so an unset or mistyped value
// leaves the site exactly as it was before V2.
export function isV2Enabled(chainId: number): boolean {
  return process.env.NEXT_PUBLIC_V2_ENABLED === "true" && chainId in V2_CHAINS;
}

export function getV2Chain(chainId: number): V2ChainConfig | undefined {
  return isV2Enabled(chainId) ? V2_CHAINS[chainId] : undefined;
}
