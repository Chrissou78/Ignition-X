# StakingRewardInjector — permissionless bonus rewards for deployed staking pools

**Date:** 2026-08-12
**Status:** SUPERSEDED by `2026-08-12-staking-boost-distributor-design.md`

> Not built. This design needed each pool's ownership moved off the
> LaunchFactory, and the decision was to leave deployed pools untouched — the
> boost distributor runs alongside the pool instead. Kept because the
> investigation below is the record of *why* the direct paths are closed, and
> because the `setStakingPoolFeeder` note is worth revisiting whenever
> LaunchFactory is next redeployed: a future factory version could support
> injection natively with no ownership transfer at all.

## Problem

We want to top up an already-deployed `StakingPool` with extra rewards — beyond
the Uniswap LP fees FeeLocker forwards — and have stakers receive them through
the claim button they already use. The pools are deployed and not upgradeable.

## Why the obvious paths don't work

Established by reading the deployed contracts, not assumed:

- **The injection function already exists.** `StakingPool.notifyReward(wethAmount, tokenAmount)`
  (`contracts/StakingPool.sol:170`) pulls funds from the caller via
  `safeTransferFrom` and credits `wethPerTokenStored` / `tokenPerTokenStored` —
  the same accumulators `claim()` and `pendingRewards()` read. Anything routed
  through it needs no UI aggregation and no second claim path.
- **But it is `onlyFeeder`, and the only feeder is FeeLocker.** `initialize`
  sets `isFeeder[_feeLocker] = true` (`contracts/StakingPool.sol:127`) and
  nothing else is ever added.
- **`setFeeder` is `onlyOwner`, and the owner is the LaunchFactory.**
  `LaunchFactory` passes `address(this)` as the pool owner
  (`contracts/LaunchFactory.sol:213`). Its only staking pass-throughs are
  `setStakingPoolTreasury` and `setStakingPoolTokenSplit` — there is no
  `setStakingPoolFeeder`, and LaunchFactory is not a proxy, so one cannot be
  added to the deployed instance.
- **Donating to FeeLocker does nothing.** `collectAndDistribute` distributes
  strictly the amounts returned by `positionManager.collect()`
  (`contracts/FeeLocker.sol:115`). Tokens transferred to FeeLocker directly are
  never swept and there is no rescue function — they would be stranded.

The one reachable lever is `LaunchFactory.transferStakingPoolOwnership(token, newOwner)`
(`contracts/LaunchFactory.sol:362`). `StakingPool` is `Ownable2Step`, so the
handoff requires an explicit `acceptOwnership()` and cannot be bricked by a
wrong address.

Because funding must be open to **anyone**, the feeder cannot be a wallet
(that would mean an owner transaction per funder). It has to be a contract that
holds the feeder role and exposes an open function. Hence:

## Design

### Contract: `StakingRewardInjector`

One deployment per chain. `Ownable2Step`, owned by the admin wallet. Owns many
pools.

| Function | Access | Behaviour |
|---|---|---|
| `acceptPoolOwnership(pool)` | anyone | Completes the factory's pending 2-step handoff. Permissionless because it can only ever accept an ownership the factory already offered. |
| `enableFeeder(pool)` | owner | Calls `pool.setFeeder(address(this), true)`. |
| `inject(pool, wethAmount, tokenAmount)` | **anyone** | Pulls both amounts from `msg.sender`, approves the pool, calls `notifyReward`. `nonReentrant`. |
| `setPoolTreasury(pool, treasury)` | owner | Restores the pass-through the factory loses. |
| `setPoolTokenSplit(pool, stakerShareBps, bonusReserveBps)` | owner | Restores the other pass-through. |
| `transferPoolOwnership(pool, newOwner)` | owner | Escape hatch — ownership can always move onward (to a multisig, or a future factory). |

Events: `PoolOwnershipAccepted(pool)`, `FeederEnabled(pool)`,
`RewardInjected(pool, funder, wethAmount, tokenAmount)`.

