# Pons (pons v2) on Robinhood Chain: how tokens are created and traded

Research date: 2026-10-01. Chain: Robinhood Chain mainnet, chain id 4663, block ~77,690,000.
Method: read-only. I read the verified V2 source on Sourcify, made on-chain `eth_call` / `eth_getLogs` reads against the public RPC (`https://rpc.mainnet.chain.robinhood.com`), and read the official app, the docs and third-party articles. I did not connect a wallet, sign anything or submit any form. On the create page I typed a test value into the creator-tax box to see the fee label change, then cleared it. Nothing was sent.

**Evidence labels used below**
- **[CHAIN]**: I read this myself on-chain: verified source (Sourcify exact match) and/or a live contract read or log query.
- **[DOCS]**: Pons's own docs or app (docs.ponsfamily.com, www.ponsfamily.com).
- **[3P]**: reported by a third party (articles, Bitquery, analysts). Not independently verified unless I say so.
- **CONFLICT**: sources disagree, and I say which one the chain supports.

## Source index

| Tag | Source |
|---|---|
| S-V2 | Pons v2 docs: https://docs.ponsfamily.com/docs/v2 |
| S-V1 | Pons v1 docs: https://docs.ponsfamily.com |
| S-APP | Create page: https://www.ponsfamily.com/launchpad/create ; token page example https://www.ponsfamily.com/launchpad/0x812486EAea648819853F8E372dc9f1516C7868Bd ; analytics https://www.ponsfamily.com/analytics |
| S-JS | Pons frontend JS bundle served by www.ponsfamily.com (`/_next/static/immutable/chunks/3pyhw92mtrx2y.js`, `00f0nnnmth2az.js`) |
| S-SRC | Sourcify verified source, e.g. https://sourcify.dev/server/v2/contract/4663/0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e (factory; same for hook, escrow, vault, locker, executor, deployer, router) |
| S-BQ | Bitquery Pons API doc: https://docs.bitquery.io/docs/blockchain/robinhood/pons-api/ |
| S-BQI | Bitquery investigation: https://bitquery.io/investigations/pons-launchpad |
| S-CN | crypto.news V2 announcement: https://crypto.news/robinhood-chain-launchpad-pons-announces-v2-with-uniswap-v4-upgrade/ |
| S-CNU | crypto.news, Uniswap Labs buys PONS: https://crypto.news/uniswap-labs-buys-pons-as-robinhood-chain-launchpad-fees-surge/ |
| S-CNP | crypto.news, Pons vs pump.fun: https://crypto.news/pons-vs-pumpfun-launchpad-war-robinhood-chain/ |
| S-CMS | Cryptonomist: https://en.cryptonomist.ch/2026/07/23/pons-v2-upgrade-eth-bonding-curve/ |
| S-CG | CoinGabbar V1 vs V2: https://www.coingabbar.com/en/pons-launchpad-guide-understanding-token-launches |
| S-DW | Datawallet: https://www.datawallet.com/crypto/pons-explained |
| S-AA | AirdropAlert creator guide: https://airdropalert.com/blogs/launch-token-on-pons/ ; PONS token: https://airdropalert.com/blogs/what-is-pons-token/ ; vs Pools: https://airdropalert.com/blogs/pons-family-vs-pools-trade/ |
| S-TB | The Block, $18.4M ring: https://www.theblock.co/news/defi/2026-09-27-onchain-analyst-links-18-4-million-in-robinhood-chain-memecoin-extractions-to-single-rug-pull-operation-416960 |
| S-YH | Yahoo Finance, exemptions: https://finance.yahoo.com/markets/crypto/articles/pons-v2-exemptions-put-robinhood-103042949.html |
| S-BQR | Bitquery 56-launch crew (via cryptonews.net): https://cryptonews.net/news/security/33511324/ |
| S-CC | ChainCatcher: https://www.chaincatcher.com/en/article/2292742 |
| S-BX | BingX: https://bingx.com/en/learn/article/what-is-pons-crypto-and-how-does-pons-robinhood-launchpad-work |
| S-TS | TrustSwap guide: https://trustswap.com/robinhood/pons |
| S-CD | CoinDesk on X: https://x.com/CoinDesk/status/2095526392926531642 |

## 0. Which domain is official

- **Official: `ponsfamily.com`** (app at `www.ponsfamily.com/launchpad`, docs at `docs.ponsfamily.com`), run by "Pons Labs, LLC". The official X account is **@ponsdotfamily**. [DOCS: S-V1, S-APP footer]
- `pons.family` **does not resolve**: DNS returns no records (I checked by fetch and by curl on 2026-10-01). The name comes from the X handle (@ponsdotfamily) and from articles that write "Pons Family". It is not a working site. [CHAIN-equivalent: my own network check]
- `ponspad.app` (and `www.`) returns **HTTP 404**. It is not linked from any official page, so treat it as unofficial or parked. [my own check]
- `ponsfamily.com` returns a 308 redirect to `www.ponsfamily.com` (served by Vercel). [my own check]
- TrustSwap's guide guesses "pons.fun". That is unverified and not official. [3P: S-TS]

## 1. Creation flow, step by step

### 1.1 Create page fields (V2 tab, read on 2026-10-01) [DOCS: S-APP]
The page has a **v2 / v1** tab switch. V2 is the default. V1 still exists as a tab, but the V1 factory has made **0 launches in the last ~1M blocks** [CHAIN]. The fields are:

| Field | Notes |
|---|---|
| Name | Required. Contract limit is 64 bytes. [CHAIN: `PonsV2LaunchDeployer.MAX_NAME_LENGTH`] |
| Ticker ("symbol") | Required. Must be non-empty and at most **16 bytes**. **No uniqueness check**, and names and tickers can be copied. [CHAIN; DOCS risk section] |
| Description | Optional. Up to 2,048 bytes. [CHAIN] |
| Token image ("Choose image") | Stored as a `logo` string (an IPFS URI in the docs example), up to 512 bytes. [CHAIN; S-V2] |
| X profile (`x.com/` handle), Telegram (`t.me/` username) | The UI shows only these two. On-chain the `Socials` struct has twitter, telegram, discord, website and farcaster, each up to 256 bytes. [CHAIN] |
| **Paired asset** | A dropdown with **72 options**: ETH plus 71 approved ERC-20s (full list in §5). The UI shows the graduation threshold for the chosen asset ("Graduates once the curve raises 4.2 ETH"). |
| **Developer buy** | An amount in the pair asset. It is sent through the `PonsV2LaunchAndBuy` router, so launch and first buy happen in **one atomic transaction** that cannot be front-run. The buy recipient is exempt from the snipe tax. **There is no cap**: the contract says "Anyone, the deployer included, may buy any amount from the curve." [CHAIN: router, token NatSpec] |
| Advanced → **Holder fee sharing** (toggle) | "Route this launch's creator fees to its holders, split pro-rata for each holder to claim from their profile menu." Mechanism in §7. |
| Advanced → **Creator wallet** | Receives creator fees and creator tax. Defaults to the connected wallet. |
| Advanced → **Creator tax %** | Label: "Traders pay 1.00% in total, up to 10% of it yours." I typed 5 and the label became "Traders pay **6.00%** in total". I typed 10 and it became "**11.00%**". So the tax is **added on top of** the 1% base fee, from 0 to 10 percentage points. [DOCS: S-APP; CHAIN: `maxCreatorTaxBps() = 1000`] |
| Advanced → **Snipe tax exemptions** | An address list with an "Add wallet" button. Help text: "Buys in the launch second pay 99%, decaying to zero across 3s. Declare the wallets your team opens with." |
| Summary panel | Launch fee **0.0005 ETH**, Paired with, Trade fee 1.00%, Launch window "99% snipe tax, 3s", Graduation 4.2 ETH, Liquidity "Locked". |

