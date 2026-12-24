# Ignition X V2 — indexer and site design

Date: 2026-10-07 · Status: design approved in chat. Sub-projects 2 (indexer) and 3 (site) of the V2 launchpad;
sub-project 1 (contracts) is `2026-10-02-hoodx-v2-contracts-design.md` (built, tasks 1–8). Branch `ignitionx`.

Inputs: the contract interfaces in `v2/contracts` (LaunchFactoryV2 incl. Task 8's TWAP range and `previewRange`,
IgnitionXHook, FeeEscrowV2, StakingPoolV2, CreatorVaultV2), the V4 brief
(`docs/research/2026-10-02-v4-hook-technical-brief.md`, incl. the 2026-10-03 Universal Router correction), the
survey `.superpowers/v2-site-survey.md` and the live schema dump `.superpowers/public-schema.sql` (not committed).

## Decisions (operator, 2026-10-07)

| Topic | Decision |
|---|---|
| Create on Ignition X | **V2 only** once the V2 contracts are configured for the chain; until then the create page launches on V1 as today. V1 tokens stay listed, tradable, stakable and claimable. |
| Where V2 trades first | **Token page** (Buy/Sell via the Uniswap Universal Router). The swap page lists V2 tokens with a "Trade on its token page" link; V4 routing on the swap page is a later release. |
| Data model | **One `launches` table with `version`** (1 = V1 default, 2 = V2); V1 and V2 share candles, swaps, stats and leaderboards. |
| hoodxchange.com | Retired when Ignition X launches V2. **Order rule:** hoodxchange.com is switched off no later than the moment V2 indexing goes live, so the old frontend (which does not filter by version) never shows a V2 token. No change to `hoodx-green`. |
| Indexer location | When V2 ships, the indexer **and** the PROBETS worker move from `~/hoodxchange` to `~/ignitionx` (stop-then-start, same env). The `ignitionx` indexer still indexes V1 exactly as today. |
| Off switch | Everything V2 in the indexer and the site is keyed on V2 addresses in the chain config; with them unset (today), behaviour is exactly the current V1 behaviour. |

## Part A — indexer and data

### Schema (additive migration; reversible by dropping the new objects)
- `launches`: add `version smallint not null default 1`, `pool_id text` (bytes32 hex), `pair_currency text`
  (`0x000…0` for native ETH), `pair_symbol text`, `pair_decimals smallint`, `token_is_currency0 boolean`,
  `tick_spacing integer`, `range_tick_lower integer`, `range_tick_upper integer`, `oracle_mean_tick integer`,
  `creator_tax_bps smallint`, `base_dest smallint`, `tax_dest smallint` (the contract's `Dest` enum values),
  `stealth_until timestamptz`, `staking_pool_address text`, `creator_vault_address text`, `first_buy_amount text`,
  `first_buy_tokens_out text`. Make `position_id`, `nft_token_id`, `pool_address` nullable. Unique index on
  `(chain_id, pool_id)` where `pool_id is not null`. A check that V2 rows carry `pool_id`.
- New `launch_whitelist (launch_id, wallet, primary key (launch_id, wallet))`.
- `swaps`: add `pool_id text`, `fee_platform text`, `fee_base text`, `fee_tax text`, `snipe_tax_tokens text`;
  `pool_address` nullable.
- Staking tables (`stake_events`, `staked_balances`, `staking_reward_events`): add `reward_currency text`,
  `reward_decimals smallint` where a reward amount is stored (V1 rows keep null = WETH/18).
- Any SQL function that hard-codes WETH/18 decimals or V3 columns and is reached by V2 rows gets a version-aware path
  (identified from the dump during planning: candle and graduation functions, holders, trending stats).
- Migration applied by the operator on production after review; tested first on PGlite against the dump's DDL.

### Ingestion (same `indexChain` loop, new section after the V1 sections, only when the chain has V2 addresses)
1. `LaunchFactoryV2.TokenLaunchedV2` → upsert `launches` (version 2, every field above; `stealth_until =
   block time + stealthMinutes`), `launch_whitelist` from the event's whitelist, pair symbol/decimals read once.
2. `IgnitionXHook.WhitelistSet` → `launch_whitelist` (canonical, idempotent); `Cto` → `launches.cto_at` like V1.
3. `PoolManager.Swap` (`0x8366a39CC670B4001A1121B8F6A443A643e40951`), filtered by `topics[1] ∈ {our pool ids}`
   (batched) → `swaps` with `pool_id`; the trader (`wallet`) = the transaction's `from` (the on-chain sender is the
   Universal Router). Hook `FeeTaken` / `SnipeTaxTaken` in the same transaction attach fee and snipe amounts to the
   swap row. Whether the Swap event's amounts are net or gross of the hook's fee is established on the fork and
   documented; volume is stored gross in pair units.
