import { DEST } from "./v2/createParams";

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

// --- Ignition X V2 ----------------------------------------------------------
// A V2 launch has no FeeLocker position and no V1 staking pool or vault, so none of the logic above applies to it
// and a V2 row must never reach it (it would read `position_id` null). V2 rows are routed here instead, from the
// row's own fee destinations (IIgnitionXHook.Dest) rather than from chain reads, because a V2 launch can pay one
// share to stakers and the other to the creator at once.

export type V2RewardPanel = "v2-staking" | "v2-creator";

/** The row fields the V2 routing reads. A V1 row has version 1 (or no version column yet) and routes nowhere. */
export interface V2RoutingRow {
  version?: 1 | 2 | null;
  creator: string;
  base_dest?: number | null;
  tax_dest?: number | null;
  staking_pool_address?: string | null;
  creator_vault_address?: string | null;
}

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const hasAddress = (a: string | null | undefined) => !!a && a.toLowerCase() !== ZERO_ADDRESS;

export const isV2Row = (row: { version?: 1 | 2 | null } | null | undefined) => row?.version === 2;

/** Which V2 reward panels a launch gets, in display order. Empty for a V1 row. `vaultCreator` is the vault's
 *  on-chain creator when known: the creator can hand the vault to another wallet, after which the indexed
 *  `creator` is no longer the one who can claim. `creatorFunds` says the vault holds a claimable balance or the
 *  escrow has fees booked for the Creator: after a community takeover the destinations no longer name the Creator,
 *  but fees booked to it before the takeover are still its to claim, so the holder keeps the claim panel while
 *  there is anything to claim (the same idea as V1's LegacyVaultNote). */
export function chooseV2RewardPanels(opts: { row: V2RoutingRow; wallet?: string | null; vaultCreator?: string | null; creatorFunds?: boolean }): V2RewardPanel[] {
  const { row, wallet, vaultCreator, creatorFunds } = opts;
  if (!isV2Row(row)) return [];
  const panels: V2RewardPanel[] = [];
  const dests = [row.base_dest ?? DEST.Stakers, row.tax_dest ?? DEST.Creator];
  if (dests.includes(DEST.Stakers) && hasAddress(row.staking_pool_address)) panels.push("v2-staking");
  if ((dests.includes(DEST.Creator) || creatorFunds) && hasAddress(row.creator_vault_address) && wallet) {
    const holder = vaultCreator ?? row.creator;
    if (holder.toLowerCase() === wallet.toLowerCase()) panels.push("v2-creator");
  }
  return panels;
}
