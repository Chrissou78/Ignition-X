# V2 Indexer and Site Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Index the live Ignition X V2 launchpad (Uniswap V4 hook) into the shared database and expose it on ignition-x.com — V2-only create page, token-page trading, staking/claims, lists — switched on by one flag at rollout.

**Architecture:** V2 is an additive module next to V1 in both the indexer (`indexer/src/v2/`) and the frontend (`frontend/lib/v2/`, `frontend/components/v2/`). Both read V2 addresses from config generated from the deployment record and do nothing unless `V2_ENABLED` (indexer) / `NEXT_PUBLIC_V2_ENABLED` (frontend) is `true`. Data goes into the existing tables with `launches.version = 2`, so candles, stats, leaderboards and lists work for both versions; pair-token amounts are converted to ETH value at index time with the same Uniswap V3 reference pools the factory prices launches with.

**Tech Stack:** TypeScript, viem (indexer + frontend), Next.js 15 / wagmi / RainbowKit (frontend), Supabase Postgres (PGlite for SQL tests), Hardhat 3 in `v2/` (fixtures from a mainnet fork).

**Spec:** `docs/superpowers/specs/2026-10-07-v2-indexer-and-site-design.md`. **Contract facts:** `v2/contracts/**`, `v2/scripts/lib/universalRouter.ts`, `v2/scripts/deployed.robinhood.json`, `docs/research/2026-10-02-v4-hook-technical-brief.md` (§7.3 correction: the Universal Router needs the six-field `ExactInputSingleParams` with `minHopPriceX36`). **Live schema:** `.superpowers/public-schema.sql` (not committed; read it, never commit it).

## Global Constraints

- Work on branch **`ignitionx`** only; never touch `main` or `hoodx-green`. Commit with path-limited commits (`git commit -m "<msg>" -- <paths>`); never `git add -A`. Never stage: `types/ethers-contracts/**`, `scripts/LaunchToken.standard-input.json`, `scripts/MSIMP-constructor-args.txt`, `frontend/tsconfig.tsbuildinfo`, `docs/superpowers/specs/2026-09-18-perp-platform-design.md`, `.superpowers/**`. Do not push (the controller pushes).
- **The production database is never used for tests.** SQL is tested in PGlite; indexer logic with recorded fork fixtures and fakes.
- **Off switch:** with `V2_ENABLED` / `NEXT_PUBLIC_V2_ENABLED` unset or not exactly `true`, the indexer and the site behave exactly as today (V1 only). Every V2 code path checks the flag through one helper (`isV2Enabled(chain)` on each side).
- V2 addresses (chain 4663) come only from `v2/scripts/deployed.robinhood.json`: hook `0x2201b9402093d631A4bD5178204571616b0DaACC`, escrow `0x86bfB5977CDB1a41f081a5Eb740A74C2F929330e`, factory `0xd3D4ba9673Dea4c871361a305455EE128486Da7e`, PoolManager `0x8366a39CC670B4001A1121B8F6A443A643e40951`, start block `83175453`. Universal Routers `0x8876789976dEcBfCbBbe364623C63652db8C0904` (default) and `0x204FAca1764B154221e35c0d20aBb3c525710498`; V4 Quoter `0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94`; Permit2 from `frontend/config/chains.ts` (`permit2`); StateView `v4StateView`.
- V2 constants (from the contracts, never re-typed by hand in logic — read from config/ABI where the contract exposes them): base fee 1% (0.5% platform + 0.5% base destination), creator tax 0–300 bps, whitelist ≤ 10, stealth ≤ 60 minutes, creation fee 0.0005 ETH, snipe tax 9900/6600/3300/0 bps by whole seconds since launch (buys only, in the launched token), cooldown 1 hour, range width 160,800 ticks, tick spacing 200, graduation 4.2 ETH of value.
- `Dest` enum: `0 = Stakers`, `1 = Creator`, `2 = Burn` (verify against `v2/contracts/interfaces/IIgnitionXHook.sol` and use the generated ABI types).
- Copy: "Ignition X" in prose; amounts of the pair token shown with its own symbol and decimals (never "WETH" for a USDG/cbBTC pair); semantic green = buy/up, red = sell/down, brand blue (`ignite`) for V2 badges and the Swap/Distribute buttons (Button variant `ignite`); Buy on the token page stays `signal` (green).
- Code comments in the repo's voice: why, in full sentences. Match surrounding patterns.
- Migrations are applied to production by the operator only. Never run SQL against production.

---

## File Structure

**Shared generation**
- `scripts/gen-v2-abis.mjs` (repo root) — reads `v2/artifacts/contracts/*` and `v2/scripts/deployed.robinhood.json`, writes `indexer/src/v2/generated.ts` and `frontend/config/v2.generated.ts` (ABIs `as const` + addresses + start block). Committed output.

**Indexer** (`indexer/src/v2/`)
- `config.ts` — per-chain V2 config (from generated) + `isV2Enabled(chainSlug)`.
- `decode.ts` — raw logs → typed V2 events (pure).
- `rows.ts` — typed events (+ block times, tx senders, pair info, ETH prices) → DB row objects (pure).
- `pricing.ts` — pair→ETH value: reads the pair's reference V3 pool (`slot0`) through an injected client; caches per block.
- `store.ts` — `V2Store` interface + Supabase implementation (upserts, RPC calls).
- `ingest.ts` — `indexV2Range(ctx, fromBlock, toBlock)`: fetch logs, decode, build rows, write via store; called from `indexer.ts` when enabled.
- Tests: `indexer/src/v2/*.test.ts`, fixture `indexer/src/v2/fixtures/fork-scenario.json`.
- Migration: `indexer/migrations/2026-10-09-v2-launches.sql` + `indexer/src/v2/migration.sql.test.ts`.
- Fixture producer: `v2/scripts/fixtures.ts` (runs a scenario on the fork, dumps logs/receipts/blocks).

