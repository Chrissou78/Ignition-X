"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check } from "lucide-react";
import { formatUnits, parseUnits } from "viem";
import type { LaunchRow } from "@/lib/api";
import type { ChainUiConfig } from "@/config/chains";
import { Button } from "@/components/ui/Button";
import { formatInputAmount, formatTokenAmount } from "@/lib/format";
import { useV2Staking } from "@/hooks/v2/useV2Staking";
import { useV2StakingRewards } from "@/hooks/v2/useV2StakingRewards";
import { useV2PoolState } from "@/hooks/v2/useV2PoolState";
import { pairPerTokenFromTick, TOKEN_DECIMALS, TOTAL_SUPPLY } from "@/lib/v2/math";
import { v2StakingApy } from "@/lib/v2/staking";

// The stake page's parent summary comes from the indexer, which trails the chain, so after a change it is
// refreshed again a few times (V1's StakingPanel does the same, over a longer span).
const PARENT_REFRESH_MS = [3000, 8000, 25000, 60000];

const parse = (s: string, decimals: number): bigint => {
  try {
    return s ? parseUnits(s, decimals) : 0n;
  } catch {
    return 0n;
  }
};

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-muted">{label}</div>
      <div className="font-mono text-text">{value}</div>
    </div>
  );
}

/// Stake, unstake and claim for an Ignition X V2 launch's staking pool. Rewards are the pair token (USDG, cbBTC or
/// ETH, never WETH by default), shown with its own symbol and decimals. The pool harvests before it changes a
/// stake: the first stake therefore pays out any pending fees to the existing stakers first and costs more gas,
/// and if that payout is blocked the pool refuses new stake (`StakersPayoutPending`) while unstake and claim keep
/// working. This is a separate component from V1's StakingPanel (different contract, different reward token,
/// no bonus conversion or locks), so no V1 hook ever sees a V2 row.
export function V2StakingPanel({ row, chain, onChange }: { row: LaunchRow; chain: ChainUiConfig; onChange?: () => void }) {
  const pairDecimals = row.pair_decimals ?? 18;
  const staking = useV2Staking(row, chain.chainId);
  const { data: rewards } = useV2StakingRewards(chain, row);
  const { tick } = useV2PoolState(row, chain.chainId);

  // APY in the pair token, from the pool's own tick, so it needs no price feed. The staker rate uses the last
  // 30 days, the pool rate the pool's whole life, as in V1.
  const apy = useMemo(() => {
    if (tick === undefined || !rewards) return null;
    const pairPerToken = pairPerTokenFromTick(tick, !!row.token_is_currency0, pairDecimals);
    const stakedTokens = Number(formatUnits(staking.totalStaked ?? 0n, TOKEN_DECIMALS));
    const recent = rewards.recent ? v2StakingApy({ history: rewards.recent, stakedTokens, pairPerToken, supply: TOTAL_SUPPLY }) : null;
    const lifetime = rewards.lifetime ? v2StakingApy({ history: rewards.lifetime, stakedTokens, pairPerToken, supply: TOTAL_SUPPLY }) : null;
    if (!recent && !lifetime) return null;
    return {
      stakerPct: recent?.stakerPct ?? null,
      poolPct: lifetime?.poolPct ?? recent?.poolPct ?? null,
      stakedShareOfMcPct: (lifetime ?? recent)?.stakedShareOfMcPct ?? null,
      windowDays: rewards.recent?.windowDays ?? 0,
      lifetimeDays: rewards.lifetime?.windowDays ?? 0,
    };
  }, [tick, rewards, staking.totalStaked, row.token_is_currency0, pairDecimals]);

  return (
    <V2StakingPanelView
      row={row}
      data={{ staked: staking.balance ?? 0n, earned: staking.earned ?? 0n, wallet: staking.walletBalance ?? 0n, totalStaked: staking.totalStaked ?? 0n, apy }}
      tx={{ busy: staking.isPending, step: staking.step, error: staking.error }}
      actions={{
        stake: async (amount) => !!(await staking.stake(amount)),
        unstake: async (amount) => !!(await staking.unstake(amount)),
        claim: async () => !!(await staking.claim()),
      }}
      onChange={onChange}
    />
  );
}

export interface StakingApyView {
  stakerPct: number | null;
  poolPct: number | null;
  stakedShareOfMcPct: number | null;
  windowDays: number;
  lifetimeDays: number;
}

