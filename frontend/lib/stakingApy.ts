// lib/stakingApy.ts
//
// Two different APYs, and the difference matters more than it looks.
//
// STAKER APY answers "what do I earn on what I stake" — rewards over the
// pool's total staked value. It is the number a staker acts on, but it only
// exists once somebody has staked, and it moves inversely with how much is
// staked: the same pool shows 4000% with one staker and 4% with everyone in.
//
// POOL APY answers "what does this pool pay out, as a rate on the token
// itself" — the same rewards over the token's market cap. It is a property of
// the project rather than of current staker behaviour, so it is defined even
// when nothing is staked at all, and it does not lurch every time somebody
// stakes or leaves. It is the honest number to show on an empty pool.
//
// Relationship, useful for the UI copy: if X% of the market cap is staked,
// stakerApy ≈ poolApy / X%. A pool paying 5% on market cap with only 10% of
// the supply staked pays its stakers about 50%.

// UNIT-NEUTRAL ON PURPOSE. An APY is a ratio, so the unit cancels — the
// caller picks it and only has to keep all three values in the same one.
//
// That matters more than it sounds. The original version took USD, which made
// the whole calculation depend on an external price feed for the project
// token. Dexscreener caps a multi-token response at 30 pairs, so a small
// token batched behind WETH came back with no price at all, and the APY
// silently vanished for exactly the young launches people ask about. Valued
// in WETH from the pool's own tick there is no feed and no failure mode.
export interface ApyInputs {
  /** Reward value that reached the pool over the window. */
  rewardValueOverWindow: number;
  /** Days the window actually covers. */
  windowDays: number;
  /** Value currently staked, same unit. May be zero. */
  totalStakedValue: number;
  /** Market cap of the project token, same unit. */
  marketCapValue: number;
}

export interface ApyResult {
  /** Rewards annualised over what is staked. Null when nothing is staked —
   *  the rate is genuinely undefined, not zero, and showing 0% would be a lie. */
  stakerPct: number | null;
  /** Rewards annualised over market cap. Null only when the market cap is
   *  unknown or zero. */
  poolPct: number | null;
  /** Share of the market cap currently staked, as a percentage. */
  stakedShareOfMcPct: number | null;
  /** Annualised reward, in whatever unit the caller supplied. */
  annualisedRewardValue: number;
}

export function calculateApy(inputs: ApyInputs): ApyResult {
  const { rewardValueOverWindow, windowDays, totalStakedValue, marketCapValue } = inputs;

  // A window at or below zero cannot express a rate; treating it as a day
  // would invent one. The caller's floor normally prevents this.
  if (!(windowDays > 0) || !(rewardValueOverWindow >= 0)) {
    return { stakerPct: null, poolPct: null, stakedShareOfMcPct: null, annualisedRewardValue: 0 };
  }

  const annualisedRewardValue = rewardValueOverWindow * (365 / windowDays);

  const stakerPct = totalStakedValue > 0 ? (annualisedRewardValue / totalStakedValue) * 100 : null;
  const poolPct = marketCapValue > 0 ? (annualisedRewardValue / marketCapValue) * 100 : null;
  const stakedShareOfMcPct = marketCapValue > 0 ? (totalStakedValue / marketCapValue) * 100 : null;

  return { stakerPct, poolPct, stakedShareOfMcPct, annualisedRewardValue };
}