There is no buyback toggle on the page, but `TokenParams.buybackEnabled` exists on-chain. The docs example sets it to `true`. [CHAIN; S-V2]

### 1.2 What the launch transaction does [CHAIN: `PonsV2LaunchFactory._launchToken`]
1. It checks `canLaunch(caller)`. `launchEnabled` has been **true** (public) since **2026-08-04 18:01 UTC**. Before that, launching was whitelist-only. The whitelist was set on 2026-08-03 for the deployer `0xFdDE…CC36` and for `0x495c…480b`. [CHAIN: `LaunchEnabledUpdated` and `WhitelistedLauncherUpdated` logs]
2. It requires `msg.value == launchFee` (0.0005 ETH, paid in ETH even for ERC-20 pairs). The fee goes **immediately** to `memeHook.protocolFeeRecipient()`, which is the Safe `0x263e…19Dd`. [CHAIN]
3. It checks name and symbol are non-empty, `creatorTaxBps ≤ maxCreatorTaxBps` (1,000), the pair is approved, the config is enabled, and the combined fee is at most 20%.
4. Optionally it checks the **economics pin**. `expectedEconomics` is a keccak hash of phantom reserve, threshold, supply, curve fee, pool fee, tick spacing and the four fee-policy terms. If the owner changed terms after the creator read them, the launch reverts. [CHAIN]
5. `PonsV2LaunchDeployer` deploys the **curve and the token with CREATE2**, using salt `keccak256(originalDeployer, userSalt)`. **Vanity addresses** are supported: mine a salt offline and check it with `predictLaunchAddresses`. Salts are namespaced per launcher, so nobody can squat your address. [CHAIN; S-V2]
6. The whole supply is minted to the curve. The curve is initialised, and the launcher and creator-fee recipient are exempted from the snipe tax, plus up to 32 extra addresses. The launch record and the fee policy are **snapshotted**. The factory emits `TokenLaunched`.

### 1.3 Launch protections
- **V2 snipe tax** [CHAIN: `PonsV2BondingCurve.currentSnipeTaxBps`]
  - Formula: `snipeTaxStartBps >> ((elapsed * 14) / snipeTaxSeconds)`, where `elapsed` is whole seconds of `block.timestamp` since launch. It applies to **buys only**. Sells are never taxed by it.
  - Live values: `snipeTaxStartBps = 9900` and `snipeTaxSeconds = 3`. Each curve snapshots the window at creation.
  - With the 3 s window: t=0 s gives 9,900 bps requested. The buy is capped at `10000 − feeBps − creatorTaxBps − 100`, which is 9,800 with no creator tax, so the buyer pays 98% plus the 1% fee and **always keeps at least 1%**. t=1 s gives **618 bps (6.18%)**, t=2 s gives **19 bps**, and t≥3 s gives **0**.
  - Robinhood Chain makes about 10 blocks per second (50.85M blocks in 58.3 days, which I measured), so the window is about 30 blocks.
  - It is keyed on the **recipient** of the tokens, not the sender.
  - The tax is **not burned**. It is added to the base-fee bucket, so it is split 30% protocol and 70% creator (§6). [CHAIN; S-V2]
  - **History on-chain**: the code default is 15 s. The owner set it to **5 s on 2026-08-03 19:16 UTC** and to **3 s on 2026-08-05 03:22 UTC** (`SnipeTaxSecondsUpdated` logs). [CHAIN]
  - **CONFLICT**: the V2 docs ("decays exponentially to zero across the first 5 seconds… near 25% one second in and around 3% at two seconds"), The Block, Yahoo, ChainCatcher and Datawallet all say 5 s. That describes the 5 s setting, which applied only to launches made between Aug 3 19:16 and Aug 5 03:22 UTC. The UI, Bitquery and the chain say **3 s** for every launch since then. [S-V2, S-TB, S-YH, S-CC, S-DW vs S-APP, S-BQ, CHAIN]
- **Snipe-tax exemption list** [CHAIN; S-V2]
  - **Who sets it**: only the factory, and only inside the launch transaction (`launchToken(..., address[] snipeTaxExemptions)`, `launchTokenFor` through the router). `exemptFromSnipeTax` is `onlyFactory`, and **no factory function adds exemptions after launch**. The list is **fixed at creation** and nobody can edit it later, not even Pons.
  - **Size**: up to **32** addresses (`MAX_SNIPE_TAX_EXEMPTIONS`; more reverts with `ExemptionListTooLong`). The launcher, the creator-fee recipient and the launch-and-buy recipient are added automatically.
  - **Stated purpose**: "for a team bundling its opening buys across several wallets."
  - **Abuse: yes, it is abused at scale (§11).** Exempt wallets pay 0% while everyone else pays up to 98%. The curve has **no per-wallet or per-transaction cap**, so one transaction a few blocks after launch can buy the whole sellable 71.4% of supply for the exempt wallets. That costs about 4.24 ETH, finishes the curve and auto-graduates in the same transaction. The public's first chance is then the Uniswap pool. The snipe tax only punishes *undeclared* snipers, so insiders just declare their bundle. [3P: S-TB, S-YH, S-BQR; mechanism CHAIN]
- **V1 protections (historical)**:
  - In the launch block only the creator's initial buy can execute. For the rest of a **2-block** window each wallet may hold at most **5%** of supply and buy at most **5.5%**. Sells and transfers are never restricted. [DOCS: S-V1; 3P: S-CG]
  - The V2 announcement said "trading restrictions removed for regular wallets; developer wallets remain configurable". V2 shipped the snipe tax instead. [3P: S-CMS, S-CN]

## 2. Token contract [CHAIN: `PonsV2LauncherToken`]

- It is an OpenZeppelin `ERC20` plus `ERC20Burnable`. The **total supply of 1,000,000,000 (1e27 wei, 18 decimals)** is minted once, in the constructor, **to the curve**. I read `decimals()` = 18 on a live V2 token.
- **No mint function, no owner, no pause, no blacklist, no transfer tax, no hooks on transfer.** Any holder can burn their own tokens, which is why some tokens show slightly less supply. For example UBIK shows 999,977,832.
- Immutable references: `deployer` (for attribution only, "confers no privileges"), `launchFactory`, `curve`. The metadata (`logo`, `description`, `socials`) **cannot be edited** after launch. `getTokenInfo()` returns it all in one call.
- The supply comes from the launch config (`supply`), which is owner-set. Config 0, the only config, is 1e9 tokens. [CHAIN: `getLaunchConfig(0)`]
- **Code lineage note**: the deployed **locker** (`0x2674…4952`) is verified on Sourcify under the name **`RobinFunFiV2LaunchLocker`**, with comments mentioning "robinfun v2" and `RobinFunFiV2MemeHook`. The rest of the stack is named `PonsV2*`. The curve math says it was "adapted from the BootstrapPool.sol reference (code-423n4/2025-01-iq-ai)". [CHAIN: S-SRC]

