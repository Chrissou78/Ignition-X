# Own-action overlays: report

Branch `ignitionx`, 2026-10-12. Requirement: whoever made an action sees its result as soon as the transaction confirms, without waiting for the indexer (about 1 to 1.5 minutes behind Robinhood Chain 4663). Everyone else keeps waiting for the indexer.

All overlays follow the lock page's `unlockedHere` pattern:

- They are built from the receipt, or from a chain read made right after it.
- They live only in this browser session: component state, or the react-query cache under client-only `["ownActivity", …]` keys. Nothing is ever written to the database.
- They are scoped to the connected wallet that made the action.
- They are dropped by key as soon as the indexed row exists, so nothing is ever shown twice.

## Commits

| Commit | Scope |
|---|---|
| `b69e25c` | 1. New lock shows under My locks |
| `08ae54a` | 2. Own trade shows on the token page (trades list and holders) |
| `27a26f7` | 3. Just-launched V2 token page |
| `0297eec` | 4. Stake page summary rows after your own stake or unstake |

(`80e553a`, between them, is the indexer agent's commit, not part of this work.) Nothing was pushed. Nothing under `types/ethers-contracts/**`, `frontend/tsconfig.tsbuildinfo`, `.superpowers/**`, `frontend/.env.local`, `indexer/` or `v2/contracts` was staged.

## 1. New lock: My locks (lock page)

- **`frontend/lib/ownLocks.ts`** (new):
  - `locksFromReceipt(receipt, { locker, abi })` decodes `Locked` and `VestingScheduleCreated` from the receipt's logs, keeping only logs from the locker that was called. It uses the locker's own ABI: `tokenLockerAbi` for V1, `v2Abis.tokenLockerV2` for V2.
  - It builds `TokenLockRow`s with the same values the indexer writes: locker, lock_id, token, owner, amount, unlock_time, staking pool (zero becomes null), tx hash and block.
  - Vesting: tranche *i* is the *i*-th `Locked` before `VestingScheduleCreated`. That is the order `_recordLock` emits them and the order `getScheduleLockIds` returns, which is what the indexer tags `schedule_index` from. The rows get `schedule_id` / `schedule_index` from it.
  - Synthetic rows get a negative `id`, so no database id can collide with them.
  - `mergeOwnLocks(indexed, own, owner)` adds only the connected owner's own locks. It drops any whose `(locker, lock_id)` the query already returned (comparison ignores case), puts them newest first, and dedupes repeats.
  - `lockKey` moved here from the page.
- **`frontend/app/[chain]/lock/page.tsx`**:
  - `handleLock` (V1 and V2, single and vesting) stores `locksFromReceipt(r, …)` in `lockedHere` once the receipt is `success`.
  - `myLocks = mergeOwnLocks(query, lockedHere, sender)`, then the existing `unlockedHere` overlay is applied on top. So unlocking a lock that is not indexed yet also shows as withdrawn.
  - My locks rows are keyed by `lockKey`, so a row is not remounted when the real row replaces the synthetic one.
  - The existing approval flow, simulate-before-wallet, receipt timeout and the decimals placeholder are unchanged.
- **`frontend/lib/tokenLockerApi.ts`**: `lock_block_number` added to `TokenLockRow`. The DB already returns it through `select *`.
- **LP / position locks (`NFTLockPanel`)**: left alone. They are read from the chain (`getNFTLockCount` / `getPositionLockCount`, then `nftLocks` / `positionLocks`) and already refetched after each action.

## 2. Own trade: token page

**Pure helpers in `frontend/lib/ownTrades.ts`:**

- `v2TradeFromReceipt`:
  - Takes the PoolManager `Swap` for this launch's pool id, skipping the fee escrow's buy-back swap and swaps of other pools.
  - Takes the hook's `FeeTaken` and summed `SnipeTaxTaken` for the same id.
  - Builds the row the indexer's `swapRow` would write, then reads it through the page's own `mapV2Swap`, so the overlay shows exactly what the indexed row will.
  - `volume_eth` is known only for an ETH or WETH pair.
- `v1TradeFromReceipt`:
  - Takes the V3 pool `Swap` whose |amount| equals PlatformFeeRouterV2 `SwapExecuted.grossOut`, the same match the indexer makes. This skips the router's fee-liquidation swap.
  - Fallback: the first pool `Swap` that moved the token in the trade's direction.
- `mergeOwnTrades(indexed, own, wallet)`:
  - Adds only the connected wallet's own trades.
  - Drops one once the indexed list has a non-burn row with the same tx hash, ignoring case. This is stricter than hash plus log index: it holds even if the indexer picked another log of the same tx. A page trade is one swap of this token per tx.
  - Dedupes repeats and keeps chain order (`compareTradesDesc`).
- `patchOwnHolding(holders, own, wallet, limit, supply)`:
  - Puts the wallet's chain balance, read after its trade, into the holders list. It re-ranks, cuts to `limit`, and removes the row if the balance is zero.
  - It stops applying once the indexed amount matches, or after 10 minutes.

**Session store, `frontend/hooks/useOwnActivity.ts`** (new):

- Uses the react-query cache under `["ownActivity", …]`. Those queries are `enabled: false`, `staleTime` / `gcTime` Infinity, and set by `setQueryDefaults`, so nothing is ever fetched or garbage-collected.
- Entries are keyed by token address, not launch id, so a trade made while a just-launched token is still being indexed is still shown after the switch.
- `useTradesWithOwn` and `useHoldersWithOwn` do the merging.
- `refreshBalanceReads` invalidates every wagmi `balance` query, every `readContract` `balanceOf`, and every `readContracts` batch containing a `balanceOf`. So every wallet balance on the page is re-read after the trade: the panel balance, the V2 staking panel's wallet balance, and so on.

**Wiring:**

- **`components/v2/V2BuySellPanel.tsx`**: after `swap.buy/sell` returns a hash (single tx or EIP-5792 batch), `recordTrade(hash)`:
  - waits for the receipt with a 30 s timeout (already mined, but this covers an RPC node one block behind);
  - builds the trade;
  - reads `balanceOf`;
  - records both and refreshes balances.

  Each read is separate and best effort, so a failed balance read does not lose the trade. `useV2Swap` / `useV2Tx` are untouched: exact approvals, Permit2, `canBatch` / `sendBatch` and simulate-before-wallet are all as before.
- **`components/token/BuySellPanel.tsx`** (V1): in the existing `swapSucceeded` effect, the receipt from `useWaitForTransactionReceipt` gives the trade, then the balance is read and both are recorded.
- **`TradesTable`, `TokenTabs`, `HoldersList`, `TopHoldersMini`** take an optional `tokenAddress` and merge. It is passed from `V2TokenView` and the V1 page.

**What the token page reads from the DB:**

| Data | Source | After your own trade |
|---|---|---|
| Trades list | `swaps` + `token_burns` | overlay |
| Holders (tab + top-5) | `get_token_holders` RPC on `token_balances` | overlay (your row) |
| Your wallet balance | chain | re-read now |
| Candles / chart | `candles` | **indexer** |
| 24h change / volume | `candles` | **indexer** |
| V1 market cap | chain | already live |
| V2 market cap | live pool for an ETH pair; candle for a non-ETH pair | ETH pair live, non-ETH pair **indexer** |
| V2 graduation bar | `launches.eth_collected_running`; the panel already invalidates the token query | **indexer** |
| Snipe / whitelist safety data | `swaps` / `launch_whitelist` | **indexer** |

## 3. Just-launched V2 token page

**How the page loads:** it is a client component. `useToken` → `getToken` → Supabase `launches` row. Its `version` picks `V2TokenView` or the V1 body. `V2TokenView` was already built to accept a row whose id is ≤ 0: every database-backed part (candles, trades, holders, safety, staking APY) keys off `row.id > 0`.

**The launched pop-up** (`LaunchedModal`, in `V2CreateForm`):

- The redirect and its link now go to the token page with `?launched=<createToken tx hash>`.
- The address and page link shown and copied stay clean (new `openHref` prop), so the creator never shares the parameter.
- A full page load is needed anyway, because create may run on a subdomain. The parameter carries no personal data, only a public tx hash.

**`frontend/lib/v2/justLaunched.ts`** (new, pure):

- `launchedTxFromSearch` / `withLaunchedTx` handle the parameter.
- `findLaunchedEvent` takes the factory's `TokenLaunchedV2` for this token from the receipt. It must come from this chain's factory and match the token.
- `launchRowFromEvent` builds the indexer's `launchRow` field for field, with id 0.
- `pairInfo` takes the pair's symbol and decimals from the deployment list.

**`frontend/components/v2/JustLaunchedV2.tsx`** (new): fetches and renders the rebuilt row.

- Reads, all from the chain:
  - the receipt (`waitForTransactionReceipt`);
  - the block, for the launch timestamp, which drives the snipe clock and `stealth_until`;
  - the token's `name()` / `symbol()`;
  - `hook.poolKey(id).tickSpacing`;
  - the pair's symbol/decimals if it is not in the deployment list, so they are never guessed.
- `checkedPoolKey` still refuses a swap whose key does not hash to the pool id.
- Renders `<V2TokenView row indexing />`. In `indexing` mode the header (name, symbol, logo from on-chain `getTokenInfo`), price, market cap, buy/sell panel, reward panels and safety panel work as normal. The chart, trades/holders/chat/burns tabs and top holders are replaced by an "Indexing…" note.

**Switch-over:**

- `TokenDetailPage` reads the parameter after mount; it uses `window.location`, because `useSearchParams` would need a Suspense boundary.
- `useToken(…, { pollWhileMissing })` polls every 4 s while the row is null.
- The page renders `JustLaunchedV2Page` while `token === null` and the param is set, and switches to the normal V2 view on its own once the row arrives.
- Without the parameter, or with V2 disabled, behaviour is unchanged.

**V1 launches:** not covered. V1 create is replaced by V2 wherever V2 is enabled, and 4663 has V2 enabled.

## 4. Staking

Findings:

- Every per-wallet figure inside the staking panels comes from the chain, for both V1 (`StakingPanel`) and V2 (`V2StakingPanel` through `useV2Staking`). That covers staked, available, pending/earned, wallet balance and vault claimable, and each is already refetched after the receipt.
- The stake page's summary rows come from the DB: the row balance, the "Staked" badge and "+N staked", via `useWalletProfile` → `get_wallet_holdings` (`token_balances` + `staked_balances`). Before this work they relied only on timed `refetch()` retries, up to 60 s for V2 and 120 s for V1.

Change:

- **`lib/ownStake.ts`**: `patchOwnStakePositions` replaces a row's balance and staked amount with the wallet's own chain read until the indexed row agrees on both figures, or for at most 10 minutes. Waiting for both also covers the V1 indexer writing transfers before stakes.
- **V1 `StakingPanel.refetchAll`**: stores the re-read `userInfo[0]` and `balanceOf`. This runs after stake, unstake, claim and convert.
- **V2 `useV2Staking`**: reads `stakingPool.balanceOf` and `token.balanceOf` after stake and unstake. This also covers a stake made from the token page.
- **Stake page**: `useHoldingsWithOwnStake(invested)`.

## Still indexer-dependent

- Chart candles, 1h/24h change, 24h volume, the V2 graduation bar, the V2 market cap for non-ETH pairs, and the snipe/whitelist safety stats.
- A V2 trade in a non-ETH pair (USDG, cbBTC): the overlay row has its pair amount, but its ETH value and USD price show "—" until indexed, because that needs the indexer's ETH price at that block.
- Lists that are not "mine":
  - other wallets' trades and locks;
  - All locks (which deliberately leaves out your own);
  - home and launchpad lists;
  - "Projects you've created" on the stake page for a token you just launched;
  - a stake-page holding row for a token you bought but that is not indexed yet. Rows are patched, not added.
- A plain visit to a just-launched token's page without `?launched=` (anyone but the creator's redirect).
- Overlays survive client-side navigation but not a full reload, since they are react-query or component state. The just-launched view is the exception: it is rebuilt from the URL parameter.

