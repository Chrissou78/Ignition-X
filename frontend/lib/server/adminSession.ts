// Admin session tokens for the read-only admin strips (RPC usage): sign once with the wallet (verifyAdmin), then call
// with a bearer token for 12 hours. Server-side only; never import from client code. Custody actions do not use this:
// they keep a per-action signature.
import "server-only";
import { isAdminWallet } from "@/lib/adminAuth";
import { checkSessionToken, resolveSessionSecret, signSessionToken } from "./adminSessionCore";

export const adminSessionSecret = () => resolveSessionSecret(process.env);

/** Throws when no secret is configured; the session route checks adminSessionSecret() first to answer 500. */
export function issueAdminSession(wallet: string): { token: string; exp: number } {
  const secret = adminSessionSecret();
  if (!secret) throw new Error("No admin session secret configured");
  return signSessionToken(wallet, secret, Date.now());
}

export function verifyAdminSession(token: string | null | undefined): { wallet: string } | null {
  const secret = adminSessionSecret();
  if (!secret) return null;
  return checkSessionToken(token, { secret, now: Date.now(), isAdmin: isAdminWallet });
}