## 3. Bonding curve and graduation

### 3.1 Curve type and live parameters [CHAIN]
- **Constant product `x·y=k` with a phantom (virtual) quote reserve.** The pricing reserve is `phantomQuote + realQuote` and the token reserve is the curve's actual token balance. Fees are charged **outside** the k-step: on the input for buys and on the output for sells. Buy output is `amountOut = in·R_out/(R_in+in)`.
- **Live config 0** (`getLaunchConfig(0)`):
  - supply = 1e9
  - `curveFeeBps` = **100**
  - `phantomQuote` = **1.68 ETH**
  - `graduationThreshold` = **4.2 ETH**
  - `poolFee` = **0**
  - `tickSpacing` = **200**
  - `enabled` = true
- **Reserved supply** = `supply × phantom/(phantom+threshold)` = 1e9 × 1.68/5.88 = **285,714,286 (2/7)**.
- **Sellable on the curve** = **714,285,714 (5/7, 71.4%)**.
- **Start price** = 1.68 ETH / 1e9 = **1.68e-9 ETH per token**. Starting FDV is **1.68 ETH**: about $4.5k at ETH $2,695, the price the Pons analytics page showed on 2026-10-01.
- **Terminal price** = 5.88 ETH / 285.7M = **2.058e-8 ETH**. FDV at graduation is **20.58 ETH**, about $55k at $2,695. The price rises **12.25×** along the curve. My own derivation from the parameters.
- **Cost to buy out the curve**: 4.2 ETH net, which is **about 4.2424 ETH gross** with the 1% fee and no creator tax. With a 10% creator tax it is about 4.72 ETH.
- **CONFLICT**: Bitquery's investigation says the threshold "4.2 ether (~$9,000)". That was correct at ETH ≈ $2,140. At today's price it is about $11.3k. [S-BQI vs analytics page]

### 3.2 Graduation, the "two-step" [CHAIN: factory `graduate`, `createGraduatedPool`]
- **Trigger**: `sellableTokens() == 0`, meaning the curve has sold its 5/7. That is the same as raising 4.2 ETH net, because the reserved share is derived from the threshold.
- **Sells shut slightly earlier.** Once `readyToGraduate()` is true, sells revert. Buys that would overshoot are **clamped** to what is left and the rest is refunded in the same transaction, with slippage checked on rate, not quantity. So nobody can block the final buy by slipping a small purchase in first.
- **Step 1 `graduate(token)`**: permissionless. The finishing buy also calls it automatically through `try/catch` (`_tryAutoGraduate`). It runs a **seed preflight** through `PonsV2GraduationGuard`, sweeps pending curve fees to the escrow, moves all reserves to the factory, sets phase=1 (Swept) and emits `CurveCompleted` and `LaunchSwept`.
- **Step 2 `createGraduatedPool(token)`**: permissionless and retryable. In normal operation it runs in the same transaction.
  - It computes `poolTokens = sweptTokens × sweptQuote / (sweptQuote + phantom)`, which keeps the terminal curve price. That gives about **204,081,633 tokens (10/49)** paired with about **4.2 ETH**.
  - The **excess about 81,632,653 tokens (4/49)** goes to the locker **permanently** (`GraduationTokensPermanentlyLocked`). So "unsold supply" is not burned. It is locked in the locker forever.
  - It initialises the v4 pool with the hook, registers the pool with the hook (snapshotted fee policy), and mints a **full-range** position (ticks ±887,200) through `PonsV2GraduationExecutor` directly into `PonsV2LaunchLocker`, then `lockPosition`. Phase becomes 2 and it emits `PoolGraduated`.
- If auto-graduation runs out of gas, the curve emits `AutoGraduationFailed` and **anyone** can finish it.
- **LP lock**: the locker has **no withdraw, decrease-liquidity or collect function**. It only holds the NFT and supply. "It is not a promise not to, it is that the function does not exist." [CHAIN; S-V2] Bitquery checked that no position NFT has ever left the locker. [3P: S-BQ]
- **The locked LP earns nothing.** The pool's LP fee is 0, so every fee goes to the hook (§4). [CHAIN]
- **Rescue powers kept by the owner** [CHAIN]:
  - `forceSweptGraduation` works only if the preflight says the seed is *not* viable.
  - `rescueSweptGraduation(token, recipient)` works after **7 days** stuck in Swept. It sends **all reserves to a single owner-chosen recipient** "for off-chain distribution" and sets phase=3 (Rescued).
  - `rescueCurveFees` pays pending curve fees directly to the recipients, bypassing the escrow.
- Seeding stays permissionless during the 7 days, so anyone can stop a rescue by seeding the pool.
- **Bitquery stats (Aug 3 – Sep 3)**: median time from launch to graduation **4 minutes**, and **83.6%** of graduations happened within 1 hour. [3P: S-BQI]

## 4. Uniswap v4 integration [CHAIN: `PonsV2MemeHook` at `0xE5e7…e044`]

| Item | Value |
|---|---|
| PoolManager | `0x8366a39cc670b4001a1121b8f6a443a643e40951` (chain singleton) [S-BQ] |
| Pool key | (token, pair) sorted. `fee = 0`, `tickSpacing = 200`, `hooks = memeHook`. Native ETH is `address(0)`, not WETH. |
| Liquidity | One **full-range** position, locked forever |
| Hook callbacks | **`beforeInitialize`**: reverts unless the sender is the factory, so outside pools cannot use the hook. **`afterSwap` + `afterSwapReturnDelta`**: takes `hookFeeBps` (100 = **1%**) plus the launch's `creatorTaxBps` from the **unspecified currency** of each swap, using a returned delta. Every other callback is disabled. |
| Not done | No beforeSwap, **no dynamic fee**, **no anti-MEV/anti-sandwich logic**, no transfer gating. "It does not gate trading, does not restrict who can swap…" |
| Fee currency | For exact-input swaps the fee is taken in the **output** token. So **buys pay the fee in the memecoin** and sells pay it in the pair asset. The memecoin part is later **sold back into the pool** by a trusted operator, with each conversion capped at `maxInternalPriceImpactBps = 300` (3%). |
| Sweeping | `sweepPoolFees(poolId, minConversionOut, minBuybackOut)`. The **operator** (`feeSweepOperator = 0xa101…cA83`, a contract with 17,929 bytes of code, likely a keeper) or the creator may call it. The creator **cannot** sweep alone if a memecoin conversion or a buyback is pending (`InternalSwapRequiresOperator`). In practice creators rely on Pons's keeper to get paid after graduation. |
| Upgradeability | **Not a proxy** (Sourcify: not a proxy; plain contract). "A hook binds to one factory permanently, so a launchpad is replaced as a whole set rather than upgraded in place." [S-V2] |
| Owner | `Ownable2Step`, owner = **Safe `0x263e…19Dd`, 2-of-3** (`getThreshold() = 2`, 3 owners). `renounceOwnership` is disabled. The same Safe owns the factory, locker and vault. The deployer EOA was `0xFdDE…CC36`. [CHAIN] |
| Owner levers on the hook | Fee-policy parameters, which apply **only to launches created later** because each pool snapshots its policy: `hookFeeBps ≤ 10%`, `protocolFeeShareBps ≤ 50%`, `buybackBurnBps`, `maxInternalPriceImpactBps`. Also `protocolFeeRecipient`, `feeSweepOperator`, and **`rescuePoolFees(poolId)`**, which pays pending fees directly in an emergency. |