4. Candles, market cap and graduation in **ETH value**: native-ETH pairs as V1; other pairs converted at index time
   with the pair's reference V3 pool (the same `oraclePool` the factory uses, read from `PairSet`), spot or a short
   TWAP, cached per block. Graduation when the pair amount in the pool × pair→ETH ≥ 4.2 ETH. Bonding % for the
   site can also be derived from the tick's position in `[range_tick_lower, range_tick_upper]`.
5. `FeeEscrowV2.Distributed` / `BoughtBackAndBurned` / `PayoutDeferred` / `PlatformSwept` → payout history
   (`staking_reward_events` with reward currency; burns into `token_burns`).
6. `StakingPoolV2` (`Staked`, `Unstaked`, `RewardNotified`, `Claimed`, `RewardSentToPlatform`) and `CreatorVaultV2`
   (`RewardNotified`, `Claimed`, `CreatorSet`) → the existing staking tables via the existing RPCs where they fit,
   with reward currency/decimals.
7. Token `Transfer` → existing holder tracking (same as V1; the staking pool is excluded from holders as V1).
- ABIs: a small generator copies the needed ABIs from `v2/artifacts` into `indexer/src/abis/v2.ts` and
  `frontend/config/abisV2.ts` (committed output; re-run after any contract change).
- Config: per chain `v2: { factory, hook, escrow, poolManager, startBlock }` in both chain configs, unset today.

## Part B — the site

- **Create page** (`app/[chain]/create`): when the chain has V2 addresses, the V2 form; else V1 as today. Fields:
  pair (from the factory's enabled `pairConfig`s: ETH, USDG, cbBTC) with the start market cap from `previewRange`;
  creator tax 0–3% (slider, 0.1% steps); destination of the 0.5% base share and of the tax (Stakers default /
  Creator / Buy-back-and-burn); whitelist editor (≤ 10 wallets, plain wallets only, with the disclosure that
  whitelisted wallets are shown publicly and can buy for others); stealth 0–60 minutes; the fixed 0.0005 ETH fee;
  the snipe-tax notice (99 → 66 → 33 → 0% over 3 s, buys only); first buy in the pair token with an approval for
  ERC-20 pairs; `isTickerTaken` pre-check; the 1-hour cooldown from `lastLaunchAt`. The launch decodes
  `TokenLaunchedV2`; the existing LaunchedModal and metadata save flow are reused.
- **Token page** (version 2): price from V4 `StateView.getSlot0(poolId)` with pair-decimals scaling; Buy/Sell via
  the Universal Router (`execute`, `V4_SWAP`, six-field `ExactInputSingleParams` with `minHopPriceX36 = 0`),
  Permit2 approvals for ERC-20 input, quotes from the V4 Quoter (net of the 1% + creator tax and, in the first 3 s,
  the snipe tax), slippage presets as V1; bonding bar from the tick position; a **safety panel**: whitelist wallets
  and what each bought in the launch window, the creator's first buy, snipe-tax proceeds, creator tax and
  destinations; V2 staking panel (stake, unstake, claim, earned in the pair token), creator-vault claim for the
  creator, and a "Distribute fees" button (`FeeEscrowV2.distribute`, permissionless).
- **Lists**: "V2" badge and pair badge on cards and the top card; stealth tokens are left out of every list and
  realtime insert until `stealth_until` (a direct link still opens the token page); fee-mode pill reflects the
  base destination.
- **Swap page**: V2 tokens show "Trade on its token page" instead of a quote.
- **Docs page**: a V2 section (pairs, fees, destinations, snipe tax, whitelist disclosure, stealth, creation fee).
- **Admin**: V2 CTO via the hook's `cto(id)` (owner = Safe, so the admin page links to the Safe transaction rather
  than sending it), shown in the existing CTO view.

## Testing
- The production database is never used for tests. Indexer: PGlite with the dump's DDL + the migration, fed by a
  local Hardhat fork of 4663 with V2 deployed by the Task 7 deploy script (rehearsal) and scripted launches/trades
  (ETH, USDG, cbBTC; whitelist; snipe window; distribute; stake/claim; CTO). Assertions on rows, not on logs.
- Site: type-check; unit tests for the swap encoding (byte-for-byte against `v2/scripts/lib/universalRouter.ts`),
  quote/fee math and bonding %; a browser run against the fork node with the V2 addresses of the rehearsal
  (create on each pair, buy/sell, stake/claim, distribute), screenshots.
- V1 behaviour unchanged with V2 unset: existing indexer tests and a browser check of a V1 token page.

## Rollout (operator, after the V2 mainnet deploy)
1. Apply the migration. 2. Put the V2 addresses in the configs, deploy the `ignitionx` build. 3. Switch off
hoodxchange.com and move the indexer + PROBETS worker (+ the Telegram swap bot) to `~/ignitionx` in one window
(phase 2 of `docs/ignition-x-migration.md`). 4. Verify a V2 launch end to end on mainnet with a small first buy.

## Out of scope (later)
V4 routes on the swap page; multichain (chain selector, other chains); PROBETS changes.
