# Perp Platform — Architecture Design

Date: 2026-09-18
Status: approved design, pending decomposition into per-subsystem specs

## 1. What this is

A leveraged trading venue where the platform holds real spot against user
positions. It is **margin lending with a spot hedge**, not an orderbook
perpetual. The trader owns the PnL; the platform holds the asset and is
delta-neutral by construction.

A trader deposits 1,000 USDC and opens a 5x long. The trader's exposure is
5,000 USDC of the asset. The platform's job is to end that transaction holding
whatever inventory keeps its own book flat, and to close the trader out before
their losses exceed the 1,000 they posted.

### Internalisation

Longs and shorts on the same asset offset each other. With 1,000,000 of SOL
longs and 700,000 of SOL shorts open, 700,000 is matched — those traders pay
each other and the platform deploys no capital against them. Only the 300,000
net long is hedged with real spot on a DEX.

This is the central economic fact of the design:

> Borrow interest is charged on **gross** borrowed notional.
> Capital is deployed against **net** exposure only.

In the example above the platform charges borrow on roughly 1,600,000 of
borrowed notional while the fund has 300,000 at work. That spread, not the 5%
performance fee, is the business, and it is what makes the return on the fund's
committed capital credible.

## 2. Trust and custody model

An **operated venue**. Users deposit to platform-controlled wallets. A backend
service is the authoritative record of accounts and positions. Chains are where
money sits and where hedges execute; they are not where positions live.

This is a custodial, leveraged product. See §11.

### Wallet segregation (hard invariant)

Three disjoint wallet sets, enforced at the key-management layer, not by
convention:

| Set | Funds | Spendable by |
|---|---|---|
| User collateral | Trader deposits | Deposit, withdraw, settlement only |
| Hedge | Fund capital | Hedge rebalancer only |
| House book | Fund equity | Prop book only |

The rebalancer cannot address user collateral wallets. The engine asserts this
invariant at the start of every rebalance cycle and halts the service if it
fails. A house-book drawdown must be structurally incapable of reaching a
trader's margin.

## 3. Markets, collateral, leverage

**v1 assets:** majors only — BTC, ETH, SOL and similar — executing on EVM chains
and Solana.

**Collateral:** USDC only, valued 1:1. Users bridge in via LiFi, already in the
stack. Over-collateralising a position simply lowers effective leverage and
widens the liquidation buffer.

**Margin:** isolated. Each position carries its own collateral; liquidation
touches only that position.

**Leverage is derived from liquidity, per market, not set by hand.** Let `D` be
the USDC notional required to move the aggregated routable price by 1%, sampled
hourly across the venues actually routed through, with a stress haircut applied
(exit liquidity in a crowded move, not entry liquidity in a calm one).

| Depth to 1% (`D`) | Max leverage |
|---|---|
| >= 5,000,000 | 20x |
| 1,000,000 – 5,000,000 | 10x |
| 250,000 – 1,000,000 | 5x |
| < 250,000 | not listed |

**Max single position is derived, not picked.** The binding constraint is that
force-liquidating the position must not move the price by more than a fraction
of its own maintenance buffer — otherwise the liquidation causes the shortfall
it exists to prevent. With a permitted liquidation impact of `I` percent:

```
max position notional = I × D
```

At 20x the maintenance buffer is ~3.75%, so an initial `I = 0.5%` — roughly an
eighth of the buffer — gives a 2,500,000 cap on a market with `D = 5,000,000`.
`I` is a per-market parameter and is the single most important number to
backtest against historical depth before launch.

A second cap limits **aggregate** net exposure per asset by the same logic: the
whole book must be unwindable in one move, not just any one position.

Tier changes:

- **Downgrades apply to new positions only.** Existing positions keep their
  leverage and may not add. Retroactively tightening margin on an open position
  liquidates a trader for something they did not do.
- **Upgrades require the deeper reading sustained for 24h**, so tiers do not
  flap.

In practice 20x exists on BTC/ETH/SOL and nowhere else.

## 4. Pricing

**Pyth**, on both EVM and Solana. Positions never mark to the DEX pool the
platform trades in — otherwise a trader can move the pool, trigger their own
favourable liquidation, and drain the fund.

