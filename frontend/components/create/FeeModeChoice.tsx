// Where the launch's LP trading fees go — a staking pool or the creator's
// vault. Fixed at creation, so it is presented as a choice between two cards
// rather than a toggle, and each card carries the same pill the token will
// wear on its cards and page afterwards.
import { FeeModePill } from "@/components/FeeModePill";
import type { FeeMode } from "@/lib/feeModePill";

const OPTIONS: { mode: FeeMode; creatorFees: boolean; label: string; hint: string }[] = [
  { mode: "stakers", creatorFees: false, label: "Stakers", hint: "Holders stake your token and earn the fees. You receive nothing from them." },
  { mode: "creator", creatorFees: true, label: "Creator", hint: "The fees accrue to you and you claim them yourself. No staking for holders." },
];

export function FeeModeChoice({
  creatorFees, onChange, disabled,
}: {
  creatorFees: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="border-t border-line pt-4">
      <label className="text-sm text-muted block mb-2">Where the LP trading fees go</label>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" role="radiogroup" aria-label="Where the LP trading fees go">
        {OPTIONS.map((o) => {
          const selected = creatorFees === o.creatorFees;
          return (
            <button
              key={o.mode}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              onClick={() => onChange(o.creatorFees)}
              className={`text-left rounded-lg border px-3 py-2.5 transition-colors disabled:opacity-60 ${
                selected ? "border-gold/60 bg-gold/[0.08]" : "border-line hover:border-gold/30"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`w-3.5 h-3.5 shrink-0 rounded-full border flex items-center justify-center ${
                      selected ? "border-chrome" : "border-line"
                    }`}
                  >
                    {selected && <span className="w-1.5 h-1.5 rounded-full bg-chrome" />}
                  </span>
                  <span className="text-sm font-bold text-cream">{o.label}</span>
                </div>
                {/* The pill as it will appear on the token's card, sized to its
                    label rather than the card's narrow logo column. */}
                <span className="w-[68px] shrink-0">
                  <FeeModePill feeMode={o.mode} />
                </span>
              </div>
              <div className="text-[11px] text-muted leading-relaxed mt-1.5">{o.hint}</div>
            </button>
          );
        })}
      </div>
      {/* Spelled out because "creator fees" reads as 100% of trading
          fees, and it is not: the burn and the platform share come off
          first either way, and they are unchanged by this choice. */}
      <p className="text-[10px] text-muted leading-relaxed mt-2">
        {creatorFees
          ? "Half the token side is still burned and half the WETH side still goes to the platform — the same as a staking launch. You receive what is left, minus a 5% fee when you claim."
          : "Half the token side is burned and half the WETH side goes to the platform. The rest funds staking rewards for people holding your token."}
      </p>
      <p className="text-[10px] text-muted leading-relaxed mt-1">
        This is fixed at launch and cannot be changed afterwards.
      </p>
    </div>
  );
}