All v4 routers and aggregators can trade graduated pools with no Pons-specific integration. Pons says so in the docs. [S-V2]

## 5. Pair assets [CHAIN: `PairTokenApprovalUpdated` / `PairTokenEconomicsUpdated` logs and live `pairTokenEconomics()` reads]

- Native ETH is `address(0)` and uses config 0 (1.68 / 4.2 ETH). Any ERC-20 must be **owner-approved**. Approval requires `phantomQuote`, `graduationThreshold` and `decimals ≥ 6` to be set first, and the decimals are re-checked at approval. "There is no way for anyone else to add one." [CHAIN; S-V2]
- **Every pair keeps the same curve shape.** I checked: `threshold/phantom = 2.5000` for all 71 pairs, so each one also reserves 2/7 and pools 10/49. The numbers are "sized off chain from a target native-quote value at a chosen rate". Pons **re-pegs them by hand**: for example DJT economics were updated 4 times. A re-peg does not change launches that already exist, because the curve stores the values as constructor immutables. [CHAIN]
- So thresholds **drift in dollar terms** between re-pegs. USDG's 8,090 USDG implies ETH = $1,926 at the time it was set (2026-08-03), while ETH launches now need about $11.3k. [CHAIN + analytics ETH price]
- One revocation is on record: RIVN was approved, revoked at block 0x225e64a and later re-approved. [CHAIN]
- **Approved pair list on 2026-10-01: 71 ERC-20s plus ETH, 72 in total.** It matches the 72 options in the UI dropdown exactly. Columns: symbol | address | decimals | graduation threshold in that asset (phantom = threshold/2.5).

| Sym | Address | Dec | Grad threshold |
|---|---|---|---|
| ETH (native) | 0x0000000000000000000000000000000000000000 | 18 | 4.2 |
| NVDA | 0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec | 18 | 41.6 |
| SPCX (SpaceX Cl. A) | 0x4a0e65a3eccec6dbe60ae065f2e7bb85fae35eea | 18 | 72.2 |
| GOOGL | 0x2e0847e8910a9732eb3fb1bb4b70a580adad4fe3 | 18 | 24.2 |
| TSLA | 0x322f0929c4625ed5bad873c95208d54e1c003b2d | 18 | 26 |
| GME | 0x1b0e319c6a659f002271b69db8a7df2f911c153e | 18 | 369 |
| AAPL | 0xaf3d76f1834a1d425780943c99ea8a608f8a93f9 | 18 | 24.2 |
| SPY | 0x117cc2133c37b721f49de2a7a74833232b3b4c0c | 18 | 10.9 |
| USDG | 0x5fc5360d0400a0fd4f2af552add042d716f1d168 | 6 | 8,090 |
| SNDK | 0xb90a19ff0af67f7779aff50a882a9cff42446400 | 18 | 6.63 |
| AMD | 0x86923f96303d656e4aa86d9d42d1e57ad2023fdc | 18 | 16.67 |
| AMZN | 0x12f190a9f9d7d37a250758b26824b97ce941bf54 | 18 | 29.33 |
| MSFT | 0xe93237c50d904957cf27e7b1133b510c669c2e74 | 18 | 16.08 |
| META | 0xc0d6457c16cc70d6790dd43521c899c87ce02f35 | 18 | 13.57 |
| CRCL | 0xdf0992e440dd0be65bd8439b609d6d4366bf1cb5 | 18 | 119.9 |
| COIN | 0x6330d8c3178a418788df01a47479c0ce7ccf450b | 18 | 52.47 |
| MU | 0xff080c8ce2e5feadaca0da81314ae59d232d4afd | 18 | 9.18 |
| PLTR | 0x894e1ec2d74ffe5aef8dc8a9e84686accb964f2a | 18 | 47.07 |
| TTWO | 0x5e81213613b6b86eab4c6c50d718d34359459786 | 18 | 26.64 |
| RIVN | 0xb1bf26c1d20ff267a4f93550d1e0d06ac40a114b | 18 | 643.9 |
| COST | 0x4ea005168d7f09a7a0ba9d1def21a479950e44c2 | 18 | 8.47 |
| DJT | 0x1d11f0496982706c5e14a514d4e79f2e6bde4516 | 18 | 917.2 |
| MSTR | 0xec262a75e413fafd0df80480274532c79d42da09 | 18 | 79.98 |
| QQQ | 0xd5f3879160bc7c32ebb4dc785f8a4f505888de68 | 18 | 11.15 |
| RDDT | 0x05b37fb53a299a1b874a619e1c4c404d52c36f4c | 18 | 42.35 |
| HIMS | 0xccee82fe024c36fa15e1005ede3e9e4787e23d09 | 18 | 354.9 |
| BB | 0x48e39e56acdba37b09020c0b734a613c9a2f100a | 18 | 1,259.6 |
| GLD | 0xc9a981fee1f9dec688bb123ccdecc63d0debfc4e | 18 | 24.94 |
| cbBTC | 0xcec185eb182c47d1ba1efc84e6959e18cd620be4 | 8 | 0.131848 |
| LLY | 0x8005d266423c7ea827372c9c864491e5786600ea | 18 | 8.73 |
| WYFI | 0x9e7abd3c9139d14e4c86dce0e455aab7a0c2fb3e | 18 | 578.5 |
| TSM | 0x58ffe4a942d3885baa22d7520691f611ef09e7aa | 18 | 24.45 |
| RBLX | 0xf0c4bf4c582cb3836e98394b1d4e7b7281101be8 | 18 | 248.9 |
| SKHY | 0x84cab63bc87912e71ad199ff14a0ba45de68fef8 | 18 | 62.97 |
| DELL | 0x941ae714ec6d8130c7b75d67160ca08f1e7d11dd | 18 | 23.82 |
| USO | 0xa30fa36db767ad9ed3f7a60fc79526fb4d56d344 | 18 | 71.8 |
| SNAP | 0xf6589f11bc40b669e584073f428b05562f568733 | 18 | 1,798.2 |
| LULU | 0x4e62068525ab11fe768e29dfd00ef909b9803016 | 18 | 83.72 |
| FIG | 0x41f4267525a8aff329540ef24fd83d9044758b33 | 18 | 390.7 |
| MRNA | 0x43b07d15ce533bec5476d70c22a78a1b2b662155 | 18 | 66.65 |
| PFE | 0x7066a64c24e4206cd62e83bf198c1e7eb361f51e | 18 | 346.4 |
| MRVL | 0x62fd0668e10d8b72339be2dcf7643001688ff13b | 18 | 48.68 |
| JNJ | 0x03dfbbe0ac4e7bcdafd08ed41a400326b77d8c80 | 18 | 36.52 |
| AMC | 0x05a3d1cd21d0c88145e82600e62e7e496e0f222b | 18 | 3,840.1 |
| SGOV | 0x92fd66527192e3e61d4ddd13322aa222de86f9b5 | 18 | 102.8 |
| BABA | 0xad25ac6c84d497db898fa1e8387bf6af3532a1c4 | 18 | 91.28 |
| INDA | 0xacef2e09adb47ad6abebad9ff06689e60615c2b6 | 18 | 206.7 |
| IBM | 0x980dcf6766fa79f5cf0c4aadb3ab477ff15a9619 | 18 | 43.89 |
| NFLX | 0xe0444ef8bf4ed74f74fd73686e2ddf4c1c5591e8 | 18 | 130.3 |
| BULL (Webull) | 0xcef9027c7d6985b85f0ba431125073529a947a68 | 18 | 1,054.6 |
| NU | 0x408c14038a04f7bd235329e26d2bf569ee20e250 | 18 | 667.5 |
| SLV | 0x411efb0e7f985935daec3d4c3ebaea0d0ad7d89f | 18 | 172.8 |
| SHOP | 0xf53f66751b1eff985311b693531e3290f600c410 | 18 | 70.09 |
| BE | 0x822cc93ffd030293e9842c30bbd678f530701867 | 18 | 42.05 |
| F | 0x25c288e6d899b9bc30160965ad9644c67e73be0c | 18 | 711.4 |
| UPS | 0xf23250dac154d05bb671cb0d0ebef3c635c79ce2 | 18 | 100.3 |
| TAO (Bittensor) | 0xf3081494b87e8d5fb7960f066e931d1d0e6e3d67 | 18 | 39.33 |
| INTC | 0xc72b96e0e48ecd4dc75e1e45396e26300bc39681 | 18 | 101.5 |
| SNOW | 0xba0cab75495255d0cb58e22b648bfed4ecd1f47e | 18 | 30.74 |
| BA | 0x4d21483a44bf67a86b77e3da301411880797d452 | 18 | 49.72 |
| LMT | 0x329fcaceb9ad6f9580dd5f643fed0646900d043c | 18 | 19.42 |
| EWY | 0x7f0abef0c07280f82c6a08ead09ded6bae2c13fc | 18 | 55.81 |
| CEG | 0xae517a2903e68bd929dfd15be875f8369d53e94a | 18 | 35.80 |
| RCAT | 0xfde6b5d9bb419b10c23268c74e369abff39c0460 | 18 | 1,236.2 |
| RKLB | 0x3b14c39e89d60d627b42a1a4ca45b5bb45fc12e2 | 18 | 162.7 |
| QUBT | 0x59818904ab4ce163b3ce4ffb64f2d6ca02c434b4 | 18 | 1,294.7 |
| NET | 0x116f00968269b7bfbad4109ce591d6e74c0601d4 | 18 | 33.08 |
| ORBIO | 0xaa07a0e9209e16ac99708c3ec70159c6ef3128a3 | 18 | 264,113 |
| SHROOM | 0xab093def657f15df31b33922a95e047add645b29 | 18 | 772,957 |
| Index ("The Index") | 0x56910d4409f3a0c78c64dd8d0545ff0705389870 | 18 | 318,514 |
| BUN (Bundle Cat) | 0x07ebb29a38fbcb41563817e5e19f2cec619c90d2 | 18 | 416,007 |
| wsNET (Wrapped Staked NET) | 0x63c12667638f2ae6fc6ae09b43d98ec84a8586ea | 18 | 5.678 |