## Tests

New standalone scripts, following the existing `npx tsx <file>.test.mts` convention. The fixtures are encoded with the real ABIs.

```
lib/ownLocks.test.mts         22 ok, 0 fail  ALL PASS
lib/ownTrades.test.mts        33 ok, 0 fail  ALL PASS
lib/v2/justLaunched.test.mts  13 ok, 0 fail  ALL PASS
lib/ownStake.test.mts         11 ok, 0 fail  ALL PASS
(regression) lib/v2/tokenPage.test.mts  "All V2 token page checks passed."
(regression) lib/chainOrder.test.mts    22 ok "All chain-order checks passed."
cd frontend && npx tsc --noEmit -p . ; echo EXIT=$?   ->  EXIT=0
```

What the tests cover:

- **Locks**: V1 single lock, and a V2 three-part vesting with schedule tags, the remainder in the last tranche, and a foreign log ignored. Merge rules: owner only, dedupe when the indexed locker is lower-cased, the same lock_id on the other locker counts as distinct, and a double add is listed once.
- **V2 trades**: the buy, the sniped buy alongside an escrow buy-back and a foreign pool, and the sell are each compared against `mapV2Swap` of preview-fixture launch A, the indexer's own output.
- **V1 trades**: the `SwapExecuted` match versus the fee liquidation, and the fallback.
- **Trade merge**: wallet scope, hash dedupe, a burn in the same tx, chain order.
- **Holder patch**: re-rank, caught up, TTL, sold out, top-N cut.
- **Launch row**: rebuilt from `TokenLaunchedV2` and compared column by column with fixture launch A, which is the indexer's `launchRow` output.

