// What the fee-mode pill and the CTO tag say for a launch. They are two
// separate facts and shown separately: where the fees go, and whether the
// community took the project over (after which the fees go to stakers).
export type FeeMode = "stakers" | "creator";

export function feeModePill(
  feeMode: FeeMode | null | undefined
): { label: "Stakers" | "Creator"; tone: "ignite" | "silver"; title: string } | null {
  if (feeMode === "stakers") return { label: "Stakers", tone: "ignite", title: "Trading fees pay holders who stake this token." };
  if (feeMode === "creator") return { label: "Creator", tone: "silver", title: "Trading fees go to the creator's wallet." };
  return null;
}

export function ctoTag(ctoAt: string | null | undefined, ctoReason: string | null | undefined): { label: "CTO"; title: string } | null {
  if (!ctoAt) return null;
  const date = new Date(ctoAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  return { label: "CTO", title: `Community takeover on ${date}: ${ctoReason ?? ""}. Fees now go to stakers.` };
}
