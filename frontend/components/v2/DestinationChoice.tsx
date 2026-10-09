"use client";

// Where one share of a V2 launch's fees is paid out: the 0.5% base-fee share, or the creator tax. Fixed at
// launch, so it is a choice between cards, as V1's fee-mode choice is. Burn is a buy-back: the pair fees are
// spent buying the launched token, which is then burned.
import { DEST, type Dest } from "@/lib/v2/createParams";

const OPTIONS: { dest: Dest; label: string; hint: string }[] = [
  { dest: DEST.Stakers, label: "Stakers", hint: "Holders who stake your token earn it." },
  { dest: DEST.Creator, label: "Creator", hint: "Paid to you, and you claim it from your fee vault." },
  { dest: DEST.Burn, label: "Buy-back & burn", hint: "Buys your token on the market and burns it." },
];

export function destLabel(dest: Dest): string {
  return OPTIONS.find((o) => o.dest === dest)?.label ?? "";
}

export function DestinationChoice({
  label, value, onChange, disabled,
}: {
  label: string;
  value: Dest;
  onChange: (dest: Dest) => void;
  disabled?: boolean;
}) {
  return (
    <div>
      <label className="text-sm text-muted block mb-2">{label}</label>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2" role="radiogroup" aria-label={label}>
        {OPTIONS.map((o) => {
          const selected = value === o.dest;
          return (
            <button
              key={o.dest}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              onClick={() => onChange(o.dest)}
              className={`text-left rounded-lg border px-3 py-2.5 transition-colors disabled:opacity-60 ${
                selected ? "border-ignite/70 bg-ignite/[0.08]" : "border-line hover:border-ignite/40"
              }`}
            >
              <div className="flex items-center gap-2">
                <span className={`w-3.5 h-3.5 shrink-0 rounded-full border flex items-center justify-center ${selected ? "border-ignite" : "border-line"}`}>
                  {selected && <span className="w-1.5 h-1.5 rounded-full bg-ignite" />}
                </span>
                <span className="text-sm font-bold text-cream">{o.label}</span>
              </div>
              <div className="text-[11px] text-muted leading-relaxed mt-1.5">{o.hint}</div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
