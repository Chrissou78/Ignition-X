"use client";

// The stake box that drops out of an outcome when you pick it.
//
// Every stake is ETH from your PROBETS balance — the unit the pool, the odds
// and the payout are kept in. Dollar figures beside it are a conversion at
// today's ETH price, for reading, and are labelled as such.
import { useMemo, useState } from "react";
import { useAccount, useSignMessage } from "wagmi";
import { ChainUiConfig } from "@/config/chains";
import { buildProbetsPayload } from "@/lib/probets/auth";
import { PLATFORM_FEE_BPS } from "@/lib/probets/odds";
import { BOOST_MULTIPLIER, boostTokenAddresses } from "@/lib/probets/rules";
import { MarketOutcome, MarketView } from "@/lib/probets/types";
import { PB, fmtEth, fmtUsd } from "@/lib/probets/theme";
import { useNativeUsd } from "@/lib/probets/useNativeUsd";

const QUICK_USD = [10, 25, 100];

export function BetSlip({
  chain,
  market,
  outcome,
  balanceEth,
  onPlaced,
  onCancel,
}: {
  chain: ChainUiConfig;
  market: MarketView;
  outcome: MarketOutcome;
  balanceEth: number;
  onPlaced: () => void;
  onCancel: () => void;
}) {
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const nativeUsd = useNativeUsd(chain);

  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stakeEth = Number(amount) > 0 ? Number(amount) : null;
  const boostOffered = boostTokenAddresses().length > 0;

  // What this stake would return AT THE CURRENT POOL, at ordinary weight. Not
  // a locked price — a parimutuel quote moves every time someone else bets —
  // and not counting the boost, which the server decides when the bet lands.
  const projected = useMemo(() => {
    if (!stakeEth) return null;
    const others = market.outcomes.reduce((s, o) => s + o.stakeEth, 0) - outcome.stakeEth;
    if (others <= 0) return null;
    const pot = others + outcome.stakeEth + stakeEth;
    const mine = (pot * stakeEth) / (outcome.stakeEth + stakeEth);
    const profit = Math.max(0, mine - stakeEth);
    return mine - profit * (PLATFORM_FEE_BPS / 10000);
  }, [stakeEth, market.outcomes, outcome.stakeEth]);

  async function place() {
    if (!address || !stakeEth) return;
    setBusy(true);
    setError(null);
    try {
      const timestamp = Date.now();
      const action = { kind: "bet" as const, marketId: market.id, outcomeId: outcome.id, stakeEth: amount };
      const signature = await signMessageAsync({ message: buildProbetsPayload(address, action, timestamp) });

      const res = await fetch("/api/probets/bet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chainId: chain.chainId,
          wallet: address,
          signature,
          timestamp,
          marketId: market.id,
          outcomeId: outcome.id,
          stakeEth: amount,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Bet failed");

      setAmount("");
      onPlaced();
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Bet failed");
    } finally {
      setBusy(false);
    }
  }

  const overBalance = stakeEth !== null && stakeEth > balanceEth;
  const asUsd = (eth: number | null) => (eth !== null && nativeUsd ? ` ≈ ${fmtUsd(eth * nativeUsd)}` : "");

  return (
    <div className="mt-3 rounded-xl border p-3 space-y-3" style={{ borderColor: `${PB.orange}55`, background: "#00000033" }}>
      <div className="flex items-center justify-between">
        <div className="text-sm font-bold text-white">
          Backing <span style={{ color: PB.orange }}>{outcome.label}</span>
        </div>
        <button type="button" onClick={onCancel} className="text-xs" style={{ color: PB.ink }}>
          Cancel
        </button>
      </div>

      <div className="flex gap-2 items-center">
        <input
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
          placeholder="0.0"
          inputMode="decimal"
          className="flex-1 min-w-0 bg-transparent border rounded-lg px-3 py-2 text-sm text-white"
          style={{ borderColor: `${PB.gold}44` }}
        />
        <span className="text-sm font-bold text-white">ETH</span>
        <button
          type="button"
          onClick={() => setAmount(balanceEth.toFixed(9).replace(/\.?0+$/, ""))}
          disabled={balanceEth <= 0}
          className="px-2.5 py-1 rounded-full text-xs font-bold border disabled:opacity-40"
          style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
        >
          Max
        </button>
      </div>

      <div className="text-xs" style={{ color: PB.ink }}>
        Minimum stake: $1 worth of ETH.
      </div>

      <div className="flex gap-2">
        {QUICK_USD.map((usd) => (
          <button
            key={usd}
            type="button"
            disabled={!nativeUsd}
            onClick={() => nativeUsd && setAmount(String(Number((usd / nativeUsd).toPrecision(4))))}
            className="px-2.5 py-1 rounded-full text-xs font-bold border disabled:opacity-40"
            style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
          >
            ${usd}
          </button>
        ))}
        <div className="ml-auto text-xs self-center" style={{ color: PB.ink }}>
          Balance {fmtEth(balanceEth)}
        </div>
      </div>

      <div className="text-xs space-y-1" style={{ color: PB.ink }}>
        <div>
          Stake <span className="text-white font-bold">{fmtEth(stakeEth)}</span>
          {stakeEth !== null && nativeUsd ? ` ≈ ${fmtUsd(stakeEth * nativeUsd)} at today's ETH price` : ""}
        </div>
        {projected !== null && (
          <div>
            Returns <span className="text-white font-bold">{fmtEth(projected)}</span>
            {nativeUsd ? ` (≈ ${fmtUsd(projected * nativeUsd)} at today's ETH price)` : ""} if it wins, at the pool as it
            stands, after the 10% fee on winnings and before any holder boost. More ETH on this side before kickoff
            means less each.
          </div>
        )}
        {boostOffered && (
          <div style={{ color: PB.gold }}>
            ★ Hold {boostTokenAddresses().length >= 2 ? "STAG and BRACKETS (they add together)" : "STAG"} worth your
            stake and this bet counts <b>{BOOST_MULTIPLIER}&times;</b> when the winnings are divided; worth half your
            stake, half of it is boosted ({1 + (BOOST_MULTIPLIER - 1) / 2}&times;). Holdings already backing your
            other open bets don&rsquo;t count twice. Checked when it lands. The extra comes out of the other
            winners&rsquo; share, not from the platform.
          </div>
        )}
      </div>

      {overBalance && (
        <p className="text-xs text-amber-400">That&rsquo;s more than your balance. Deposit first, or stake less.</p>
      )}
      {error && <p className="text-xs text-red-400">{error}</p>}

      <button
        type="button"
        disabled={busy || !address || !stakeEth || overBalance}
        onClick={place}
        className="w-full py-2.5 rounded-full text-sm font-black uppercase tracking-wide disabled:opacity-40"
        style={{ background: PB.orange, color: PB.navyDeep }}
      >
        {busy ? "Placing…" : "Place bet"}
      </button>
    </div>
  );
}
