// lib/ownStake.ts — the stake page's per-project summary (wallet balance, "Staked" badge, "+N staked") right after
// the wallet's own stake or unstake, before the indexer has written it.
//
// The staking panels already read the position from the chain and refresh it once the receipt confirms; the
// summary rows above them come from the database (get_wallet_holdings via useWalletProfile), which trails the
// chain by a minute or two. After a stake or unstake the panel stores the position it read from the chain at the
// receipt's block, and the page shows it on that project's row until the indexed row agrees (both figures) once,
// after which the entry is retired for good (hooks/useOwnActivity.ts writes the retirement), or for at most
// OWN_STAKE_TTL_MS. A later action's position replaces an earlier one's, never the reverse. Pure functions only,
// so they can be tested with fixtures.

/**
 * A wallet's position in one token's staking pool, read from the chain at the block of its own stake or unstake
 * (`blockNumber`, the receipt's), with that transaction's hash.
 */
export type OwnStakePosition = {
  wallet: string;
  balance: number;
  staked: number;
  at: number;
  txHash: string;
  blockNumber: string;
  retired?: boolean;
};

export const OWN_STAKE_TTL_MS = 10 * 60_000;

const close = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));
const lc = (s: string) => s.toLowerCase();

/** The position to keep: a later action's replaces an earlier one's; an earlier or the same action's never does. */
export function nextOwnStake(old: OwnStakePosition | undefined, next: OwnStakePosition): OwnStakePosition {
  if (!old) return next;
  if (lc(old.txHash) === lc(next.txHash)) return old;
  try {
    if (BigInt(next.blockNumber) < BigInt(old.blockNumber)) return old;
  } catch {}
  return next;
}

/** The lower-cased token addresses whose live (not retired) position the indexed rows now agree with. */
export function stakeEntriesCaughtUp<T extends { token_address: string; balance: number; staked: number }>(
  rows: T[],
  own: Record<string, OwnStakePosition>,
  wallet: string | undefined,
): string[] {
  if (!wallet) return [];
  const out: string[] = [];
  for (const r of rows) {
    const key = lc(r.token_address);
    const o = own[key];
    if (o && !o.retired && lc(o.wallet) === lc(wallet) && close(o.balance, r.balance) && close(o.staked, r.staked)) out.push(key);
  }
  return out;
}

/** The store with these entries retired; the same object when none changes. */
export function retireStakeEntries(own: Record<string, OwnStakePosition>, keys: string[]): Record<string, OwnStakePosition> {
  const live = keys.filter((k) => own[k] && !own[k].retired);
  if (live.length === 0) return own;
  const out = { ...own };
  for (const k of live) out[k] = { ...out[k], retired: true };
  return out;
}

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
    if (!o || o.retired || o.wallet.toLowerCase() !== wallet.toLowerCase() || nowMs - o.at > OWN_STAKE_TTL_MS) return r;
    if (close(o.balance, r.balance) && close(o.staked, r.staked)) return r;
    changed = true;
    return { ...r, balance: o.balance, staked: o.staked };
  });
  return changed ? out : rows;
}
