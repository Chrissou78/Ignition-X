// Request validation and the on-chain precondition for a community
// takeover. Pure, so the rules are tested without a chain or a database.
import { getAddress, isAddress } from "viem";
import { parseExtraSocials, type ExtraSocial } from "@/lib/socialPlatforms";

export interface CtoMetadata {
  description: string;
  website_url: string;
  twitter_url: string;
  telegram_url: string;
  discord_url: string;
  extra_socials: ExtraSocial[];
}

export const CTO_REASON_MIN = 10;
export const CTO_REASON_MAX = 280;

const str = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function validateCtoRequest(
  body: unknown
): { ok: true; token: `0x${string}`; chainId: number; reason: string; metadata: CtoMetadata } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Missing request body" };
  const b = body as Record<string, any>;
  const chainId = Number(b.chainId);
  if (!Number.isInteger(chainId) || chainId <= 0) return { ok: false, error: "Missing chain" };
  // isAddress is non-strict: it checks shape, not the EIP-55 casing, since the
  // address is normalised with getAddress below and the signature pins the
  // lowercase form anyway.
  if (typeof b.token !== "string" || !isAddress(b.token, { strict: false })) return { ok: false, error: "Invalid token address" };
  // Trim first, then measure: String.prototype.trim strips newlines and tabs
  // as well as spaces, whereas the SQL btrim in record_launch_cto only strips
  // spaces — so this is the real guard against a reason that is mostly
  // padding. No slice before the length check, or an over-long reason would be
  // silently cut down to a valid one instead of refused.
  const reason = typeof b.reason === "string" ? b.reason.trim() : "";
  if (reason.length < CTO_REASON_MIN || reason.length > CTO_REASON_MAX) {
    return { ok: false, error: `The reason must be ${CTO_REASON_MIN} to ${CTO_REASON_MAX} characters` };
  }
  const m = (b.metadata ?? {}) as Record<string, unknown>;
  const extra = parseExtraSocials(m.extra_socials).filter((r) => r.url.trim().length > 0);
  return {
    ok: true,
    token: getAddress(b.token) as `0x${string}`,
    chainId,
    reason,
    metadata: {
      description: str(m.description, 2000),
      website_url: str(m.website_url),
      twitter_url: str(m.twitter_url),
      telegram_url: str(m.telegram_url),
      discord_url: str(m.discord_url),
      extra_socials: extra,
    },
  };
}

const ZERO = "0x0000000000000000000000000000000000000000";

/** The takeover is only recorded once the chain agrees: the launch has a
 *  staking pool and its locked position pays that pool. */
export function ctoTargetCheck(target: string, stakingPool: string): "ok" | "no_pool" | "not_pointed" {
  if (stakingPool.toLowerCase() === ZERO) return "no_pool";
  return target.toLowerCase() === stakingPool.toLowerCase() ? "ok" : "not_pointed";
}

/** Position ids are only unique within one factory generation, so a launch's
 *  stored position_id can name a different token's position on the locker we
 *  read. The takeover must not be recorded off someone else's position: the
 *  position has to actually belong to this token. */
export function positionMatchesToken(projectToken: string, token: string): boolean {
  if (typeof projectToken !== "string" || typeof token !== "string") return false;
  if (projectToken.toLowerCase() === ZERO) return false;
  return projectToken.toLowerCase() === token.toLowerCase();
}
