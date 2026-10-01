"use client";

// components/ExtraSocialsEditor.tsx
//
// The "More socials" editor, extracted verbatim from the token create page
// so the NFT create page can use the same one instead of a second, poorer
// copy (it only had hardcoded website/twitter/discord inputs).
//
// Extracted rather than duplicated on purpose: this is fiddly UI — a
// platform dropdown, a Custom… branch that reveals a free-text label AND an
// icon picker, plus add/remove — and two diverging copies of that would rot
// apart the first time either side gained a platform.
import { SOCIAL_PLATFORMS, ExtraSocial, SocialPlatformId, CUSTOM_SOCIAL_PLATFORM } from "@/lib/socialPlatforms";
import { CUSTOM_SOCIAL_ICON_IDS, CustomSocialIcon, type CustomSocialIconId } from "@/components/icons/CustomSocialIcons";
import { PlatformIcon } from "@/components/icons/PlatformIcons";

export function ExtraSocialsEditor({
  rows, onChange, label = "More socials (optional)",
}: {
  rows: ExtraSocial[];
  onChange: (rows: ExtraSocial[]) => void;
  label?: string;
}) {
  const add = () => onChange([...rows, { platform: SOCIAL_PLATFORMS[0].id, url: "" }]);
  const remove = (i: number) => onChange(rows.filter((_, idx) => idx !== i));
  const update = (i: number, patch: Partial<ExtraSocial>) =>
    onChange(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));

  return (
    <div>
      <label className="text-sm text-muted block mb-2">{label}</label>
      {rows.length > 0 && (
        <div className="space-y-2 mb-2">
          {rows.map((row, i) => {
            const isCustom = row.platform === CUSTOM_SOCIAL_PLATFORM;
            return (
              <div key={i} className="space-y-1.5 border border-line/60 rounded-lg p-2">
                <div className="flex gap-2 items-center">
                  {/* A native <option> cannot hold an SVG, so the glyph sits
                      beside the select instead — it previews exactly what the
                      token page will show for this row. */}
                  {!isCustom && (
                    <span className="text-muted shrink-0 w-5 flex justify-center">
                      <PlatformIcon platform={row.platform} size={16} />
                    </span>
                  )}
                  <select
                    className="bg-transparent border border-line rounded-lg px-2 py-2 text-sm outline-none focus:border-silver transition-colors shrink-0 [&>option]:bg-panel [&>option]:text-cream"
                    value={row.platform}
                    onChange={(e) => {
                      const value = e.target.value;
                      if (value === CUSTOM_SOCIAL_PLATFORM) {
                        update(i, { platform: CUSTOM_SOCIAL_PLATFORM, label: "", icon: CUSTOM_SOCIAL_ICON_IDS[0] });
                      } else {
                        update(i, { platform: value as SocialPlatformId, label: undefined, icon: undefined });
                      }
                    }}
                  >
                    {SOCIAL_PLATFORMS.map((p) => (
                      <option key={p.id} value={p.id} className="bg-panel text-cream">
                        {p.label}
                      </option>
                    ))}
                    <option value={CUSTOM_SOCIAL_PLATFORM} className="bg-panel text-cream">
                      Custom…
                    </option>
                  </select>
                  {isCustom && (
                    <input
                      className="w-28 shrink-0 bg-transparent border border-line rounded-lg px-2 py-2 text-sm outline-none focus:border-silver transition-colors"
                      placeholder="Label"
                      maxLength={30}
                      value={row.label ?? ""}
                      onChange={(e) => update(i, { label: e.target.value })}
                    />
                  )}
                  <input
                    className="flex-1 min-w-0 bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-silver transition-colors"
                    placeholder="https://…"
                    value={row.url}
                    onChange={(e) => update(i, { url: e.target.value })}
                  />
                  <button
                    type="button"
                    onClick={() => remove(i)}
                    className="shrink-0 px-3 rounded-lg border border-line text-muted hover:text-down hover:border-down/50 transition-colors"
                    aria-label="Remove link"
                  >
                    ×
                  </button>
                </div>
                {isCustom && (
                  <div className="flex items-center gap-1.5 flex-wrap pl-0.5">
                    <span className="text-[10px] text-muted uppercase tracking-wide mr-1">Icon</span>
                    {CUSTOM_SOCIAL_ICON_IDS.map((iconId) => (
                      <button
                        key={iconId}
                        type="button"
                        onClick={() => update(i, { icon: iconId })}
                        className={`w-7 h-7 rounded-md border flex items-center justify-center transition-colors ${
                          row.icon === iconId ? "border-silver text-chrome bg-white/[0.06]" : "border-line text-muted hover:text-cream hover:border-cream/40"
                        }`}
                        aria-label={`Use ${iconId} icon`}
                      >
                        <CustomSocialIcon id={iconId as CustomSocialIconId} size={13} />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      <button
        type="button"
        onClick={add}
        className="text-xs font-bold uppercase tracking-wide border border-line rounded-full px-3 py-1.5 text-muted hover:text-chrome hover:border-silver transition-colors"
      >
        ＋ Add a link
      </button>
    </div>
  );
}

/// Drops incomplete rows the same way the token create page always has —
/// a blank URL, or a Custom row with no label, isn't a link worth saving.
export function cleanExtraSocials(rows: ExtraSocial[]): ExtraSocial[] {
  return rows
    .map((r) => ({ ...r, url: r.url.trim(), label: r.label?.trim() }))
    .filter((r) => r.url.length > 0 && (r.platform !== CUSTOM_SOCIAL_PLATFORM || !!r.label));
}
