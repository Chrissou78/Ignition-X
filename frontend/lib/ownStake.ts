// lib/ownStake.ts — the stake page's per-project summary (wallet balance, "Staked" badge, "+N staked") right after
// the wallet's own stake or unstake, before the indexer has written it.
//
// The staking panels already read the position from the chain and refresh it once the receipt confirms; the
// summary rows above them come from the database (get_wallet_holdings via useWalletProfile), which trails the
// chain by a minute or two. After a stake or unstake the panel stores the position it just read from the chain,
// and the page shows it on that project's row until the indexed row agrees (both figures), or for at most
// OWN_STAKE_TTL_MS. Pure functions only, so they can be tested with fixtures.

/** A wallet's position in one token's staking pool, read from the chain right after its own stake or unstake. */
export type OwnStakePosition = { wallet: string; balance: number; staked: number; at: number };

export const OWN_STAKE_TTL_MS = 10 * 60_000;

const close = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));

/**
 * The indexed holdings with each project's balance and staked amount replaced by the connected wallet's own
 * chain read, where one is recent and the indexed row does not show it yet. `own` is keyed by lower-cased token
 * address. Rows are never added or removed: a stake or unstake only moves tokens between the two figures.
 */
export function patchOwnStakePositions<T extends { token_address: string; balance: number; staked: number }>(
  rows: T[],
  own: Record<string, OwnStakePosition>,
  wallet: string | undefined,
  nowMs = Date.now(),
): T[] {
  if (!wallet) return rows;
  let changed = false;
  const out = rows.map((r) => {
    const o = own[r.token_address.toLowerCase()];
    if (!o || o.wallet.toLowerCase() !== wallet.toLowerCase() || nowMs - o.at > OWN_STAKE_TTL_MS) return r;
    if (close(o.balance, r.balance) && close(o.staked, r.staked)) return r;
    changed = true;
    return { ...r, balance: o.balance, staked: o.staked };
  });
  return changed ? out : rows;
}