/// The panel without its chain reads, so the dev preview can render it with fixture data. `actions` resolve true
/// once the transaction is mined; a failure is reported through `tx.error` and resolves false.
export function V2StakingPanelView({
  row,
  data,
  tx,
  actions,
  onChange,
}: {
  row: LaunchRow;
  data: { staked: bigint; earned: bigint; wallet: bigint; totalStaked: bigint; apy: StakingApyView | null };
  tx: { busy: boolean; step: string | null; error: string | null };
  actions: { stake: (amount: bigint) => Promise<boolean>; unstake: (amount: bigint) => Promise<boolean>; claim: () => Promise<boolean> };
  onChange?: () => void;
}) {
  const pairSymbol = row.pair_symbol ?? "ETH";
  const pairDecimals = row.pair_decimals ?? 18;
  const pairFraction = Math.min(pairDecimals, 6);
  const apy = data.apy;
  const [stakeStr, setStakeStr] = useState("");
  const [unstakeStr, setUnstakeStr] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const stakeAmount = useMemo(() => parse(stakeStr, TOKEN_DECIMALS), [stakeStr]);
  const unstakeAmount = useMemo(() => parse(unstakeStr, TOKEN_DECIMALS), [unstakeStr]);
  const wallet = data.wallet;
  const staked = data.staked;
  const earned = data.earned;
  const exceedsWallet = stakeAmount > wallet;
  const exceedsStaked = unstakeAmount > staked;
  const busy = tx.busy;

  const changed = (message: string) => {
    setDone(message);
    onChange?.();
    for (const ms of PARENT_REFRESH_MS) timers.current.push(setTimeout(() => onChange?.(), ms));
  };

  const doStake = async () => {
    setDone(null);
    if (!(await actions.stake(stakeAmount))) return;
    setStakeStr("");
    changed(`Staked ${formatTokenAmount(stakeAmount, TOKEN_DECIMALS)} ${row.symbol}`);
  };
  const doUnstake = async () => {
    setDone(null);
    if (!(await actions.unstake(unstakeAmount))) return;
    setUnstakeStr("");
    changed(`Unstaked ${formatTokenAmount(unstakeAmount, TOKEN_DECIMALS)} ${row.symbol}`);
  };
  const doClaim = async () => {
    setDone(null);
    if (!(await actions.claim())) return;
    changed(`Claimed ${formatTokenAmount(earned, pairDecimals, pairFraction)} ${pairSymbol}`);
  };

  return (
    <div className="border border-line rounded-panel bg-grad-panel p-4 mt-4 space-y-4">
      <h3 className="text-sm font-bold text-muted">Stake {row.symbol}</h3>

      {apy !== null && (apy.stakerPct !== null || apy.poolPct !== null) && (
        <div className="border border-gold/40 bg-gold/[0.06] rounded-lg px-3 py-2 space-y-2">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-[10px] uppercase tracking-wide text-gold-lite font-bold">{apy.stakerPct !== null ? "Staker APY" : "Pool APY"}</div>
              <div className="text-[10px] text-muted">
                {apy.stakerPct !== null ? `What you would earn on what you stake, paid in ${pairSymbol}` : "What this pool pays out, measured against the token's market cap"}
              </div>
            </div>
            <div className="text-xl font-black text-gold font-mono">{(apy.stakerPct ?? apy.poolPct ?? 0).toFixed(1)}%</div>
          </div>
          {apy.stakerPct !== null && apy.poolPct !== null && (
            <div className="flex items-center justify-between border-t border-gold/20 pt-1.5">
              <div>
                <div className="text-[10px] uppercase tracking-wide text-muted font-bold">Pool APY</div>
                <div className="text-[10px] text-muted">Against market cap, so it does not move when people stake or leave</div>
              </div>
              <div className="text-sm font-bold text-cream font-mono">{apy.poolPct.toFixed(2)}%</div>
            </div>
          )}
          <div className="text-[10px] text-muted border-t border-gold/20 pt-1.5">
            {apy.stakerPct !== null
              ? `Annualized from ${apy.windowDays < 1.5 ? "under a day" : `${Math.round(apy.windowDays)} days`} of fees paid to stakers, valued at the live pool price in ${pairSymbol}.`
              : `Annualized from everything paid to stakers over ${Math.round(apy.lifetimeDays)} day${Math.round(apy.lifetimeDays) === 1 ? "" : "s"}. Nothing is staked yet, so there is no per-staker rate: stake first and you would take the whole payout.`}
            {apy.windowDays < 7 && " Low confidence, still early."}
            {apy.stakedShareOfMcPct !== null && apy.stakedShareOfMcPct > 0 && ` ${apy.stakedShareOfMcPct.toFixed(1)}% of the supply is staked.`}
          </div>
        </div>
      )}
      {apy === null && (
        <p className="text-[11px] text-muted">
          No APY yet: the pool has not paid any {pairSymbol} to stakers. Fees reach stakers when anyone distributes them, or when anyone stakes, unstakes or claims.
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 text-xs">
        <Stat label="Your stake" value={`${formatTokenAmount(staked, TOKEN_DECIMALS)} ${row.symbol}`} />
        <Stat label={`Earned (${pairSymbol})`} value={`${formatTokenAmount(earned, pairDecimals, pairFraction)} ${pairSymbol}`} />
        <Stat label="Wallet balance" value={`${formatTokenAmount(wallet, TOKEN_DECIMALS)} ${row.symbol}`} />
        <Stat label="Total staked" value={`${formatTokenAmount(data.totalStaked, TOKEN_DECIMALS, 0)} ${row.symbol}`} />
      </div>

      <div className="border-t border-line pt-3">
        <div className="flex justify-between items-baseline mb-1">
          <label className="text-xs text-muted" htmlFor={`v2-stake-${row.id}`}>Amount to stake</label>
          <button type="button" className="text-gold-lite hover:text-gold text-xs" onClick={() => setStakeStr(formatInputAmount(wallet, TOKEN_DECIMALS))}>
            Max wallet
          </button>
        </div>
        <input
          id={`v2-stake-${row.id}`}
          type="text"
          inputMode="decimal"
          value={stakeStr}
          onChange={(e) => setStakeStr(e.target.value)}
          placeholder="0.0"
          disabled={busy}
          className="w-full bg-transparent border border-line rounded px-2 py-1 text-sm font-mono mb-1"
        />
        {exceedsWallet && stakeAmount > 0n && (
          <p className="text-red-400 text-xs mb-2">Exceeds your wallet balance ({formatTokenAmount(wallet, TOKEN_DECIMALS)} {row.symbol}).</p>
        )}
        <Button variant="gold" onClick={doStake} disabled={stakeAmount === 0n || exceedsWallet || busy}>
          {busy && tx.step?.startsWith("Approve") ? "Approving…" : busy && tx.step === "Stake" ? "Staking…" : "Stake"}
        </Button>
        <p className="text-[11px] text-muted mt-2 leading-relaxed">
          The first stake pays out any pending fees to the current stakers first, so it uses more gas than a plain transfer. If you have not approved
          {" "}{row.symbol} for staking yet, the wallet will ask for that approval (for exactly this amount) before the stake. If a payout is blocked,
          the pool refuses new stake until it clears; unstaking and claiming keep working.
        </p>
      </div>

      {staked > 0n && (
        <div className="border-t border-line pt-3">
          <div className="flex justify-between items-baseline mb-1">
            <label className="text-xs text-muted" htmlFor={`v2-unstake-${row.id}`}>Amount to unstake</label>
            <button type="button" className="text-gold-lite hover:text-gold text-xs" onClick={() => setUnstakeStr(formatInputAmount(staked, TOKEN_DECIMALS))}>
              Max unstake
            </button>
          </div>
          <input
            id={`v2-unstake-${row.id}`}
            type="text"
            inputMode="decimal"
            value={unstakeStr}
            onChange={(e) => setUnstakeStr(e.target.value)}
            placeholder="0.0"
            disabled={busy}
            className="w-full bg-transparent border border-line rounded px-2 py-1 text-sm font-mono mb-1"
          />
          {exceedsStaked && unstakeAmount > 0n && (
            <p className="text-red-400 text-xs mb-2">Exceeds your stake ({formatTokenAmount(staked, TOKEN_DECIMALS)} {row.symbol}).</p>
          )}
          <Button variant="ghost" onClick={doUnstake} disabled={unstakeAmount === 0n || exceedsStaked || busy}>
            {busy && tx.step === "Unstake" ? "Unstaking…" : "Unstake"}
          </Button>
        </div>
      )}

      {earned > 0n && (
        <div className="border-t border-line pt-3">
          <Button variant="ghost" onClick={doClaim} disabled={busy}>
            {busy && tx.step === "Claim rewards" ? "Claiming…" : `Claim ${formatTokenAmount(earned, pairDecimals, pairFraction)} ${pairSymbol}`}
          </Button>
        </div>
      )}

      {tx.error && <p className="text-red-400 text-xs" role="alert">{tx.error}</p>}
      {done && !tx.error && (
        <p className="text-green-lite text-xs inline-flex items-center gap-1">
          <Check size={12} /> {done}
        </p>
      )}
    </div>
  );
}