**Frontend**
- `frontend/config/v2.generated.ts` (generated), `frontend/config/v2.ts` (`isV2Enabled`, chain lookup).
- `frontend/lib/v2/encode.ts` (Universal Router + Permit2 calldata), `frontend/lib/v2/math.ts` (pool key, pool id, tick→price with decimals, bonding %, snipe bps, fee preview), `frontend/lib/v2/*.test.mts`.
- `frontend/hooks/v2/` — `useV2Pairs`, `useV2PoolState`, `useV2Quote`, `useV2Swap`, `useV2Staking`.
- `frontend/components/v2/` — `V2CreateForm.tsx` (+ small field components), `V2BuySellPanel.tsx`, `V2SafetyPanel.tsx`, `V2StakingPanel.tsx`, `V2ClaimPanel.tsx`, `V2Badge.tsx`.
- Modified: `app/[chain]/create/page.tsx`, `app/[chain]/token/[address]/page.tsx`, `lib/api.ts` (`LaunchRow`), `hooks/useLaunchesWithStats.ts` + `hooks/useLaunches*` (stealth filter), `components/TokenCard.tsx`, `components/TopIgnitor.tsx`, `app/[chain]/swap/page.tsx` (V2 note), `app/docs/page.tsx`, admin CTO view.

---

### Task 1: Generated V2 ABIs, addresses and the off switch (indexer + frontend)