**Memecoins as pair assets.** ORBIO, SHROOM and BUN are **Pons V2 launches themselves**, according to `getLaunchedToken`:
- ORBIO is paired with NVDA, has a 0.8% creator tax and has graduated.
- SHROOM is paired with MU, has a 3.33% tax and has graduated.
- BUN is paired with ETH and has graduated.

So Pons lets its own graduated memecoins act as quote currencies for new launches. That stacks one meme's risk on top of another. [CHAIN]

**CONFLICT, list size**: articles mention only "ETH, USDG, cbBTC, TSLA/NVDA/SPY" [S-BQ, S-CN, S-CMS]. The live list is 71 ERC-20s. Pons's tokenized-stock pairs use the Robinhood stock tokens ("• Robinhood Token" in their names).

## 6. Fees [CHAIN unless marked]

### 6.1 Rates
| Fee | Value | Where |
|---|---|---|
| Launch fee | **0.0005 ETH**, sent to the protocol recipient straight away | factory `launchFee()` |
| Base trade fee on the curve | **1% (100 bps)** of the quote leg: on buys it comes off the input, on sells off the output | config `curveFeeBps` |
| Base trade fee after graduation | **1%** (`hookFeeBps = 100`) through the hook. **Uniswap LP fee 0%.** | hook policy |
| Creator tax | **0–10% (0–1,000 bps) added on top**, set at creation, **immutable**, charged both before and after graduation | `maxCreatorTaxBps() = 1000`; hard ceilings: creator tax ≤ 10%, base fee ≤ 10%, base + tax ≤ 20% |
| Snipe tax | 99% → 6.18% → 0.19% → 0 over 3 s, buys only, goes into the base-fee bucket | §1.3 |

**"Up to 10%" in plain terms.** AirdropAlert says the creator tax is "up to 10% of the total trading fees" [3P: S-AA]. **That is wrong.** The UI and contract show it is up to **10 percentage points of trade value added on top of the 1% base**: a 10% tax makes the trader pay **11%**. The UI label "up to 10% of it yours" is what causes the confusion.

### 6.2 Split (live `currentFeePolicy()`: protocolFeeShareBps = 3000, buybackBurnBps = 5000, hookFeeBps = 100, maxInternalPriceImpactBps = 300)
The same split applies **before and after graduation**, and each launch snapshots it at creation.

