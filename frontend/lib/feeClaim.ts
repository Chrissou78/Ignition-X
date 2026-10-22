// lib/feeClaim.ts
//
// PlatformFeeRouterV2, LiquidityFeeRouter, and DisperseFee all accrue their
// fee in-contract instead of forwarding it inline (see each contract's own
// comment — deliberate, to keep a user's own tx trace limited to "user <->
// router" instead of the in-band fan-out shape wallet simulators flag as a
// drainer pattern). Nothing was ever calling the permissionless claimFees()/
// claimFee() sweep though, so fees just sat there forever. Rather than a
// separate backend cron service, each swap/bridge nudges a simple
// client-side counter and claims every Nth transaction; disperse claims on
// every single transaction since it's already a deliberate, infrequent action.
import { zeroAddress } from "viem";
import { writeContract } from "wagmi/actions";
import { wagmiConfig } from "@/app/providers";
import { platformFeeRouterV2Abi, disperseAbi, liquidityFeeRouterAbi } from "@/config/abis";
import type { ChainUiConfig } from "@/config/chains";

const SWAP_BRIDGE_CLAIM_INTERVAL = 10;
const LP_CLAIM_INTERVAL = 10;

function bumpCounter(key: string): number {
  if (typeof window === "undefined") return 0;
  const next = (parseInt(localStorage.getItem(key) ?? "0", 10) || 0) + 1;
  localStorage.setItem(key, String(next));
  return next;
}

/// Call after a swap or bridge confirms. Every 10th call (per chain, shared
/// across both flows) fires claimFees() on PlatformFeeRouterV2 for WETH and,
/// if different, whatever token the swap/bridge just produced — best-effort,
/// a failed claim here should never surface as an error to the user since
/// their own swap/bridge already succeeded.
export async function maybeClaimSwapBridgeFees(chain: ChainUiConfig, outputToken?: `0x${string}`) {
  if (typeof window === "undefined") return;
  const count = bumpCounter(`ignitionx.feeClaimCounter.${chain.chainId}`);
  if (count % SWAP_BRIDGE_CLAIM_INTERVAL !== 0) return;

  const tokens = new Set<`0x${string}`>([chain.wethAddress]);
  if (outputToken && outputToken.toLowerCase() !== chain.wethAddress.toLowerCase()) tokens.add(outputToken);

  for (const token of tokens) {
    try {
      await writeContract(wagmiConfig, {
        address: chain.platformFeeRouterV2Address,
        abi: platformFeeRouterV2Abi,
        functionName: "claimFees",
        args: [token],
        chain: undefined,
        chainId: chain.chainId,
      });
    } catch (e) {
      console.error("[feeClaim] claimFees failed for", token, e);
    }
  }
}

/// Call after a mintWithFee (add-liquidity) confirms. Every 10th call (per
/// chain) fires claimFees() on LiquidityFeeRouter for both sides of the
/// position plus the native-ETH bucket (address(0)) — claimFees no-ops on a
/// zero balance, so it's safe to sweep all three regardless of which side,
/// if any, was funded with native ETH instead of an ERC20 transfer.
export async function maybeClaimLpFees(chain: ChainUiConfig, token0: `0x${string}`, token1: `0x${string}`) {
  if (typeof window === "undefined") return;
  const count = bumpCounter(`ignitionx.lpFeeClaimCounter.${chain.chainId}`);
  if (count % LP_CLAIM_INTERVAL !== 0) return;

  const tokens = new Set<`0x${string}`>([token0, token1, zeroAddress]);

  for (const token of tokens) {
    try {
      await writeContract(wagmiConfig, {
        address: chain.liquidityFeeRouterAddress,
        abi: liquidityFeeRouterAbi,
        functionName: "claimFees",
        args: [token],
        chain: undefined,
        chainId: chain.chainId,
      });
    } catch (e) {
      console.error("[feeClaim] LiquidityFeeRouter claimFees failed for", token, e);
    }
  }
}

/// Call after every disperse transaction — no counter, claims immediately
/// since disperse is already an infrequent, deliberate action.
export async function claimDisperseFee(chain: ChainUiConfig) {
  if (typeof window === "undefined") return;
  try {
    await writeContract(wagmiConfig, {
      address: chain.disperseAddress,
      abi: disperseAbi,
      functionName: "claimFee",
      chain: undefined,
      chainId: chain.chainId,
    });
  } catch (e) {
    console.error("[feeClaim] claimFee failed", e);
  }
}
