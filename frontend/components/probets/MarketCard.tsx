"use client";

// One market: the question, what the pool says about it, and a way in.
//
// The odds shown are pool shares, not a bookmaker's line, so the card leads
// with the money rather than the price — how much is on each side is the
// thing a bettor can actually verify, and it is what the price is derived
// from. A side nobody has backed shows "no odds yet" rather than a number,
// because with nothing on the other side there is genuinely nothing to win.
import { useState } from "react";
import { ChainUiConfig } from "@/config/chains";
import { MarketView } from "@/lib/probets/types";
import { PB, panelStyle, fmtUsd, fmtAmerican, fmtPct, fmtKickoff } from "@/lib/probets/theme";
import { BetSlip } from "./BetSlip";

export function MarketCard({
  chain,
  market,
  balanceUsd,
  connected,
  onPlaced,
}: {
  chain: ChainUiConfig;
  market: MarketView;
  balanceUsd: number;
  connected: boolean;
  onPlaced: () => void;
}) {
  const [openOutcome, setOpenOutcome] = useState<number | null>(null);
  const bettable = market.status === "open" && new Date(market.closesAt).getTime() > Date.now();
  const slipFor = market.outcomes.find((o) => o.id === openOutcome);

  return (
    <div className="rounded-panel border px-4 py-3" style={panelStyle}>
      <div className="flex items-start justify-between gap-3 mb-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            {market.event && (
              <span
                className="text-[10px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded"
                style={{ background: market.event.league === "nfl" ? PB.orange : PB.gold, color: PB.navyDeep }}
              >
                {market.event.league === "nfl" ? "NFL" : "NCAA"}
              </span>
            )}
            {!market.event && (
              <span
                className="text-[10px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded"
                style={{ background: PB.gold, color: PB.navyDeep }}
              >
                HoodXchange
              </span>
            )}
            {market.event?.state === "in" && (
              <span className="text-[10px] font-bold uppercase text-red-400">● Live</span>
            )}
            <StatusChip market={market} />
          </div>
          <div className="text-sm font-bold text-white">{market.question}</div>
          <div className="text-[11px]" style={{ color: PB.ink }}>
            {bettable ? `Closes ${fmtKickoff(market.closesAt)}` : `Closed ${fmtKickoff(market.closesAt)}`} ·{" "}
            {fmtUsd(market.poolUsd, 0)} in the pot
          </div>
        </div>

        {market.event && (market.event.completed || market.event.state === "in") && (
          <div className="font-mono font-black text-lg text-white shrink-0">
            {market.event.awayScore ?? 0} <span style={{ color: PB.ink }}>–</span> {market.event.homeScore ?? 0}
          </div>
        )}
      </div>

      <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.min(market.outcomes.length, 3)}, minmax(0, 1fr))` }}>
        {market.outcomes.map((o) => {
          const won = market.winningOutcomeId === o.id;
          return (
            <button
              key={o.id}
              type="button"
              disabled={!bettable || !connected}
              onClick={() => setOpenOutcome(openOutcome === o.id ? null : o.id)}
              className="rounded-xl border px-3 py-2 text-left transition-colors disabled:cursor-default"
              style={{
                borderColor: won ? PB.gold : openOutcome === o.id ? PB.orange : `${PB.gold}33`,
                background: won ? `${PB.gold}1A` : "transparent",
              }}
            >
              <div className="text-[13px] font-bold text-white truncate">{o.label}</div>
              <div className="text-[11px]" style={{ color: PB.ink }}>
                {o.decimalOdds === null ? (
                  "No odds yet"
                ) : (
                  <>
                    <span style={{ color: PB.gold }}>{fmtAmerican(o.americanOdds)}</span> · {fmtPct(o.impliedProbability)}
                  </>
                )}
              </div>
              <div className="text-[11px]" style={{ color: PB.ink }}>
                {fmtUsd(o.stakeUsd, 0)} from {o.betCount} {o.betCount === 1 ? "bet" : "bets"}
              </div>
            </button>
          );
        })}
      </div>

      {bettable && connected && slipFor && (
        <BetSlip
          chain={chain}
          market={market}
          outcome={slipFor}
          balanceUsd={balanceUsd}
          onPlaced={() => {
            setOpenOutcome(null);
            onPlaced();
          }}
          onCancel={() => setOpenOutcome(null)}
        />
      )}

      {market.status === "settled" && market.settlementSource && (
        <p className="text-[10px] mt-2 pt-2 border-t" style={{ color: PB.ink, borderColor: `${PB.gold}22` }}>
          Settled from <span className="font-mono">{market.settlementSource}</span>
        </p>
      )}
      {market.status === "voided" && (
        <p className="text-[11px] mt-2 pt-2 border-t text-amber-400" style={{ borderColor: `${PB.gold}22` }}>
          Voided — every stake was returned in full, with no fee taken.
        </p>
      )}
    </div>
  );
}

function StatusChip({ market }: { market: MarketView }) {
  if (market.status === "open") return null;
  const label =
    market.status === "closed" ? "Betting closed" : market.status === "settled" ? "Settled" : "Voided";
  return (
    <span
      className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border"
      style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
    >
      {label}
    </span>
  );
}