Live checks against mainnet 4663 and the production DB, run as throwaway scripts and deleted afterwards:

- The rebuilt row for the one V2 launch ("test", ETH pair) matches its indexed `launches` row on every column.
- All 3 of its V2 trades rebuilt from their receipts match the indexed swaps: type, log index, token, pair and ETH amounts.
- 6 recent V1 trades match: type, log index, token amount.
- Recent locks match, including a 10-part V2 vesting schedule. The only difference was a V1 `amount` that the DB returns as a lossy JS number; that is a DB numeric-to-JSON detail, and it does not affect the `(locker, lock_id)` dedupe.

Dev server (`ignitionx-frontend-v2`):

- The just-launched view was rendered by temporarily forcing it for the indexed "test" token; the hack was reverted before the commit. It showed the header with logo, price, market cap, buy/sell, reward and safety panels, and the "Indexing…" note.
- The same URL without the force shows the normal indexed view with 4 trades.
- The lock, stake and token pages load without new console errors.
- No wallet transaction was possible, so the receipt-to-overlay paths are covered by the fixtures and the live receipt checks above.

## Concerns / notes

1. **V1 vesting tags in the indexer (existing indexer bug, not touched):** `indexer/src/indexer.ts` §9 handles V1 `VestingScheduleCreated` (the schedule update) *before* upserting that pass's `Locked` rows. When both land in the same pass, the update matches no rows, so V1 tranches can stay untagged. Once the indexed rows replace the overlay, such a schedule would show as separate locks. V2 is unaffected (log order). New locks go to V2 when it is configured.
2. **Smart-account batches:** the indexer sets a V2 trade's `wallet` to `tx.from`, while the overlay uses the connected account. For a 4337 bundle these differ. Dedupe is by tx hash, so there is no duplicate, but the wallet column changes when the indexed row lands.
3. **Pre-existing console error on every page**, including ones not touched here: "Cannot update a component (ConnectModal) while rendering a different component (Hydrate)".
4. **Pre-existing issues spotted while reading, not fixed (out of scope):**
   - V1 `StakingPanel` calls `refetchAllowance()` on every render after an approve, because `approveHash` is never reset.
   - V1 `StakingPanel` runs its success handlers (refetches, `setTimeout`s) during render.
   - `RewardPanel` does not pass `nftTokenId` / `positionId` / `projectTokenIsToken0` to `CreatorFeePanel` on the stake page, so its "earned, not yet collected" row never shows there.