| Per 100 of trade value | Buyback OFF | Buyback ON |
|---|---|---|
| Protocol (Pons) | 0.30 (30% of the base fee) | 0.30 |
| Creator, in the pair asset | 0.70 + 100% of the creator tax | 0.35 + 100% of the creator tax |
| Buyback of the launch token | 0 | 0.35 (50% of the creator's 70%). Tokens are locked in `PonsV2BuybackVault` and **vest linearly over 5 years**. The release is split **70% creator / 30% protocol** using the same 3,000 bps. |
| LP | **0** | 0 |
| Referrers | **none**: no referral field anywhere in the contracts | none |

**The user's lead "Pons keeps 90%, creators get 10%" is not supported by any source.** In V2 the creator gets 70% of the base fee plus all of the creator tax, and Pons gets 30% of the base fee only. With a 10% creator tax, Pons's share of what the trader pays is 0.3/11 ≈ **2.7%** and the creator's is about **97.3%**. The 90/10 figure probably comes from the **legacy V1 split, which was the other way round: 90% creator / 10% protocol** (see §10), or from misreading the UI's "up to 10% of it yours". [CHAIN; S-V1; S-APP]

**Third-party figures**: Bitquery says "~80% to coin maker; ~20% to protocol" [S-BQI]. ChainCatcher says $147M of $180M (82%) went to creators [S-CC]. That is consistent with 70% of the base fee plus creator taxes. Pons's own Dune panel shows **$125.03M creator earnings vs $31.19M protocol revenue** lifetime, about 80/20 [S-APP analytics].

### 6.3 Payment and claiming [CHAIN: curve `_sweepFees`, hook `_distribute`, `PonsV2FeeEscrow`]
- Fees are **always paid out in the pair asset**: ETH for ETH launches, NVDA for NVDA launches, and so on. The only exception is buyback vest releases, which pay in the launch token.
- Fees accrue on the curve (before graduation) or the hook (after) until someone **sweeps** them. A sweep credits the **Fee Escrow `0xd3AF…Ac9e`**, which is pull-based. It keeps a native ledger (`claim()`) and one ledger per ERC-20 (`claimToken(token)`). A creator with launches on 5 different pair assets has 5 separate balances.
- Unswept fees do **not** show in the escrow balance. Bitquery notes that indexing only native events "will miss most creator revenue". [S-V2]
- On 2026-10-01 the escrow held unclaimed balances of **284.67 ETH plus 67 pair assets ($1.22M)**. [S-APP analytics]
- **Protocol side**: Pons's analytics page describes a "buyback splitter" (holding **401.18 ETH plus 20 pair assets, $1.11M**) and a "fee intake". In V1, Pons said **80% of protocol fees** buy PONS through a TWAP and burn it, and 20% pays for operations. That rule is "not immutable yet". [DOCS: S-V1; S-APP]
- **Creator controls after launch, only two** [CHAIN: factory]:
  1. Redirect the fee recipient (`transferCreatorFeeRecipient`), which takes effect immediately.
  2. Turn buyback on or off. Only the creator can turn it on. The owner can only turn it off.
- **Owner override** [CHAIN]: the owner can **propose a new creator fee recipient for any launch** (`setCreatorFeeRecipient`). It becomes executable by anyone after 3 days and expires 3 days after that. The creator moving their own recipient does **not** cancel the proposal. The code calls this "a standing protocol power over creator fee routing, not a narrowly scoped lost-key recovery". It is used for community takeovers (CTOs).

## 7. Creator incentives and holder features

- **Creator fees and tax**: §6. Creator payouts are claimed in-app (Profile page) or straight from the escrow. [S-APP, CHAIN]
- **Optional buyback-and-vest**: 50% of the creator's base-fee share buys the token, which then vests over 5 years 70/30 creator/protocol. Nothing is burned. It is skipped if the price impact would be more than 3% or liquidity is too thin. [CHAIN; S-V2]
- **Holder fee sharing** (UI toggle, also offered on graduated token pages; "Only the fee recipient wallet can switch this on") [DOCS: S-APP; S-JS, inferred from the frontend bundle]:
  - Enabling it takes two transactions. First it "deploys this token's distributor" through `createFor(token)` on the **distributor factory `0x70e95CC5f03DB2906081E7a8D16e4C4209291507`**. Then it routes creator fees to that distributor with `transferCreatorFeeRecipient`.
  - Holders claim through **Merkle epochs**: `claim(epochId, account, quoteAmount, coinAmount, proof)` and `claimMany`. Epochs have `expiresAt` and `rolledOver`.
  - The roots and amounts are therefore **computed off-chain**, presumably by Pons, and holders must trust that computation.
  - The distributor factory is an **ERC1967 proxy (upgradeable)**. Its implementation is `0xa5ce545942caed85267db00abbdba89dac675088`, which is **not verified** on Sourcify. Its `owner()` is the **deployer EOA `0xFdDE…CC36`**, not the Safe. [CHAIN]
- **Community takeover (CTO)**: done through a form and reviewed by the team. It uses the owner override (3-day timelock, 3-day window). [DOCS: S-V2; S-V1; CHAIN]
- **Migration** of non-Pons dead tokens into a fresh Pons pool [DOCS: S-V2]:
  - Deposits are made in epochs with declining credit rates and per-epoch caps, plus a mandate minimum.
  - The old token is sold in paced tranches with a TWAP floor, and pons runs the keeper.
  - The new pool opens at the old market price.
  - Claims vest over a few days, and the claim window is 90 days.
- **Not found in any source**: points, leaderboards, a referral programme, reflections or staking. There is no PONS staking: Datawallet says there are "No token governance, staking, or fee discounts". I found no airdrop or "Pons Family" points programme. [3P: S-DW; S-AA; CHAIN: no referrer fields]
- **PONS token** [3P unless marked]:
  - Address `0x39dBED3a2bd333467115dE45665cC57F813C4571`. It was launched through the **legacy V1 factory** and is used as the docs' "reference token". [DOCS: S-V1]
  - Supply 1B, **about 29% burned** (Sept). Market cap was about $307–357M in early September. The price rose from about $0.0033 in mid-July to a $0.52 high. [S-DW, S-CNU, S-CNP, S-AA]
  - Uniswap Labs reportedly **bought PONS**; size undisclosed. [S-CNU]
  - Listed on BingX spot and perps. [S-BX]

## 8. Trading UX

- **Explore** (`/launchpad`) [DOCS: S-APP]:
  - Search (⌘K), a "Stocks" filter, a "Graduated" list (854 shown, 86 pages) and an "Explore" list ("4,228,127 launched").
  - Sort by Recent buys, Newest, Oldest, Market cap or Volume. Time filter All, 24h or 7d.
  - A status banner on 2026-10-01 said: "Degraded performance: upgrading the backend ahead of a new rollout".
- **Token page**:
  - About, pair, creator address, creator tax, supply ("Fixed at launch"), links to the explorer and Twitter.
  - **Creator fees earned** (for example "1398.94 GLD earned across 10,692 sweeps") and claimable amount.
  - Holder-fee-sharing panel, a buy/sell widget, price, market cap, price in the pair asset, venue ("Uniswap v4").
  - Chart with 5M/1H/6H/1D/ALL ranges, **Recent trades** and **Holders** tabs.
  - **No comments, chat or livestreams** on the page, and I found no mobile app (the site is responsive web).
- **Analytics** (`/analytics`): numbers from the Dune dashboard `dune.com/adam_tehc/pons`, plus buyback-splitter and escrow balances.
- **Profile**: claims, including holder-sharing claims. There is also a bridge page in the app bundle. [S-JS]
- **API and data**:
  - Pons says there is "no pons API in the trust path". Integrators index the factory, curves and hook. The curve has **no on-chain quote function**, so routers have to reproduce the math. [DOCS: S-V2]
  - Bitquery offers GraphQL and streams for V1 and V2 (V2 archive from 2026-08-12, decoded from 2026-08-14). [3P: S-BQ]
- **Aggregators**: graduated pools are standard v4 pools, so any v4 router works. AirdropAlert contrasts Pons ("native interface only") with Pools.trade, which has full Uniswap app, wallet and routing-API distribution. [3P: S-AA]

## 9. Traction

| Metric | Value | Source |
|---|---|---|
| All-time volume (Jul 13 – Sep 30) | **$15.98B** | Pons analytics (Dune), read 2026-10-01 [S-APP] |
| All-time launches | **917.9K** | same |
| Unique token devs | 421.5K | same |
| Protocol revenue / creator earnings (lifetime) | **$31.19M / $125.03M** | same |
| Average daily volume (80 days) | $199.73M | same |
| Peak daily volume | **$931.92M (Sep 5)**. Sep 30: $155.92M | same |
| Peak daily launches | **36.4K (Sep 8)**. Sep 30: 6.9K | same |
| V2, Aug 3 – Sep 3 | 207,893 coins, **3,228 graduated (1.55%)**, $736M curve volume + $2.14B graduated-pool volume, 314,736 wallets, 66.8% of wallets lost money, $11.8M fees, median creator earned **$15.73**, 16 creators earned more than $10k, top creator $66k. Of 2,339 graduated coins, the median trades **85% below its opening price** and fewer than 1 in 10 trade above their first-hour price. Median holders: 74. | [3P: S-BQI] |
| Last ~2.8 h (blocks 77,590,601 → 77,690,601) | **1,176 V2 launches, 11 graduations (0.94%)**, which projects to about 10k launches a day | [CHAIN: my `TokenLaunched` / `PoolGraduated` log counts] |
| Fees | $5.95M in 24h, ranked 4th on DefiLlama and above Robinhood Chain itself. Outearned pump.fun daily from Aug 29. 30-day fees $40.84M. | [3P: S-CD, S-CNU] |
| Creator earnings / total fees by Sep 27 | $147M of $180M | [3P: S-CC] |

**CONFLICT**:
- Launch counts disagree: 917.9K on Dune, 4,228,127 on the Explore counter, about 900K from 453K addresses (Jul 13 – Sep 27) per ChainCatcher, and 266,130 by Aug 31 per Datawallet. The Explore counter is far higher than all other sources, so treat it as unreliable or counting something else.
- Graduated counts disagree: "854" in the Explore list vs 3,228 in Bitquery's first month.
- Fee totals differ by source and by time window.

## 10. V1 vs V2, and timeline

| | V1 (legacy/active V1 factories) | V2 |
|---|---|---|
| Launch | Token plus a **Uniswap V3 1% WETH pool** in one transaction. No curve. [DOCS: S-V1] | Curve holds the whole supply, then a v4 pool at graduation |
| Graduation | A label once 4.2 ETH is paired. **Trading stays in the same pool.** | Curve sells out, then a two-step migration to a locked full-range v4 pool |
| Pairs | WETH only | ETH plus 71 ERC-20s |
| Fees | 1% LP fee. Legacy factory `0x0c37…77a4` (from block 8,600,612, **2026-07-13 10:37 UTC**): **90% creator / 10% protocol**. Active V1 factory `0xA5aA…1feB` (from block 8,991,118, **2026-07-13 21:29 UTC**): **70/30**. Unclaimed fees could be auto-claimed to the creator by Pons automation. | 1% base fee split 70/30 plus an optional creator tax of up to 10% and optional buyback |
| Anti-bot | 2-block window: launch block for the creator only, then 5% max hold and 5.5% max buy | 99% snipe tax decaying over 3 s, plus up to 32 exemptions |
| Status | No V1 launches in the last ~1M blocks [CHAIN]. Old tokens keep trading under V1 rules (contracts are immutable). | Live |

**Timeline**:
- 2026-07-01: Robinhood Chain public mainnet.
- 2026-07-13: Pons V1 launched (legacy factory at 10:37 UTC, 70/30 factory at 21:29 UTC) [CHAIN; S-DW].
- 2026-07-11: competitor Noxa halted, after more than 60k launches and more than $12M in fees [3P: S-CMS].
- 2026-07-23: V2 announced. "Next week", "audits with two partners". [3P: S-CN, S-CMS]
- 2026-08-03 14:41 UTC: V2 factory deployed and set **whitelist-only** [CHAIN].
- 2026-08-03 19:16 UTC: snipe window set to 5 s [CHAIN].
- **2026-08-04 18:01 UTC: public launches opened** (`setLaunchEnabled(true)`) [CHAIN].
- 2026-08-05 03:22 UTC: snipe window cut to **3 s** [CHAIN].
- 2026-08-05: Pools.trade (Uniswap's launchpad) launched [3P: S-DW, S-CNU].
- 2026-08-07 onward: more pairs added in batches [CHAIN].

**CONFLICTS on timeline**:
- "V2 live Aug 4": the contracts went live Aug 3, but public creation opened on **Aug 4 18:01 UTC**. Both claims are partly right.
- Bitquery's archive starts **2026-08-12**, which is a data-coverage date, not a launch date [S-BQ].
- The V2 docs **still say** "Public launches are closed, so only whitelisted addresses can create a token". That has been stale since Aug 4 [S-V2 vs CHAIN].
- **Audits**: the docs list three firms with reviews in progress (SB Security, Dingbats, Pashov Audit Group), "No audit has closed. Treat v2 as unaudited". Cryptonomist and crypto.news said "two partners" [S-V2 vs S-CMS/S-CN].

## 11. Known weaknesses, complaints, exploits

- **Bundled insider sniping through snipe-tax exemptions (the main problem)** [3P: S-TB, S-YH, S-BQR, S-CC]:
  - Wazz (Sept 27) linked **53 launches, Jul 10 – Sep 21, to an operation that extracted about $18.43M**. Bitquery counts **56 launches and $15.5M** (strictest accounting $12.4M; buyer losses $13.3M).
  - Typical pattern: exempt 15–25 wallets (31 for EQUITY), then **one transaction 1–3 blocks later** buys for all of them, empties the curve and pushes the token into the v4 pool. Insiders then hold **82–86% of supply** before the public can buy.
  - Bundles of 70–200 wallets. One unverified bundling contract, created Aug 28, served 25 of the launches.
  - Across 35 launches only **1.9 ETH** of snipe tax was collected.
  - Bitquery found **467 other clusters** using the same exemption-and-bundle tactic, worth up to $11.6M.
  - The Block confirmed the pattern on 10 launches. None of the articles I read included a response from Pons.
  - **The root cause is structural** [CHAIN]: up to 32 untaxed wallets, no per-wallet curve cap, a cheap buy-out (about 4.24 ETH) and atomic auto-graduation.
- **Creator incentive misalignment** [CHAIN]: undeclared snipers' tax goes **70% to the creator**, and the creator tax can reach 10% on every trade forever, after graduation too. Insiders earn creator fees on their own dump volume: in the DEED case, 69.06 ETH of creator fees were extracted [3P: S-TB].
- **Post-graduation sell pressure from fees** [CHAIN]: hook fees on buys are taken in the memecoin, and the trusted operator sells them for the pair asset. That is a systematic sell flow of up to 3% price impact per sweep. Creators **cannot self-sweep** that flow and rely on Pons's operator.
- **Trader outcomes** [3P: S-BQI]: 66.8% of wallets lost money, the median graduated coin is 85% below its open, median creator income is $15.73, and graduation is under 2%. ("The programs do worse than the people": high-frequency bots lost collectively.)
- **Centralisation and trust** [CHAIN]: the 2-of-3 Safe owner can:
  - redirect **any** creator's fees after 3 days;
  - send a stuck graduation's reserves to any address after 7 days;
  - rescue pool fees;
  - change launch configs and pair economics, and re-peg thresholds by hand;
  - approve arbitrary pair assets, including Pons's own memecoins.
- Holder fee sharing runs on an **upgradeable proxy owned by an EOA**, with an **unverified implementation** and off-chain Merkle roots [CHAIN].
- **Unaudited**: no V2 audit has closed, by Pons's own docs [S-V2].
- **Docs drift**: the docs still say 5 s and whitelist-only. Integrators and journalists copy the stale numbers [S-V2 vs CHAIN].
- **Copycats and impersonation**: names and tickers are not unique. Pons says "Always check the token address." The rug ring also ran fake launches of hyped tickers before announcing the real address [DOCS: S-V2; 3P: S-BQR summary].
- **Spam**: 900K+ launches from 421K–453K addresses. ChainCatcher says 90% of devs on peak day had never launched before, and PANews reported bot-like serial launchers [3P: S-CC; search summary].
- **Gas subsidy cliff**: Robinhood Chain's gas waiver was expected to end around Sep 29, a risk to launch volume [3P: S-CNP]. Daily volume fell from $932M (Sep 5) to about $156M (Sep 30) [S-APP].
- **Team**: pseudonymous founder "Ozzy" (@MEADGod), Pons Labs LLC, and a prior project RootsFi [3P: S-DW]. The locker's "RobinFunFi" naming suggests the code was renamed from another project [CHAIN].
- **No exploit of the contracts themselves** turned up in any source I found. The losses come from creators and insiders abusing features that work as designed.

## Where HoodXchange can beat Pons

**Fee model: HoodXchange staker model vs Pons**

HoodXchange V1 today [CHAIN-equivalent: `contracts/FeeLocker.sol`, `contracts/CreatorFeeVault.sol`, `contracts/LaunchFactory.sol` in this repo]:
- Uniswap V3 1% LP fee, with launch fee 0 and a 1-hour per-wallet launch cooldown.
- Token-side fees: **50% burned, 50% to stakers**.
- WETH-side fees: **50% platform, 50% to stakers**.
- Optional `CreatorFeeVault` mode: the creator takes the stakers' share instead, minus a 5% claim fee.

How it compares with Pons:
- **Platform take.** With balanced flow (buys pay the fee in WETH, sells in the token), HoodXchange's platform take is about 50% of the WETH side, roughly **25% of fee value**. Pons takes **30% of the base fee**. The headline take is similar.
- **Who else gets paid.** HoodXchange sends **about 50% of fee value to stakers and about 25% to burn**. Pons sends **0% to holders by default**: 70% goes to one creator wallet, plus up to a 10% creator tax.
- **Where the fee tokens go.** HoodXchange **burns** the token-side half. Pons's operator **sells** the memecoin-side fees into the pool.

That is the strongest pitch for the staker system, and V2 should keep it. Concrete V2 changes:

1. **Keep stakers as the default fee destination.** It pays the people who hold, rather than the deployer who usually dumps (Bitquery: median creator earns $15.73 while insiders extract millions). Pons offers holder sharing only as an opt-in, off-chain Merkle add-on behind an EOA-owned upgradeable proxy.
2. **Take the v4 hook fee in the quote asset on both sides.** Use `beforeSwap` with a delta on exact-in buys so the fee comes from the ETH input. This removes the keeper-driven memecoin sell pressure Pons creates, and then any token-side fee can be burned instead of sold.
3. **Make fee sweeps and claims permissionless and atomic.** No trusted operator, no `InternalSwapRequiresOperator`, so creators and stakers never wait on our keeper to get paid.
4. **Restrict launch-window exemptions.** Allow the creator plus at most a few declared wallets, each capped (for example 2% of supply each and 10% total). Make exempt allocations **vest or lock** (for example 7–30 days) and show them on the token page. Unrestricted 32-wallet exemptions are the single feature behind Pons's $15–18M rug ring.
5. **Cap curve buys per wallet and per transaction during the first minutes, and set a minimum graduation delay** (for example no graduation within N blocks of launch). Today one Pons transaction can buy the whole 71.4% curve for about 4.24 ETH and graduate before the public can act.
6. **Cap and vest the developer buy** (for example at most 5% of supply with a linear unlock). Pons lets the dev buy any amount atomically and untaxed.
7. **Send any snipe or launch-window tax to stakers or burn, never to the creator.** Pons routes 70% of snipers' tax to the creator, which rewards the creator for engineering a bad launch.
8. **Cap the creator tax well below Pons's 10% (for example 2%), or allow it only as a holder or staker reward.** Show the trader's all-in fee in the trade widget. Pons's "up to 10% of it yours" label is misread even by guide writers.
9. **Peg graduation thresholds to a fixed dollar value with an oracle-checked re-peg.** Pons's USDG launches graduate at $8,090 while ETH launches need about $11.3k because Pons re-pegs by hand.
10. **Keep a curated, liquidity-screened pair list.** Do not allow memecoins as quote assets: Pons approved its own launches ORBIO, SHROOM and BUN as pairs. Always show price in both the pair asset and USD.
11. **Use a higher or adaptive graduation threshold, or keep LP fees for locked liquidity.** Pons's pool opens with only about 4.2 ETH a side at about $55k FDV, its locked LP earns 0 fees, and the median graduate is 85% below its open.
12. **Make refunds trustless.** If seeding fails, use an on-chain pro-rata refund to curve buyers instead of Pons's owner-discretion "send reserves to one recipient after 7 days".
13. **Narrow owner powers.** No standing power to redirect any creator's fees. Make CTOs need a holder vote or the creator's signature, with a timelock longer than 3 days. Use a Safe for every privileged role: Pons's distributor proxy is owned by an EOA.
14. **Publish audits before launch and keep docs in sync with on-chain parameters,** for example by rendering parameters live from the contracts. Pons is "unaudited" by its own docs and its docs still state the old 5 s and whitelist-only settings.
15. **Add an on-chain quote function on the curve and work with Uniswap routing and aggregators from day one.** Pons has no quote function and AirdropAlert calls it "native interface only", which is the gap Pools.trade attacks.
16. **Add a safety panel on every token.** Show exempt wallets, the percentage of supply bought in the first N blocks, linked-funding clusters, dev holdings and the creator's past launches. Bitquery found 467 bundling clusters, and Pons's token page shows none of this.
17. **Add social UX Pons lacks**: comments or chat, creator livestreams, mobile-first PWA alerts. Pons's token page has only a chart, trades and holders.
18. **Add anti-spam with teeth.** Keep HoodXchange's 1-hour cooldown and add a small refundable launch bond returned on graduation. Pons does about 10k launches a day at a 0.9% graduation rate, which buries real projects.
19. **Add staker-aligned creator economics.** Let creators earn a boosted staking share by staking their own tokens with a lock. Pay creators for holding, not for volume, and let creator income come from protocol fees rather than a tax on traders.
