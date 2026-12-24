# HoodX V2 Contracts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build, test and rehearse the deployment of the HoodX V2 launchpad contracts on Uniswap V4 — a shared fee hook, a factory that launches tokens into locked single-sided V4 pools against curated pair tokens, a fee escrow, and per-launch staking pools and creator vaults — alongside the untouched V1.

**Architecture:** One non-upgradeable `HoodXHook` (mined address, flags `0x2ACC`) sits on every V2 pool: it gates pool creation and liquidity, takes the 1% base fee + creator tax in the pair token and the snipe tax in the launched token on every swap, and mints all proceeds as ERC-6909 claims to `FeeEscrowV2`, recording per-launch ledgers. `FeeEscrowV2` pays them out permissionlessly (platform wallet, the launch's `StakingPoolV2`, `CreatorVaultV2`, or buy-back-and-burn). `LaunchFactoryV2` deploys the token (via `TokenDeployerV2`), initialises the pool, seeds the whole supply as one locked position directly through `PoolManager.unlock`, deploys clones, registers the pool with the hook and runs the creator's first buy, all in one transaction.

**Tech Stack:** Solidity 0.8.26 (V2) alongside 0.8.24 (V1), Hardhat 3.10 (ethers, mocha), `@uniswap/v4-core@1.0.2`, `@uniswap/v4-periphery@1.0.3`, OpenZeppelin (already in the repo), EDR fork of Robinhood Chain 4663.

**Spec:** `docs/superpowers/specs/2026-10-02-hoodx-v2-contracts-design.md`. **Technical basis (read the relevant section before each task):** `docs/research/2026-10-02-v4-hook-technical-brief.md`. **Reference implementation (read, don't copy blindly):** the verified MIT `LaunchHook` at `0x0310cFEbE1D7A69f2414f6595bBe9d17c5342aCc` on 4663 (Sourcify), described in the brief §3.1.

## Global Constraints

- **V1 is untouched, down to its build output:** V2 is a **separate Hardhat project in `v2/`** (its own `package.json`, `hardhat.config.js`, `remappings.txt`, `contracts/`, `test/`, `scripts/`). The repo-root Hardhat project, its config, its dependencies and V1's artifacts (including metadata hashes) do not change. `LaunchToken.sol` is copied verbatim into `v2/contracts/LaunchToken.sol` (and compiled there with 0.8.24) rather than imported across projects. Run V2 commands from `v2/`.
- V2 files: `pragma solidity 0.8.26;`, compiled with `{ version: "0.8.26", settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true, evmVersion: "cancun" } }`.
- Constants, immutable in code (no setter may exist): `BASE_FEE_BPS = 100`, `PLATFORM_SHARE_BPS = 50`, `DEST_SHARE_BPS = 50`, `MAX_CREATOR_TAX_BPS = 300`, `MAX_WHITELIST = 10`, snipe schedule by whole seconds since launch `[9900, 6600, 3300]` then 0 (t ≥ 3), `TOTAL_SUPPLY = 1_000_000_000 ether`, pool LP fee `0`, hook flags `0x2ACC`.
- Creation fee **fixed at 0.0005 ether** (constant `CREATION_FEE`, no setter) — human decision 2026-10-02.
- Fees (base + creator tax) are always taken in the **pair token**; the snipe tax (buys only) in the **launched token**, from the output, credited to the **platform** ledger (fee wallet).
- Fee split: `fee = floor-or-ceil(gross × totalBps / 1e4)` once; `platform = fee × 50 / totalBps`, `base dest = fee × 50 / totalBps`, `creator tax = fee − platform − base dest` (the remainder) — the parts always sum to exactly the delta returned.
- Rounding: exact-in fees floor, exact-out fees ceil (brief §3.3); every returned delta through `SafeCast.toInt128`.
- **Full fill or revert**: any swap where a specified-side amount was taken must fill exactly, else `revert PartialFillUnsupported()` (brief §3.6.1).
- Exact-out **buys** revert during the snipe window (`ExactOutputDisabledDuringSnipe`) — the UI uses exact-in; exact-out sells are always allowed.
- Snipe exemptions: (1) the factory's single armed in-launch creator buy (ARMED → CONSUMED, exact-in only, `block.timestamp == launchTs`); (2) up to 10 whitelisted wallets per launch, identified as `IMsgSender(sender).msgSender()` when `sender` is an owner-allowlisted router (default: `0x8876789976dEcBfCbBbe364623C63652db8C0904`, `0x204FAca1764B154221e35c0d20aBb3c525710498`), else `sender` itself. `hookData` and `tx.origin` are never trusted. Base fee and creator tax still apply to exempt buys.
- Swaps by `FeeEscrowV2` (buy-back) pay no hook fees.
- Liquidity: only the factory's seed may add; removal always reverts. Only the factory may initialize a pool with the hook.
- Proceeds accrue as **ERC-6909 claims** (`poolManager.mint`), never `take()` in the swap path. No external calls in the swap path except `poolManager.mint` and, only for snipe-window buys from allowlisted routers, a `staticcall` to `msgSender()`.
- Owner (`Ownable2Step`, transferred to a Safe at deploy) may only: add/disable pairs, set the fee wallet, manage the router allowlist, run `cto(poolId)` (one-way). Nothing else.
- Every hook path must be total (no division by zero, no unregistered pool reads) — a revert would freeze a non-upgradeable pool.
- V1 contract tests still pass; contract size of every V2 contract < 24,576 bytes (report with the repo's contract sizer).
- Never deploy to mainnet or send a mainnet transaction in any task. The final task rehearses on a local fork only.
- Code comments in the repo's voice: why, in full sentences. Never stage unrelated working-tree changes (types/ethers-contracts, scripts/LaunchToken.standard-input.json, scripts/MSIMP-constructor-args.txt, frontend/tsconfig.tsbuildinfo, docs/superpowers/specs/2026-09-18-perp-platform-design.md). Commit on main; do not push.

## File Map

- Toolchain (Task 1): `package.json`, `hardhat.config.js`, `remappings.txt` (new), `v2/test/poolManager.smoke.test.ts` (new)
- Fee math (Task 2): `v2/contracts/libraries/HoodXFeeMath.sol`, `v2/contracts/test/FeeMathHarness.sol`, `v2/test/feeMath.test.ts`
- Hook (Task 3): `v2/contracts/HoodXHook.sol`, `v2/contracts/interfaces/IHoodXHook.sol`, `v2/contracts/test/TestCreate2Deployer.sol`, `v2/test/helpers/v4.ts`, `v2/test/hook.test.ts`
- Escrow + payout targets (Task 4): `v2/contracts/FeeEscrowV2.sol`, `v2/contracts/StakingPoolV2.sol`, `v2/contracts/CreatorVaultV2.sol`, `v2/test/escrow.test.ts`
- Factory (Task 5): `v2/contracts/LaunchFactoryV2.sol`, `v2/contracts/TokenDeployerV2.sol`, `v2/contracts/PairRegistryV2.sol` (or inside the factory if size allows), `v2/test/factory.test.ts`
- Fork tests (Task 6): `v2/test/fork/rhMainnet.fork.test.ts`, `hardhat.config.js` (fork network)
- Deploy + rehearsal (Task 7): `v2/scripts/mineHook.ts`, `v2/scripts/deploy.ts`, `v2/scripts/pairs.ts`, `v2/README-deploy.md`

---

### Task 1: Toolchain — V4 packages, 0.8.26, remapping, a real PoolManager in tests

**Files:** `package.json`, `hardhat.config.js`, `remappings.txt`, `v2/test/poolManager.smoke.test.ts`

**Interfaces:** Produces a build where V2 files compile on 0.8.26 and `PoolManager`, `PoolSwapTest`, `PoolModifyLiquidityTest` artifacts are available to tests.

- [ ] **Step 1:** `npm i -D @uniswap/v4-core@1.0.2 @uniswap/v4-periphery@1.0.3` (exact versions).
- [ ] **Step 2:** In `hardhat.config.js`, add to BOTH `solidity.profiles.default.compilers` and `solidity.profiles.production.compilers`:
  ```js
  { version: "0.8.26", settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true, evmVersion: "cancun" } },
  ```
  and at `solidity` top level (sibling of `profiles`):
  ```js
  npmFilesToBuild: [
    "@uniswap/v4-core/src/PoolManager.sol",
    "@uniswap/v4-core/src/test/PoolSwapTest.sol",
    "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol",
  ],
  ```
  Read the existing config first and keep everything else identical. (Brief §1.2.)
- [ ] **Step 3:** Create `remappings.txt` at the repo root:
  ```
  @uniswap/v4-core/=node_modules/@uniswap/v4-periphery/lib/v4-core/
  forge-std/=node_modules/@uniswap/v4-periphery/lib/v4-core/lib/forge-std/src/
  ```
  (Brief §1.3 — without it, `IPoolManager to IPoolManager` conversion errors.)
- [ ] **Step 4:** Write `v2/test/poolManager.smoke.test.ts` (follow the repo's existing TS test style — read `test/StakingPool.test.ts` for imports/network connect): deploy `PoolManager` with the deployer as owner, assert its runtime code size > 0, deploy `PoolSwapTest(pm)` and `PoolModifyLiquidityTest(pm)`, initialize a hookless pool of two freshly deployed mock ERC-20s (use an existing mock in `contracts/mocks/` or OpenZeppelin `ERC20Mock`) at tick 0 with fee 0 and tick spacing 60, add liquidity through `PoolModifyLiquidityTest`, swap through `PoolSwapTest`, assert the balances moved.
- [ ] **Step 5:** Run `npx hardhat compile` then `npx hardhat test v2/test/poolManager.smoke.test.ts`, and the existing V1 suite `npx hardhat test` to confirm nothing regressed. Record the V1 test count before/after (identical).
- [ ] **Step 6:** Commit: `V2 toolchain: Uniswap V4 packages, solc 0.8.26 for V2, a real PoolManager in tests`.

---

### Task 2: `HoodXFeeMath` — the fee, split and snipe arithmetic (pure, exhaustively tested)

**Files:** `v2/contracts/libraries/HoodXFeeMath.sol`, `v2/contracts/test/FeeMathHarness.sol`, `v2/test/feeMath.test.ts`

**Interfaces — Produces:**
```solidity
library HoodXFeeMath {
    uint256 internal constant BPS = 10_000;
    uint256 internal constant BASE_FEE_BPS = 100;
    uint256 internal constant PLATFORM_SHARE_BPS = 50;
    uint256 internal constant DEST_SHARE_BPS = 50;
    uint256 internal constant MAX_CREATOR_TAX_BPS = 300;

    /// Total fee rate in bps for a launch: base + creator tax (≤ 400).
    function totalBps(uint16 creatorTaxBps) internal pure returns (uint256);
    /// Fee on an amount that is itself the gross (exact-in buy input, exact-in sell output): floor(gross·bps/1e4).
    function feeOnGross(uint256 gross, uint256 bps) internal pure returns (uint256);
    /// Fee such that it is `bps` of the gross when only the net is known (exact-out): ceil(net·bps/(1e4−bps)).
    function feeOnNet(uint256 net, uint256 bps) internal pure returns (uint256);
    /// Split one fee into its three buckets; parts always sum to `fee`.
    function split(uint256 fee, uint16 creatorTaxBps) internal pure returns (uint256 platform, uint256 baseDest, uint256 tax);
    /// Snipe tax bps by whole seconds elapsed since launch: 9900, 6600, 3300, then 0.
    function snipeBps(uint256 launchTs, uint256 nowTs) internal pure returns (uint256);
}
```
Use OpenZeppelin `Math.mulDiv` (and `Math.Rounding.Ceil` / explicit ceil) — no overflow for 1e27-scale amounts.

- [ ] **Step 1: tests first** in `v2/test/feeMath.test.ts` through `FeeMathHarness` (exposes each function as `external pure`). Cases (exact values):
  - `totalBps(0) == 100`, `totalBps(300) == 400`.
  - `feeOnGross(1e18, 100) == 1e16`; `feeOnGross(99, 100) == 0`; `feeOnGross(0, 100) == 0`.
  - `feeOnNet(3969407258688369, 100) == 40095022815035` (brief §3.4 exact-out buy row); `feeOnNet(1e17, 100) == 1010101010101011` (sell exact-out row); `feeOnNet(0, 100) == 0`.
  - `split(1e16, 0)` → `(5e15, 5e15, 0)`; `split(4e16, 300)` → `(5e15, 5e15, 3e16)`; `split(7, 300)` sums to 7 with tax = remainder; a loop over `fee ∈ {0,1,2,3,99,100,101,12345,1e18+7}` × `tax ∈ {0,1,150,299,300}` asserting `platform + baseDest + tax == fee` and `platform == baseDest` when `fee*50 % total == 0`.
  - `snipeBps(T, T) == 9900`, `(T, T+1) == 6600`, `(T, T+2) == 3300`, `(T, T+3) == 0`, `(T, T+1000) == 0`, and `nowTs < launchTs` (impossible in practice) returns 9900 without reverting.
- [ ] **Step 2:** run → fail (no library).
- [ ] **Step 3:** implement the library (comments: why floor vs ceil, why remainder goes to the tax bucket).
- [ ] **Step 4:** run → pass. Also run a randomised loop (≥ 500 iterations, seeded) in the TS test checking `feeOnNet(net,bps)` equals `bps` of `(net + fee)` within 1 wei rounding up (`fee*1e4 >= (net+fee)*bps` and `(fee-1)*1e4 < (net+fee-1)*bps` when fee>0).
- [ ] **Step 5:** commit `V2: fee, split and snipe arithmetic, exhaustively tested`.

---

### Task 3: `HoodXHook` — pool gating, fees on all four swap shapes, snipe tax, exemptions, ledgers

**Files:** `v2/contracts/HoodXHook.sol`, `v2/contracts/interfaces/IHoodXHook.sol`, `v2/contracts/test/TestCreate2Deployer.sol`, `v2/test/helpers/v4.ts`, `v2/test/hook.test.ts`

**Read first:** brief §3 (all), §4, §5 "Making removal impossible", §6 launch-buy context; the `LaunchHook` source on Sourcify.

**Interfaces — Produces (exact names; later tasks depend on them):**
```solidity
enum Dest { Stakers, Creator, Burn }               // Burn = buy-back-and-burn
enum Bucket { BaseDest, Tax }                      // per-launch pair-token ledgers; the platform share and snipe proceeds go to platformOwed[currency]

struct PoolConfig {
    bool tokenIsCurrency0; uint40 launchTs; uint16 creatorTaxBps;
    Dest baseDest; Dest taxDest; bool ctoDone; address creator;
    address stakingPool; address creatorVault;
}

interface IHoodXHook {
    function initialize(address factory, address escrow) external;          // one-shot, deployer-only (brief §4 option a)
    function registerPool(PoolKey calldata key, PoolConfig calldata cfg, address[] calldata whitelist) external; // onlyFactory, once per pool
    function armLaunchBuy(PoolId id) external;                               // onlyFactory; ARMED for exactly one exact-in buy at launchTs
    function config(PoolId id) external view returns (PoolConfig memory);
    function isWhitelisted(PoolId id, address wallet) external view returns (bool);
    function owed(PoolId id, Bucket b) external view returns (uint256);      // pair-token ledgers per launch
    function platformOwed(Currency c) external view returns (uint256);       // platform ledger per currency (incl. snipe tokens)
    function consume(PoolId id, Bucket b) external returns (uint256);        // onlyEscrow: returns & zeroes
    function consumePlatform(Currency c) external returns (uint256);         // onlyEscrow
    function setRouter(address router, bool allowed) external;               // onlyOwner
    function cto(PoolId id) external;                                        // onlyOwner, one-way. Task 3: flips the flags. Task 4 adds the escrow flush before the flip.
    event PoolRegistered(PoolId indexed id, address indexed token, Currency pair, uint16 creatorTaxBps, Dest baseDest, Dest taxDest);
    event FeeTaken(PoolId indexed id, uint256 platform, uint256 baseDest, uint256 tax);
    event SnipeTaxTaken(PoolId indexed id, address indexed buyer, uint256 tokens);
    event Cto(PoolId indexed id);
}
```
The ERC-6909 claims are minted to the **escrow** address (`poolManager.mint(escrow, currency.toId(), amount)`); the hook keeps the ledgers above so the escrow knows what belongs to whom.

- [ ] **Step 1: test helpers** `v2/test/helpers/v4.ts`: deploy PoolManager + PoolSwapTest; deploy `TestCreate2Deployer` (≈20 lines: `deploy(bytes32 salt, bytes initCode) returns address`); `mineHookSalt(deployer, initCode, 0x2ACC)` in JS (brief §4 recipe: `(addr & 0x3fff) == 0x2acc`); a test "factory" stand-in is NOT needed — tests call the hook's factory-only functions from a test EOA set as `factory` via `initialize`. Provide helpers to build a PoolKey (sorting currencies; native ETH = `0x0`), to swap exact-in/exact-out through PoolSwapTest with `MIN_PRICE_LIMIT/MAX_PRICE_LIMIT`, and to seed the single-sided position for tests via a small test-only `SeedHelper` contract that calls `unlock → modifyLiquidity` **as the registered factory** (the hook's `beforeAddLiquidity` allows only the factory address).
- [ ] **Step 2: tests first** in `v2/test/hook.test.ts`, with a real PoolManager, an 18-decimal mock pair token and a 1e27 mock launched token, V1's ETH-calibrated range (brief §3.4: token as currency1 → `[46000, 206800]`, init at 206800; token as currency0 → `[-206800, -46000]`, init at -206800), base fee 100 bps, creator tax 0 unless stated:
  - **Gating:** `initialize` callable once, by the deployer; callbacks revert `NotWired` before wiring. A pool with this hook initialised by anyone but the factory reverts. `addLiquidity` by anyone but the factory reverts; **`removeLiquidity` always reverts**, including by the factory. `registerPool` only by factory, only once per pool, rejects `creatorTaxBps > 300` and `whitelist.length > 10`.
  - **Fees on the four shapes** — reproduce brief §3.4 exactly (wei): buy exact-in 1 PAIR → escrow claim +0.01e18 PAIR, caller got 486,492,118.80…e18 TKN (assert to the wei using the value the test computes from a hookless control pool swapping 0.99 PAIR, so the assertion doesn't depend on transcription); buy exact-out 1,000,000 TKN → fee 40095022815035; sell exact-in 1,000,000 TKN → fee 1% of pool output; sell exact-out 0.1 PAIR → fee 1010101010101011. Ledgers: assert `platformOwed(pair)` += half the fee, `owed(id, BaseDest)` += half, `owed(id, Tax)` += 0. Repeat buy exact-in with creatorTaxBps 300: total 4%, split 0.5/0.5/3.
  - **Full fill or revert:** exact-out sell larger than the pool can pay reverts `PartialFillUnsupported`; exact-in buy that would overrun the range reverts `PartialFillUnsupported`.
  - **Snipe tax:** with `block.timestamp` controlled (hardhat `time.setNextBlockTimestamp` / `evm_setNextBlockTimestamp`), a buy exact-in at t=0/1/2/3 since launch takes 99%/66%/33%/0 of the token output into `platformOwed(token)`; sells are never snipe-taxed; exact-out buy inside the window reverts `ExactOutputDisabledDuringSnipe` and works at t≥3.
  - **Exemptions:** (a) after `armLaunchBuy`, exactly one exact-in buy at `launchTs` from the factory is not snipe-taxed (base fee still taken); a second factory buy in the same block IS taxed; arming at another timestamp doesn't exempt. (b) Whitelisted wallet behind an **allowlisted** test router whose `msgSender()` returns the wallet: not taxed; same wallet behind a non-allowlisted router: taxed; a non-whitelisted wallet behind the allowlisted router: taxed; `hookData` claiming a whitelisted wallet changes nothing. (Write a tiny `MockMsgSenderRouter` that wraps PoolSwapTest-style swaps and exposes `msgSender()`.)
  - **Escrow swaps:** a swap whose `sender` is the escrow pays no fees and no snipe tax.
  - **CTO:** `cto` only owner; after it, `config(id).baseDest == Stakers && taxDest == Stakers && ctoDone`; a second `cto` reverts; there is no function that can set a non-Stakers destination afterwards (assert by ABI inspection: the only mutators are the listed ones).
  - **Totality:** a swap on a pool whose config has `creatorTaxBps = 0` and zero-amount edge cases never reverts with a panic; `consume` from a non-escrow reverts.
  - **Constants:** read back `BASE_FEE_BPS`, `PLATFORM_SHARE_BPS`, `MAX_CREATOR_TAX_BPS`, `MAX_WHITELIST` as public constants and assert values; assert the hook address has low bits `0x2ACC`.
- [ ] **Step 3:** run → fail.
- [ ] **Step 4:** implement `HoodXHook` on periphery's `BaseHook` (MIT), `Ownable2Step`, using `HoodXFeeMath`. Follow brief §3.3's table for which callback takes what; `afterSwap` enforces full fill whenever `beforeSwap` took a specified-side amount (compute expected specified amount and compare with the actual pool delta). Compute snipe and fee independently in both callbacks from `block.timestamp` and params (no transient storage needed — brief §1.1). The launch-buy context: storage enum per pool ARMED/CONSUMED set by `armLaunchBuy`, consumed by the first factory exact-in buy at `launchTs`. Router identity: `try IMsgSender(sender).msgSender() returns (address a)` only when `routerAllowed[sender]`; otherwise use `sender`. Only during the snipe window and only for buys.
- [ ] **Step 5:** run hook tests → pass; run `npx hardhat test test/v2` and V1 tests; report the hook's size (`npx hardhat size-contracts` or the repo's sizer command) — must be < 24,576.
- [ ] **Step 6:** commit `V2: HoodXHook — gated pools, fees in the pair token on every swap shape, stepped snipe tax, exemptions, ERC-6909 ledgers`.

---

### Task 4: `FeeEscrowV2`, `StakingPoolV2`, `CreatorVaultV2` — permissionless payouts, buy-back-and-burn, CTO flush

**Files:** `v2/contracts/FeeEscrowV2.sol`, `v2/contracts/StakingPoolV2.sol`, `v2/contracts/CreatorVaultV2.sol`, `v2/test/escrow.test.ts`

**Interfaces — Produces:**
```solidity
contract FeeEscrowV2 is IUnlockCallback {
    constructor(IPoolManager pm, IHoodXHook hook, address owner, address feeWallet);
    function feeWallet() external view returns (address);
    function setFeeWallet(address) external;                         // onlyOwner
    function distribute(PoolKey calldata key) external;              // anyone: pays BaseDest and Tax buckets to their Dest
    function sweepPlatform(Currency c) external;                     // anyone: pays platformOwed(c) to feeWallet
    function maxBuybackPerCall() external view returns (uint256);    // constant cap in pair-token units per call, see below
    event Distributed(PoolId indexed id, Dest dest, uint256 amount);
    event BoughtBackAndBurned(PoolId indexed id, uint256 pairIn, uint256 tokensBurned);
    event PlatformSwept(Currency indexed c, uint256 amount);
}
contract StakingPoolV2 {            // EIP-1167 clone; initialize once
    function initialize(address stakingToken, Currency rewardCurrency, address escrow) external;
    function stake(uint256) external; function unstake(uint256) external; function claim() external;
    function notifyReward(uint256 amount) external payable;          // onlyEscrow; ERC-20 already transferred / native sent as value
    function earned(address) external view returns (uint256);
}
contract CreatorVaultV2 {           // EIP-1167 clone
    function initialize(address creator, Currency rewardCurrency, address escrow) external;
    function notifyReward(uint256 amount) external payable;          // onlyEscrow
    function claim() external;                                       // creator only
    function setCreator(address) external;                           // creator only (hand-over)
}
```
- Payout mechanics (brief §3.5): `distribute`/`sweepPlatform` → `poolManager.unlock` → in `unlockCallback`: `hook.consume…` to read & zero the ledger, `poolManager.burn(address(this), id, amt)`, `poolManager.take(currency, to, amt)`. Native ETH: `take` sends ETH — recipients must accept it; `nonReentrant` on all entry points.
- Stakers dest: take to the staking pool then call `notifyReward(amount)`. If the staking pool has **zero total stake**, keep the amount in the ledger (don't burn rewards into an empty pool) — re-credit by not consuming (consume only when the pool can account it), or send to the platform? Decision: **carry over** — leave it owed until someone stakes; document it.
- Creator dest: take to the vault, `notifyReward`.
- Burn dest: inside the same unlock, swap the pair amount for the launched token in the launch's own pool (escrow is fee-exempt by the hook), with **per-call cap** `MAX_BUYBACK_BPS_OF_POOL`-style protection: cap the pair amount per call to `min(owed, maxBuybackPerCall)` where `maxBuybackPerCall` is a constant fraction of the pool's current pair-token balance (e.g. 1%) read via StateView-equivalent `poolManager` extsload helpers, and a `sqrtPriceLimitX96` bounding price impact to ≤ 2% for the call; unswapped remainder stays owed. Burn the received tokens (`LaunchToken` is ERC20Burnable; else send to `0x…dEaD`).
- **CTO flush (modifies Task 3's `cto`):** `hook.cto(id)` must call `escrow.distribute(key)`-equivalent first so accrued amounts go to the old destinations, then flip. Implement as: `FeeEscrowV2.flushForCto(PoolKey)` callable only by the hook, invoked by `HoodXHook.cto` before setting the flags (adjust Task 3's `cto` accordingly — the hook stores the PoolKey per id at registration to make this possible).
- [ ] **Step 1: tests first** `v2/test/escrow.test.ts` (reuse Task 3 helpers; build several swaps to accrue fees): `sweepPlatform(pair)` pays the fee wallet exactly the platform ledger and zeroes it (ERC-20 and native ETH pairs); `sweepPlatform(token)` pays the snipe tokens; `distribute` with Stakers pays the staking pool and stakers' `earned` grows pro rata (two stakers, 1:3 → 25/75 of the reward); with zero stake it carries over; Creator pays the vault and only the creator can claim; `setCreator` hand-over; Burn swaps within caps, burns, emits, leaves the remainder owed and respects the price limit; nobody can call `consume`/`flushForCto`/`notifyReward` except the right caller; reentrancy attempt via a malicious ETH recipient fails safely; `setFeeWallet` only owner; CTO flush then flip (fees accrued before CTO go to the creator vault, after go to stakers).
- [ ] **Step 2:** fail → **Step 3:** implement → **Step 4:** pass; sizes < 24,576; V1 tests pass.
- [ ] **Step 5:** commit `V2: fee escrow with permissionless payouts, staking pools and creator vaults in the pair token, capped buy-back-and-burn, CTO flush`.

---

### Task 5: `LaunchFactoryV2` (+ `TokenDeployerV2`, pair registry) — one-transaction launch

**Files:** `v2/contracts/LaunchFactoryV2.sol`, `v2/contracts/TokenDeployerV2.sol`, `v2/contracts/PairRegistryV2.sol` (merge into the factory only if size allows), `v2/test/factory.test.ts`

**Read first:** brief §5 (seed mechanics, ticks per pair), §6 (sketch), §8 (size split); V1 `contracts/LaunchFactory.sol` (anti-spam, ticker rules, `LaunchToken` TokenInfo shape).

**Interfaces — Produces:**
```solidity
struct PairConfig { bool enabled; uint8 decimals; int24 tickSpacing; int24 tickLower; int24 tickUpper; }  // range for token as currency1 is [tickLower, tickUpper]; mirrored when currency0
struct LaunchParams {
    string name; string symbol; Currency pair; Dest baseDest; uint16 creatorTaxBps; Dest taxDest;
    address[] whitelist; uint256 firstBuyAmount; uint256 minTokensOut; TokenInfo info;   // TokenInfo as V1's LaunchToken
}
contract LaunchFactoryV2 is IUnlockCallback, Ownable2Step {
    function createToken(LaunchParams calldata p) external payable returns (address token, PoolId id);
    function creationFee() external view returns (uint256);           // default 0.005 ether
    function setCreationFee(uint256) external;                        // onlyOwner, ≤ MAX_CREATION_FEE (0.05 ether)
    function setPair(Currency pair, PairConfig calldata cfg) external; // onlyOwner; add/update for NEW launches; enabled=false disables
    function pairConfig(Currency) external view returns (PairConfig memory);
    event TokenLaunchedV2(PoolId indexed id, address indexed token, address indexed creator, Currency pair, uint16 creatorTaxBps, Dest baseDest, Dest taxDest, address stakingPool, address creatorVault);
}
```
Behaviour of `createToken` (brief §6): validate (pair enabled; tax ≤ 300; whitelist ≤ 10, no duplicates/zero; V1-style cooldown + ticker uniqueness); require `msg.value == creationFee + (pair is native ? firstBuyAmount : 0)` (exact — refund logic avoided); send the creation fee to `escrow.feeWallet()` (pull from the escrow's getter; if the transfer fails, revert); for ERC-20 pairs `transferFrom(creator, this, firstBuyAmount)` before the unlock; deploy the token via `TokenDeployerV2` (CREATE2, all supply to the factory); compute the PoolKey (fee 0, pair's tick spacing, hook); deploy the staking pool clone always and the creator vault clone only if either dest is Creator; `hook.registerPool(key, cfg, whitelist)` with `launchTs = block.timestamp`; `poolManager.initialize(key, sqrtPriceAt(initTick))`; if `firstBuyAmount > 0` → `hook.armLaunchBuy(id)`; `poolManager.unlock(...)` → callback: seed `modifyLiquidity(+L)` for the full supply over the pair's range (oriented by currency order), settle tokens, assert pair-side delta 0, then the creator's first buy (exact-in, price limit MIN/MAX), settle the pair, `take(token, creator, out)` with `out >= minTokensOut`; burn the unplaced token dust; emit `TokenLaunchedV2`.
- [ ] **Step 1: tests first** `v2/test/factory.test.ts` with a real PoolManager + the real hook + escrow wired: launch against native ETH and against an 18-decimal and a 6-decimal mock pair (configure pair ranges per brief §5 table — for mocks use the 18-decimal ETH ticks and the USDG ticks); assert: the pool exists with the hook; the position holds all supply minus dust; liquidity can't be removed; the creation fee reached the fee wallet; msg.value mismatch reverts; disabled pair reverts; tax 301 / whitelist 11 revert; first buy delivers ≥ `minTokensOut` to the creator, pays base fee into the ledgers, and is NOT snipe-taxed; a third-party buy in the next block at t=launchTs+1 IS taxed 66%; whitelist recorded and honoured (via the mock router); cooldown and duplicate ticker revert; `setCreationFee` cap; sizes < 24,576; full launch gas reported.
- [ ] **Step 2:** fail → **Step 3:** implement (split into TokenDeployerV2 + factory, and the registry if needed, to fit size) → **Step 4:** pass; V1 tests still pass.
- [ ] **Step 5:** commit `V2: one-transaction launch into a locked V4 position, pair registry, creator first buy, creation fee`.

---

### Task 6: Fork tests on Robinhood mainnet (real PoolManager, Universal Routers, USDG)

**Files:** `v2/test/fork/rhMainnet.fork.test.ts`, `hardhat.config.js`

- [ ] **Step 1:** add the fork network and chain descriptor (brief §7.3): `chainDescriptors[4663]` gains `chainType: "generic"` and `hardforkHistory: { cancun: { blockNumber: 0 } }` (keep its existing `blockExplorers`); a network `rhfork` (`type: "edr-simulated"`, `chainType: "generic"`, `hardfork: "cancun"`, `chainId: 4663`, `forking: { url: "https://rpc.mainnet.chain.robinhood.com", blockNumber: <pin a recent block> }`). The fork test is skipped unless `HARDHAT_NETWORK`/the network is `rhfork` (so `npx hardhat test` stays offline).
- [ ] **Step 2:** the test deploys the V2 stack on the fork (hook mined via the real Arachnid deployer `0x4e59b44847b379578588920cA78FbF26c0B4956C`), registers native ETH and USDG (`0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`, 6 decimals, ticks from brief §5), and:
  - launches an ETH-paired token with a first buy; buys and sells **through the real Universal Router `0x8876789976dEcBfCbBbe364623C63652db8C0904`** (`execute` with `V4_SWAP` actions per brief §7.3), asserting fees land in the ledgers and the V4Quoter `0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94` quote matches the executed output;
  - a whitelisted EOA buying through the real UR inside the snipe window is exempt; a non-whitelisted EOA is taxed;
  - launches a USDG-paired token (fund a test account with USDG by impersonating a holder found via Transfer logs), trades it, `distribute` and `sweepPlatform` pay out in USDG.
- [ ] **Step 3:** run with `npx hardhat test v2/test/fork/rhMainnet.fork.test.ts --network rhfork`; pass. No mainnet transaction is ever sent (it's a local fork).
- [ ] **Step 4:** commit `V2: fork tests against Robinhood mainnet — real PoolManager, Universal Router, Quoter, USDG`.

---

### Task 7: Deployment scripts and a full fork rehearsal (no mainnet transaction)

**Files:** `v2/scripts/mineHook.ts`, `v2/scripts/deploy.ts`, `v2/scripts/pairs.ts`, `v2/README-deploy.md`

- [ ] **Step 1:** `v2/scripts/pairs.ts` exports the initial allowlist with ranges (ETH native; USDG; cbBTC `0xcec1…0be4` — read the full address from chain/explorer and its decimals on-chain; any tokenized stocks the owner confirms later are added by `setPair`), computed per brief §5 (document the assumed prices).
- [ ] **Step 2:** `v2/scripts/deploy.ts`: deploys `HoodXHook` at a mined address through Arachnid (mining in `mineHook.ts`), `FeeEscrowV2`, `StakingPoolV2`/`CreatorVaultV2` implementations, `TokenDeployerV2`, `LaunchFactoryV2`; wires `hook.initialize(factory, escrow)` immediately after deploying the hook; sets the router allowlist; registers the pairs; sets the fee wallet `0x72388d2b7ABaC743107a3251C6652B9d49C215C4`; then starts `transferOwnership(SAFE)` on every Ownable2Step contract, where `SAFE` comes from an env var `V2_OWNER_SAFE` and the script refuses to run without it. It prints every address and writes them to `v2/scripts/deployed.<network>.json`. It refuses `--network robinhood` unless `CONFIRM_MAINNET=yes` is set.
- [ ] **Step 3:** rehearse on the fork: `npx hardhat run v2/scripts/deploy.ts --network rhfork` with a test Safe address, then a scripted launch + trades against the rehearsal deployment; assert sizes, gas, and that ownership is pending to the Safe.
- [ ] **Step 4:** `v2/README-deploy.md`: prerequisites (Safe address, deployer funded, audit status), the exact commands, what to verify after each step (hook flags, wiring, pairs, ownership acceptance from the Safe), and rollback notes (nothing to roll back: V1 is untouched; a faulty V2 deployment is simply not linked in the frontend).
- [ ] **Step 5:** commit `V2: deployment scripts, fork rehearsal, deploy runbook`.

---

### Task 8: Fresh pair price at creation — on-chain 30-minute TWAP (human decision 2026-10-03)

**Why:** a stored tick range per pair goes stale as the pair's price moves (cbBTC, USDG, and every non-ETH pair, since ETH/USD moves too), so launches on those pairs would start at a different ETH value than ETH launches. The operator chose: at creation, the factory reads the pair's 30-minute TWAP against WETH from an owner-set Uniswap V3 reference pool and derives the range, so every launch starts at the same ETH value and graduates at the same 4.2 ETH of value, whatever the pair.

**Files:** `v2/contracts/LaunchFactoryV2.sol`, `v2/contracts/interfaces/ILaunchFactoryV2.sol`, a minimal `IUniswapV3PoolOracle` interface (observe, liquidity, token0, token1 — no v3-core dependency), `v2/contracts/mocks/MockV3OraclePool.sol` (test only), tests in `v2/test/factory.test.ts` (+ a focused `v2/test/twap.test.ts` if clearer), fork test `v2/test/fork/rhMainnet.fork.test.ts`, deploy config `v2/scripts/pairs.ts` / per-chain config / `deploy.ts` / `README-deploy.md`.

- [ ] **Step 1 — config shape.** `PairConfig` becomes `{ bool enabled; uint8 decimals; int24 tickSpacing; address oraclePool; uint128 minOracleLiquidity; }` (stored tick range removed). Native ETH (`Currency` 0) must have `oraclePool == address(0)` and uses the constant ETH range. Every other pair must have a non-zero `oraclePool` whose `{token0, token1}` is exactly `{pair, WETH}`; `setPair` checks this, the `decimals()` check stays, and `RANGE_WIDTH % tickSpacing == 0`. The factory gets an immutable `weth` (constructor parameter, non-zero) — update the constructor, the deploy stack and every test that constructs the factory.
- [ ] **Step 2 — range math (constants, no setter).** `ETH_TICK_LOWER = 46_000`, `ETH_TICK_UPPER = 206_800` (= the current ETH range, token as currency1), `RANGE_WIDTH = 160_800` unchanged, `TWAP_WINDOW = 1800` seconds. At creation for a non-native pair: `meanTick` = arithmetic mean tick over `[now − 1800, now]` from `oraclePool.observe([1800, 0])`, rounded toward negative infinity (as Uniswap's OracleLibrary). `shift = meanTick` if `oraclePool.token0() == pair` (the tick then measures WETH-raw per pair-raw), else `−meanTick`. Range for token-as-currency1: `lower = floorToSpacing(ETH_TICK_LOWER + shift, tickSpacing)`, `upper = lower + RANGE_WIDTH`; the existing mirroring `(−upper, −lower)` applies when the token is currency0. Revert `InvalidPairConfig`/a new `PriceOutOfRange` if the result leaves `(MIN_TICK, MAX_TICK)`. Native ETH: `lower = ETH_TICK_LOWER`, `upper = ETH_TICK_UPPER` (unchanged behaviour — an ETH launch must produce byte-identical pool state to before).
- [ ] **Step 3 — refusal rules.** `observe` reverting (not enough history: 'OLD') → revert `OracleUnavailable()` (catch it; never let a raw revert string escape). `oraclePool.liquidity() < minOracleLiquidity` → revert `OracleTooThin()`. A disabled pair → existing error. No fallback to a stored range.
- [ ] **Step 4 — transparency.** Emit the computed `tickLower`, `tickUpper` and `meanTick` for each launch (in the launch event if the size budget allows, else a separate `LaunchRange(PoolId, int24 tickLower, int24 tickUpper, int24 meanTick)` event) so the indexer/site can show the start and graduation in ETH value. Add a view `previewRange(Currency pair) returns (int24 tickLower, int24 tickUpper, int24 meanTick)` (token-as-currency1 orientation) for the create page.
- [ ] **Step 5 — tests (offline).** A `MockV3OraclePool` with settable tickCumulatives/liquidity/tokens. Cover: ETH launch identical to before; USDG-like (6 dec) and cbBTC-like (8 dec) pairs in both token orientations produce the expected ticks (compute expected values independently in the test); mean-tick rounding for negative non-divisible cumulatives; `observe` revert → `OracleUnavailable`; thin pool → `OracleTooThin`; `setPair` rejects an oracle pool that isn't {pair, WETH}, a native pair with an oracle, a non-native pair without one; the start ETH value of a non-ETH launch equals an ETH launch's within one tick spacing (convert via the mock price). Contract sizes stay < 24,576 B (report). All 193 existing tests still pass (adapted for the new config shape).
- [ ] **Step 6 — fork.** On rhfork register USDG with the real USDG/WETH 0.01% pool `0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca` and cbBTC (`0xCEC185eB182c47d1bA1EFc84e6959e18cd620Be4`) with the real cbBTC/WETH 0.3% pool `0xd30e44aae604b42a63f6f9a8109fd0408f35b9fb` (verify token0/token1 on-chain); launch on each and assert the start price in ETH (via the oracle mean tick) matches the ETH launch's start price within one tick spacing, and that the existing fork assertions still hold. Pick `minOracleLiquidity` values from the pools' current `liquidity()` (e.g. ~10% of today's, documented in pairs.ts).
- [ ] **Step 7 — deploy tooling.** `pairs.ts`/per-chain config carry `oraclePool` + `minOracleLiquidity` instead of ticks (drop the "$100k BTC" assumption), WETH `0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73` in the chain config and the factory constructor; deploy tests and the rehearsal updated; README-deploy explains the oracle pools and how the owner re-points a pair (`setPair`) if a reference pool dries up.
- [ ] **Step 8 — commit** `V2: launch ranges from a 30-minute on-chain TWAP of each pair against WETH`.
