# Staking boost rewards — parallel distributor with merkle epochs

**Date:** 2026-08-12
**Status:** approved in shape, pending spec review
**Supersedes:** `2026-08-12-staking-reward-injector-design.md` (that design required
moving pool ownership; the decision is to leave deployed pools untouched)

## Goal

Let anyone add extra rewards to a project's staking pool without touching the
deployed `StakingPool` at all. Stakers collect them alongside their normal pool
rewards, surfaced together in the staking UI.

## Constraint that shapes everything

A contract outside the pool can read only **current** state — `userInfo(user).staked`
and `totalStaked`. `StakingPool` keeps no historical checkpoints, exposes no
staker list, and (without ownership) cannot be given a hook.

So a distributor that pays out from live balances is exploitable: stake a large
amount, register, unstake immediately, wait, re-stake just before claiming, and
it credits the whole period. Honest long-term stakers are diluted. The budget at
risk is the donated boost, not anyone's principal — but it flows to the wrong
people.

The fix is to settle shares from history that has already happened: compute each
wallet's **time-weighted** stake for a closed epoch off-chain, publish a merkle
root, let users claim with a proof.

## Design

### Contracts

**`BoostDistributorFactory`** — `createDistributor(stakingPool)`, one distributor
per staking pool, deployed by hand from the admin UI. Records
`distributorOf[stakingPool]`, refuses duplicates.

**`BoostDistributor`** — holds and pays out one pool's boosts. Owner: platform
admin (the account allowed to publish epoch roots).

| Function | Access | Behaviour |
|---|---|---|
| `fund(token, amount)` | **anyone** | Pulls `amount` of any ERC-20, takes the platform fee off the **balance delta** actually received, forwards the fee, credits the rest to `unallocated[token]`. |
| `publishEpoch(token, amount, root, startTime, endTime)` | owner | Moves `amount` from `unallocated[token]` into a new epoch, storing the root and window. Reverts if `unallocated` is short. |
| `claim(epochId, amount, proof)` | anyone, for themselves | Verifies `keccak256(msg.sender, amount)` against the epoch root, marks claimed, transfers. |
| `claimMany(epochIds[], amounts[], proofs[][])` | same | One transaction across several epochs. |
| `reclaimExpired(epochId)` | owner | After `EXPIRY` (180 days), returns the epoch's unclaimed remainder to `unallocated[token]` for future epochs — it stays with stakers rather than going back to the platform. |

Events: `Funded(token, funder, grossAmount, platformFee, netAmount)`,
`EpochPublished(epochId, token, amount, root, startTime, endTime)`,
`Claimed(epochId, wallet, token, amount)`, `Expired(epochId, amount)`.

### Platform fee

**10%, taken at injection**, not at claim: one transfer instead of one per
claim, no fee accounting threaded through the merkle path, and the funder sees
exactly what reaches stakers before committing.

- Computed on the **balance delta actually received**, so a fee-on-transfer
  token is charged on what arrived rather than what was requested.
- Forwarded immediately to `platformRecipient` (the platform fee multisig,
  `0x72388d2b7ABaC743107a3251C6652B9d49C215C4`), so the distributor never
  custodies fee revenue between transactions — same shape as
  `LaunchNFTFactory`'s creation fee.
- `platformFeeBps` is owner-settable but **capped at its own starting value of
  1000 (10%)**, so it can only ever be lowered. A funder can rely on "at most
  10% goes to the platform" without trusting a future setter call.
- Reverts if the net after fee is zero — a dust injection that would credit
  stakers nothing should fail rather than silently become pure fee revenue.
- The stake page's fund control must show the split (gross, fee, net to
  stakers) before the funder confirms.

Notes:
- **Any ERC-20 works.** This is the one genuine advantage over routing through
  the pool's own `notifyReward`, which only accepts WETH and the pool's staking
  token.
- Double-claim protection: `claimed[epochId][wallet]` bitmap/mapping.
- Per-epoch accounting is exact — amounts are integers computed off-chain, so
  there is no rounding leak; any dust simply stays `unallocated`.
- `nonReentrant` on `fund`, `claim`, `claimMany`.

