// Whether the swap page routes same-chain swaps itself on a chain: only where our V3 platform fee router is deployed.
// A V4-only chain (Elysium) leaves it as the zero address, and every swap there goes through LI.FI.

const ZERO = "0x0000000000000000000000000000000000000000";

export function isLocallyRouted(chain: { platformFeeRouterV2Address?: string | null } | null | undefined): boolean {
  const a = chain?.platformFeeRouterV2Address;
  return !!a && a.toLowerCase() !== ZERO;
}
