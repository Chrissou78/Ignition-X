// The equality filters every history query applies, built in one place so each is scoped to the page's chain.
// `chainRowId` is the chains-table id (see lib/chainRowId.ts), which is what every `chain_id` column holds, not
// the EVM chain id. A query is passed to PostgREST with `.match(filter)`, which adds one `eq` per key.
//
// A launch id is already unique across chains, so the chain filter does not change what a page shows today; it
// keeps a row of another chain out if a launch id is ever reused or a pool address is shared.

export type HistoryFilter = Record<string, string | number | boolean>;

/** The chains-table id, or an error: a history query without it must not run unscoped. */
export function requireChainRowId(chainRowId: number | undefined, slug: string): number {
  if (chainRowId === undefined) throw new Error(`No chains row for "${slug}", so its history cannot be read`);
  return chainRowId;
}

/** A launch's trades. Router-internal fee liquidations are the platform selling its fee cut, not trades. */
export function swapsFilter(chainRowId: number, launchId: number): HistoryFilter {
  return { chain_id: chainRowId, launch_id: launchId, is_fee_liquidation: false };
}

/** A pool's swaps, for the price series. NOTE: the indexer stores pool_address checksummed (indexer.ts getAddress), so
 *  this lowercase eq matches nothing and the swap chart falls back to GeckoTerminal. Known, pre-existing; fixing it
 *  needs case-insensitive matching plus a newest-first limit (PostgREST caps rows), tracked separately. */
export function swapsByPoolFilter(chainRowId: number, poolAddress: string): HistoryFilter {
  return { chain_id: chainRowId, pool_address: poolAddress.toLowerCase() };
}

export function burnsFilter(chainRowId: number, launchId: number): HistoryFilter {
  return { chain_id: chainRowId, launch_id: launchId };
}

export function candlesFilter(chainRowId: number, launchId: number, interval: string): HistoryFilter {
  return { chain_id: chainRowId, launch_id: launchId, interval };
}

/** A launch's staking reward events; `dest` is set for V2, which also keeps the creator vault's payouts apart. */
export function rewardEventsFilter(chainRowId: number, launchId: number, dest?: number): HistoryFilter {
  return dest === undefined ? { chain_id: chainRowId, launch_id: launchId } : { chain_id: chainRowId, launch_id: launchId, dest };
}

/** The chain an admin list is narrowed to. Nothing, "" or "all" means every chain; any other value must be a live
 *  chain's slug, so an arbitrary string never reaches a query. */
export function parseAdminChainSlug(input: unknown, liveSlugs: readonly string[]): { ok: true; slug: string | undefined } | { ok: false } {
  if (input === undefined || input === null || input === "" || input === "all") return { ok: true, slug: undefined };
  if (typeof input === "string" && liveSlugs.includes(input)) return { ok: true, slug: input };
  return { ok: false };
}