### Guards in `inject`

Both exist to protect the funder, and matter specifically because funding is open
to strangers rather than only to FeeLocker:

1. **Revert when `pool.totalStaked() == 0`.** The pool forwards rewards to
   treasury in that case (`contracts/StakingPool.sol:171`). Correct for
   FeeLocker; for an open donation it would silently convert someone's gift into
   platform revenue.
2. **Revert when the credit would round to zero.** The pool computes
   `wethPerTokenStored += amount * PRECISION / totalStaked`. On a large pool a
   small donation transfers in but credits nothing, stranding the funds
   unclaimable. Require a non-zero per-token delta for each side being funded.

Amounts are captured by balance delta on the pull, consistent with
`TokenLocker.lock` and `NFTRevenueDistributor.createDistribution`. The relevant
assets here (WETH, a platform-launched ERC-20) are not fee-on-transfer, so this
is defensive rather than load-bearing.

### Per-pool wiring (one time, by hand)

1. Admin → `LaunchFactory.transferStakingPoolOwnership(token, injector)`
2. Anyone → `injector.acceptPoolOwnership(pool)`
3. Admin → `injector.enableFeeder(pool)`

After that the pool accepts open funding forever with no further admin action.

### Frontend

- **New "Staking rewards" admin folder tab** (fourth beside Projects /
  Contracts / KYC, following that file's existing folder pattern): every launch
  with a staking pool, its `totalStaked`, current split, ownership state
  (factory / pending / injector / other) and feeder state, plus the three wiring
  actions with the current step highlighted.
- **"Boost rewards" panel on the public stake page**: WETH and/or token amount,
  approve + inject, showing the resulting per-staked-token yield, the
  `stakerShareBps` split for the token side, and both guard conditions before
  the user commits funds.

WETH reaches stakers in full; injected project tokens are split by
`stakerShareBps`, with the remainder going to the 7-day `bonusReserve` mechanic.
The UI must state this — it is the most likely source of "where did half my
donation go".

### Indexer

**No work required for rewards to appear.** `inject` triggers the pool's own
`RewardNotified`, which the indexer already ingests into `staking_reward_events`
(`indexer/src/indexer.ts` section 5, plus `backfillStakingRewards.ts`), so
injected rewards flow into existing reward history and APR figures
automatically.

Optional, additive: index `RewardInjected` to attribute a boost to its funder
("boosted by 0x…"). Not required for the feature to work.

### Testing

Hardhat tests mirroring `test/StakingPool.test.ts` conventions:

- wiring: accept-ownership completes the handoff; `enableFeeder` makes the
  injector a feeder; the wrong order reverts
- **injection is permissionless** — a random wallet with no role can fund
- an injected reward is claimable by stakers pro-rata, through the pool's
  existing `claim()`
- guard: reverts when `totalStaked == 0`
- guard: reverts when the per-token credit would round to zero
- token-side split lands `stakerShareBps` with stakers and the rest in
  `bonusReserve`
- pass-throughs (`setPoolTreasury`, `setPoolTokenSplit`) work post-transfer, and
  are owner-only
- `transferPoolOwnership` hands ownership onward

### Deployment

Ignition module, testnet first, then mainnet, then per-pool wiring. Contract
verification as with prior deploys.

## Risks, accepted

- **Moving pool ownership off the LaunchFactory is one-way.** The factory has no
  `acceptOwnership` call, so ownership can never return to it. The injector's
  `transferPoolOwnership` keeps every other destination open.
- **Pool admin surface moves to the injector's owner:** `setTreasury`,
  `setTokenSplit`, `setFeeder`, `rescueForeignToken`. `rescueForeignToken`
  **cannot** touch the staking token or WETH (`contracts/StakingPool.sol:159`),
  so stakers' principal and accrued rewards are never exposed.
- Griefing by dust injection is bounded to event noise; the round-to-zero guard
  already rejects amounts too small to credit.
