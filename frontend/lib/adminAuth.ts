// Server-only admin gate for the ops/fee-diagnostics tool — a signed
// message proves wallet ownership (same verifyMessage pattern as
// app/api/save-metadata/route.ts), checked against a fixed allowlist of
// operator wallet addresses. This exposes cross-project fee/ops data, not
// funds — signature check is to stop casual poking, not a funds-moving
// trust boundary the way the actual launch/payment txs are.
import { verifyMessage } from "viem";

function getAdminWallets(): Set<string> {
  return new Set(
    (process.env.ADMIN_WALLETS ?? "")
      .split(",")
      .map((a) => a.trim().toLowerCase())
      .filter(Boolean)
  );
}

export function buildAdminSignPayload(timestamp: number): string {
  return `HoodXchange admin access\ntimestamp:${timestamp}`;
}

// 5-minute signature validity window — same as save-metadata's replay-window rationale.
const SIGNATURE_WINDOW_MS = 5 * 60 * 1000;

export async function verifyAdmin(wallet: string, signature: string, timestamp: number): Promise<boolean> {
  if (!wallet || !signature || !timestamp) return false;
  if (Math.abs(Date.now() - timestamp) > SIGNATURE_WINDOW_MS) return false;
  if (!getAdminWallets().has(wallet.toLowerCase())) return false;
  try {
    return await verifyMessage({
      address: wallet as `0x${string}`,
      message: buildAdminSignPayload(timestamp),
      signature: signature as `0x${string}`,
    });
  } catch {
    return false;
  }
}
