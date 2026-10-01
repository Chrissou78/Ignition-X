// Proving a wallet asked for something, for actions that move a custodial
// balance. Shared by the client (which signs) and the API routes (which
// verify), so the two can never build a different string.
//
// The signed message names the exact action and its ETH amounts. A signature for
// a 0.01 ETH bet on one market therefore cannot be replayed as a 1 ETH bet on
// another — the wallet is agreeing to the specific thing it is shown, which
// is the only reason asking someone to sign a wall of text is defensible.
import { verifyMessage } from "viem";

/** Same window as the admin gate, for the same reason: long enough for a
 *  hardware wallet, short enough that a leaked signature goes stale. */
const SIGNATURE_WINDOW_MS = 5 * 60 * 1000;

export type ProbetsAction =
  | { kind: "bet"; marketId: number; outcomeId: number; stakeEth: string }
  | { kind: "deposit"; txHash: string }
  | { kind: "withdraw"; amountEth: string; payoutAddress: string };

/** The exact text the wallet signs. Human-readable on purpose — a signing
 *  prompt nobody can read is a signing prompt nobody should approve. */
export function buildProbetsPayload(wallet: string, action: ProbetsAction, timestamp: number): string {
  const lines = [`PROBETS ${action.kind}`, `wallet:${wallet.toLowerCase()}`];

  switch (action.kind) {
    case "bet":
      lines.push(`market:${action.marketId}`, `outcome:${action.outcomeId}`, `stake_eth:${action.stakeEth}`);
      break;
    case "deposit":
      lines.push(`tx:${action.txHash.toLowerCase()}`);
      break;
    case "withdraw":
      lines.push(`amount_eth:${action.amountEth}`, `to:${action.payoutAddress.toLowerCase()}`);
      break;
  }

  lines.push(`timestamp:${timestamp}`);
  return lines.join("\n");
}

/**
 * Confirm the wallet really signed this exact action.
 *
 * Note what this does NOT do: stop the same signature being submitted twice
 * inside its five-minute window. That is deliberate — every action here moves
 * the signer's own balance, so a replay costs the signer and gains nobody,
 * and a nonce table would add a failure mode without closing a real one.
 */
export async function verifyProbetsSignature(
  wallet: string,
  action: ProbetsAction,
  timestamp: number,
  signature: string
): Promise<boolean> {
  if (!wallet || !signature || !timestamp) return false;
  if (!/^0x[0-9a-fA-F]{40}$/.test(wallet)) return false;
  if (Math.abs(Date.now() - timestamp) > SIGNATURE_WINDOW_MS) return false;
  try {
    return await verifyMessage({
      address: wallet as `0x${string}`,
      message: buildProbetsPayload(wallet, action, timestamp),
      signature: signature as `0x${string}`,
    });
  } catch {
    return false;
  }
}
