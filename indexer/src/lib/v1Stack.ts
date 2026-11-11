// A chain without the V1 stack (Uniswap V3 LaunchFactory, fee routers, FeeLocker) is configured with the zero
// address in those fields of config/chains.ts. Every V1 code path asks here and skips, never querying address zero.
const ZERO = /^0x0{40}$/i;

/** True for the zero address, and for an absent address: both mean "this contract does not exist on the chain". */
export function isZeroAddress(a: string | null | undefined): boolean {
  return !a || ZERO.test(a);
}

/** For the V1-only scripts (backfills, checks): refuse a chain that has no V1 factory instead of reading address zero. */
export function requireV1Factory(cfg: { slug: string; factoryAddress: string }): void {
  if (isZeroAddress(cfg.factoryAddress)) {
    console.error(`[${cfg.slug}] has no V1 factory (V2-only chain), nothing for this script to do`);
    process.exit(1);
  }
}
