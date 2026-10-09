// The fee-mode pill and the CTO tag, styled like the Dex Paid badge so the
// three read as one set of facts about the token: on the main-page cards they
// stack under the logo; in the token header they sit side by side.
import { Coins, Users, Flag, Flame } from "lucide-react";
import { feeModePill, ctoTag, type FeeMode } from "@/lib/feeModePill";

const TONE = {
  ignite: "text-ignite border-ignite/45 bg-ignite/[0.08]",
  silver: "text-silver border-silver/45 bg-silver/[0.08]",
  gold: "text-award-gold border-award-gold/50 bg-award-gold/[0.10]",
} as const;

function Tag({ tone, title, size, icon: Icon, label }: { tone: keyof typeof TONE; title: string; size: "sm" | "md"; icon: typeof Coins; label: string }) {
  return size === "sm" ? (
    <span className={`inline-flex items-center justify-center gap-0.5 text-[9.5px] font-bold uppercase tracking-wide border rounded-md px-1 py-[1px] w-full ${TONE[tone]}`} title={title}>
      <Icon size={9} /> {label}
    </span>
  ) : (
    <span className={`inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide border rounded-full px-2.5 py-1 ${TONE[tone]}`} title={title}>
      <Icon size={12} /> {label}
    </span>
  );
}

export function FeeModePill({ feeMode, size = "sm" }: { feeMode: FeeMode | null | undefined; size?: "sm" | "md" }) {
  const pill = feeModePill(feeMode);
  if (!pill) return null;
  return <Tag tone={pill.tone} title={pill.title} size={size} icon={pill.label === "Stakers" ? Users : pill.label === "Burn" ? Flame : Coins} label={pill.label} />;
}

export function CtoTag({ ctoAt, ctoReason, size = "sm" }: { ctoAt: string | null | undefined; ctoReason: string | null | undefined; size?: "sm" | "md" }) {
  const tag = ctoTag(ctoAt, ctoReason);
  if (!tag) return null;
  return <Tag tone="gold" title={tag.title} size={size} icon={Flag} label={tag.label} />;
}
