# HoodX V2 launchpad — contracts design

Date: 2026-10-02 · Status: decisions approved in chat; awaiting review of this document.
Sub-project 1 of 3 (contracts). Sub-project 2 is indexer support for V4, sub-project 3 is the V2 frontend; each gets its
own spec once this one is built.

Technical basis: `docs/research/2026-10-02-v4-hook-technical-brief.md` (every mechanism below was reproduced against a
real Uniswap V4 PoolManager there). Competitive basis: `docs/research/2026-10-01-pons-token-creation.md`.

## Goal

A second launchpad generation on Uniswap V4, running alongside V1, offering a choice of pair token, a creator tax, a
permanent platform fee, launch-window snipe protection and a creation fee — with stakers as the default beneficiary.

## Backward compatibility (non-negotiable)

V1 — `LaunchFactory`, `FeeLocker`, `StakingPool`, `CreatorFeeVault` on Uniswap V3 — is not modified, redeployed or
migrated. Its locked liquidity, stakers, creator vaults and CTO flow keep working exactly as today. V2 is a separate set
of contracts at new addresses. Off-chain, every launch is tagged V1 or V2 (sub-projects 2–3).

## Decisions (from the brainstorm)

| Topic | Decision |
|---|---|
| Launch model | One V4 pool per launch from block one; the whole supply is one single-sided position over a fixed range, locked forever. No migration step. |
| Graduation | Display marker only: the bar fills by the **ETH value** of the pair token in the pool (live price), graduating at **4.2 ETH**. |
| Pair token | From an **admin-curated allowlist**: native ETH, USDG, cbBTC, liquid tokenized stocks/ETFs. Adding a pair is allowed later; disabling one only stops new launches. No memecoins. |
| Base fee | **1% on every swap, in the pair token**: **0.5% to the platform fee wallet (hard-coded)** + 0.5% to the launch's destination. Pool LP fee is 0. |
| Destinations | Chosen at launch: **stakers (default)**, creator, or buy-back-and-burn. |
| Creator tax | Optional **0–3%** on top, fixed at launch, in the pair token, with its own destination (same three choices). |
| Snipe tax | **Buys only**, **99% at launch decaying to 0 over 3 seconds**, stepped per second (99% → 66% → 33% → 0; this chain packs ~10 blocks per timestamp). Taken in the **launched token** from the buyer's output and sent to the **platform fee wallet**. |
| Exemptions | The creator's **first buy in the launch transaction: exempt and uncapped**. Up to **10 whitelisted wallets**, fixed at launch, exempt from the snipe tax, **publicly shown** with what each bought in the launch window. |
| Creation fee | **0.0005 ETH, fixed** (a constant — nobody can change it), to the fee wallet in the launch transaction (native ETH regardless of pair). |
| CTO | One-way owner action moving a launch's destinations to stakers. |
| Ownership | A Safe multisig. It can add/disable pairs, set the fee wallet and run CTOs. It can never change the 0.5% platform share, the 1% base, the 3% tax cap, the snipe schedule, or anyone's locked liquidity. |

Acknowledged risks the owner accepted:
- **Whitelist reach.** The hook identifies the trader (see Buyer identity) but cannot see who receives the tokens, so a
  whitelisted wallet can buy for unlimited others during the 3-second window. Mitigation is disclosure only.
- **Uncapped creator buy.** The creator can buy most of the supply untaxed at launch. Disclosed on the token page.
- **Platform holds launched tokens.** Snipe-tax proceeds make the fee wallet a holder of many launched tokens; selling
  them would weigh on those tokens. The amounts are public on-chain and shown on the token page.

Facts outside our control, stated in the docs:
- Uniswap's **protocol fee** is active on this chain (hookless pools today, ~25% of the LP fee capped at 0.1%). With an
  LP fee of 0 our pools are expected to stay at 0, but up to 0.1% could be imposed.
- The hook taxes trades in **our** pool only; anyone can open another pool for a launched token elsewhere.
- USDG and cbBTC are upgradeable proxies (cbBTC can pause/freeze); tokenized stocks are issuer-upgradeable. Curating the
  allowlist is the control.

## Architecture

New contracts in `contracts/v2/`, compiled with solc **0.8.26** (V1 stays on 0.8.24 — Hardhat multi-compiler), using
npm `@uniswap/v4-core@1.0.2` and `@uniswap/v4-periphery@1.0.3` (with the remapping the brief documents).

