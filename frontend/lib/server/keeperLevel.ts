// The keeper wallet's balance levels. Pure (no server-only, no network) so a tsx test can run it.
// The keeper pays the gas for every platform fee sweep (indexer/src/feeClaimer.ts, every 4 hours); it ran dry once
// and the sweeps stopped without a sound, so the admin pill warns before that happens.

/** In native units. About a month of sweeps (0.01 ETH lasted about 2.5 months). */
export const KEEPER_LOW = 0.004;
/** In native units. Below this the sweeps are about to stop. */
export const KEEPER_CRITICAL = 0.0015;

export type KeeperLevel = "ok" | "low" | "critical" | "unknown";

/** A null or non-finite balance is "unknown" (the RPC failed): never "ok", never alarming. The thresholds are
 *  exclusive: a balance exactly at KEEPER_LOW is still ok, exactly at KEEPER_CRITICAL still low. */
export function keeperLevel(balance: number | null): KeeperLevel {
  if (balance === null || !Number.isFinite(balance)) return "unknown";
  if (balance < KEEPER_CRITICAL) return "critical";
  if (balance < KEEPER_LOW) return "low";
  return "ok";
}
