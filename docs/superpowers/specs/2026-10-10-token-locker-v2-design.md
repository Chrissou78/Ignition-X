# TokenLocker V2 — design

Date: 2026-10-10. Branch: `ignitionx`. Status: approved in conversation, section by section.

## Why

The current locker (`contracts/TokenLocker.sol`, mainnet `0x6c4365dBBAdc7dd4148603Df027d1C1EdC0fE2EF`) can only
stake locked tokens into a **V1** `StakingPool`. It calls `weth()` and `pendingRewards()`, which `StakingPoolV2`
does not have, so a V2-staked lock would revert on unlock and strand the tokens. The site therefore locks V2
tokens as a plain hold (commit f4b5664). It also trusts whatever pool the first locker of a token supplies, so
someone could lock a few units into a fake "pool" first and every later lock of that token would be staked
into it.

TokenLocker V2 is one locker for every new lock: V1 and V2 tokens, plain and vesting locks, and V3 and V4
LP-position locks, staking into genuine V1 or V2 pools only.

## Decisions (from the conversation)

| Question | Decision |
|---|---|
| Scope | Every new lock, V1 and V2 tokens alike (option 1). |
| Fees | Same as today: `LOCK_FEE` 0.001 ETH per lock (one per vesting schedule) and `FEE_BPS` 10% of yield only, to the fee wallet. Constants, not settable. |
| LP locks | Uniswap V3 and V4 positions (option 2). |
| Architecture | One contract with built-in V1 and V2 pool support (option A): no plug-in adapters. |
| Existing locks | Stay in the current locker, untouched, still shown and managed by the site. |
| Audit | No external audit (operator's choice, as for V2). |

## 1. The contract

`TokenLockerV2`, a new standalone contract in the `v2/` Hardhat project (solc 0.8.26, Uniswap V4 packages).

- **Not upgradeable.** No proxy.
- **Owner: the Safe** `0x72388d2b7ABaC743107a3251C6652B9d49C215C4` via Ownable2Step (`renounceOwnership` disabled,
  as on V2). The owner's only power is `setFeeRecipient`. Nothing lets the owner move, pause or release locked
  funds or positions.
- **Immutables (constructor):** `v1Factory` (V1 `LaunchFactory`, for `stakingPoolOf`), `v2StakingImpl`
  (StakingPoolV2 implementation `0xfdf045aeC907f04E181890042C671af5781314a0`), `v2Factory`
  (`0xd3D4ba9673Dea4c871361a305455EE128486Da7e`), `weth`, `v3PositionManager`
  (`0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3`), `v4PositionManager`
  (`0x58daec3116aae6D93017bAAea7749052E8a04fA7`); `feeRecipient` initial value.
- **Kept from V1, same rules:** plain locks (`lock`); vesting schedules (`lockVesting`, 1–60 tranches, fixed
  interval, one fee); claim yield at any time (`claimRewards`); unlock after the date (`unlock`); per-schedule
  views (`getScheduleLockIds`, `getScheduleSummary`); `previewUnlock`; counts. Principal is never touched by any
  fee, and unlocking never depends on the staking pool behaving.

## 2. Staking and yield

### Pool selection (enforced on-chain)

A token's pool is fixed the first time a genuine one is found for it, and never changes after that. Locks made
while the token had no known pool (held plain) join the pool when it is wired: their principal is staked then,
so no one can block staking for a token by locking a few units with no pool first. Only a genuine pool can ever
be fixed:

- **V1 token:** the locker calls `ILaunchFactory(v1Factory).stakingPoolOf(token)` itself. A non-zero answer
  whose `stakingToken()` is the token is the pool (kind V1); a creator-fee launch answers zero and is a plain
  hold. The caller does not supply it (any `stakingPool` argument is ignored for a V1 token).
- **V2 token:** the caller passes `stakingPool`. Accepted only if
  1. its runtime code equals the EIP-1167 minimal-proxy bytecode for `v2StakingImpl` (compare `extcodehash`
     with the hash of that bytecode, computed once in the constructor), and
  2. `StakingPoolV2(pool).stakingToken() == token`, and `factory() == v2Factory`.
  Only the factory can initialise a clone, so a third-party clone has no staking token and fails (2).
- **Anything else** (zero address, a mismatch, a non-launch token): plain hold. A V2 pool that fails the
  checks reverts the lock with `NotOurPool` rather than silently holding, so the site never misreports.

### Reward currencies

Each token's pool record (`TokenPool`) stores its kind (`None`, `V1`, `V2`), the pool, the total locked, and
its reward currencies with a cumulative reward-per-locked-unit for each:

- **V1:** two currencies, WETH (`pool.weth()`) and the token itself (as today).
- **V2:** one currency, `pool.rewardCurrency()` (native ETH as address 0, or an ERC-20: USDG, cbBTC, a stock
  token, …).

Each lock stores, per currency, the reward-per-unit already paid to it (`paid[i]`) and owed-but-unpaid amounts.

### Harvest

On every `lock`, `lockVesting`, `claimRewards` and `unlock` for a token with a pool, the locker harvests:
balances of each reward currency are read, the pool's claim is called (`claim()` for V1; `claim()` for V2,
which pays the locker), and the difference credited per locked unit
(`rewardPerUnit[i] += received * 1e36 / totalLocked`, remainder carried as V2's pool does). Any revert in the
harvest (pool paused, `StakersPayoutPending`, a token transfer pause, out of gas) is caught and skipped for that
round; principal operations continue.

Native ETH is accepted by `receive()` only while the locker is inside a call to one of its pools (a transient
flag set around every `stake`, `unstake` and `claim` it makes); any other plain ETH transfer reverts.

### Paying out

On `claimRewards(lockId)` and `unlock(lockId)`, the lock owner receives, per currency, its share minus 10%,
and the fee wallet the 10%. Each payout leg is a call capped at `PAYOUT_GAS` (300,000 gas). An ERC-20 leg that
reverts, returns false or runs out of the cap is credited as owed (`RewardOwed`/`FeeOwed`) and withdrawn later
with `withdrawOwed`/`withdrawOwedFees`, which use uncapped SafeERC20 transfers. Native ETH is sent by a capped
call; if the recipient refuses it or needs more gas, the locker wraps that amount into WETH and transfers WETH
instead. A payout can never block an unlock.

Reward-currency balances are read with a capped `balanceOf` staticcall. If the read before the pool claim fails,
the harvest is skipped (`HarvestSkipped`) and the pool is not claimed. If the read after the claim fails, that
round's rewards stay in the locker unbooked (accepted residual; principal unaffected).

### Stake bookkeeping

The locker stakes the token's total locked into the one pool; per-lock shares are internal. `unlock` unstakes
exactly that lock's amount. Both V1 and V2 pools settle accrued rewards before an unstake, so unlocking forfeits
nothing earned. A V2 `stake` that reverts (`StakersPayoutPending`) makes that lock revert with the pool's reason
(the site simulates first and says so); it does not fall back to a plain hold, so a token's locks are never
split between staked and unstaked.

## 3. LP-position locks (V3 and V4)

- **Accepted position managers:** exactly `v3PositionManager` and `v4PositionManager` (immutables). Any other
  NFT contract is refused (`UnknownPositionManager`).
- **Lock:** `lockPosition(positionManager, tokenId, unlockTime)` pulls the NFT with `safeTransferFrom`
  (ERC721Receiver accepted only for the two managers), takes `LOCK_FEE`, records owner and unlock time. Nothing is
  staked.
- **Collect fees while locked:** `collectPositionFees(lockId, recipient)` by the lock owner only.
  - V3: `INonfungiblePositionManager.collect({tokenId, recipient, max, max})`.
  - V4: `IPositionManager.modifyLiquidities` with actions `DECREASE_LIQUIDITY(tokenId, 0, 0, 0, "")` then
    `TAKE_PAIR(currency0, currency1, recipient)`, the pool key from `getPoolAndPositionInfo(tokenId)`. Fees,
    native ETH included, go straight to `recipient`.
  - No yield fee on LP fees (as today). A V4 pool whose hook refuses the call fails collection with its reason;
    unlocking is unaffected.
- **Unlock:** after the date the owner gets the NFT back (`safeTransferFrom` to the owner).

## 4. Events and views

Events mirror V1's so the indexer change is small: `Locked`, `Unlocked`, `RewardsClaimed`,
`VestingScheduleCreated`, `PositionLocked`, `PositionUnlocked`, `PositionFeesCollected`, `FeeRecipientUpdated`,
plus `PoolSet(token, kind, pool)` the first time a token's pool is fixed. Reward events carry, per currency, the
currency address, the owner's amount and the fee. Views: `poolOf(token)` (kind, pool, currencies),
`pendingRewards(lockId)` (per currency, net of fee), `previewUnlock(lockId)`, lock and schedule getters, counts.

## 5. Site, indexer, deployment, tests

### Indexer and database

- Migration (additive; run by the operator): add `locker` (address) to `token_locks`, backfill existing rows with
  the current locker's address, change the unique key from `(chain_id, lock_id)` to
  `(chain_id, locker, lock_id)`; add `rewards_claimed` (jsonb, `{ "<currency address>": "<raw amount>" }`,
  owner's net amounts summed over `RewardsClaimed`/`Unlocked` events) so the page can show yield per currency
  without reading the chain.
- The indexer reads both lockers' events into the same table. Existing rows keep their meaning.

### Site (lock page)

- New plain, vesting and LP locks go to TokenLocker V2; the pool is chosen automatically (V1: by the contract;
  V2: the site passes the token's StakingPoolV2 from the launches row and the contract re-checks it).
- "My locks" and "All locks" list both lockers; claim and unlock are sent to the contract that holds each lock.
- Yield is shown in the currency the pool pays. Token pages' locked figures count both lockers.
- Every write is simulated before the wallet opens, receipts are awaited on the chain with a time limit, and
  locker errors are shown in words (as on the current lock page).

### Deployment

- A deploy script in `v2/scripts` from the deployer EOA (`MAINNET_PRIVATE_KEY`), recorded in a deployment record;
  then `transferOwnership(Safe)`; the Safe accepts in its Transaction Builder.
- Verified on robin.etherscan.io, Blockscout and Sourcify, built with the **production** build profile.
- No mainnet transaction without the operator's explicit go-ahead.

### Tests

- Unit tests (Hardhat, `v2/`) against real V1 `StakingPool` and V2 `StakingPoolV2` (with the real PoolManager the
  V2 suite already uses): yield in native ETH, USDG-like ERC-20 and V1 WETH+token; vesting; the fake-pool and
  foreign-clone refusals; a harvest that reverts never blocking unlock; the ETH-refused → WETH fallback; native
  ETH sent outside a harvest refused; V3 and V4 position locks with fee collection and unlock; fees exact
  (10% of yield, 0.001 ETH per lock or schedule).
- A mainnet-fork rehearsal: a BRACKETS lock staking into its V1 pool, a V2 lock on a live V2 launch's pool, a
  real V3 position and a real V4 position, through lock, harvest, claim and unlock.

## Out of scope

- Migrating locks from the current locker.
- Adapters or pool types other than V1 and V2 (a third kind means a new locker).
- Locking V2 launch liquidity (it is already locked in the hook for good).
- Changing fees after deployment.