### `HoodXHook` — one shared hook on every V2 pool
- Not upgradeable. Address mined to encode permissions **beforeInitialize, beforeAddLiquidity, beforeRemoveLiquidity,
  beforeSwap, afterSwap, beforeSwapReturnDelta, afterSwapReturnDelta** (`0x2ACC` flag bits), deployed via the canonical
  CREATE2 deployer `0x4e59b44847b379578588920cA78FbF26c0B4956C` (present on 4663).
- `beforeInitialize`: only the V2 factory may create pools with this hook.
- `beforeAddLiquidity`: only the factory (the locked position). `beforeRemoveLiquidity`: always reverts — the position
  can never be removed.
- Per-pool config written once by the factory at launch: pair currency, launched token, creator tax bps (≤ 300),
  base-share destination, tax destination, launch timestamp, whitelist (≤ 10), creator address.
- **Fee in the pair token on all four swap shapes** (exact-in/out × buy/sell) via the return-delta mechanics in the
  brief: taken in `beforeSwap` where the pair token is the specified input (exact-in buy, exact-out sell) and in
  `afterSwap` otherwise. **Full-fill-or-revert**: a swap that doesn't fill its specified amount reverts, so nobody pays
  fees on volume that didn't trade.
- **Snipe tax** on buys during the first 3 seconds after the launch timestamp, in the launched token, from the output,
  stepped 99% / 66% / 33% / 0 by elapsed whole seconds. Not applied to the factory's in-launch creator buy or to
  whitelisted buyers.
- Fees accrue to the hook as **ERC-6909 claims** (not `take()`), per launch and per bucket (platform, base destination,
  tax destination, snipe), so the first-ever buy of a pair token doesn't revert and settlement is cheap.
- Buyer identity: when the swap's `sender` is an allowlisted router (the two verified Universal Routers
  `0x8876789976dEcBfCbBbe364623C63652db8C0904`, `0x204FAca1764B154221e35c0d20aBb3c525710498`, and our own V2 router if
  added), the buyer is `IMsgSender(sender).msgSender()`; otherwise it is `sender`. `hookData` and `tx.origin` are never
  trusted. Router allowlist: owner-managed.
- Reentrancy: only the PoolManager may call hook callbacks; distribution functions are `nonReentrant`.

### `LaunchFactoryV2` (split to stay under the 24 KB limit)
- `createToken(name, symbol, pair, baseDestination, taxBps, taxDestination, whitelist[], firstBuyAmount, info)`
  payable: requires `msg.value ≥ creationFee (+ firstBuy if the pair is ETH)`; the creation fee goes to the fee wallet.
- Deploys the plain ERC-20 (1B supply, same `LaunchToken` shape as V1: on-chain logo/description/socials), initialises
  the V4 pool (fee 0, the pair's configured tick spacing, `HoodXHook`), mints the whole supply as one single-sided
  position over the pair's configured range directly through `PoolManager.unlock` → `modifyLiquidity` (owned by the
  factory/locker; not a PositionManager NFT), deploys the launch's staking pool / creator vault as **minimal-proxy
  clones**, writes the hook config, and executes the creator's first buy in the same transaction through
  `PoolManager.unlock` (exempt).
- Anti-spam: per-wallet launch cooldown and ticker uniqueness as V1.
- Pair registry: owner adds a pair with its currency, decimals, tick spacing and the **price range** (tickLower/Upper)
  computed off-chain so the curve's shape — start market cap and the 4.2 ETH graduation point in ETH value — matches V1
  for that pair's decimals and price. Owner can disable a pair for new launches.

### `FeeDistributorV2`
- Permissionless `distribute(poolId)`: redeems the hook's ERC-6909 claims for that launch and pays:
  platform bucket → fee wallet; stakers → the launch's staking pool (`notifyReward` in the pair token); creator → the
  launch's creator vault; burn → buy-back-and-burn; snipe bucket → fee wallet (launched token).
- **Buy-back-and-burn** swaps the pair token for the launched token in the launch's own pool (exempt from fees) and
  burns the result, with a **per-call size cap and a price limit** so it can't be sandwiched profitably.

