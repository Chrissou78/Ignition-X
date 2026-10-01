# PROBETS automation — design

Date: 2026-10-01
Status: approved 2026-10-01

## Goal

Run PROBETS with as little operator work as possible: markets open, close,
settle and pay out on their own; deposits are detected and converted on their
own; players see their full history and P&L; and players can open their own
markets from templates that settle themselves.

Today an operator creates every market in the console, a web cron
(`scripts/probets-sync.sh` → `/api/probets/admin/sync`) closes and settles,
deposits are credited only when the browser submits a transaction hash, and
every token sale, fee sweep and withdrawal is sent by hand and recorded in the
console.

## Decisions

| Question | Decision |
|---|---|
| Where automation runs | A separate PM2 process, `hoodxchange-probets`, inside the `indexer/` package |
| Unit of account | **ETH.** Every balance, stake, pool, payout, fee and withdrawal is an ETH amount |
| Payouts | Automatic under caps, from a hot wallet; anything else waits for the operator |
| Markets opened automatically | Every NFL game, plus NCAA games with an AP top-25 team |
| User markets | Self-settling templates only |
| Creator rules | $5-in-ETH bond, returned at 3 other bettors; creator earns 25% of the platform fee |
| Reference odds | Sportsbook moneyline from the ESPN feed, display only |
| Cold wallet and fee wallet | `0x72388d2b7ABaC743107a3251C6652B9d49C215C4` (same address) |
| Kill switch | Admin-console toggle, with a server setting that can force it off |

## 1. Architecture

`hoodxchange-probets` is a long-running worker in `indexer/src/probets/`,
started as its own PM2 process. It reuses the indexer's Supabase client,
chain config and RPC helpers, and runs its jobs on intervals the same way the
indexer runs fee claims and stats.

It is separate from the main indexer process for two reasons:

- **The hot-wallet key lives only in this process's environment.** The main
  indexer never has it.
- **Failure isolation.** An ESPN outage or a stuck transaction cannot stall
  launchpad indexing.

The pure logic (odds, settlement maths, rules, schedule, ESPN parsing,
market resolution, lifecycle rules) stays in `frontend/lib/probets/` as the
single implementation, with its tests. The worker imports it through one
file, `indexer/src/probets/shared.ts`, so the page, the API and the worker
cannot disagree about a rule.

Retired: `scripts/probets-sync.sh`, the `/api/probets/admin/sync` route, and
`PROBETS_CRON_SECRET`. The console's "settle now" and manual settlement for
hand-settled kinds remain, calling the same settlement functions.

## 2. Market lifecycle

**Fixtures.** The worker pulls the ESPN scoreboard on the existing schedule:
every tick from 45 minutes before a kickoff until 6 hours after it, and every
6 hours otherwise. The parser additionally reads each team's ranking
(`curatedRank.current`, 99 = unranked) and the sportsbook lines (below).

**Automatic opening.** After each pull, every fixture with no market gets a
"Who wins?" market if it is an NFL game, or an NCAA game where at least one
team is ranked 1–25. Opening is idempotent: one auto-opened market per
fixture, enforced by a unique constraint.

**Close time follows the game.** `closes_at` is kickoff minus 30 minutes and
is recomputed on every sync. If ESPN moves a game earlier, the close moves
earlier with it. It is never moved later once a bet has been placed. This
fixes a current bug where `closes_at` was stamped once at creation, so a game
moved earlier stayed open past its real kickoff. `place_probets_bet` keeps
refusing any bet after `closes_at` regardless of status, so the database stays
the security boundary.

**Closing and voiding.** Unchanged rules, now run by the worker. At close, a
pool where one outcome holds over 80% is refunded. Ties, cancelled and
postponed games are refunded.

**Settlement.**
- Match winner: on the first tick after ESPN marks the game final.
- Bond markets (`token_bonds`, `next_bond`): within seconds of the indexer
  recording a graduation. The worker reads `launches.graduated` and
  `graduated_at` every 10 seconds for the tokens its open bond markets name;
  the same pass settles "no" or refunds once a deadline passes. Polling
  rather than a database notification, so the worker needs no direct
  Postgres connection beyond the Supabase client it already uses.
- `first_score`, `total_touchdowns`, `custom`: settled by an operator in the
  console. These kinds stay admin-only.

