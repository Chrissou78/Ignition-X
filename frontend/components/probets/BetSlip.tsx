"use client";

// The stake box that drops out of an outcome when you pick it.
//
// Stakes are entered in a token — that is the product, "bet with the token
// you hold" — but the pool, the odds and the payout are all dollars. So the
// slip shows both, and is explicit that the dollar figure is a quote: the
// server re-prices at the moment the bet lands and that is the number that
// counts. Showing a client-side price as though it were binding would be
// promising something the browser has no authority to promise.
import { useMemo, useState } from "react";
import { useAccount, useSignMessage } from "wagmi";
import { formatUnits } from "viem";
import { ChainUiConfig } from "@/config/chains";
import { useTokenList } from "@/hooks/useTokenList";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import { useTokenBalance } from "@/hooks/useTokenBalance";
import { buildProbetsPayload } from "@/lib/probets/auth";
import { PLATFORM_FEE_BPS } from "@/lib/probets/odds";
import { BOOST_MULTIPLIER, isBoostToken } from "@/lib/probets/rules";
import { MarketOutcome, MarketView } from "@/lib/probets/types";
import { PB, fmtUsd } from "@/lib/probets/theme";

const QUICK_USD = [10, 25, 100];

export function BetSlip({
  chain,
  market,
  outcome,
  balanceUsd,
  onPlaced,
  onCancel,
}: {
  chain: ChainUiConfig;
  market: MarketView;
  outcome: MarketOutcome;
  balanceUsd: number;
  onPlaced: () => void;
  onCancel: () => void;
}) {
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const { tokens } = useTokenList(chain);

  const [tokenAddress, setTokenAddress] = useState<string>("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Default to the gas token, which every wallet holds and which is the one
  // asset here that always has a price.
  const selected = useMemo(() => {
    const list = tokens ?? [];
    if (tokenAddress) return list.find((t) => t.address.toLowerCase() === tokenAddress.toLowerCase()) ?? list[0];
    return list.find((t) => t.isNative) ?? list[0];
  }, [tokens, tokenAddress]);

  // useTokenPrices skips anything flagged native (there is no pool for the
  // gas token itself), so native is looked up as its wrapped form — the same
  // substitution the server makes when it prices the bet for real.
  const priceLookup = useMemo(() => {
    if (!selected) return [];
    return selected.isNative
      ? [{ ...selected, address: chain.wethAddress, isNative: false }]
      : [selected];
  }, [selected, chain.wethAddress]);

  const { data: prices } = useTokenPrices(priceLookup);
  const priceUsd = selected
    ? prices?.[(selected.isNative ? chain.wethAddress : selected.address).toLowerCase()]
    : undefined;

  const stakeUsd = priceUsd && Number(amount) > 0 ? Number(amount) * priceUsd : null;

  // The wallet's holding of the selected token, needed only for the boost
  // check below.
  const { value: rawBalance } = useTokenBalance(selected ?? null, chain.chainId);
  const balanceOfSelected = selected ? Number(formatUnits(rawBalance, selected.decimals)) : 0;

  // Shown, not trusted: app/api/probets/bet/route.ts re-checks the on-chain
  // balance and is what actually sets the weight. Displaying a boost the
  // server then refuses would be worse than not mentioning it, so this
  // mirrors the same two conditions.
  const boostEligible =
    !!selected && isBoostToken(selected.address) && Number(amount) > 0 && balanceOfSelected >= Number(amount);
  const boostMultiplier = boostEligible ? BOOST_MULTIPLIER : 1;

  // What this stake would return AT THE CURRENT POOL. It is not a locked
  // price and the copy below says so — a parimutuel quote moves every time
  // someone else bets, right up until the market closes.
  const projected = useMemo(() => {
    if (!stakeUsd) return null;
    const others = market.outcomes.reduce((s, o) => s + o.stakeUsd, 0) - outcome.stakeUsd;
    const mine = outcome.stakeUsd + stakeUsd;
    if (others <= 0) return null;
    // A boosted stake takes a bigger slice of the same pot. This is an
    // estimate in one respect the copy below is honest about: it cannot know
    // how much of the money ALREADY on this side is itself boosted, so it
    // assumes none is. The real share can only be smaller, never larger.
    const myWeight = stakeUsd * boostMultiplier;
    const sideWeight = outcome.stakeUsd + myWeight;
    const gross = ((others + outcome.stakeUsd + stakeUsd) * myWeight) / sideWeight;
    const profit = Math.max(0, gross - stakeUsd);
    return gross - profit * (PLATFORM_FEE_BPS / 10000);
  }, [stakeUsd, market.outcomes, outcome.stakeUsd, boostMultiplier]);

  async function place() {
    if (!address || !selected) return;
    setBusy(true);
    setError(null);
    try {
      const timestamp = Date.now();
      const action = {
        kind: "bet" as const,
        marketId: market.id,
        outcomeId: outcome.id,
        tokenAddress: selected.address,
        tokenAmount: amount,
      };
      const signature = await signMessageAsync({
        message: buildProbetsPayload(address, action, timestamp),
      });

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
          tokenAddress: selected.address,
          tokenAmount: amount,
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

  const overBalance = stakeUsd !== null && stakeUsd > balanceUsd;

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

      <div className="flex gap-2">
        <select
          value={selected?.address ?? ""}
          onChange={(e) => setTokenAddress(e.target.value)}
          className="bg-transparent border rounded-lg px-2 py-2 text-sm text-white"
          style={{ borderColor: `${PB.gold}44` }}
        >
          {(tokens ?? []).slice(0, 40).map((t) => (
            <option key={t.address} value={t.address} className="bg-[#0B1E3D]">
              {t.symbol}
            </option>
          ))}
        </select>

        <input
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
          placeholder="0.0"
          inputMode="decimal"
          className="flex-1 min-w-0 bg-transparent border rounded-lg px-3 py-2 text-sm text-white"
          style={{ borderColor: `${PB.gold}44` }}
        />
      </div>

      <div className="flex gap-2">
        {QUICK_USD.map((usd) => (
          <button
            key={usd}
            type="button"
            disabled={!priceUsd}
            onClick={() => priceUsd && setAmount(String(Number((usd / priceUsd).toPrecision(6))))}
            className="px-2.5 py-1 rounded-full text-xs font-bold border disabled:opacity-40"
            style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
          >
            ${usd}
          </button>
        ))}
        <div className="ml-auto text-xs self-center" style={{ color: PB.ink }}>
          Balance {fmtUsd(balanceUsd)}
        </div>
      </div>

      <div className="text-xs space-y-1" style={{ color: PB.ink }}>
        <div>
          Stake ≈ <span className="text-white font-bold">{stakeUsd === null ? "—" : fmtUsd(stakeUsd)}</span>
          {priceUsd ? ` (at ${fmtUsd(priceUsd, priceUsd < 1 ? 6 : 2)}/${selected?.symbol})` : " — no price yet"}
        </div>
        {boostEligible && (
          <div style={{ color: PB.gold }}>
            ★ Holding {selected?.symbol} and staking it — your share of the winnings counts{" "}
            <b>{BOOST_MULTIPLIER}&times;</b>. That larger slice comes out of the other winners&rsquo; share, not from
            the platform, and the pot is unchanged.
          </div>
        )}
        {!boostEligible && selected && isBoostToken(selected.address) && Number(amount) > 0 && (
          <div className="text-amber-400">
            The {selected.symbol} boost needs your wallet to actually hold at least {amount} {selected.symbol}. This
            stake will count at normal weight.
          </div>
        )}
        {projected !== null && (
          <div>
            Returns <span className="text-white font-bold">{fmtUsd(projected)}</span> if it wins, at the pool as it
            stands. More money on this side before kickoff means less each.
          </div>
        )}
      </div>

      {overBalance && (
        <p className="text-xs text-amber-400">
          That&rsquo;s more than your balance. Deposit first, or stake less.
        </p>
      )}
      {error && <p className="text-xs text-red-400">{error}</p>}

      <button
        type="button"
        disabled={busy || !address || !selected || !(Number(amount) > 0) || overBalance}
        onClick={place}
        className="w-full py-2.5 rounded-full text-sm font-black uppercase tracking-wide disabled:opacity-40"
        style={{ background: PB.orange, color: PB.navyDeep }}
      >
        {busy ? "Placing…" : "Place bet"}
      </button>
    </div>
  );
}
