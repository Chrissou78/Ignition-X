import { formatUnits } from "viem";
import { calculateApy, type ApyResult } from "../stakingApy";
import { DEST } from "./createParams";

// The pure half of the V2 staking panels: reading the indexed reward events, the APY in the pair token, and the
// fees waiting to be paid out. Kept free of wagmi and supabase so it can be tested directly.

/** A `staking_reward_events` row as the V2 reader selects it. */
export interface RewardEventRow {
  /** The column keeps its V1 name. For a V2 launch it holds the PAIR token's raw amount, not WETH. */
  weth_amount: string | number | bigint;
  reward_decimals: number | null;
  /** Dest enum: 0 = the staking pool was notified, 1 = the creator vault was. */
  dest: number | null;
  timestamp: string;
}

export interface V2RewardHistory {
  /** What reached stakers, in the pair token's own units. */
  total: number;
  /** Days the history covers, at least one (a shorter window would extrapolate an absurd rate). */
  windowDays: number;
  eventCount: number;
}

const DAY_MS = 86_400_000;

/// Totals the rewards that reached STAKERS from a V2 launch's indexed events. The same table holds the creator
/// vault's payouts (dest 1), which stakers never receive, so only dest 0 counts; and `weth_amount` holds the pair
/// token's raw amount, so it is formatted with the event's own `reward_decimals` (the pair's decimals when the
/// row has none), never with formatEther. Amounts are summed as integers per decimals and only then converted.
/// Returns null when no event reached stakers.
export function summarizeV2RewardEvents(rows: readonly RewardEventRow[], pairDecimals: number, nowMs: number): V2RewardHistory | null {
  const toStakers = rows.filter((r) => r.dest === DEST.Stakers);
  if (toStakers.length === 0) return null;
  const rawByDecimals = new Map<number, bigint>();
  let oldest = Infinity;
  for (const r of toStakers) {
    const decimals = r.reward_decimals ?? pairDecimals;
    rawByDecimals.set(decimals, (rawByDecimals.get(decimals) ?? 0n) + BigInt(r.weth_amount));
    oldest = Math.min(oldest, new Date(r.timestamp).getTime());
  }
  let total = 0;
  for (const [decimals, raw] of rawByDecimals) total += Number(formatUnits(raw, decimals));
  return { total, windowDays: Math.max(1, (nowMs - oldest) / DAY_MS), eventCount: toStakers.length };
}

/// The staker rate and the pool rate, both valued in the pair token (the unit cancels in a ratio, and the pool's
/// own tick gives the token's price in it, so no external price feed is involved). `pairPerToken` is the live
/// price of one launch token in the pair; `supply` is what the pool rate is measured against.
export function v2StakingApy(opts: {
  history: V2RewardHistory;
  stakedTokens: number;
  pairPerToken: number;
  supply: number;
}): ApyResult {
  return calculateApy({
    rewardValueOverWindow: opts.history.total,
    windowDays: opts.history.windowDays,
    totalStakedValue: opts.stakedTokens * opts.pairPerToken,
    marketCapValue: opts.pairPerToken * opts.supply,
  });
}

/** The row fields the fee routing reads. */
export interface V2DestRow {
  base_dest?: number | null;
  tax_dest?: number | null;
}

/** What the escrow and the hook hold for a launch, per destination, in the pair token's raw units. */
export interface WaitingFees {
  stakers: bigint;
  creator: bigint;
  burn: bigint;
  total: bigint;
}

/// Fees accrued and not yet paid out, per destination. The escrow's `pending` ledger is only what an earlier
/// `distribute` (or a staker's harvest) has already booked to a destination; the hook's two ledgers hold what
/// accrued since, by bucket (base share, creator tax), and are booked to the launch's destinations on the next
/// `distribute`. Adding the two is therefore what a `distribute` called now would pay.
export function waitingFees(
  row: V2DestRow,
  chain: { pending: readonly [bigint, bigint, bigint]; owedBase: bigint; owedTax: bigint },
): WaitingFees {
  const out = [chain.pending[DEST.Stakers], chain.pending[DEST.Creator], chain.pending[DEST.Burn]];
  out[row.base_dest ?? DEST.Stakers] += chain.owedBase;
  out[row.tax_dest ?? DEST.Creator] += chain.owedTax;
  return { stakers: out[DEST.Stakers], creator: out[DEST.Creator], burn: out[DEST.Burn], total: out[0] + out[1] + out[2] };
}

/** The escrow does no buy-back in the first seconds after launch (the snipe window). */
const BUYBACK_WAIT_SECONDS = 3;

/// How much of the Burn share a `distribute` called now can spend on the buy-back: nothing inside the snipe window
/// (the buy-back swap pays no snipe tax, so it would be the one untaxed buy), otherwise at most the per-call cap
/// (a quarter of a percent of the pool's pair reserve). The rest stays booked and is paid by later calls.
export function burnPayableNow(waitingBurn: bigint, maxPerCall: bigint, launchTimestampSec: number, nowSec: number): bigint {
  if (waitingBurn === 0n) return 0n;
  if (nowSec < launchTimestampSec + BUYBACK_WAIT_SECONDS) return 0n;
  return waitingBurn < maxPerCall ? waitingBurn : maxPerCall;
}

/// Why a Distribute call would do nothing right now, or null when it would pay something. Nothing waiting is one
/// reason. The other is that only the buy-back share is waiting and the buy-back cannot spend any of it yet (the
/// launch's first seconds, or a pool with no in-range liquidity): the call would succeed and move nothing, so the
/// button is held back with the reason instead of costing gas. `burnNow` is undefined while it is not known, which
/// never blocks.
export function distributeBlockReason(w: WaitingFees, burnNow: bigint | undefined): string | null {
  if (w.total === 0n) return "Nothing is waiting to be paid out.";
  if (w.stakers === 0n && w.creator === 0n && burnNow === 0n) {
    return "Only the buy-back share is waiting, and the buy-back cannot spend any of it right now (it waits three seconds after launch and is capped by the pool's liquidity). Try again shortly.";
  }
  return null;
}

/// True when a mined transaction that reverted used nearly all the gas it was given. The escrow reverts with
/// PayoutOutOfGas when a payout fails having used up the gas, and a wallet's estimate can be too low to cover it, so
/// when a replay at the block before no longer reproduces the revert but the gas was all used, the gas limit was the
/// cause and the advice is to raise it, not a generic "reverted".
export function usedNearlyAllGas(gasUsed: bigint, gasLimit: bigint): boolean {
  return gasLimit > 0n && gasUsed * 100n >= gasLimit * 95n;
}