**Bond markets close when answered.** A bond market closes the moment the
indexer records a qualifying graduation (before its deadline for "will it
bond"; after it opened for "which bonds next"), and every bet placed after the
graduation is refunded. "No" and the no-winner refund wait 30 minutes past the
deadline, so a graduation the indexer has not recorded yet is not read as "did
not bond". Every market settles only from `closed`, after its 80% check.

**Postponed and cancelled games** are refunded by an operator from the
console for now: the scoreboard fields the worker reads do not distinguish
them yet. Automatic handling is a follow-up.

**Reference odds.** Each sync stores, per fixture, the sportsbook's
match-winner prices, spread and total from the ESPN feed's `odds[0]`, with the
provider name and the time read. Markets show them beside the live pool
odds, labelled as a reference ("Sportsbook line, via ESPN"). Pool odds alone
decide payouts. No sportsbook logos or betting links are shown. When no line
is published the field is hidden, and a missing line never blocks a market.

## 3. Money

### ETH conservation

The platform owes players ETH and holds ETH. A movement in the ETH price
changes what a balance is worth in dollars and never changes what the
platform owes. Dollar figures are display conversions at the current price,
never stored as the amount of record.

- `probets_balances.asset` becomes `'ETH'`. Stakes, pools, payouts, fees and
  withdrawals are stored in ETH (`stake_eth`, `payout_eth`, `fee_eth`,
  `amount_eth`), replacing the `*_usd` columns.
- The odds and settlement maths are unit-agnostic and are reused unchanged.
- There is no money in PROBETS today (no balances, bets, ledger entries or
  withdrawals), so the migration changes the columns without converting any
  balances.

### Deposits

Deposits go to the hot wallet. The worker watches it on-chain (native
transfers, and ERC-20 `Transfer` logs to it) and credits after 5
confirmations, keyed by `(tx_hash, log_index)` so a deposit is never credited
twice. The existing "submit your transaction" route stays as a fallback that
runs the same crediting code.

- **ETH deposits** are credited the exact ETH received.
- **Token and USDG deposits** are swapped to ETH through the platform's pools
  first. The player is credited exactly the ETH the swap returned, so there is
  no estimate and no house gain or loss on the conversion.
- If a swap would exceed the slippage cap, the deposit is held as **pending
  conversion**, shown to the player, and retried. It is never credited at an
  estimate. The operator is alerted if it stays pending past 24 hours.

### Payouts

A withdrawal is paid automatically, in ETH, the exact amount requested, when
all of these hold:
- auto-payouts are on (see Kill switch);
- it is under the per-withdrawal cap and the platform's daily cap;
- the hot wallet's ETH balance covers the amount plus the transaction's gas;
- coverage (below) is at least 100%.

Otherwise it waits in the console for the operator to pay from cold and
record the transaction, as today. The caps are **$500 per withdrawal** and
**$2,000 per day** for the platform, held in configuration and converted to
ETH at the current price when checked.

### Float

- **Target float** = $500 × the number of depositors holding a non-zero
  balance, converted to ETH at the current price.
- **Above the target:** the excess is swept to cold automatically.
- **Below 90% of the target:** a refill request appears in the console with
  the exact ETH amount to send from cold.
- The cold address is fixed in server configuration, not in the database, so
  a database compromise cannot redirect a sweep.

### Gas

Gas on every outgoing transaction — payouts, conversion swaps, sweeps and
fee transfers — is paid by the hot wallet and charged to the platform, never
to a player. A player withdrawing 0.10 ETH receives 0.10 ETH; a deposit's
credit is the swap's output, with the swap's gas borne by the platform. Gas
spent is recorded per transaction and netted against fee income on the funds
dashboard.

### Fees

The platform fee is 10% of winnings (of the gain, never the stake), in ETH.
The platform's share, after any creator share (section 4), is swept once a
day to `0x72388d2b7ABaC743107a3251C6652B9d49C215C4`.

### Funds dashboard (admin console)

Each figure is shown in ETH and $:
- hot wallet balance; cold wallet balance (read on-chain);
- fees accrued not yet swept, fees swept lifetime, and gas spent lifetime;
- liabilities: the sum of all player balances, plus stakes in open bets;
- **coverage** = (hot + cold) ÷ liabilities;
- float against target, and any pending refill request;
- deposits pending conversion.

If coverage drops below 100%, automatic payouts pause and the operator gets a
Telegram alert through the indexer's existing bot.

### Kill switch

An "Auto-payouts" on/off toggle in the admin console, saved as a setting row
and changed only with an admin signature. The worker reads it before every
outgoing transaction, so turning it off takes effect immediately. A server
setting, `PROBETS_AUTOPAY=false`, forces it off regardless of the toggle, so
a database compromise alone cannot turn automatic sending back on.

## 4. User-created markets

Any wallet with a PROBETS balance can create a market from one of three
templates, each of which settles itself:

1. **"Will $TOKEN bond by <date>?"** The token must be launched on HoodXchange
   and not yet bonded. Deadline 24 hours to 30 days out.
2. **"Which of these bonds first?"** 2 to 5 such tokens, with a deadline.
3. **"Who wins <game>?"** For a listed fixture with no open market.

**Bond.** Creating costs a bond of $5 worth of ETH at the moment of creation,
taken from the creator's balance and fixed in ETH from then on. It is
returned at close if at least 3 wallets other than the creator have bet, or
if the market is refunded (tie, cancelled game). Otherwise the platform keeps
it, recorded as fee income.

**Creator share.** The creator earns 25% of the platform's 10% fee on their
market, credited in ETH to their balance at settlement.

**Limits.** At most 3 open created markets per wallet. One open market per
subject, so a second "Will $X bond?" is refused with a link to the existing
one. On bond markets, the token's deployer can neither create nor bet: a
deployer can force their own token to bond by buying it.

**Moderation.** An operator can hide any market from the console. Hiding
refunds every bet and the bond.

## 5. History and P&L

- A database view gives each player: total staked, total returned, net, fees
  paid, number of bets, win rate and, for creators, fee share earned. Shown
  in ETH, with $ at the current price.
- The account panel gets full paged history: bets, deposits (including
  pending conversions and the ETH received), withdrawals and bonds. Today it
  shows only the latest 100 bets and 50 withdrawals, and no deposits.
- History is permanent. The foreign keys from bets to markets and outcomes,
  and from markets to events, change from `on delete cascade` to
  `on delete restrict`, so deleting a market or fixture that has bets is
  refused instead of erasing them.

## 6. Reliability

- **No double sends.** Every outgoing payout, sweep or swap is first written
  as an intent row with its nonce. The transaction hash is attached once
  sent. On start, the worker resolves every unfinished intent against the
  chain before sending anything new.
- **No guessed results.** Nothing settles without its source. A match still
  unsettled 8 hours after kickoff raises a Telegram alert and waits.
- **Alerts** (Telegram, existing bot) for: coverage below 100%, float below
  90% of target, a deposit pending conversion past 24 hours, a stuck intent,
  an unsettled match, and the ESPN feed failing for more than 2 hours.

## 7. Testing

- Unit tests, in the existing standalone-script style, for every pure rule:
  close-time recomputation, auto-open eligibility, float target and refill
  threshold, payout caps, ETH settlement maths, bond return and creator share.
  The existing odds, rules and schedule tests move with their code.
- The SQL functions (`place_probets_bet`, `apply_probets_settlement`, ledger,
  withdrawals, the new bond and conversion functions) run against a scratch
  schema.
- A full end-to-end run on testnet (chain 46630) with mock tokens: deposit
  ETH and a token, bet, settle, auto-pay, sweep, refill request, kill switch.

## 8. User documentation

Written for players and creators, not operators, in the site's `/docs` page
(`frontend/app/docs/page.tsx`), which today has no PROBETS section, a
one-paragraph NFT section, a "coming soon" RWA placeholder, and nothing on
the token locker.

**New: PROBETS** (added to the docs navigation):
- What it is: parimutuel pools, so odds come from what other players have
  staked, not from a bookmaker; the sportsbook line is shown as a reference.
- Balances in ETH: why a balance is ETH, and what the $ figure means.
- Depositing: ETH, USDG or a launched token; tokens are converted to ETH and
  credited exactly what the conversion returned; what "pending conversion"
  means; the 5-confirmation wait.
- Betting: when betting closes (30 minutes before kickoff, following the
  game if it moves), and how quoted odds change as the pool fills.
- Results: which markets settle themselves and how quickly, which an
  operator settles, and when a market is refunded (ties, cancellations,
  one-sided pools).
- Withdrawing: paid in ETH; automatic within minutes under the limits;
  larger amounts reviewed by the operator; gas is never charged to the
  player.
- Fees: 10% of winnings, never of the stake; a break-even bet pays nothing.
- Creating a market: the three templates, the bond and when it is returned,
  the creator's fee share, the limits, and why a token's deployer cannot
  create or bet on it.
- History and P&L: what the account panel shows.
- The STAG boost, as the bet slip already applies it.

**Expanded: NFT launchpad** — creating a collection, metadata and freezing
it, minting, marketplace listing and royalties, and holder rewards.

**Replaced: RWA** — the placeholder becomes the Music RWA guide: the
identity check, campaigns, investing in USDG, and royalty payouts.

**New: Token locker** — locking tokens and LP positions, vesting, and how to
verify a lock.

Each section ships with its feature: PROBETS docs with rollout step 4, NFT
and RWA docs when those launchpads open to the public, and the token-locker
section immediately, since the locker is already public. Until then a
section stays out of the docs navigation.

## 9. Rollout

1. Testnet, everything on.
2. Mainnet, admin-only (`PROBETS_PUBLIC` off), auto-payouts off.
3. Mainnet, auto-payouts on.
4. Public, with the PROBETS user docs.

## Out of scope

- Legal and licensing for real-money betting. Required before step 4 of the
  rollout, and not addressed by this design.
- Free-text user markets, and any market an operator has to settle, from
  users.
- A bettor leaderboard.
