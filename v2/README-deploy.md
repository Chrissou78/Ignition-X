# Ignition X V2: deploy runbook

How to deploy the V2 contracts (Uniswap V4 hook launchpad) to Robinhood Chain mainnet (chain id 4663),
check the result, hand ownership to the Safe and verify the sources. Every command runs from `v2/`.

> **Audit.** No professional audit of V2 has been done. The contracts are non-upgradeable and every
> launch locks its liquidity in a pool that only this hook controls, so a bug cannot be patched after
> launch. A professional audit is strongly recommended before real funds flow through V2.

## What gets deployed

| Step | Transaction | Notes |
|---|---|---|
| 1 | `IgnitionXHook` through the Arachnid CREATE2 deployer `0x4e59b44847b379578588920cA78FbF26c0B4956C` | Mined salt so the address's low 14 bits are the hook flags `0x2ACC`. The deployer EOA is a constructor argument, so the hook address depends on which EOA deploys. |
| 2 | `FeeEscrowV2(poolManager, hook, deployer, feeWallet)` | Fee wallet `0x72388d2b7ABaC743107a3251C6652B9d49C215C4` (a Safe) is set here. |
| 3 | `TokenDeployerV2()` | Ownerless. |
| 4 | `LaunchFactoryV2(poolManager, hook, escrow, tokenDeployer, weth, v3Factory, v1Factory, deployer)` | Deploys the `StakingPoolV2` and `CreatorVaultV2` implementations in its constructor. `weth` = `0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73` (every non-ETH pair is priced against it). `v3Factory` = `0x1f7d7550B1b028f7571E69A784071F0205FD2EfA`, the Uniswap V3 factory (a pair's reference pool must be its pool for {pair, WETH}). `v1Factory` = `0x29cdeC8A83cD4017eC1Ec94e71CaC200eFE4d38a` (V1 tickers stay reserved). |
| 5 | `tokenDeployer.setFactory(factory)` | One-shot. |
| 6 | `hook.initialize(factory, escrow)` | One-shot. |
| 7 | `hook.setRouter` | Only if the hook's built-in router allowlist differs from `scripts/chains.ts`. On 4663 both Universal Routers (`0x8876…0904`, `0x204F…0498`) are already allowlisted by the constructor, so nothing is sent. |
| 8 | `factory.setPair` × 3 | ETH (native, no reference pool: always `[46000, 206800]`); USDG priced by the V3 USDG/WETH 0.01% pool `0x52e6…71Ca`, minimum liquidity `3.8e17`; cbBTC priced by the V3 cbBTC/WETH 0.3% pool `0xD30e…b9fb`, minimum liquidity `3.3e14`. No range is stored: see "Reference pools" below. |
| 9 | `transferOwnership(V2_OWNER_SAFE)` on hook, escrow, factory | Step one of Ownable2Step. The Safe then accepts (below). |

The creation fee is the constant 0.0005 ETH; there is nothing to set. Every step waits for its receipt,
checks its status and checks that code exists at each new address before the next step uses it: a
failed CREATE2 or deployment never leads to wiring the one-shot `initialize` to an empty address.

The hook's salt and init code are public as soon as the hook transaction is in the mempool, so anyone
can replay them first. That only deploys our own hook for us: a CREATE2 address commits to the
deployer contract, the salt and the init code, and the init code names our EOA as the only account
that can wire it. The Arachnid deployer then reverts our transaction (the address is taken); the
script sees the identical, unwired hook at the predicted address, adopts it, records the step as
"already deployed by another transaction" and carries on. The same check covers our own hook
transaction succeeding while the RPC loses its receipt.

The rehearsal measured about **11.66M gas** for the whole deployment (hook 2.59M, escrow 1.95M, token
deployer 2.10M, factory 4.52M, the rest under 0.1M each). The fork does not charge Robinhood Chain's
L1 data fee, so the real total is higher; with L2 gas at about 0.03 gwei the execution part is around
0.0003 ETH. Fund the deployer with **0.05 ETH** and check the balance printed at the start.

## Prerequisites

1. **The owner Safe** is deployed on Robinhood Chain with its final signers and threshold. Its address
   is `V2_OWNER_SAFE`. The deploy refuses an address without code on a live network.
   **The fee wallet** (`feeWallet` in `scripts/chains.ts`) should also be a Safe. Every launch pays its
   creation fee to it in ETH, in the launch transaction, and a native-pair launch with nothing staked
   forwards the stakers' share to it in ETH, so a fee wallet that cannot receive ETH would make every
   launch revert. The deploy simulates a 1-wei transfer to it from the deployer (`eth_call`, nothing is
   sent) and refuses to deploy on a live network if it reverts.
2. **A fresh deployer EOA**, funded (see above). It owns everything until the Safe accepts, and it is
   baked into the hook address, so use the same address for the rehearsal and the real deploy.
3. **Audit status** decided (see the note at the top).
4. Dependencies installed and the suites green:

   ```bash
   npm ci
   npx hardhat test                                                  # offline, 236 passing
   RH_FORK_BLOCK=<latest-50> npx hardhat test test/fork/rhMainnet.fork.test.ts --network rhfork   # 13 passing
   ```

## Environment

| Variable | Used by | Meaning |
|---|---|---|
| `RH_MAINNET_RPC_URL` | `--network robinhood` | Robinhood Chain RPC, e.g. `https://rpc.mainnet.chain.robinhood.com`. Same name as the repo-root project. |
| `MAINNET_PRIVATE_KEY` | `--network robinhood` | The deployer EOA's key. Same name as the repo-root project. Prefer the Hardhat keystore (`npx hardhat keystore set MAINNET_PRIVATE_KEY`) to a `.env` file. |
| `V2_OWNER_SAFE` | `scripts/deploy.ts` | The Safe that will own hook, escrow and factory. Required. |
| `CONFIRM_MAINNET` | `scripts/deploy.ts` | Must be exactly `yes` for any live network, every run. |
| `RH_FORK_BLOCK` | `--network rhfork` | Block the local fork starts from. The public RPC is pruned to about the last 6,200 blocks (10 to 17 minutes), so set it to a block from the last few minutes. |
| `V2_DEPLOYER` | `scripts/rehearse.ts` (optional) | The real deployer's address, impersonated on the fork, so the rehearsal predicts the mainnet addresses. No key needed. |
| `EXPECT_OWNERSHIP` | `scripts/check.ts` (optional) | `pending` or `accepted`. |

A recent fork block, from a shell:

```bash
B=$(( $(curl -s -X POST -H 'Content-Type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}' https://rpc.mainnet.chain.robinhood.com | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(parseInt(JSON.parse(s).result,16)))') - 50 ))
```

## 1. Rehearse on a fork (no transaction leaves the machine)

```bash
RH_FORK_BLOCK=$B V2_DEPLOYER=<deployer address> \
  npx hardhat run --build-profile production scripts/rehearse.ts --network rhfork
```

It runs the real deployment code with a stand-in Safe (an address given code on the fork), reads the
addresses back from `scripts/deployed.rhfork.json` (git-ignored), runs every check from step 3 below,
launches a token on ETH, USDG and cbBTC, buys and sells one through the live Universal Router (the
six-field V4 swap params), has the stand-in Safe accept ownership, checks again, and confirms the
deployer can no longer use owner functions. It exits non-zero on any failure, and refuses to run
without `--build-profile production`, since the hook address it predicts depends on the production
bytecode. With `V2_DEPLOYER` set,
the printed addresses are the ones mainnet will get, as long as the deployer sends no other
transaction in between (the escrow, token deployer and factory addresses follow its nonce).

`scripts/deploy.ts` itself can also be run on the fork, exactly as on mainnet:

```bash
RH_FORK_BLOCK=$B V2_OWNER_SAFE=<any address> npx hardhat run --build-profile production scripts/deploy.ts --network rhfork
```

## 2. Deploy

```bash
export RH_MAINNET_RPC_URL=https://rpc.mainnet.chain.robinhood.com
npx hardhat keystore set MAINNET_PRIVATE_KEY          # once; or export it for this shell only
V2_OWNER_SAFE=<safe address> CONFIRM_MAINNET=yes \
  npx hardhat run --build-profile production scripts/deploy.ts --network robinhood
```

PowerShell:

```powershell
$env:RH_MAINNET_RPC_URL = "https://rpc.mainnet.chain.robinhood.com"
$env:V2_OWNER_SAFE = "<safe address>"
$env:CONFIRM_MAINNET = "yes"
npx hardhat run --build-profile production scripts/deploy.ts --network robinhood
Remove-Item Env:CONFIRM_MAINNET
```

The script refuses, before sending anything, when: `CONFIRM_MAINNET` is not `yes`; `V2_OWNER_SAFE` is
missing, malformed, the zero address, the deployer, or has no code; the chain id has no entry in
`scripts/chains.ts`; the build profile is not `production` (verification compiles with it, and the
hook address depends on the exact bytecode); `scripts/deployed.robinhood.json` already exists, or any
other `scripts/deployed.*.json` records a live deployment to the same chain id; the fee wallet does not
accept a plain ETH transfer.

It prints each address as it goes and rewrites `scripts/deployed.robinhood.json` before and after
every transaction, with every confirmed address, the hook salt, the constructor arguments, the gas of
each transaction, a `status` saying how far it got, and `pendingTx`, the transaction it was waiting for
(if any). Each rewrite goes to `deployed.robinhood.json.tmp` first and is then renamed over the record,
so the record is never half-written; a stray `.tmp` left by a killed process can be deleted. When it
finishes, `status` is `ownership-pending`. **Commit that file.**

### If the deployment stopped

Read the printed error and the record. Whatever stopped it, nothing is lost: until pairs are
registered no launch can be made, and nothing links to a deployment until step 6.

First work out the last completed step. It is the step in `status`, unless the record has a
`pendingTx` with a `tx` hash that succeeded: an RPC error can stop the script after a transaction was
actually mined, so look the hash up on the explorer (https://robinhoodchain.blockscout.com/tx/HASH).
If it succeeded, its step is done too, and for a deployment its contract is at `pendingTx.address`.
If it failed or is not found, it is not done.

The hook is the one step whose outcome can be unclear without a hash: the record names its
`pendingTx` (with the mined `address` and `salt`) just before the transaction is sent, so a script that
stopped while sending it leaves a `pendingTx` for `deploy IgnitionXHook (CREATE2)` with no `tx`. The
transaction may still have reached the chain. Look up `pendingTx.address` on the explorer, whatever
`tx` says: if it has code, the hook was deployed (by our transaction, or by someone replaying it; the
code can only be our hook, wireable only by our deployer), and it is unwired. Either way the row below
for a partial deployment applies, and a new run mines a new salt.

| Last completed step | State on chain | What to do |
|---|---|---|
| none, or any of the stack steps up to `tokenDeployer.setFactory` (`status` `partial:...`) | Some of hook, escrow, token deployer and factory exist; the hook is not wired. | Harmless; ignore them. An unwired hook can only be wired by the deployer EOA, so nobody else can use it. Rename the record (e.g. `deployed.robinhood.failed-1.json`) and set its `live` to `false` so the guard lets the next run through, fix the cause, and deploy again. The new run mines a new hook salt (the old address is occupied), and the escrow, token deployer and factory addresses follow the deployer's nonce, so **every address changes**: rehearsed or predicted addresses no longer apply. |
| `hook.initialize` (`status` `stack-deployed`, or a successful `pendingTx` for `hook.initialize`) | Wired; owned by the deployer; some of `hook.setRouter` / `factory.setPair` / `escrow.setFeeWallet` may be done (`steps` lists them). | Either abandon it as above (harmless: with no pair, no launch can be made), or finish by hand from the deployer: the remaining `factory.setPair` calls with the values in `pairs` (or leave them to the Safe), then set `status` to `configured` in the record and go on with the next row. |
| all configuration (`status` `configured`) | Routers, pairs, fee wallet done; `steps` lists the `transferOwnership` calls already confirmed. | From the deployer, call `transferOwnership(<V2_OWNER_SAFE>)` on each of hook, escrow and factory whose `pendingOwner()` is not yet the Safe. Then set `status` to `ownership-pending` in the record and run step 3. |
| everything (`status` `ownership-pending`) | Done. | Step 3. |

Finishing by hand means sending those calls from the deployer EOA with any tool (a block explorer's
write tab, `cast send`, or a short Hardhat script); the contract addresses and arguments are all in the
record. `scripts/check.ts` refuses a `partial:` record, and passes on a finished one.

## 3. Check the deployment

```bash
EXPECT_OWNERSHIP=pending npx hardhat run --build-profile production scripts/check.ts --network robinhood
```

Read-only. It checks, against the record and `scripts/chains.ts`:

- **Sizes:** every contract has code and is under 24,576 bytes.
- **Hook flags:** the hook address's low 14 bits are `0x2ACC`, and the address is the CREATE2 address
  of this repository's production build with the recorded salt (so the deployed hook is this code).
- **Wiring:** `hook.poolManager/factory/escrow`, `escrow.hook`, `tokenDeployer.factory`,
  `factory.hook/escrow/tokenDeployer/v1Factory/v3Factory`, the two implementations, `escrow.feeWallet`,
  `factory.creationFee() = 0.0005 ETH`.
- **Routers:** exactly the configured Universal Routers are allowlisted.
- **Pairs:** `factory.weth()` is the configured WETH; each configured pair is enabled with its
  decimals, spacing 200, reference pool and minimum liquidity; and each one can be priced right now
  (`factory.previewRange`, printed with the range it would give). A "priced now" failure names the
  reason (`OracleUnavailable`, `OracleTooThin`, `PriceOutOfRange`); see "Reference pools".
- **Ownership:** `owner()` is still the deployer and `pendingOwner()` is the Safe, on hook, escrow
  and factory.

## 4. The Safe accepts ownership

In the Safe (Transaction Builder), one batch or three transactions, each with no value and no
arguments:

| Contract | Address (from the record) | Call |
|---|---|---|
| IgnitionXHook | `contracts.IgnitionXHook.address` | `acceptOwnership()` |
| FeeEscrowV2 | `contracts.FeeEscrowV2.address` | `acceptOwnership()` |
| LaunchFactoryV2 | `contracts.LaunchFactoryV2.address` | `acceptOwnership()` |

`TokenDeployerV2` and the two implementations have no owner. Until the Safe accepts, the deployer EOA
is still the owner; do this promptly. If `V2_OWNER_SAFE` turns out to be wrong, the deployer can call
`transferOwnership(<right Safe>)` again, which replaces the pending owner. `renounceOwnership` is
disabled on all three.

Then:

```bash
EXPECT_OWNERSHIP=accepted npx hardhat run --build-profile production scripts/check.ts --network robinhood
```

From here on the owner (the Safe) can only add or disable pairs (`factory.setPair`), set the fee
wallet (`escrow.setFeeWallet`), manage the router allowlist (`hook.setRouter`) and run `hook.cto`.

**Before any `escrow.setFeeWallet` from the Safe,** check the new wallet the way the deploy
preflight did: it must accept a plain 1-wei ETH call (a Safe does) and every enabled pair token.
A wallet that refuses by burning all its gas makes the whole `distribute` revert (creator payout
and buy-back included), and with nothing staked it also blocks new stakes on native-ETH pairs:

```bash
cast call --value 1 --from <ANY_FUNDED_ADDRESS> <NEW_FEE_WALLET> 0x --rpc-url $RH_MAINNET_RPC_URL && echo ACCEPTS_ETH
```

## 5. Verify the sources (Blockscout)

`deploy.ts` prints these with the real addresses; the pattern is:

```bash
npx hardhat verify blockscout --network robinhood --contract contracts/IgnitionXHook.sol:IgnitionXHook <hook> <poolManager> <deployer>
npx hardhat verify blockscout --network robinhood --contract contracts/FeeEscrowV2.sol:FeeEscrowV2 <escrow> <poolManager> <hook> <deployer> <feeWallet>
npx hardhat verify blockscout --network robinhood --contract contracts/TokenDeployerV2.sol:TokenDeployerV2 <tokenDeployer>
npx hardhat verify blockscout --network robinhood --contract contracts/LaunchFactoryV2.sol:LaunchFactoryV2 <factory> <poolManager> <hook> <escrow> <tokenDeployer> <weth> <v3Factory> <v1Factory> <deployer>
npx hardhat verify blockscout --network robinhood --contract contracts/StakingPoolV2.sol:StakingPoolV2 <stakingPoolImplementation> <factory> <escrow>
npx hardhat verify blockscout --network robinhood --contract contracts/CreatorVaultV2.sol:CreatorVaultV2 <creatorVaultImplementation> <factory> <escrow>
```

hardhat-verify compiles with the `production` profile, the same one the deploy used, and reads the
Blockscout instance from the chain descriptor in `hardhat.config.js` (no API key needed). Connecting to
`--network robinhood` needs `RH_MAINNET_RPC_URL` (and may ask for `MAINNET_PRIVATE_KEY`, which
verification does not use). `npx hardhat verify` without `blockscout` also tries Sourcify. The
per-launch staking pools and vaults are minimal clones of the verified implementations; launched
tokens are `contracts/LaunchToken.sol:LaunchToken`.

## 6. Link it

Only after steps 3 to 5 pass: put the addresses from `scripts/deployed.robinhood.json` into the
frontend, indexer and bots. Every swap encoder must use the Universal Router's six-field
`ExactInputSingleParams` (`scripts/lib/universalRouter.ts`); the five-field npm v4-periphery 1.0.3
layout reverts on every ERC-20 pair.

## Rollback

There is nothing to roll back. V1 is untouched by any of this and keeps working. A faulty V2
deployment is simply not linked in the frontend: with no site pointing at it, nobody launches on it.
If a problem is found after linking, unlink it in the frontend and, from the Safe, disable every pair
(`setPair(pair, (false, <decimals>, 200, 0x0000000000000000000000000000000000000000, 0))`) so no new
launch can be made; existing pools cannot be changed by anyone, by design.

## Reference pools (how non-ETH pairs are priced)

No tick range is stored per pair: a stored range goes stale as the pair's price against ETH moves. At
each launch the factory reads the pair's **30-minute mean price against WETH** from the pair's
reference pool (a Uniswap V3 pool of exactly {pair, WETH}, `observe([1800, 0])`), shifts V1's ETH range
`[46000, 206800]` by it and floors the lower tick to the spacing. Every launch therefore starts at the
ETH launch's value (about 1.045 ETH fully diluted, never cheaper and at most one tick spacing, 2%,
dearer) and is fully bought at the same ETH value, whatever its pair. The launch event
`TokenLaunchedV2` carries the position's `tickLower`/`tickUpper` (as the PoolManager stores them) and
the pool's `meanTick`, and `factory.previewRange(pair)` gives the site the range a launch would get now.

A launch on a pair is refused (with nothing pulled or deployed) when:

| Error | Cause |
|---|---|
| `OracleUnavailable` | The reference pool cannot answer for the whole 30 minutes (V3's `OLD`: too few recorded observations, e.g. a new pool with cardinality 1), or answers nonsense. |
| `OracleTooThin` | The pool's in-range `liquidity()` is below the pair's `minOracleLiquidity` (a thin pool's mean is cheap to hold away from the market for 30 minutes). |
| `PriceOutOfRange` | The pair's price would put the range outside the PoolManager's ticks (no realistic pair is near this). |

There is no fallback range. Native ETH and the other pairs are unaffected. The configured minimums
are about 10% of each pool's `liquidity()` on 2026-10-07 (USDG pool `3.79e18`, cbBTC pool `3.28e15`).

`liquidity()` is the reference pool's spot in-range liquidity, not an average. Anyone can push that
pool's price out of its densest range for a block, so that it reads below the minimum and launches on
the pair are refused with `OracleTooThin` in that block. This only delays a launch (the creator retries
a block later); it cannot change the price a launch gets, which is the 30-minute mean, and it costs the
griefer a real trade in a deep pool each time.

Only a genuine Uniswap V3 pool can price a pair: `setPair` requires the reference pool to be the pool
the chain's V3 factory (`factory.v3Factory()`) returns for the pair, WETH and the pool's own fee tier, so
a contract that merely answers `token0`/`token1` with the right tokens (and any `observe` numbers it
likes) is refused.

**If a reference pool dries up** (`check.ts` reports "priced now" failing, or launches on the pair are
refused), the Safe re-points the pair, for new launches only:

1. Find a deeper Uniswap V3 pool of {pair, WETH} on the chain (any fee tier). Check, read-only, that its
   `token0()`/`token1()` are the pair and WETH, that the V3 factory's `getPool(pair, WETH, fee())`
   returns it, that `observe([1800, 0])` succeeds (if it reverts with `OLD`, anyone can call
   `increaseObservationCardinalityNext(n)` on it and wait for trades to fill the history), and read its
   `liquidity()`.
2. From the Safe, call `factory.setPair(pair, (true, <decimals>, 200, <new pool>, <minimum>))`, with a
   minimum of about 10% of that pool's liquidity. `setPair` refuses a pool that is not exactly
   {pair, WETH}, one the V3 factory did not deploy, a pool address without code, and a minimum of zero.
3. Run `scripts/check.ts`: the pair's "priced now" line should show the new range.

To keep a pair priced by the same pool through a temporary dip in its depth, the Safe can instead lower
the minimum with the same call. To stop launches on the pair, disable it (`enabled = false`).

### Before listing any new pair

Every pair is a permanent part of every pool launched against it, so before the Safe sends `setPair`
for a new pair token (or re-points an existing one), the operator must:

1. **Read `previewRange` for it on a fork** with the intended config registered (as the fork suite does
   in `test/fork/rhMainnet.fork.test.ts`): it must return a range and not `OracleUnavailable`,
   `OracleTooThin` or `PriceOutOfRange`, and the start it implies (`supplyValueEth` in
   `scripts/lib/oracle.ts`) must match the ETH launch's start within one tick spacing.
2. **Launch against it on a fork in both orientations**: one launch whose token sorts before the pair
   (token is currency0, mirrored range) and one whose token sorts after it. The token address is
   CREATE2 from the ticker, so try tickers until each orientation appears. In each, check that the pool
   starts at the token's edge of the range, that the seed dust burned is negligible (`totalSupply()`
   against 1e27), and that a buy and a sell through the Universal Router fill at the V4Quoter's quote.
   The two orientations round differently (getLiquidityForAmount0 against getLiquidityForAmount1), and
   a pair whose raw units are worth a great many wei (an 8-decimal token worth over a thousand ETH, say)
   is where the currency0 side runs short of precision.

## Adding a chain later

The contracts are chain-agnostic. A new chain is an entry in `scripts/chains.ts` (PoolManager,
Universal Routers verified to implement `msgSender()`, V4Quoter, Permit2, wrapped native, Uniswap V3
factory, V1 factory or the zero address, CREATE2 deployer, fee wallet (a Safe), pairs each with a
{pair, WETH} V3 reference pool of that V3 factory and a minimum liquidity as in `scripts/pairs.ts`,
explorer), a
network and a chain descriptor in `hardhat.config.js` (the offline tests check the explorer URLs
agree), then this runbook from step 1. The hook's constructor allowlists the two Robinhood Chain
routers; on another chain the deploy disables them automatically if they are not in that chain's
config.

## TokenLocker V2

One locker for every new lock (V1 and V2 tokens, plain and vesting, V3 and V4 LP positions). Spec:
`docs/superpowers/specs/2026-10-10-token-locker-v2-design.md`. The current locker
(`0x6c4365dBBAdc7dd4148603Df027d1C1EdC0fE2EF`) is not touched.

Before step 1, fund the deployer (`MAINNET_PRIVATE_KEY`) with 0.01 ETH. Do the steps in this order and do not
skip ahead: the database change (5) must land before any new indexer code runs, and the new locker must be
watched by the indexer (7) before the site offers it (8).

1. **Fork rehearsal on a recent block**:
   `RH_FORK_BLOCK=<recent block> npx hardhat test test/fork/tokenLockerV2.fork.test.ts --network rhfork`.
2. **Deploy** (operator's go-ahead only; `CONFIRM_MAINNET=yes`, production profile):
   `CONFIRM_MAINNET=yes npx hardhat run --build-profile production scripts/deployLocker.ts --network robinhood`.
   It deploys, offers ownership to the Safe, checks the immutables and writes `scripts/deployed-locker.robinhood.json`.
3. **The Safe accepts** in its Transaction Builder: `TokenLockerV2.acceptOwnership()` at the recorded address.
4. **Verify** on Etherscan (with the printed command), Blockscout and Sourcify: the same with `verify blockscout`
   and `verify sourcify`, all with the production profile.
5. **Database migration.**
   - STOP every indexer that writes to the shared database: the server process on branch `hoodx-green` and any
     local or dev indexer pointed at production. The old indexer code cannot write `token_locks` once the key changes.
   - Run the migration's pre-check query (it is in the header of `indexer/migrations/2026-10-10-token-locker-v2.sql`).
   - Run `indexer/migrations/2026-10-10-token-locker-v2.sql`.
   - Run the post-check:
     ```sql
     select conname, pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.token_locks'::regclass;
     select indexrelid::regclass, pg_get_indexdef(indexrelid) from pg_index where indrelid = 'public.token_locks'::regclass and indisunique;
     ```
     Expect `token_locks_chain_locker_lock_key` and NO unique constraint, unique index or primary key on exactly
     `(chain_id, lock_id)`.
6. **Deploy the new indexer code** to the branch the server runs and restart it. Confirm V1 locks still index
   (a new or existing V1 lock appears with the right `locker`).
7. **Wire the indexer to the new locker.** Regenerate the ABIs (`node scripts/gen-v2-abis.mjs` from the repo
   root), set `tokenLockerV2Address` in `indexer/src/config/chains.ts` ONLY, deploy and restart the indexer.
   Confirm the new locker's `getLockCount()` is 0 at that moment: no lock may be made before the indexer watches it.
   If it is not 0, stop: the V2 section starts from the shared chain cursor, so earlier V2 locker events would never
   be indexed. Move the chain's cursor back to the locker's deploy block (from the deployment record) and let the
   indexer re-read that range before continuing (the upserts are idempotent).
8. **Only then** set `tokenLockerV2Address` in `frontend/config/chains.ts`, rebuild and restart the site.
9. **Wallet smoke test before announcing**: a plain lock, a vesting lock, a claim, an unlock (short lock), and a V3
   and a V4 position lock with fee collection. Check that the `token_locks` rows carry the right `locker` and
   `rewards_claimed`.

Do not run `indexer/src/backfillTokenLocks.ts` against a database that has not been migrated (step 5): it writes
the `locker` column and keys on `(chain_id, locker, lock_id)`, so every write would fail. It is V1-only.

### If the script stops after deploying

The script writes `scripts/deployed-locker.<network>.json` the moment the contract exists and rewrites it
after each step; its error message names the address, the deploy transaction and the record. Read the
record's `status`:

- `deployed`: the contract is live but the handover was not confirmed. From the deployer, call
  `transferOwnership(<Safe>)` on the recorded address (check `owner()` and `pendingOwner()` first: the
  transaction may have gone through), then continue at step 3.
- `ownership-offered`: the handover is made (`ownershipTxHash`); only the checks did not finish. Read
  `owner()`, `pendingOwner()` and the wiring views at the address by hand (a public RPC can serve a stale
  read right after a block), then continue at step 3.
- `checks-failed`: `problems` lists what did not match. Do not use the locker until each is explained.
- `verified`: nothing to do.

A live network with a record is refused on the next run; move the record aside only if the operator has
decided to deploy a second locker.