### `StakingPoolV2` (clone per launch) and `CreatorVaultV2` (clone per launch)
- Staking pool: stake the launched token, earn the pair token; reward-per-share accounting as V1's `StakingPool`
  (simplified: single reward currency). **Harvest first, as V1** (final review 2026-10-07): `stake`, `unstake` and
  `claim` first pay out the pool's accrued Stakers fees through the escrow (`distributeStakers`), so a new staker
  never shares fees accrued before they joined, an unstaker keeps their share up to that moment, and with zero stake
  the backlog goes to the platform fee wallet (human ruling). `stake` reverts if that payout cannot complete (e.g.
  called inside another PoolManager unlock); `unstake` and `claim` never block on it.
- Reference price pools (Task 8 + final review): `setPair` accepts only a genuine Uniswap V3 pool of {pair, WETH}
  (checked against the V3 factory's `getPool`); the factory takes the V3 factory as an immutable.
- Creator vault: accrues the pair token for the creator to claim; creator can hand the entitlement to another wallet
  (as V1). No extra claim fee (the platform already takes 0.5% of volume).

### CTO
- `cto(poolId)` (owner, one-way): sets the launch's base and tax destinations to stakers (deploys the staking clone if
  the launch had none), after first distributing accrued claims under the old destinations. A flag makes it impossible
  to set a non-stakers destination afterwards.

## Constants (immutable in code)
`BASE_FEE_BPS = 100`, `PLATFORM_SHARE_BPS = 50`, `MAX_CREATOR_TAX_BPS = 300`, `MAX_WHITELIST = 10`,
`SNIPE_STEPS = [9900, 6600, 3300]` (seconds 0, 1, 2), `TOTAL_SUPPLY = 1e27`.

## Testing
- **Unit and integration tests in Hardhat with a real v4-core PoolManager** deployed in the test (no mocks of V4):
  - fee accounting on all four swap shapes, both pair-token decimals cases (18 and 6/8), exact amounts to the wei;
  - full-fill-or-revert; first-ever buy of a new pair token; rounding never charges more than stated;
  - snipe tax at seconds 0/1/2/3 (stepped), on buys only, exemptions for the in-launch creator buy and whitelisted
    buyers behind an allowlisted router; a non-allowlisted router can't spoof a whitelisted buyer;
  - liquidity can't be added by anyone but the factory and can never be removed;
  - pool creation with the hook by anyone but the factory reverts;
  - distribution to each destination, buy-back-and-burn caps/limits, staking rewards in the pair token, creator vault
    claim and hand-over, CTO one-way;
  - owner powers: everything listed as "can never change" is not changeable (no setter exists / setter reverts).
- **Fork tests against Robinhood mainnet** (Hardhat fork, hardfork config for chain 4663): the deployed PoolManager,
  both Universal Routers, real USDG and cbBTC — launch, buy and sell through a real Universal Router, distribute.
- Contract size and gas reports in CI output.

## Deployment
1. Fork rehearsal: a deploy script that deploys everything on a local fork of 4663, mines the hook address, registers
   the initial pairs, and runs an end-to-end launch + trades — the exact script used for mainnet.
2. **Mainnet deployment only on the owner's explicit go-ahead**, with the Safe as owner from the first transaction.
   An external audit before real funds flow is strongly recommended (the hook holds every launch's fees).
3. Robinhood testnet has no Uniswap V4 deployment, so the fork is the test environment.

## Out of scope (later sub-projects)
Indexer support for V4 pools (PoolManager `Swap` events keyed by pool id, pair-token pricing, launch version tagging);
the V2 create page options, trading through the Universal Router, V2 token/staking/claim UI, the safety panel
(whitelist, creator buy, snipe proceeds), and the docs.

## Revision 2026-10-03: pair price from an on-chain TWAP

Replaces "owner adds a pair with … the price range (tickLower/Upper) computed off-chain". At creation the factory derives
the launch's range from the pair's **30-minute TWAP against WETH**, read from an owner-set Uniswap V3 reference pool
(`observe`), so every launch starts at the same ETH value and graduates at the same 4.2 ETH of value whatever the pair.
Native ETH keeps the fixed range. Creation is refused if the reference pool lacks 30 minutes of history or is below an
owner-set liquidity floor. A 30-minute window cannot be moved by one trade inside the creation transaction; moving it for
30 minutes on the USDG/WETH (~4,400 WETH) or cbBTC/WETH (~330 WETH) pools is costly, and would only shift the start price
of launches created in that window. The computed range is emitted per launch and previewable via a view.
