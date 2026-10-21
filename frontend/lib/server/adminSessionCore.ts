// The signing and checking of admin session tokens, with the secret, the clock and the admin check passed in so it can
// be tested on its own (see adminSession.test.mts). Server-side only: it holds the HMAC secret's logic. Never import
// it from client code. The wiring to the real env and ADMIN_WALLETS is in adminSession.ts.
import { createHmac, timingSafeEqual } from "node:crypto";

// One signature buys a working day of the usage strip, so an admin is not asked to sign again on every page load.
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

const b64u = (b: Buffer) => b.toString("base64url");

/** The session secret: ADMIN_SESSION_SECRET if set, else derived from the service role key (labelled, so the derived
 *  value is never the key itself and cannot be used as it). Null when neither exists. */
export function resolveSessionSecret(env: Record<string, string | undefined>): string | null {
  const explicit = env.ADMIN_SESSION_SECRET?.trim();
  if (explicit) return explicit;
  const base = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!base) return null;
  return createHmac("sha256", base).update("admin-session-v1").digest("hex");
}

const mac = (payload: string, secret: string) => createHmac("sha256", secret).update(payload).digest();

export function signSessionToken(wallet: string, secret: string, now: number): { token: string; exp: number } {
  const exp = now + SESSION_TTL_MS;
  const payload = b64u(Buffer.from(JSON.stringify({ wallet: wallet.toLowerCase(), exp })));
  return { token: `${payload}.${b64u(mac(payload, secret))}`, exp };
}

export function checkSessionToken(
  token: unknown,
  opts: { secret: string; now: number; isAdmin: (wallet: string) => boolean },
): { wallet: string } | null {
  if (typeof token !== "string" || token.length > 2048) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [payload, sig] = parts;

  // Signature first, on the raw payload text, so nothing is parsed from a token that was not ours.
  const given = Buffer.from(sig, "base64url");
  const expected = mac(payload, opts.secret);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  let data: unknown;
  try {
    data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const { wallet, exp } = data as { wallet?: unknown; exp?: unknown };
  if (typeof wallet !== "string" || typeof exp !== "number" || !Number.isFinite(exp)) return null;
  if (exp <= opts.now) return null;
  // Re-checked on every call, so removing a wallet from ADMIN_WALLETS ends its sessions at once.
  if (!opts.isAdmin(wallet)) return null;
  return { wallet };
}