### Trust assumption, stated plainly

The merkle root is computed by our indexer and published by the admin. Stakers
must either trust that computation or reproduce it themselves. It is
reproducible: every input is a public `Staked` / `Unstaked` event, and each
epoch stores its exact window on-chain. This is a real centralisation point and
should be documented in the UI, not glossed over.

### Indexer

**New: stake-change history.** `staked_balances` holds only current balances, and
`stake_events` holds only `(tx_hash, log_index)` as a dedupe key — there is no
time series to weight. Add `staking_stake_changes`:

```
chain_id, launch_id, staking_pool_address, wallet_address,
delta numeric,           -- signed: + on Staked, - on Unstaked
balance_after numeric,
tx_hash, log_index, block_number, timestamp
unique (tx_hash, log_index)
```

Written from the same `Staked` / `Unstaked` logs already read in indexer.ts
section 5 (line ~549), so it costs no extra RPC calls.

**Epoch job.** For a pool and a window, replay changes into a time-weighted
balance per wallet (`Σ balance × seconds_held`), allocate the epoch's amount
pro-rata, build the merkle tree, store `boost_epochs` + `boost_allocations`
(wallet, amount, proof), and hand the root to the admin UI to publish on-chain.

Backfill of pre-existing stake history is **optional** — only needed if the
first epoch should reward stakers retroactively. Same shape as
`backfillStakingRewards.ts`, including its rate-limit retry, since the public
Robinhood RPC 429s on bulk scans.

### API

- `GET /api/boost/claimable?pool=&wallet=` — published epochs this wallet can
  still claim, with amounts and proofs.
- Admin-only `POST /api/admin/boost/compute-epoch` — runs the epoch job, returns
  the root and a summary for review before publishing on-chain.

### Frontend

**Stake page** — a "Boost rewards" panel next to the existing pool rewards:
claimable totals per token, a single claim button covering every open epoch
(`claimMany`), and a "Fund a boost" control open to anyone. It must state that
boosts settle per epoch, so a staker understands why a boost appears after a
delay rather than accruing live like pool rewards.

**Admin "Staking rewards" tab** — per pool: distributor address (or a deploy
button), `unallocated` balances per token, published epochs with claim progress,
and compute-then-publish for a new epoch.

Collecting everything is two buttons, one per contract: the pool's own `claim()`
for staking rewards and the distributor's `claimMany()` for the bonus. They stay
visibly separate so a staker can see which contract each payout comes from.

### Testing

Hardhat, following `test/StakingPool.test.ts` conventions:

- funding is permissionless; balance-delta capture is correct for a
  fee-on-transfer token (`MockFeeOnTransferERC20` already exists)
- the 10% fee reaches `platformRecipient` and the remaining 90% is credited to
  `unallocated`, with the split computed on what actually arrived for a
  fee-on-transfer token
- `setPlatformFeeBps` can lower the fee but reverts above the 1000 bps cap
- a dust injection whose net after fee rounds to zero reverts rather than
  becoming pure fee revenue
- `publishEpoch` reverts when `unallocated` is short
- a valid proof claims exactly once; a second attempt reverts
- a wrong amount, a wrong wallet, and another epoch's proof all revert
- `claimMany` across three epochs and two tokens
- `reclaimExpired` before expiry reverts; after expiry it returns the remainder
  to `unallocated` and leaves already-claimed shares untouched
- the exploit that motivated this design **cannot** pay out: a wallet that
  unstaked mid-epoch and re-staked at the end gets only its time-weighted share
  (unit test over the epoch job's allocation function, not the contract)

### Deployment

Ignition module for the factory, testnet first, then mainnet, then one
distributor per pool from the admin UI. Verify on the explorer as with prior
deploys.

## Trade-offs accepted

- **Two claim buttons** rather than one, because the pool cannot be taught about
  the distributor.
- **Epoch latency** — boosts are not continuous.
- **Off-chain root computation** — reproducible, but trusted in practice.
- More moving parts than routing through the pool would need: contract, factory,
  a new indexed table, an epoch job, a proof API, and UI in two places.
