// What the fee-mode pill and the CTO tag say for a launch. They are two
// separate facts and shown separately: where the fees go, and whether the
// community took the project over (after which the fees go to stakers).
//
// "burn" exists for Ignition X V2 only: a V2 launch can send its base fee share to a buy-back and burn, which a
// V1 launch cannot, and the launches table's fee_mode column only allows stakers and creator.
export type FeeMode = "stakers" | "creator" | "burn";

export function feeModePill(
  feeMode: FeeMode | null | undefined
): { label: "Stakers" | "Creator" | "Burn"; tone: "ignite" | "silver"; title: string } | null {
  if (feeMode === "stakers") return { label: "Stakers", tone: "ignite", title: "Trading fees pay holders who stake this token." };
  if (feeMode === "creator") return { label: "Creator", tone: "silver", title: "Trading fees go to the creator's wallet." };
  if (feeMode === "burn") return { label: "Burn", tone: "silver", title: "Trading fees buy this token back and burn it." };
  return null;
}

// What a launch's pill says. A V2 launch's destination is its base_dest (the Dest enum: 0 Stakers, 1 Creator,
// 2 Burn; it follows a community takeover, which the indexer rewrites to Stakers), because fee_mode is null for
// a Burn launch. A V1 launch keeps using fee_mode exactly as before.
export function launchFeeMode(row: { version?: number | null; base_dest?: number | null; fee_mode?: FeeMode | null }): FeeMode | null {
  if (row.version === 2) {
    if (row.base_dest === 0) return "stakers";
    if (row.base_dest === 1) return "creator";
    if (row.base_dest === 2) return "burn";
    return null;
  }
  return row.fee_mode ?? null;
}

export function ctoTag(ctoAt: string | null | undefined, ctoReason: string | null | undefined): { label: "CTO"; title: string } | null {
  if (!ctoAt) return null;
  const date = new Date(ctoAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  return { label: "CTO", title: `Community takeover on ${date}: ${ctoReason ?? ""}. Fees now go to stakers.` };
}
