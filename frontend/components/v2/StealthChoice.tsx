"use client";

// How long the Ignition X site keeps the token out of its lists after launch. It is a display preference only:
// the token, pool and trades are public on chain from the first block, and the token's own page works from a
// direct link throughout. The factory caps it at 60 minutes.
import { MAX_STEALTH_MINUTES } from "@/lib/v2/createParams";

export function StealthChoice({
  value, onChange, disabled,
}: {
  value: number;
  onChange: (minutes: number) => void;
  disabled?: boolean;
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 mb-2">
        <label htmlFor="v2-stealth" className="text-sm text-muted">Stealth</label>
        <span className="font-mono text-sm text-cream">{value === 0 ? "Off" : `${value} min`}</span>
      </div>
      <input
        id="v2-stealth"
        type="range"
        min={0}
        max={MAX_STEALTH_MINUTES}
        step={1}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-[#3AA8FF]"
      />
      <p className="text-[11px] text-muted leading-relaxed mt-1.5">
        {value === 0
          ? "The token shows in lists as soon as it launches."
          : `Hidden from lists for ${value} minute${value === 1 ? "" : "s"}; the direct link works from the start.`}
      </p>
    </div>
  );
}
