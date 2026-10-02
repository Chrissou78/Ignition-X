// Server-only admin gate for the ops/fee-diagnostics tool — a signed
// message proves wallet ownership (same verifyMessage pattern as
// app/api/save-metadata/route.ts), checked against a fixed allowlist of
// operator wallet addresses. This exposes cross-project fee/ops data, not
// funds — signature check is to stop casual poking, not a funds-moving
// trust boundary the way the actual launch/payment txs are.
//
// Custody actions (conversions, fee sweeps) use per-action signatures
// because they move money: a signature for one conversion cannot be replayed
// as a different deposit, amount or transaction.
import { verifyMessage } from "viem";

export type AdminAction =
  | { kind: "convert"; depositId: number; ethAmount: string; txHash: string }
  | { kind: "fee_sweep"; ethAmount: string; txHash: string }
  | { kind: "cto"; token: string; reason: string };

function getAdminWallets(): Set<string> {
  return new Set(
    (process.env.ADMIN_WALLETS ?? "")
      .split(",")
      .map((a) => a.trim().toLowerCase())
      .filter(Boolean)
  );
}

/** Is this wallet on the operator allowlist at all? Server-side only — reads
 *  the real ADMIN_WALLETS, not the NEXT_PUBLIC_ mirror. Used by features that
 *  are restricted to operators while in development but whose own auth is a
 *  plain user signature rather than an admin one (see lib/probets/access.ts). */
export function isAdminWallet(wallet: string | undefined | null): boolean {
  if (!wallet) return false;
  return getAdminWallets().has(wallet.toLowerCase());
}

export function buildAdminSignPayload(timestamp: number): string {
  return `HoodXchange admin access\ntimestamp:${timestamp}`;
}

// Client-safe counterpart to getAdminWallets() above — wallet addresses
// aren't secret, so mirroring the allowlist into a NEXT_PUBLIC_ var is safe,
// and lets admin-gated pages skip showing a "sign to unlock" button
// entirely for the one audience (actual admins) it's ever relevant to:
// they get auto-authenticated the moment their wallet connects, instead of
// having to notice and click something first. Every non-admin visitor sees
// no admin UI at all rather than a button that would just fail anyway.
// This is a UX hint ONLY — verifyAdmin() above (checked server-side, on the
// real ADMIN_WALLETS var) remains the actual security boundary; NEXT_PUBLIC_
// values ship in the client bundle and could be spoofed/ignored by anyone
// calling an API route directly.
export function isPublicAdminWallet(wallet: string | undefined | null): boolean {
  if (!wallet) return false;
  const list = (process.env.NEXT_PUBLIC_ADMIN_WALLETS ?? "")
    .split(",")
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean);
  return list.includes(wallet.toLowerCase());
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

export function buildAdminActionPayload(action: AdminAction, timestamp: number): string {
  if (action.kind === "cto") {
    // A takeover moves no ETH and names no transaction here: what the
    // signature has to pin is which project and why, so it cannot be
    // replayed against another launch or with a different public reason.
    return ["HoodXchange admin action", "kind:cto", `token:${action.token.toLowerCase()}`, `reason:${action.reason}`, `timestamp:${timestamp}`].join("\n");
  }
  const lines = ["HoodXchange admin action", `kind:${action.kind}`];
  if (action.kind === "convert") lines.push(`deposit:${action.depositId}`);
  lines.push(`eth:${action.ethAmount}`, `tx:${action.txHash.toLowerCase()}`, `timestamp:${timestamp}`);
  return lines.join("\n");
}

export async function verifyAdminAction(wallet: string, signature: string, timestamp: number, action: AdminAction): Promise<boolean> {
  if (!wallet || !signature || !timestamp) return false;
  if (Math.abs(Date.now() - timestamp) > SIGNATURE_WINDOW_MS) return false;
  if (!getAdminWallets().has(wallet.toLowerCase())) return false;
  try {
    return await verifyMessage({
      address: wallet as `0x${string}`,
      message: buildAdminActionPayload(action, timestamp),
      signature: signature as `0x${string}`,
    });
  } catch {
    return false;
  }
}
