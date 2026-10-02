"use client";

// Define a collection's traits in the form: a trait name, the values it can
// take, and how rare each value should be. The upload route draws one value
// per trait for every token — see lib/traitAssignment.ts.
//
// Weights are relative, not percentages: 65/30/5 and 13/6/1 mean the same
// thing. The panel shows the resulting percentage and the expected count so a
// creator sees the collection they are about to make, rather than doing the
// arithmetic themselves.
import { Plus, X } from "lucide-react";
import { TraitDefinition, combinationCount, expectedCounts } from "@/lib/traitAssignment";

export function TraitsEditor({
  traits, onChange, supply,
}: {
  traits: TraitDefinition[];
  onChange: (next: TraitDefinition[]) => void;
  supply: number;
}) {
  const update = (i: number, next: TraitDefinition) => {
    const copy = [...traits];
    copy[i] = next;
    onChange(copy);
  };

  const combos = combinationCount(traits.filter((t) => t.name.trim() && t.values.length > 0));
  // Below this, duplicate NFTs are unavoidable and the declared rarity gets
  // pulled around by the de-duplication — worth saying before they commit.
  const tooFewCombos = combos > 0 && supply > 0 && combos < supply;

  return (
    <div className="border-t border-line pt-4 space-y-3">
      <div>
        <label className="text-sm text-muted block mb-1">Traits (optional)</label>
        <p className="text-xs text-muted">
          Define a property and the values it can take. Every NFT gets one value per trait, picked at random using the
          weights you set — so you decide what&rsquo;s common and what&rsquo;s rare.
        </p>
      </div>

      {traits.map((trait, ti) => {
        const rows = expectedCounts(trait, supply);
        return (
          <div key={ti} className="border border-line rounded-panel p-3 space-y-2">
            <div className="flex gap-2 items-center">
              <input
                value={trait.name}
                onChange={(e) => update(ti, { ...trait, name: e.target.value })}
                placeholder="Trait name — e.g. Background"
                className="flex-1 min-w-0 bg-transparent border border-line rounded px-2 py-1.5 text-sm"
              />
              <button
                type="button"
                onClick={() => onChange(traits.filter((_, i) => i !== ti))}
                className="text-muted hover:text-red-400 shrink-0"
                aria-label="Remove trait"
              >
                <X size={15} />
              </button>
            </div>

            {trait.values.map((v, vi) => (
              <div key={vi} className="flex gap-2 items-center">
                <input
                  value={v.value}
                  onChange={(e) => {
                    const values = [...trait.values];
                    values[vi] = { ...v, value: e.target.value };
                    update(ti, { ...trait, values });
                  }}
                  placeholder="Value — e.g. Gold"
                  className="flex-1 min-w-0 bg-transparent border border-line rounded px-2 py-1 text-sm"
                />
                <input
                  type="text"
                  inputMode="numeric"
                  value={v.weight}
                  onChange={(e) => {
                    const values = [...trait.values];
                    values[vi] = { ...v, weight: Math.max(0, Number(e.target.value) || 0) };
                    update(ti, { ...trait, values });
                  }}
                  className="w-16 bg-transparent border border-line rounded px-2 py-1 text-sm font-mono text-right"
                  title="Relative weight — higher means more common"
                />
                <span className="text-[11px] text-muted w-24 text-right whitespace-nowrap">
                  {rows[vi] ? `${rows[vi].pct.toFixed(1)}% · ~${rows[vi].expected}` : ""}
                </span>
                <button
                  type="button"
                  onClick={() => update(ti, { ...trait, values: trait.values.filter((_, i) => i !== vi) })}
                  className="text-muted hover:text-red-400 shrink-0"
                  aria-label="Remove value"
                >
                  <X size={13} />
                </button>
              </div>
            ))}

            <button
              type="button"
              onClick={() => update(ti, { ...trait, values: [...trait.values, { value: "", weight: 1 }] })}
              className="text-xs text-ignite hover:underline inline-flex items-center gap-1"
            >
              <Plus size={12} /> Add value
            </button>
          </div>
        );
      })}

      <button
        type="button"
        onClick={() => onChange([...traits, { name: "", values: [{ value: "", weight: 1 }] }])}
        className="text-xs text-ignite hover:underline inline-flex items-center gap-1"
      >
        <Plus size={13} /> Add trait
      </button>

      {combos > 0 && (
        <p className={`text-[11px] ${tooFewCombos ? "text-amber-400" : "text-muted"}`}>
          {combos.toLocaleString()} possible combination{combos === 1 ? "" : "s"}
          {tooFewCombos
            ? ` for ${supply.toLocaleString()} NFTs — some will be identical, and the rarity you set will drift. Add a trait or more values to spread them out.`
            : ` for ${supply.toLocaleString()} NFTs — enough for every one to be different.`}
        </p>
      )}
    </div>
  );
}
