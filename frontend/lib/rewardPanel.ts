// The pure half of useLiveRewardTarget: which reward panel to render, given
// what the chain reads said. Kept free of wagmi so it can be tested directly.

export type LiveRewardMode = "staking" | "creator" | "unknown";

/** The decision both callers share: "pending" while the answer is still being
 *  read, otherwise which panel to render.
 *
 *  "pending" matters because an unsettled read looks exactly like "unknown",
 *  and the fallback for unknown is the creator panel — so rendering before the
 *  reads settle would flash the creator panel (and its claim button) on a
 *  project that has since been switched to stakers. `pending` lets a caller
 *  fold in loads of its own (the stake page's launch lookup).
 *
 *  Only once the reads HAVE settled and still prove nothing (a failed read, or
 *  a position that is not this token's) does the fallback apply: `ctoAt` says
 *  staking, and with no `ctoAt` the old vault-only behaviour. */
export function chooseRewardPanel(opts: {
  vault: unknown;
  mode: LiveRewardMode;
  loading: boolean;
  vaultLoading: boolean;
  ctoAt?: string | null;
  pending?: boolean;
}): "pending" | "creator" | "staking" {
  if (opts.vaultLoading || opts.pending) return "pending";
  // No vault at all: nothing else to wait for, it is a staking launch.
  if (!opts.vault) return "staking";
  if (opts.loading) return "pending";
  if (opts.mode === "creator") return "creator";
  if (opts.mode === "staking") return "staking";
  return opts.ctoAt ? "staking" : "creator";
}