Pyth's confidence interval is used as a circuit breaker. When the confidence
band widens past a threshold — which is what happens during precisely the moves
that cause gapped liquidations — the market halts new positions and liquidations
pause rather than firing on a bad print.

## 5. Funding

Accrued hourly, two components:

- **Borrow rate** — charged on `notional − collateral` for both sides, per
  market. Platform revenue. Matched positions deploy no capital, so this is a
  spread rather than a pass-through cost; that is intentional and is the primary
  revenue line.
- **Skew rate** — when the book is imbalanced, the heavy side pays and the light
  side receives, pro-rata on notional. **The platform takes nothing from this
  line**; it is a transfer between traders, not revenue. It is the steering
  mechanism that pulls the book toward balance and shrinks the capital the fund
  must deploy.

## 6. Liquidation

Evaluated on every Pyth push, not on a polling timer. At 20x the initial margin
is 5% of notional; with maintenance at 1.25% a position liquidates on a ~3.75%
adverse move, which majors can cover in minutes.

| Stage | Trigger | Action |
|---|---|---|
| Warning | equity < 2x maintenance | Partial close to restore health; penalty on the closed portion only; position survives |
| Liquidation | equity <= maintenance | Full close; residual margin and penalty retained by the platform |
| Shortfall | close price worse than bankruptcy price | Insurance fund covers; if exhausted, ADL against the most-profitable counterparties |

**Penalty and residual split 50/50** between the insurance fund and platform
revenue. The insurance fund is accounted separately from fund equity and is not
distributable.

**Full liquidation** wipes the position's remaining collateral rather than
returning a remainder. Partial closes at the warning stage do not: they charge a
penalty on the closed portion only and leave the rest of the position intact.
The wipe on full liquidation must be disclosed plainly in the UI at open time,
not only in terms of service.

### Short capacity and net-short drift

Shorts may only open up to open long interest, so the book cannot be opened into
a net-short state. It can still **drift** into one: longs closing or being
liquidated leaves short interest unmatched, with no way to hedge it, since the
platform cannot hold negative spot. This is the exact shape of a crash.

**The limit.** Each market carries a **net-short allowance** `A` — the amount of
unhedged net-short exposure the platform will carry, sized as a fraction of the
insurance fund balance and recomputed as that balance changes. Drift within `A`
is tolerated and runs unhedged. Drift beyond `A` triggers reduction.

Handling, in order:

1. **Escalating skew funding** — shorts pay steeply, longs are paid to come in.
   Most drift resolves here, within `A`.
2. **New shorts refused** by the standing cap.
3. **Force-close beyond `A`**, and only after drift has persisted beyond a time
   threshold rather than on the first breach. Force-closed shorts exit **at fair
   oracle mark with no liquidation penalty** — they did nothing wrong. Ranked as
   ADL does it: most-profitable and highest-leverage first, reducing only as far
   as needed to return within `A`. Every short displays its **deleveraging queue
   rank** in the UI so the trader can see their exposure before it bites.

The execution layer is built with a spare adapter slot (§7) so an external perp
venue hedge can be added later if drift proves common. That integration is
explicitly out of v1.

## 7. Execution layer

Reads net exposure per market from the engine, multiplies by the target hedge
ratio `h`, compares against actual on-chain inventory, and closes the gap.

**Banded, not continuous.** Rebalance only when drift exceeds a per-market
deadband, or when a single large open, close or liquidation blows through it.
Chasing every tick costs more in gas and slippage than the tracking error.

### Front-running defence

Four layers. This is the original security requirement, and the guarantee comes
from layer 2:

1. **Private submission** — Flashbots Protect on EVM, Jito bundles on Solana.
   The rebalance never enters a public mempool.
2. **Hard slippage abort** — every hedge carries a maximum deviation from the
   Pyth mark. Exceed it and the trade *fails* rather than filling badly. A
   sandwich attempt therefore costs the attacker gas and yields nothing. The loss
   from any front-run is bounded by the abort threshold, not by the attacker's
   appetite.
3. **Randomised slicing** — large rebalances split into unevenly-sized slices at
   jittered intervals, so remaining size is not inferable from the first fill.