**Files:**
- Create: `scripts/gen-v2-abis.mjs`, `indexer/src/v2/generated.ts` (output), `indexer/src/v2/config.ts`, `indexer/src/v2/config.test.ts`, `frontend/config/v2.generated.ts` (output), `frontend/config/v2.ts`, `frontend/config/v2.test.mts`
- Modify: `indexer/package.json` (add `"test:v2"` script), `frontend/.env.example` if one exists (else document in the plan's rollout task)

**Interfaces:**
- Produces (indexer): `V2_CHAINS: Record<number, V2ChainConfig>`; `type V2ChainConfig = { chainId: number; factory: Address; hook: Address; escrow: Address; poolManager: Address; startBlock: bigint }`; `isV2Enabled(chainId: number, env = process.env): boolean`; `v2Abis = { factory, hook, escrow, stakingPool, creatorVault, poolManagerSwapEvent, erc20 }`.
- Produces (frontend): `V2_CHAINS` (same shape plus `universalRouter`, `quoter`, `stateView`, `permit2`), `isV2Enabled(chainId: number): boolean` reading `process.env.NEXT_PUBLIC_V2_ENABLED === "true"`, `getV2Chain(chainId): V2ChainConfig | undefined` (undefined when disabled), and the same `v2Abis`.

- [ ] **Step 1: Write the generator.** `scripts/gen-v2-abis.mjs` (Node ESM, no deps):

```js
// Copies the V2 ABIs and the mainnet deployment record into the indexer and the frontend, so neither
// hand-maintains an ABI that could drift from the deployed bytecode. Re-run after any contract change.
import { readFileSync, writeFileSync } from "node:fs";
const art = (n) => JSON.parse(readFileSync(`v2/artifacts/contracts/${n}.sol/${n}.json`, "utf8")).abi;
const rec = JSON.parse(readFileSync("v2/scripts/deployed.robinhood.json", "utf8"));
const swapEvent = [{ type: "event", name: "Swap", anonymous: false, inputs: [
  { name: "id", type: "bytes32", indexed: true }, { name: "sender", type: "address", indexed: true },
  { name: "amount0", type: "int128", indexed: false }, { name: "amount1", type: "int128", indexed: false },
  { name: "sqrtPriceX96", type: "uint160", indexed: false }, { name: "liquidity", type: "uint128", indexed: false },
  { name: "tick", type: "int24", indexed: false }, { name: "fee", type: "uint24", indexed: false } ] }];
const abis = {
  factory: art("LaunchFactoryV2"), hook: art("IgnitionXHook"), escrow: art("FeeEscrowV2"),
  stakingPool: art("StakingPoolV2"), creatorVault: art("CreatorVaultV2"), poolManagerSwapEvent: swapEvent,
};
const startBlock = Math.min(...rec.steps.map((s) => s.block));
const chain = { chainId: rec.chainId, factory: rec.contracts.LaunchFactoryV2, hook: rec.contracts.IgnitionXHook,
  escrow: rec.contracts.FeeEscrowV2, poolManager: rec.poolManager, startBlock, universalRouters: rec.universalRouters, weth: rec.weth };
const body = `// GENERATED by scripts/gen-v2-abis.mjs from v2/artifacts and v2/scripts/deployed.robinhood.json. Do not edit.\n` +
  `export const v2Abis = ${JSON.stringify(abis, null, 2)} as const;\n` +
  `export const v2Deployments = { ${chain.chainId}: ${JSON.stringify(chain, null, 2)} } as const;\n`;
writeFileSync("indexer/src/v2/generated.ts", body);
writeFileSync("frontend/config/v2.generated.ts", body);
console.log("wrote indexer/src/v2/generated.ts and frontend/config/v2.generated.ts for chain", chain.chainId, "start block", startBlock);
```

Check the record's real key names first (`node -e "console.log(Object.keys(require('./v2/scripts/deployed.robinhood.json').contracts))"`) and adapt the field names in the generator, not the record. Run it from the repo root after `cd v2 && npx hardhat compile --build-profile production`.

- [ ] **Step 2: Failing tests for the flag.** `indexer/src/v2/config.test.ts`:

```ts
import { isV2Enabled, V2_CHAINS } from "./config.js";
let failures = 0;
const check = (n: string, c: boolean) => { console.log(`${c ? "ok  " : "FAIL"} ${n}`); if (!c) failures++; };
check("off when unset", isV2Enabled(4663, {}) === false);
check("off for 'TRUE' (exact match only)", isV2Enabled(4663, { V2_ENABLED: "TRUE" }) === false);
check("on for 'true' on a chain with a deployment", isV2Enabled(4663, { V2_ENABLED: "true" }) === true);
check("off on a chain without a deployment", isV2Enabled(46630, { V2_ENABLED: "true" }) === false);
check("4663 factory is the deployed one", V2_CHAINS[4663].factory === "0xd3D4ba9673Dea4c871361a305455EE128486Da7e");
check("start block", V2_CHAINS[4663].startBlock === 83175453n);
if (failures) process.exit(1);
```

Frontend twin `frontend/config/v2.test.mts` asserting `getV2Chain(4663)` is `undefined` when `NEXT_PUBLIC_V2_ENABLED` is unset and defined when `"true"` (set `process.env` inside the test before a dynamic `import()`).

- [ ] **Step 3: Run, see them fail** (`cd indexer && npx tsx src/v2/config.test.ts` → module not found).
- [ ] **Step 4: Implement `config.ts` on both sides** from `v2Deployments` (start block as `bigint` in the indexer), with `isV2Enabled` exactly as tested. Add to `indexer/package.json`: `"test:v2": "tsx src/v2/config.test.ts"` (later tasks append their tests to this script with `&&`).
- [ ] **Step 5: Run both tests, pass; `cd frontend && npx tsc --noEmit` clean.**
- [ ] **Step 6: Commit** `V2 site: generated ABIs and addresses from the deployment record; V2 off unless enabled`.

---

### Task 2: Database migration for V2 (additive) and the functions V2 rows reach

**Files:**
- Create: `indexer/migrations/2026-10-09-v2-launches.sql`, `indexer/src/v2/migration.sql.test.ts`
- Modify: `indexer/package.json` (`test:v2` += migration test)

**Interfaces:**
- Produces columns used by Tasks 4 and 6–9 (exact names): `launches.version smallint not null default 1`, `pool_id text`, `pair_currency text`, `pair_symbol text`, `pair_decimals smallint`, `token_is_currency0 boolean`, `tick_spacing integer`, `range_tick_lower integer`, `range_tick_upper integer`, `oracle_mean_tick integer`, `creator_tax_bps smallint`, `base_dest smallint`, `tax_dest smallint`, `stealth_until timestamptz`, `staking_pool_address text`, `creator_vault_address text`, `first_buy_amount text`, `first_buy_tokens_out text`; table `launch_whitelist(launch_id bigint references launches(id), wallet text, primary key (launch_id, wallet))`; `swaps.pool_id text`, `swaps.fee_platform text`, `swaps.fee_base text`, `swaps.fee_tax text`, `swaps.snipe_tax_tokens text`, `swaps.volume_eth numeric`; `staking_reward_events.reward_currency text`, `staking_reward_events.reward_decimals smallint`, `staking_reward_events.dest smallint`.

- [ ] **Step 1: Read the live definitions** of `launches`, `swaps`, `staking_reward_events`, `token_balances`, `token_burns` and the functions `get_token_holders`, `get_wallet_holdings`, `get_24h_baseline_ticks`, `apply_graduation_tracking` in `.superpowers/public-schema.sql`.
- [ ] **Step 2: Write the failing PGlite test** `indexer/src/v2/migration.sql.test.ts` following `indexer/src/launchCto.sql.test.ts` (roles `anon`, `authenticated`, `service_role`; minimal stand-ins of the five tables copied column-for-column from the dump, plus the dump's current `get_token_holders`). Assertions:
  - a V1 row inserts exactly as before (no new column required) and reads `version = 1`;
  - a V2 row inserts with `position_id`, `nft_token_id`, `pool_address` null, `version = 2`, `pool_id` set;
  - a V2 row without `pool_id` is rejected (check constraint `launches_v2_has_pool_id`);
  - two V2 rows with the same `(chain_id, pool_id)` are rejected (partial unique index);
  - `launch_whitelist` accepts up to many rows per launch and rejects a duplicate `(launch_id, wallet)`;
  - `get_token_holders` for a **V2** launch returns holders and excludes the PoolManager address (`0x8366a39cc670b4001a1121b8f6a443a643e40951`) and the launch's `staking_pool_address`; for a **V1** launch the result is byte-identical to the old function on the same data (call the old body saved as `get_token_holders_v1_reference` in the test);
  - the migration is idempotent (run twice, no error).
- [ ] **Step 3: Run, fail.**
- [ ] **Step 4: Write the migration** (`begin; … commit;`, `if not exists` everywhere, `alter column … drop not null` for the three V1-only columns, the check `constraint launches_v2_has_pool_id check (version = 1 or pool_id is not null)`, `create unique index if not exists launches_chain_pool_id_key on public.launches (chain_id, pool_id) where pool_id is not null`, grants on `launch_whitelist` matching the dump's grants for `launches` (select for anon/authenticated, all for service_role), and a `create or replace function public.get_token_holders(...)` with the same signature that adds: `(l.pool_address is null or tb.wallet_address <> lower(l.pool_address))`, `(l.version = 1 or tb.wallet_address <> '0x8366a39cc670b4001a1121b8f6a443a643e40951')`, `(l.staking_pool_address is null or tb.wallet_address <> lower(l.staking_pool_address))`, keeping the V1 fee-locker exclusion). Header comment: what it adds, that it is additive, how to roll back (drop the new columns/table/index/constraint and restore the old function body, quoted in the comment).
- [ ] **Step 5: Run the test, pass. Add it to `test:v2`.**
- [ ] **Step 6: Commit** `V2 data: additive launches/swaps/staking columns, whitelist table, holders exclude the PoolManager`.

---

### Task 3: Fork fixture and pure V2 decoding/row building (indexer)

**Files:**
- Create: `v2/scripts/fixtures.ts`, `indexer/src/v2/fixtures/fork-scenario.json` (output, committed), `indexer/src/v2/decode.ts`, `indexer/src/v2/rows.ts`, `indexer/src/v2/decode.test.ts`, `indexer/src/v2/rows.test.ts`
- Modify: `indexer/package.json` (`test:v2` += both)

**Interfaces:**
- Consumes: `v2Abis`, `V2_CHAINS` (Task 1).
- Produces:
  - `type V2Event = { kind: "launched" | "whitelist" | "swap" | "fee" | "snipe" | "cto" | "distributed" | "buyback" | "deferred" | "staked" | "unstaked" | "rewardNotified" | "claimed" | "rewardToPlatform" | "vaultClaimed" | "creatorSet"; address: Address; blockNumber: bigint; txHash: Hex; logIndex: number; args: Record<string, unknown> }`
  - `decodeV2Logs(logs: Log[], known: { pools: Set<Hex>; stakingPools: Map<Address, bigint /* launch id */>; vaults: Map<Address, bigint> }): V2Event[]`
  - `launchRow(e: V2Event, ctx: { chainDbId: number; blockTime: Date; pair: { symbol: string; decimals: number }; name: string; symbol: string }): LaunchV2Row` (all Task 2 columns; `stealth_until = blockTime + stealthMinutes`; `token_is_currency0 = token < pair` by address, native pair = `0x000…0` → token is always currency1 for ETH; `pool_address`, `position_id`, `nft_token_id` null; `fee_mode` = `"stakers"` if `baseDest = 0` else `"creator"` if `1` else `null`)
  - `swapRow(swap: V2Event, sameTx: V2Event[], ctx: { launchId: bigint; tokenIsCurrency0: boolean; txFrom: Address; blockTime: Date; pairToEth: number }): SwapV2Row` (fills `fee_platform/base/tax` from the `fee` event with the same pool id in the same tx, `snipe_tax_tokens` from `snipe`, `wallet = txFrom`, `volume_eth` = pair amount (gross, absolute) × `pairToEth`; amounts as decimal strings).
  - `stakingRewardRow`, `burnRow`, `whitelistRows` with exact column sets of Task 2.
- [ ] **Step 1: Fixture producer.** `v2/scripts/fixtures.ts` reuses the rehearsal's helpers (`scripts/lib/stack.ts`, `scripts/lib/universalRouter.ts`, `scripts/pairs.ts`) on `rhfork` (needs `RH_FORK_BLOCK`, refuse other networks and any build profile but `production`). Scenario, in order: deploy the stack; launch A on ETH with a first buy, a 2-wallet whitelist, stealth 10, base dest Stakers, tax 100 bps to Creator; in A's snipe window (t+1) a whitelisted buy and a non-whitelisted buy (snipe taxed) through the Universal Router; later a buy and a sell; launch B on USDG (base dest Creator, no tax); a buy on B; stake on A, `distribute` A, claim, unstake; creator-vault claim on B; launch C on cbBTC with base dest Burn and one buy, then `distribute` C (buy-back burn); `hook.cto` on B from the owner. Dump every log from the four contracts and the PoolManager (`Swap` with our pool ids), every involved block's timestamp, every tx's `from`, and the pair token symbol/decimals, to `indexer/src/v2/fixtures/fork-scenario.json` (bigints as strings). Document the fork block in the JSON.
- [ ] **Step 2: Run it** (`cd v2 && RH_FORK_BLOCK=<latest-50> npx hardhat run --build-profile production scripts/fixtures.ts --network rhfork`) and commit the JSON with the script.
- [ ] **Step 3: Failing tests.** `decode.test.ts`: loading the fixture, `decodeV2Logs` yields exactly the expected count per kind (3 launched, 1 whitelist, swaps ≥ 6, fee events = swaps with a fee, 1 snipe, 1 cto, distributed ≥ 2, 1 buyback, staked 1, unstaked 1, claimed ≥ 2); unknown pool ids' `Swap` logs are dropped. `rows.test.ts`: launch A's row has `version 2`, `pair_currency 0x000…0`, `creator_tax_bps 100`, `base_dest 0`, `tax_dest 1`, `stealth_until` = block time + 600 s, staking pool and vault addresses from the event, `range_tick_*` and `oracle_mean_tick` from the event; launch B `token_is_currency0` equals `BigInt(token) < BigInt(USDG)`; the snipe-window non-whitelisted buy row has `snipe_tax_tokens > 0` and the whitelisted one `null`; every swap row's `wallet` is the fixture's `tx.from`, not the router; fee parts sum to the hook's `FeeTaken` total.
- [ ] **Step 4: Implement `decode.ts` and `rows.ts`** with viem `decodeEventLog` and the generated ABIs. **Establish from the fixture** whether the PoolManager `Swap` amounts are net or gross of the hook fee (compare a swap's pair-side amount with the router input and the `FeeTaken` parts) and write the finding as a comment in `rows.ts`; `volume_eth` uses the gross pair amount.
- [ ] **Step 5: Run, pass; add to `test:v2`.**
- [ ] **Step 6: Commit** `V2 indexer: fork fixture, pure log decoding and row building`.

---

### Task 4: V2 ingestion wired into the indexer (prices, candles, graduation, staking, transfers)

**Files:**
- Create: `indexer/src/v2/pricing.ts`, `indexer/src/v2/store.ts`, `indexer/src/v2/ingest.ts`, `indexer/src/v2/ingest.test.ts`, `indexer/src/v2/pricing.test.ts`
- Modify: `indexer/src/indexer.ts` (one call inside `indexChain`, after the V1 sections, guarded by `isV2Enabled`), `indexer/src/candles.ts` only if a helper must be exported, `indexer/package.json`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  - `pairToEth(client, pair: Address, blockNumber: bigint): Promise<number>` — 1 for native ETH; else reads the pair's reference pool from the factory's `pairConfig(pair).oraclePool` (cached per pair) and its `slot0().tick` at `blockNumber`, returns ETH-per-whole-pair-unit using the pool's `token0()` orientation and both tokens' decimals; cached per `(pair, block)`.
  - `interface V2Store { upsertLaunches(rows); upsertWhitelist(rows); insertSwaps(rows); applyCandles(launchId, priceEthMcap, volumeEth, tx, logIndex, buckets); applyGraduation(launchId, ethValueDelta, tx, logIndex); insertStakingRewards(rows); insertBurns(rows); applyStakeDelta(launchId, wallet, delta, tx, logIndex); applyTokenTransfer(...); setCto(launchId, at) }` and `supabaseV2Store(supabase)`.
  - `indexV2Range(ctx: { client; store: V2Store; chain: V2ChainConfig; chainDbId: number }, fromBlock: bigint, toBlock: bigint): Promise<void>`.
- [ ] **Step 1: Failing tests.** `pricing.test.ts` with a fake client: ETH → 1; a USDG-like pair (6 dec) where USDG is token0 of the reference pool at tick T gives `1.0001^T × 10^(6-18)` per whole USDG; a pair that is token1 gives the inverse; cache hit on the second call (fake counts calls). `ingest.test.ts`: replay `fork-scenario.json` through `indexV2Range` with a fake client that serves the fixture's logs/blocks/txs and a recording fake store; assert: 3 launches upserted with all columns; whitelist rows for A; swap rows count and wallets; candles called once per swap with `volume_eth > 0` and a price equal to (pair per token from the swap's tick, decimals-adjusted) × `pairToEth` × total supply 1e9; graduation deltas = pair-side net change in ETH value; staking rows with `reward_currency` = pair and `dest`; the buy-back burn as a `token_burns` row with source `auto_claim`; `Cto` sets `cto_at` for B; stake deltas for A; re-running the same range writes nothing new (idempotency keys `tx_hash, log_index`).
- [ ] **Step 2: Run, fail.**
- [ ] **Step 3: Implement.** Reuse the existing RPCs (`apply_swap_to_candles`, `apply_graduation_tracking` with `p_threshold = 4.2`, `apply_stake_delta`, `apply_token_transfer`) through the store; the token `Transfer` scan covers V2 tokens the same way V1's does (find where V1 lists token addresses for the Transfer scan and include V2 launches); `getLogs` for the PoolManager filtered by `topics[1]` ∈ our pool ids in batches of 50 ids; the scan window and retries follow `lib/scanTuning.ts`. In `indexer.ts`, call `indexV2Range` for the same `[from, to]` the V1 sections use, only when `isV2Enabled(chainId)`; the cursor stays the chain's single `last_indexed_block` (V2 starts at `max(startBlock, cursor)`; on first enable the operator backfills — see Step 5).
- [ ] **Step 4: Run all indexer tests** (`npm run test:launch && npm run test:v2`), pass; `npx tsc --noEmit` in `indexer/`.
- [ ] **Step 5: Backfill script** `indexer/scripts/backfill-v2.ts` (`--dry-run` default, `--apply` writes): runs `indexV2Range` from `startBlock` to the current cursor in windows; prints counts. Test it in dry-run against the fixture fake client in `ingest.test.ts` (count output). Add `"backfill:v2": "tsx scripts/backfill-v2.ts"`.
- [ ] **Step 6: Commit** `V2 indexer: launches, whitelists, V4 swaps in ETH value, candles, graduation, staking and burns; backfill`.

---

### Task 5: Frontend V2 primitives — encoding, math, hooks (unit-tested)

**Files:**
- Create: `frontend/lib/v2/encode.ts`, `frontend/lib/v2/math.ts`, `frontend/lib/v2/encode.test.mts`, `frontend/lib/v2/math.test.mts`, `frontend/hooks/v2/useV2Pairs.ts`, `frontend/hooks/v2/useV2PoolState.ts`, `frontend/hooks/v2/useV2Quote.ts`, `frontend/hooks/v2/useV2Swap.ts`, `frontend/hooks/v2/useV2Staking.ts`
- Modify: `frontend/lib/api.ts` (`LaunchRow` gains the Task 2 columns, all optional/nullable; `version: 1 | 2`)

**Interfaces:**
- Consumes: Task 1 (`getV2Chain`, `v2Abis`), Task 2 column names.
- Produces:
  - `poolKeyFor(row: LaunchRow, chain): PoolKey` (`currency0/1` sorted, `fee 0`, `tickSpacing row.tick_spacing`, `hooks chain.hook`) and `poolIdOf(key): Hex` (equals `row.pool_id`).
  - `encodeV4SwapExactInSingle({ key, zeroForOne, amountIn, minOut, hookData = "0x" }): { commands: Hex; inputs: Hex[] }` — byte-for-byte equal to `v2/scripts/lib/universalRouter.ts` (six-field params, `minHopPriceX36 = 0`; actions SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL as the script does).
  - `pairPerTokenFromTick(tick: number, tokenIsCurrency0: boolean, pairDecimals: number): number`, `bondingPercent(tick, rangeLower, rangeUpper, tokenIsCurrency0): number` (0 at the start edge, 100 at the far edge, clamped), `snipeBpsAt(secondsSinceLaunch: number): 9900 | 6600 | 3300 | 0`, `feeBreakdown(grossPair: bigint, creatorTaxBps: number): { platform, base, tax, net }` (floor on exact-in, same split as `v2/contracts/libraries/IgnitionXFeeMath.sol`).
  - Hooks: `useV2Pairs(chain)` → enabled pairs with symbol, decimals, `previewRange` (start market cap in ETH); `useV2PoolState(row)` → `{ tick, sqrtPriceX96, liquidity }` from StateView; `useV2Quote(row, side, amountIn)` → V4 Quoter `quoteExactInputSingle` result (debounced 350 ms as V1); `useV2Swap(row)` → `buy(amountIn, minOut)` / `sell(...)` including Permit2 approval flow for ERC-20 input (token → Permit2 `approve` max once; Permit2 `approve(token, router, amount, expiry)`); `useV2Staking(row)` → `stake/unstake/claim/earned/balance/totalStaked`, `distribute()` (escrow `distribute(poolKey)`), `vaultClaimable/claimVault`.
- [ ] **Step 1: Failing tests.** `encode.test.mts`: for three fixed inputs (ETH buy exact-in, token sell exact-in, USDG buy), `encodeV4SwapExactInSingle` output equals the bytes produced by `v2/scripts/lib/universalRouter.ts` for the same inputs (copy those expected hex strings into the test by running the v2 helper once — commit the command used in a comment). `math.test.mts`: `poolIdOf` equals a known pool id from the fork fixture; `pairPerTokenFromTick` for tick 206800 / ETH / currency1 ≈ the rehearsal's 1.0453 ETH fully diluted (÷ 1e9 supply); `bondingPercent` 0/50/100 at start/middle/end for both orientations; `snipeBpsAt` 0→9900, 0.9→9900, 1→6600, 2→3300, 3→0, 10→0; `feeBreakdown(10_000n, 100)` = platform 50, base 50, tax 100, net 9800 and the parts always sum to the fee for random inputs (property loop of 1,000).
- [ ] **Step 2: Run** (`cd frontend && npx tsx lib/v2/encode.test.mts && npx tsx lib/v2/math.test.mts`), fail.
- [ ] **Step 3: Implement** `encode.ts`, `math.ts`, then the hooks (wagmi `useReadContract(s)` / `useWriteContract`, `chainId` always passed explicitly as elsewhere in the codebase).
- [ ] **Step 4: Tests pass; `npx tsc --noEmit` clean.**
- [ ] **Step 5: Commit** `V2 site: pool keys, Universal Router encoding, price/bonding/fee math and V2 hooks`.

---

### Task 6: V2 create page

**Files:**
- Create: `frontend/components/v2/V2CreateForm.tsx`, `frontend/components/v2/PairChoice.tsx`, `frontend/components/v2/DestinationChoice.tsx`, `frontend/components/v2/WhitelistEditor.tsx`, `frontend/components/v2/StealthChoice.tsx`, `frontend/lib/v2/createParams.ts`, `frontend/lib/v2/createParams.test.mts`
- Modify: `frontend/app/[chain]/create/page.tsx` (render `V2CreateForm` when `getV2Chain(chain.chainId)` is defined; V1 otherwise), `frontend/components/create/LaunchSummary.tsx` and `TokenPreviewCard.tsx` (accept V2 values: pair symbol, tax, destinations, stealth)

**Interfaces:**
- Consumes: Task 5 hooks and math; existing `uploadTokenMedia`, `saveLaunchMetadata`, `LaunchedModal`, `FormSection`, `MainSocialFields`.
- Produces: `buildLaunchParams(form: V2FormState, info: TokenInfo): LaunchParams` and `validateV2Form(form, ctx: { isTickerTaken: boolean; cooldownEndsAt: number | null; now: number }): string[]` (error messages), `msgValueFor(form): bigint` (`CREATION_FEE` + first buy when the pair is native).
- [ ] **Step 1: Failing tests** `createParams.test.mts`: whitelist trimmed, deduplicated case-insensitively, invalid addresses rejected, max 10; tax 0–3% → bps 0–300 in 10-bps steps; stealth 0–60; native pair → `msgValue = 0.0005 ETH + firstBuy`, USDG pair → `msgValue = 0.0005 ETH` (first buy paid by approval); `minTokensOut` = preview × (1 − slippage) and `0n` when no first buy; ticker-taken and cooldown produce the exact messages.
- [ ] **Step 2: Run, fail. Step 3: Implement** the pure module, then the form: sections in the existing two-column layout with live preview — Identity and socials (unchanged components), **Pair** (cards for each enabled pair: symbol, logo, start market cap in ETH from `previewRange`), **Fees** (creator tax slider 0–3% in 0.1% steps; destination for the 0.5% share and for the tax: Stakers default / Creator / Buy-back & burn, with one-line explanations), **Launch protection** (snipe-tax notice "99% → 66% → 33% → 0 over the first 3 seconds, buys only, paid to the platform"; whitelist editor with the disclosure "Whitelisted wallets are public and can buy for others"), **Stealth** (0–60 minutes, "hidden from lists until then; direct link works"), **First buy** (amount in the pair token, approval button for ERC-20 pairs, slippage), **Summary** (creation fee 0.0005 ETH, 1% trade fee split, tax, destinations, total to pay). Launch: upload logo → `createToken(buildLaunchParams(...))` with `value = msgValueFor(form)` → decode `TokenLaunchedV2` from the receipt → banner upload + `saveLaunchMetadata` + `LaunchedModal` (unchanged flow).
- [ ] **Step 4: Tests pass; type-check; browser check** with `NEXT_PUBLIC_V2_ENABLED=true` in `frontend/.env.local` on the dev server (reads the live mainnet factory): pairs ETH/USDG/cbBTC render with start market caps; validation messages appear; the summary updates; with the flag unset the V1 page renders unchanged. Screenshots to the report. (No transaction is sent.)
- [ ] **Step 5: Commit** `V2 site: create page — pair, creator tax, destinations, whitelist, stealth, first buy`.

---

### Task 7: V2 token page — price, bonding bar, Buy/Sell, safety panel

**Files:**
- Create: `frontend/components/v2/V2BuySellPanel.tsx`, `frontend/components/v2/V2SafetyPanel.tsx`, `frontend/components/v2/V2Badge.tsx`
- Modify: `frontend/app/[chain]/token/[address]/page.tsx` (branch on `row.version === 2`), `frontend/components/token/MarketCapBar.tsx` (accept a precomputed percent), `TokenHeader.tsx` (V2 badge + pair badge), `TradesTable.tsx` (pair symbol/decimals, snipe-tax column for V2), `HoldersList.tsx` / `TopHoldersMini.tsx` (no V1-only assumptions for V2)

**Interfaces:**
- Consumes: Tasks 5 and 2.
- Produces: `V2BuySellPanel({ row, chain })`, `V2SafetyPanel({ row, chain })`, `V2Badge({ pairSymbol })`.
- [ ] **Step 1: Implement the panel** mirroring `BuySellPanel.tsx`'s layout and states: Buy (input in the pair token; ETH needs no approval; USDG/cbBTC → Permit2 approval) and Sell (input in the token; Permit2 approval); quote from `useV2Quote` shown net of fees with the `feeBreakdown`; during the first 3 seconds after launch, a warning with the current snipe rate (`snipeBpsAt`) for non-whitelisted wallets; slippage presets 1/5/10%; execute button variant `signal` for Buy, `danger` for Sell; errors from the contracts mapped to readable messages (`PartialFillUnsupported`, `ExactOutputDisabledDuringSnipe`, slippage).
- [ ] **Step 2: Bonding bar and price**: `bondingPercent` from `useV2PoolState` tick and the row's range; market cap in ETH value = `pairPerTokenFromTick` × pair→ETH (native: 1; else the indexer's latest candle close ÷ supply, or a live read of the reference pool through `useReadContract` — use the candle when present) × 1e9.
- [ ] **Step 3: Safety panel**: creator tax and destinations; whitelist wallets (from `launch_whitelist`) each with what they bought in the first 3 seconds (swaps of that wallet with `timestamp < launch + 3 s`); the creator's first buy (`first_buy_amount` → `first_buy_tokens_out`, % of supply); total snipe tax collected (sum of `snipe_tax_tokens`); stealth status. Copy states plainly that whitelisted wallets can buy for others.
- [ ] **Step 4: Type-check; browser check** with the flag on: a V2 token page renders from a fixture-like row inserted into a **local** Supabase-free mock (render the components in isolation with a test row via a dev-only route `app/[chain]/dev/v2-preview/page.tsx` guarded by `process.env.NODE_ENV !== "production"`, deleted before commit if not needed) or against a real V2 token if one exists on mainnet by then; V1 token page unchanged with the flag on and off. Screenshots.
- [ ] **Step 5: Commit** `V2 site: token page — V4 price, bonding by tick, Buy/Sell via the Universal Router, safety panel`.

---

### Task 8: V2 staking, creator claim and Distribute

**Files:**
- Create: `frontend/components/v2/V2StakingPanel.tsx`, `frontend/components/v2/V2ClaimPanel.tsx`
- Modify: `frontend/components/stake/RewardPanel.tsx` / `frontend/lib/rewardPanel.ts` (route V2 rows to the V2 panels; V1 logic unchanged), the token page and `app/[chain]/stake/page.tsx` where they list staking pools

**Interfaces:**
- Consumes: `useV2Staking` (Task 5), Task 2 columns.
- [ ] **Step 1: Failing test** in `frontend/lib/rewardPanel.test.mts`: a V2 row routes to `"v2-staking"` when `base_dest` or `tax_dest` is Stakers and to `"v2-creator"` for the creator's wallet when either is Creator; every existing V1 case unchanged.
- [ ] **Step 2: Implement**: staking panel (stake/unstake/claim; earned and APY in the pair token with its decimals; note that the first stake pays out pending fees first, so it costs more gas; if `stake` reverts with `StakersPayoutPending`, explain that a payout is blocked and staking is temporarily unavailable while unstake/claim still work); creator panel (claimable, claim, hand over with `setCreator`); a **Distribute fees** button (`ignite` variant) calling `escrow.distribute(poolKey)` with the pending amounts per destination from `escrow.pending`.
- [ ] **Step 3: Tests pass; type-check; browser check** (flag on, V2 row from the dev preview or a real token). Screenshots.
- [ ] **Step 4: Commit** `V2 site: staking, creator vault claim and permissionless distribute`.

---

### Task 9: Lists, stealth, swap-page note, docs and admin CTO

**Files:**
- Modify: `frontend/lib/api.ts` (`getLaunches`), `frontend/hooks/useLaunches*.ts` / `useLaunchesWithStats.ts` (stealth filter incl. the realtime INSERT path), `frontend/components/TokenCard.tsx`, `frontend/components/TopIgnitor.tsx` (V2 + pair badge; fee pill from `base_dest`), `frontend/app/[chain]/swap/page.tsx` (V2 token selected → "Trade on its token page" link instead of a quote), `frontend/app/docs/page.tsx` (V2 section), admin CTO view (V2: show a "Run in the Safe" instruction with the hook address and `cto(poolId)` calldata instead of sending)
- Create: `frontend/lib/v2/stealth.ts`, `frontend/lib/v2/stealth.test.mts`

**Interfaces:**
- Produces: `isHiddenByStealth(row: Pick<LaunchRow, "version" | "stealth_until">, now: number): boolean`.
- [ ] **Step 1: Failing test**: V1 never hidden; V2 hidden while `now < stealth_until`, visible at and after; null `stealth_until` visible.
- [ ] **Step 2: Implement** the filter in every list query/hook (server-side `.or("stealth_until.is.null,stealth_until.lte.<now>")` where the query is built, plus the client helper for realtime inserts and cached lists); the token page itself never filters (direct link works). Badges, swap note, docs section (pairs and pricing, fees and destinations, snipe tax, whitelist disclosure, stealth, creation fee, first buy, staking harvest behaviour), admin CTO instruction (calldata via viem `encodeFunctionData`).
- [ ] **Step 3: Tests pass; type-check; browser check** of home (badges), a stealth row hidden then shown, the swap page note, the docs section, the admin view (flag on and off). Screenshots.
- [ ] **Step 4: Commit** `V2 site: badges, stealth in lists, swap-page note, docs and the Safe CTO instruction`.

---

### Task 10: Rollout runbook and final checks

**Files:**
- Modify: `docs/ignition-x-migration.md` (phase 2 becomes "V2 launch day"), `frontend/.env.example` (or the runbook) documenting `NEXT_PUBLIC_V2_ENABLED`, `indexer` env docs for `V2_ENABLED`

- [ ] **Step 1: Write the launch-day sequence** into the runbook, replacing the phase-2 order where it differs: (1) apply `indexer/migrations/2026-10-09-v2-launches.sql` (operator; verify with the queries from Task 2's test); (2) switch hoodxchange.com off (maintenance flag, then remove its launchpad Caddy hosts per the existing 2.5 steps) **before** step 4; (3) move the indexer, PROBETS worker and `hoodxswap-bot` to `~/ignitionx` (existing 2.1c stop-then-start), set `V2_ENABLED=true` in `~/ignitionx/indexer/.env`; (4) run `npm run backfill:v2 -- --apply` from the start block; (5) set `NEXT_PUBLIC_V2_ENABLED=true` in `~/ignitionx/frontend/.env.local`, rebuild, `pm2 restart ignitionx`; (6) a first real V2 launch with a small first buy, a buy and a sell from the token page, checks on the token page, lists and candles. Each with verify and rollback (flag off + rebuild; migration rollback in its header).
- [ ] **Step 2: Full checks**: `cd indexer && npm run test:launch && npm run test:v2 && npx tsc --noEmit`; `cd frontend && npx tsc --noEmit` and every `lib/**/*.test.mts` touched; V1 regression browser pass (home, a V1 token page, create page V1 with the flag off). Report.
- [ ] **Step 3: Commit** `Runbook: V2 launch day — migration, hoodxchange off, indexer move, backfill, flags`.

---

## Self-review notes (controller)

- Spec coverage: schema (T2), ingestion incl. whitelist/swaps/fees/snipe/escrow/staking/vault/transfers/CTO (T3–T4), pricing to ETH and graduation (T4), ABIs/config (T1), create page (T6), token page trading + safety + bonding (T7), staking/claims/distribute (T8), lists/stealth/swap note/docs/admin (T9), testing without production (T2–T9), rollout incl. hoodxchange-off-before-indexing order and indexer move (T10). Out of scope per spec: swap-page V4 routing, multichain, PROBETS.
- The off switch makes every task independently shippable: nothing changes on ignition-x.com until Task 10's flags.