5. **Holder overlay and stake-page numbers assume 18 decimals**, the same as the existing hooks (`balance / 1e18`). All launch tokens are 18-decimal.

## Review fixes (2026-10-12)

- **B1, an overlay can no longer overwrite correct indexed numbers.**
  - Post-action balances are read at the receipt's block (`blockNumber: receipt.blockNumber`), never "latest": V2
    and V1 buy/sell panels, `useV2Staking` (the receipt is read by hash after the send), and V1 `StakingPanel`
    (explicit reads at the stake/unstake/claim receipt's block; its wagmi refetches still refresh the panel).
  - Every entry carries its tx hash and block: trades already did, and holdings and stake positions now do too.
  - Entries are retired for good once the indexed data has caught up. That is when any of these holds: the indexed
    value agreed once (holding, stake), the tx is in the indexed trades (trade, holding), or the indexed trades
    contain a trade from the entry's block or later (trade, holding). The lists write `retired: true` into the
    session store, so a retired entry never comes back, even after the indexed list stops showing the row. No
    indexer block cursor is read client-side, so for stakes the block rule has nothing to work with and only
    "agreed once" and the TTL apply.
  - A later action's entry replaces an earlier one's. An earlier or the same action's never does: a late read, or
    the same receipt recorded twice, cannot undo a newer entry or a retirement.
  - Tests: a stale read equal to the old value retires at once and the correct indexed number then stands; later
    vs earlier overwrite; same-tx re-record keeps the retirement; retirement by tx and by block; and a retired trade
    is never listed (`ownTrades.test.mts`, `ownStake.test.mts`). One existing check changed meaning: an own trade
    older than the newest indexed trade is now not listed, because the indexer has passed its block.
- **B2.** `v1TradeFromReceipt` decodes `Swap` only from the launch's `pool_address`, which the token page now passes
  to `BuySellPanel`, and `SwapExecuted` only from the chain's `platformFeeRouterV2Address`, as the indexer does.
  Without a pool address, no trade overlay is built. Tests cover a foreign pool's Swap, a foreign SwapExecuted, and
  no own-pool Swap.
- **B3.** `JustLaunchedV2` uses `getTransactionReceipt` (retried 3 times, 2 s apart) for the `?launched=` hash, so an
  arbitrary hash in the URL cannot hold the page open. `useToken`'s `pollWhileMissing` stops after 10 minutes
  (`MISSING_POLL_MAX_MS`).
- **B4, chain scoping.** Own-activity keys are `["ownActivity", chainId, …]` (trades, holding, stake positions).
  The numeric chain id is used rather than the slug because every writer has it: the V2 chain config has no slug.
  On the lock page, `lockedHere` and `unlockedHere` are kept per chain slug. Synthetic lock rows carry the chain's
  database id (`chains.id`, read once per chain through `getChainDbId` and cached), not 0.

Verification: `npx tsc --noEmit -p .` exit 0; `ownTrades.test.mts` 58 ok, `ownStake.test.mts` 23 ok,
`ownLocks.test.mts` 23 ok (all pass); `justLaunched`, `tokenPage` and `chainOrder` regressions pass. On the dev
server (`ignitionx-frontend-v2`), the lock, stake, V2 token ("test") and V1 token (MSIMP) pages render their indexed
data. The only console errors are the existing ConnectModal/Hydrate warning and errors from injected scripts. As
before, no wallet transaction was possible, so the receipt paths are covered by the fixtures.