4. **Delayed OI publication** — the book lives off-chain, which is a real
   structural advantage over on-chain perps: nobody can read a pending hedge from
   the book. That advantage disappears the moment the UI shows live open
   interest, so OI publishes aggregated and delayed.

### Routing

**Dynamic best-execution split.** Each rebalance routes to whichever chain
quotes better, splitting across both where it helps.

The asymmetry this creates must be handled explicitly:

- A hedge **increase** may execute on any chain.
- A hedge **decrease** may only execute where the asset is actually held.

Left alone, inventory silts up on one chain and the router's best quote becomes
unreachable. A separate, slower **inventory balancer** drifts holdings toward a
target cross-chain allocation via LiFi, running as background housekeeping on
its own schedule — never on the critical path of a hedge, where bridge latency
would be fatal. Bridge cost enters the routing decision as a term so the router
does not chase 5bps of fill and spend 30bps moving inventory back.

### Adapters

A common `quote / execute / abort` interface. EVM: aggregator routing
(Odos/1inch/0x) through the protected RPC. Solana: Jupiter via Jito bundles. The
rebalancer never knows which chain it is on. A third adapter — external perp
venue — drops into the same slot later.

### Reconciliation

Every cycle compares expected inventory against actual on-chain balances and
alerts on divergence. Silent hedge drift is how a delta-neutral book quietly
stops being delta-neutral.

### Hedge failure

When hedging is impossible — RPC down, chain congested, every quote breaching
the abort threshold — **halt opens, allow closes**. Exposure cannot grow;
closes and liquidations continue so risk can only decrease. Residual unhedged
exposure is capped against the insurance fund and alerted.

## 8. House book

The "over-allocation" mechanism. Architecturally it is not a new subsystem — it
is one parameter on the rebalancer already required:

| `h` | Behaviour |
|---|---|
| 1 | Hedge exactly. Delta-neutral. |
| > 1 | Hold more spot than the book requires. Platform is long beyond its users. |
| < 1 | Deliberately under-hedge. Platform is implicitly opposite net user flow. |
| 0 | No hedge. Pure house book against the traders. |

**v1 ships at `h = 1` with the over-allocation virtual.** The rebalancer computes
what it *would* buy at `h = 0.5 / 1.5 / 2` and books the counterfactual PnL to a
**shadow ledger** without spending anything. Real capital moves off `h = 1` only
once the platform's own book shows which side of its flow is profitable.

The reason for measuring first: in the closest regulated analogue — retail
CFD/FX, where firms must publish the figure — roughly 70–80% of retail accounts
lose money over a year. If leveraged crypto flow behaves similarly, amplifying
user positions (`h > 1`) is negative expectancy and the profitable expression is
`h < 1`, which also consumes *less* capital than neutral. That is an empirical
question about this specific user base, and the shadow ledger answers it at zero
cost.

**Capitalisation:** fund equity only, in segregated house-book wallets. The fund
shares house-book PnL 50/50 alongside fee revenue. User collateral is never
reachable (§2).

## 9. Revenue and the fund

Revenue lines:

- Borrow interest on gross borrowed notional
- 5% performance fee, charged **per position on each winning close**. Losses do
  not offset. This is simple to compute and explain, and it is aggressive: a
  trader who makes 1,000 and loses 900 pays 50 on a net 100. It must be shown
  clearly in the UI, and it is likely to attract complaint once traders notice.
- 50% of liquidation penalties and retained residual margin

**Split:** the fund receives 50% of revenue **net of direct trading costs** —
gas, bridge fees, hedge slippage, oracle costs and DEX fees come off the top.
The platform absorbs its own staff and infrastructure. The line is: costs caused
by the fund's deployed capital are shared; costs of running the company are not.

The fund also receives 50% of house-book PnL, and bears 50% of house-book
losses.

The insurance fund is separate, non-distributable, and is not part of fund
equity or the split.

## 10. Frontend

Ships as new routes inside the existing HoodXchange Next.js app, reusing
`lightweight-charts`, RainbowKit + wagmi, the existing Solana wallet adapters,
LiFi deposits, Supabase sessions, and the existing `/kyc` flow.

**KYC is tiered:** small accounts trade unverified; verification is required past
a deposit or volume threshold. See §11.

Surface:

- Market list showing each market's liquidity-derived leverage tier
- Order ticket with a live liquidation-price readout that updates with leverage
- Positions table with accrued funding broken out separately from PnL
- **Accrued borrow interest as a running number on the position**, not buried in
  history. At 20x, borrow cost on notional is large relative to collateral, and
  a trader who cannot see it draining will feel cheated at close.
- **Deleveraging queue rank on every short**, so exposure to force-close is
  visible in advance
- Explicit open-time disclosure that liquidation wipes position collateral

## 11. Risks carried knowingly

Recorded so they are decisions rather than oversights.

- **Regulatory posture.** Custody of customer funds plus 20x leverage plus a
  house trading book is licensed activity in most jurisdictions. v1 ships inside
  the existing app and entity with tiered KYC. Both choices are optimised for
  speed over defensibility. Legal review should run in parallel with build, not
  after it.
- **Conflict of interest.** The platform controls marks, liquidations and
  execution while (eventually) holding directional positions. Mitigated by
  oracle-driven marks, published deterministic thresholds, and segregated
  accounting — but the structural conflict remains and should be disclosed.
- **Correlated liquidation cascade.** In a sharp move, longs liquidate together,
  netting collapses, and the platform re-hedges into the worst available
  liquidity. This, not front-running, is the loss vector that can impair the
  fund.
- **Force-close of shorts.** Closing a trader's position because a different
  trader left is a genuine product problem, mitigated but not removed by the mark
  pricing, zero penalty, visible queue rank and funding-first ordering.
- **Per-position performance fee** produces effective rates well above 5% on net
  PnL for active traders.
- **Tiered KYC threshold** is itself the thing a regulator will ask about.

## 12. Parameters left to calibrate

The design fixes the mechanisms; these numbers are deliberately not fixed here.
Each belongs to its subsystem's spec and should be set against backtested data
rather than chosen now.

| Parameter | Owner spec | Notes |
|---|---|---|
| `I` — permitted liquidation price impact | Position engine | Most important single number. Backtest against historical depth. |
| Maintenance margin per leverage tier | Position engine | 1.25% assumed for the 20x worked example |
| Warning threshold | Position engine | 2x maintenance assumed |
| Depth stress haircut on `D` | Position engine | Exit liquidity under stress, not calm-market depth |
| Base borrow rate per market | Position engine | Primary revenue line |
| Skew rate curve and escalation slope | Position engine | Must be steep enough to resolve drift before force-close |
| `A` — net-short allowance | Position engine | Fraction of insurance fund balance |
| Drift persistence before force-close | Position engine | Deliberately not instant |
| Rebalance deadband per market | Execution layer | Gas and slippage cost vs. tracking error |
| Slippage abort threshold | Execution layer | Bounds the maximum loss from any front-run |
| Pyth confidence-band halt threshold | Execution layer | Too tight halts constantly; too loose defeats the purpose |
| Cross-chain inventory target allocation | Execution layer | Drives the inventory balancer |
| KYC tier threshold | Frontend | Also a regulatory exposure (§11) |

## 13. Build order

Five specs, each independently useful and independently testable.

| # | Spec | Owns | Depends on |
|---|---|---|---|
| 1 | Position engine | Accounts, collateral, positions, netting, funding accrual, PnL, liquidation ladder, insurance fund, ADL | — |
| 2 | Execution layer | Net exposure, banded rebalancing, cross-chain routing, inventory balancer, private submission, slippage abort, reconciliation | 1 |
| 3 | Capital & fees | Fund deposits, wallet segregation, fee accrual and split, shadow ledger | 1, 2 |
| 4 | Trading frontend | Markets, order ticket, positions, charts, deposits, disclosures | 1 |
| 5 | House book | Moving `h` off 1, exposure caps, house risk limits | 2, 3, and real shadow-ledger data |

Spec 5 is deliberately last: it cannot be designed honestly until the shadow
ledger has run on a real book.

Data model lands in Prisma alongside the existing indexer schema: Account,
Market, Position, FundingAccrual, LiquidationEvent, InsuranceFund, ShadowLedger.
