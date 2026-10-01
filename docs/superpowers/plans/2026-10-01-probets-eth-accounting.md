# PROBETS ETH Accounting Implementation Plan (Plan 2a of 4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make ETH the unit of account for everything in PROBETS — balances, stakes, pools, payouts, fees, withdrawals — with token deposits credited exactly the ETH their conversion returns, while today's operator-run payout and conversion flows keep working.

**Architecture:** One migration switches every money column and database function from USD to ETH and adds a `probets_deposits` record of every deposit (credited at once for ETH, held as "pending conversion" for other tokens). The pure settlement maths keeps its logic and rounds to whole gwei instead of cents. API routes and the bet page work in ETH and show dollars only as a conversion at the current ETH price. The operator console converts pending token deposits one by one, crediting the depositor exactly the ETH received. Plan 2b automates the conversions and payouts on top of this.

**Tech Stack:** Next.js 15 app router (TypeScript), Supabase Postgres + PL/pgSQL, viem, wagmi, the PROBETS worker in `indexer/` (tsx).

**Spec:** `docs/superpowers/specs/2026-10-01-probets-automation-design.md`, section 3 ("ETH conservation", "Deposits", "Fees", "Gas"). Automatic deposit detection, conversion, payouts, float, sweeps, the funds dashboard and the kill switch are Plan 2b.

## Global Constraints

- **ETH is the unit of account.** Every balance, stake, pool, payout, fee and withdrawal is an ETH amount. Dollars are display conversions at the current price, never stored as the amount of record.
- ETH amounts are stored to **9 decimal places (whole gwei)**. Settlement identity: **payouts + fees == pool, to the gwei**.
- **Token and USDG deposits are credited exactly the ETH their conversion returned** — never at an estimate. Until converted they are `pending_conversion`.
- ETH and WETH deposits are credited the exact amount received (truncated to whole gwei).
- Withdrawals are paid **in ETH, the exact amount requested**. Gas is never charged to a player.
- Platform fee: **10% of the gain, never of the stake** (`PLATFORM_FEE_BPS = 1000`).
- Holder boost: the wallet's holdings of the boost tokens are **cumulative** (STAG + BRACKETS added together, valued in USD, converted to ETH at the current price) and boost the **share of the stake they cover**, with **cover used up by the wallet's open bets**: each bet records `boost_cover_eth = min(stake, max(0, holdingsEth − cover already held by the wallet's open bets))` and its weight is `1 + (BOOST_MULTIPLIER − 1) × boost_cover_eth / stake`, so full cover → **1.5×**, half cover → **1.25×**, none → 1. Computed inside `place_probets_bet` under the wallet's balance-row lock (so parallel bets cannot share cover), frozen on the bet, rounded to 4 decimals (the column check `1 ≤ weight_multiplier ≤ 3` holds). Cover is released when the bet settles. Boost tokens: **STAG `0xcC142366735c882F7885d3c747db99e45E13E453` and BRACKETS `0x5E453647539D4DD766D7C4c3D6CE589900D39415`**, configured as `NEXT_PUBLIC_PROBETS_BOOST_TOKENS`.
- Dollar-defined limits stay in dollars, converted at the current ETH price when checked: minimum stake **$1**, minimum withdrawal **$10**. The withdrawal minimum is waived when withdrawing the whole balance, and skipped when the ETH price cannot be read — a balance must always be able to leave.
- **Mainnet only:** the deposit, bet and withdraw routes refuse any testnet chain (`chain.isTestnet`) — balances carry no chain, so testnet ETH must never be credited.
- Fee wallet / cold wallet: **`0x72388d2b7ABaC743107a3251C6652B9d49C215C4`** (already `platformFeeRecipient` on mainnet in `frontend/config/chains.ts`).
- The migration refuses to run if any money already exists (ledger, bets or withdrawals) — there is none today.
- Every `%probets%` database function is callable by `service_role` only (the lock-down from Plan 1 is re-applied after new functions).
- Tests follow the repo's standalone-script style (`check(name, cond)`, exit 1 on failure), run with `npx tsx <file>` from `frontend/`.
- Code comments follow the repo's existing voice: explain *why*, in full sentences.

## File Map

Database:
- Create `indexer/migrations/2026-10-02-probets-eth.sql`

Pure logic (`frontend/lib/probets/`):
- Replace `odds.ts`; modify `odds.test.mts`
- Modify `rules.ts`, `rules.test.mts`
- Replace `settle.ts`
- Modify `types.ts`, `theme.ts`, `auth.ts`
- Create `useEthUsd.ts`

API routes (`frontend/app/api/probets/`):
- Replace `bet/route.ts`, `deposit/route.ts`, `withdraw/route.ts`, `account/route.ts`, `admin/custody/route.ts`
- Modify `markets/route.ts`, `admin/withdrawals/route.ts`

UI:
- Replace `frontend/components/probets/BetSlip.tsx`, `AccountPanel.tsx`, `CustodyPanel.tsx`
- Modify `frontend/components/probets/DepositForm.tsx`, `MarketCard.tsx`
- Modify `frontend/app/[chain]/bet/page.tsx`, `frontend/app/[chain]/bet/admin/page.tsx`

Worker:
- Modify `indexer/src/probets/closeAndVoid.ts`

Docs:
- Modify `docs/probets-worker.md`

**Build state between tasks:** Tasks 2–7 change shared types, so `npx tsc` fails between tasks in files a later task fixes. Each task lists exactly which files may still error when it finishes. Nothing is deployed until Task 8.

---

### Task 1: The ETH migration

**Files:**
- Create: `indexer/migrations/2026-10-02-probets-eth.sql`

**Interfaces:**
- Produces (database):
  - `probets_bets`: `stake_eth`, `payout_eth`, `fee_eth` (renamed from `*_usd`); `token_address`, `token_symbol`, `token_amount`, `token_usd_price` dropped
  - `probets_balances.asset` check is `asset in ('ETH')`
  - `probets_withdrawals.amount_eth` (renamed); `payout_asset` dropped
  - view `probets_market_pools` with `stake_eth`
  - table `probets_deposits (id, wallet_address, tx_hash, log_index, token_address, token_symbol, token_amount, status, eth_credited, conversion_tx_hash, converted_by, created_at, credited_at)`; status ∈ `credited | pending_conversion | converted`
  - `place_probets_bet(p_wallet text, p_market_id bigint, p_outcome_id bigint, p_stake_eth numeric, p_weight_multiplier numeric) returns bigint`
    - Superseded: see Global Constraints — holder boost; the function is `(p_wallet, p_market_id, p_outcome_id, p_stake_eth, p_boost_holdings_eth, p_boost_multiplier) returns jsonb`.
  - `apply_probets_settlement(...)` — same signature; payouts JSON keys `bet_id`, `payout_eth`, `fee_eth`
  - `request_probets_withdrawal(p_wallet text, p_amount_eth numeric, p_payout_address text) returns bigint`
  - `reject_probets_withdrawal(p_id bigint, p_admin text, p_note text)` — same signature
  - `record_probets_fee_sweep(p_eth_amount numeric, p_destination text, p_tx_hash text, p_operator text, p_note text) returns bigint`
  - `refund_probets_late_bets(p_market_id bigint, p_cutoff timestamptz) returns int` — same signature, ETH
  - `record_probets_deposit(p_wallet text, p_tx_hash text, p_log_index bigint, p_token_address text, p_token_symbol text, p_token_amount numeric, p_eth_amount numeric) returns text` — `'credited' | 'pending_conversion' | 'duplicate'`
  - `credit_probets_conversion(p_deposit_id bigint, p_eth_amount numeric, p_conversion_tx_hash text, p_operator text) returns void`

- [ ] **Step 1: Write the migration**

Create `indexer/migrations/2026-10-02-probets-eth.sql`:

```sql
-- PROBETS in ETH.
--
-- See docs/superpowers/specs/2026-10-01-probets-automation-design.md,
-- section 3. The platform owes players ETH and holds ETH, so a move in the
-- ETH price changes what a balance is worth in dollars and never what the
-- platform owes. Every money column and function below changes from USD to
-- ETH; dollars become a display conversion only.
--
-- Amounts are numeric ETH, written to 9 decimal places (whole gwei) by the
-- callers — see lib/probets/odds.ts roundEth / roundSettlementToGwei.

-- There must be no USD money to strand. There is none today; this makes sure
-- of it rather than assuming.
do $$
begin
  if exists (select 1 from public.probets_ledger)
     or exists (select 1 from public.probets_bets)
     or exists (select 1 from public.probets_withdrawals) then
    raise exception 'probets: USD money already exists — convert it before switching the unit of account';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Bets: the stake is ETH from the player's balance. The token columns go —
-- a bet is no longer "entered in a token"; deposits are where tokens become
-- ETH (probets_deposits below).
-- ---------------------------------------------------------------------------
drop view if exists public.probets_market_pools;

alter table public.probets_bets rename column stake_usd to stake_eth;
alter table public.probets_bets rename column payout_usd to payout_eth;
alter table public.probets_bets rename column fee_usd to fee_eth;
alter table public.probets_bets
  drop column if exists token_address,
  drop column if exists token_symbol,
  drop column if exists token_amount,
  drop column if exists token_usd_price;

comment on column public.probets_bets.weight_multiplier is
  'Share weight at settlement = stake_eth * this. 1 for an ordinary bet. Frozen at bet time.';

create view public.probets_market_pools as
select
  o.market_id,
  o.id as outcome_id,
  o.label,
  o.resolver,
  o.sort_order,
  coalesce(sum(b.stake_eth) filter (where b.status <> 'refunded'), 0) as stake_eth,
  count(b.id) filter (where b.status <> 'refunded') as bet_count
from public.probets_outcomes o
left join public.probets_bets b on b.outcome_id = o.id
group by o.id, o.market_id, o.label, o.resolver, o.sort_order;

grant select on public.probets_market_pools to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Balances hold ETH and nothing else.
-- ---------------------------------------------------------------------------
alter table public.probets_balances drop constraint if exists probets_balances_asset_check;
alter table public.probets_balances add constraint probets_balances_asset_check check (asset in ('ETH'));

-- ---------------------------------------------------------------------------
-- Withdrawals are ETH, the exact amount requested.
-- ---------------------------------------------------------------------------
alter table public.probets_withdrawals rename column amount_usd to amount_eth;
alter table public.probets_withdrawals drop column if exists payout_asset;

-- ---------------------------------------------------------------------------
-- Every deposit, as it arrived. ETH (native or WETH) is credited at once;
-- anything else waits as pending_conversion until it has been swapped to ETH,
-- and is then credited exactly what the swap returned — never an estimate, so
-- a pumped or illiquid token cannot be turned into more ETH than it really
-- sells for.
-- ---------------------------------------------------------------------------
create table if not exists public.probets_deposits (
  id bigint generated always as identity primary key,
  wallet_address text not null,
  tx_hash text not null,
  -- -1 for a native transfer, which has no log.
  log_index bigint not null,
  -- Null for native ETH.
  token_address text,
  token_symbol text,
  token_amount numeric not null check (token_amount > 0),
  status text not null check (status in ('credited', 'pending_conversion', 'converted')),
  eth_credited numeric,
  conversion_tx_hash text,
  converted_by text,
  created_at timestamptz not null default now(),
  credited_at timestamptz,
  unique (tx_hash, log_index)
);
create index if not exists probets_deposits_wallet_idx on public.probets_deposits (lower(wallet_address), created_at desc);
create index if not exists probets_deposits_status_idx on public.probets_deposits (status, created_at);

alter table public.probets_deposits disable row level security;
revoke all on public.probets_deposits from anon, authenticated;
grant all on public.probets_deposits to service_role;

-- ---------------------------------------------------------------------------
-- Place a bet: debit ETH and record the bet, or do neither.
-- ---------------------------------------------------------------------------
drop function if exists public.place_probets_bet(text, bigint, bigint, numeric, text, text, numeric, numeric, numeric);

create or replace function public.place_probets_bet(
  p_wallet text,
  p_market_id bigint,
  p_outcome_id bigint,
  p_stake_eth numeric,
  p_weight_multiplier numeric
) returns bigint
language plpgsql
as $$
declare
  v_market public.probets_markets%rowtype;
  v_balance numeric;
  v_bet_id bigint;
begin
  if p_stake_eth is null or p_stake_eth <= 0 then
    raise exception 'probets: stake must be positive';
  end if;

  -- Lock the market for the duration: a settlement running concurrently must
  -- not be able to slip a late bet into a pot it has already divided up.
  select * into v_market from public.probets_markets where id = p_market_id for update;
  if not found then
    raise exception 'probets: market % not found', p_market_id;
  end if;
  if v_market.status <> 'open' then
    raise exception 'probets: market is %, not open', v_market.status;
  end if;
  if v_market.closes_at <= now() then
    raise exception 'probets: betting on this market closed at %', v_market.closes_at;
  end if;

  if not exists (
    select 1 from public.probets_outcomes where id = p_outcome_id and market_id = p_market_id
  ) then
    raise exception 'probets: outcome % does not belong to market %', p_outcome_id, p_market_id;
  end if;

  -- Named check before the debit, so an overdraw reads as an overdraw rather
  -- than as a constraint violation on probets_balances.
  select amount into v_balance
    from public.probets_balances
   where lower(wallet_address) = lower(p_wallet) and asset = 'ETH'
     for update;
  if coalesce(v_balance, 0) < p_stake_eth then
    raise exception 'probets: insufficient balance (have % ETH, need % ETH)', coalesce(v_balance, 0), p_stake_eth;
  end if;

  insert into public.probets_bets (market_id, outcome_id, wallet_address, stake_eth, weight_multiplier, status)
  values (p_market_id, p_outcome_id, p_wallet, p_stake_eth, coalesce(p_weight_multiplier, 1), 'open')
  returning id into v_bet_id;

  perform public.apply_probets_ledger(
    p_wallet, 'ETH', -p_stake_eth, 'bet', v_bet_id, null, null,
    format('bet %s on market %s', v_bet_id, p_market_id)
  );

  return v_bet_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Apply a settlement computed by lib/probets/odds.ts.
--
-- p_payouts is [{"bet_id":1,"payout_eth":0.705,"fee_eth":0.045}, ...]. Bets
-- in the market that are not in that list lost. The platform's fee is credited
-- to the reserved PLATFORM row, so the sum of every balance still equals what
-- custody must be holding.
--
-- p_winning_outcome_id null means the market was VOIDED: every bet refunded in
-- full and no fee taken.
-- ---------------------------------------------------------------------------
create or replace function public.apply_probets_settlement(
  p_market_id bigint,
  p_winning_outcome_id bigint,
  p_source text,
  p_payouts jsonb,
  p_refunded boolean,
  p_expected_open_bets int
) returns int
language plpgsql
as $$
declare
  v_market public.probets_markets%rowtype;
  v_row jsonb;
  v_bet public.probets_bets%rowtype;
  v_paid int := 0;
  v_status text;
  v_fee_total numeric := 0;
  v_open_now int;
begin
  select * into v_market from public.probets_markets where id = p_market_id for update;
  if not found then
    raise exception 'probets: market % not found', p_market_id;
  end if;
  if v_market.status in ('settled', 'voided') then
    raise exception 'probets: market % is already %', p_market_id, v_market.status;
  end if;

  -- The payouts were computed from a read of the bets taken a moment ago,
  -- outside this transaction. A mismatch aborts rather than settling on a
  -- stale picture; the caller re-reads and tries again.
  select count(*) into v_open_now
    from public.probets_bets where market_id = p_market_id and status = 'open';
  if v_open_now <> p_expected_open_bets then
    raise exception 'probets: bets changed while settling market % (% open, expected %)',
      p_market_id, v_open_now, p_expected_open_bets;
  end if;

  v_status := case
    when p_winning_outcome_id is null then 'refunded'
    when p_refunded then 'refunded'
    else 'won'
  end;

  for v_row in select * from jsonb_array_elements(coalesce(p_payouts, '[]'::jsonb))
  loop
    select * into v_bet from public.probets_bets
     where id = (v_row->>'bet_id')::bigint and market_id = p_market_id
       for update;
    if not found then
      raise exception 'probets: payout references bet % which is not in market %',
        v_row->>'bet_id', p_market_id;
    end if;
    if v_bet.status <> 'open' then
      raise exception 'probets: bet % is already %', v_bet.id, v_bet.status;
    end if;

    update public.probets_bets
       set status = v_status,
           payout_eth = (v_row->>'payout_eth')::numeric,
           fee_eth = coalesce((v_row->>'fee_eth')::numeric, 0),
           settled_at = now()
     where id = v_bet.id;

    if (v_row->>'payout_eth')::numeric > 0 then
      perform public.apply_probets_ledger(
        v_bet.wallet_address, 'ETH', (v_row->>'payout_eth')::numeric,
        case when v_status = 'won' then 'payout' else 'refund' end,
        v_bet.id, null, null,
        format('market %s settled', p_market_id)
      );
    end if;

    v_fee_total := v_fee_total + coalesce((v_row->>'fee_eth')::numeric, 0);
    v_paid := v_paid + 1;
  end loop;

  -- Everything still open in this market backed a losing outcome.
  update public.probets_bets
     set status = 'lost', payout_eth = 0, fee_eth = 0, settled_at = now()
   where market_id = p_market_id and status = 'open';

  if v_fee_total > 0 then
    perform public.apply_probets_ledger(
      'PLATFORM', 'ETH', v_fee_total, 'fee', null, null, null,
      format('10%% of winnings on market %s', p_market_id)
    );
  end if;

  update public.probets_markets
     set status = case when p_winning_outcome_id is null then 'voided' else 'settled' end,
         winning_outcome_id = p_winning_outcome_id,
         settled_at = now(),
         settlement_source = p_source
   where id = p_market_id;

  return v_paid;
end;
$$;

-- ---------------------------------------------------------------------------
-- Withdrawals: debit at request time, pay later, refund through the ledger on
-- rejection — unchanged rules, in ETH.
-- ---------------------------------------------------------------------------
drop function if exists public.request_probets_withdrawal(text, numeric, text, text);

create or replace function public.request_probets_withdrawal(
  p_wallet text,
  p_amount_eth numeric,
  p_payout_address text
) returns bigint
language plpgsql
as $$
declare
  v_balance numeric;
  v_id bigint;
begin
  if p_amount_eth is null or p_amount_eth <= 0 then
    raise exception 'probets: withdrawal must be positive';
  end if;

  select amount into v_balance
    from public.probets_balances
   where lower(wallet_address) = lower(p_wallet) and asset = 'ETH'
     for update;
  if coalesce(v_balance, 0) < p_amount_eth then
    raise exception 'probets: insufficient balance (have % ETH, need % ETH)', coalesce(v_balance, 0), p_amount_eth;
  end if;

  insert into public.probets_withdrawals (wallet_address, amount_eth, payout_address)
  values (p_wallet, p_amount_eth, p_payout_address)
  returning id into v_id;

  perform public.apply_probets_ledger(
    p_wallet, 'ETH', -p_amount_eth, 'withdrawal', null, null, null,
    format('withdrawal request %s', v_id)
  );

  return v_id;
end;
$$;

create or replace function public.reject_probets_withdrawal(
  p_id bigint,
  p_admin text,
  p_note text
) returns void
language plpgsql
as $$
declare
  v_w public.probets_withdrawals%rowtype;
begin
  select * into v_w from public.probets_withdrawals where id = p_id for update;
  if not found then
    raise exception 'probets: withdrawal % not found', p_id;
  end if;
  if v_w.status <> 'pending' then
    raise exception 'probets: withdrawal % is already %', p_id, v_w.status;
  end if;

  update public.probets_withdrawals
     set status = 'rejected', note = p_note, resolved_at = now(), resolved_by = p_admin
   where id = p_id;

  perform public.apply_probets_ledger(
    v_w.wallet_address, 'ETH', v_w.amount_eth, 'refund', null, null, null,
    format('withdrawal %s rejected', p_id)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Fee sweep: the platform's accrued ETH sent to the fee wallet, debited from
-- the PLATFORM balance in the same transaction.
-- ---------------------------------------------------------------------------
drop function if exists public.record_probets_fee_sweep(numeric, numeric, text, text, text, text);

create or replace function public.record_probets_fee_sweep(
  p_eth_amount numeric,
  p_destination text,
  p_tx_hash text,
  p_operator text,
  p_note text
) returns bigint
language plpgsql
as $$
declare
  v_id bigint;
begin
  if p_eth_amount is null or p_eth_amount <= 0 then
    raise exception 'probets: sweep must be a positive amount';
  end if;

  insert into public.probets_treasury_actions (kind, eth_amount, destination, tx_hash, operator, note)
  values ('fee_sweep', p_eth_amount, p_destination, p_tx_hash, p_operator, p_note)
  returning id into v_id;

  perform public.apply_probets_ledger(
    'PLATFORM', 'ETH', -p_eth_amount, 'fee_sweep', null, p_tx_hash, -1,
    format('swept to %s', p_destination)
  );

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Late-bet refunds (Plan 1), in ETH.
-- ---------------------------------------------------------------------------
create or replace function public.refund_probets_late_bets(
  p_market_id bigint,
  p_cutoff timestamptz
) returns int
language plpgsql
as $$
declare
  v_bet public.probets_bets%rowtype;
  v_count int := 0;
begin
  for v_bet in
    select * from public.probets_bets
     where market_id = p_market_id and status = 'open' and placed_at > p_cutoff
       for update
  loop
    update public.probets_bets
       set status = 'refunded', payout_eth = v_bet.stake_eth, fee_eth = 0, settled_at = now()
     where id = v_bet.id;

    perform public.apply_probets_ledger(
      v_bet.wallet_address, 'ETH', v_bet.stake_eth, 'refund', v_bet.id, null, null,
      format('placed after the corrected close of market %s', p_market_id)
    );
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Record a deposit. p_eth_amount non-null means the deposit IS ETH (native or
-- WETH) and is credited now; null means it is another token and waits for
-- conversion. (tx_hash, log_index) is unique here and in the ledger, so the
-- same transfer can never be recorded or credited twice.
-- ---------------------------------------------------------------------------
create or replace function public.record_probets_deposit(
  p_wallet text,
  p_tx_hash text,
  p_log_index bigint,
  p_token_address text,
  p_token_symbol text,
  p_token_amount numeric,
  p_eth_amount numeric
) returns text
language plpgsql
as $$
declare
  v_id bigint;
begin
  if p_eth_amount is not null and p_eth_amount <= 0 then
    raise exception 'probets: a deposit must be positive';
  end if;

  insert into public.probets_deposits (
    wallet_address, tx_hash, log_index, token_address, token_symbol, token_amount,
    status, eth_credited, credited_at
  ) values (
    p_wallet, lower(p_tx_hash), p_log_index, lower(p_token_address), p_token_symbol, p_token_amount,
    case when p_eth_amount is null then 'pending_conversion' else 'credited' end,
    p_eth_amount,
    case when p_eth_amount is null then null else now() end
  )
  on conflict (tx_hash, log_index) do nothing
  returning id into v_id;

  if v_id is null then
    return 'duplicate';
  end if;
  if p_eth_amount is null then
    return 'pending_conversion';
  end if;

  perform public.apply_probets_ledger(
    p_wallet, 'ETH', p_eth_amount, 'deposit', null, lower(p_tx_hash), p_log_index,
    format('deposit %s', v_id)
  );
  return 'credited';
end;
$$;

-- ---------------------------------------------------------------------------
-- Credit a converted deposit: exactly the ETH the swap returned, once. The
-- ledger entry reuses the deposit's own (tx_hash, log_index), so a deposit can
-- be credited by conversion or directly, never both and never twice.
-- ---------------------------------------------------------------------------
create or replace function public.credit_probets_conversion(
  p_deposit_id bigint,
  p_eth_amount numeric,
  p_conversion_tx_hash text,
  p_operator text
) returns void
language plpgsql
as $$
declare
  v_d public.probets_deposits%rowtype;
  v_applied boolean;
begin
  if p_eth_amount is null or p_eth_amount <= 0 then
    raise exception 'probets: the conversion must return a positive amount of ETH';
  end if;

  select * into v_d from public.probets_deposits where id = p_deposit_id for update;
  if not found then
    raise exception 'probets: deposit % not found', p_deposit_id;
  end if;
  if v_d.status <> 'pending_conversion' then
    raise exception 'probets: deposit % is already %', p_deposit_id, v_d.status;
  end if;

  update public.probets_deposits
     set status = 'converted',
         eth_credited = p_eth_amount,
         conversion_tx_hash = lower(p_conversion_tx_hash),
         converted_by = p_operator,
         credited_at = now()
   where id = p_deposit_id;

  v_applied := public.apply_probets_ledger(
    v_d.wallet_address, 'ETH', p_eth_amount, 'deposit', null, v_d.tx_hash, v_d.log_index,
    format('deposit %s: %s %s converted to ETH in %s',
      p_deposit_id, v_d.token_amount, coalesce(v_d.token_symbol, 'token'), p_conversion_tx_hash)
  );
  if not v_applied then
    raise exception 'probets: deposit % was already credited', p_deposit_id;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Re-apply Plan 1's lock-down: every PROBETS function, including the ones this
-- file created or replaced, callable by the service role only.
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like '%probets%'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end;
$$;

notify pgrst, 'reload schema';
```

- [ ] **Step 2: Sanity-read for references to removed names**

Run: `cd indexer && grep -n "stake_usd\|payout_usd\|fee_usd\|amount_usd\|'USD'" migrations/2026-10-02-probets-eth.sql`
Expected: matches only inside the comment lines and the `rename column ... to` statements (the old names being renamed). No function body references a `*_usd` column or the `'USD'` asset.

- [ ] **Step 3: Commit (do NOT apply — applying it is part of the Task 8 deploy, because the deployed site still reads the USD columns)**

```bash
git add indexer/migrations/2026-10-02-probets-eth.sql
git commit -m "PROBETS: ETH accounting migration — ETH columns and functions, a record of every deposit"
```

---

### Task 2: Pure settlement maths and rules in ETH

**Files:**
- Replace: `frontend/lib/probets/odds.ts`
- Modify: `frontend/lib/probets/odds.test.mts`
- Modify: `frontend/lib/probets/rules.ts`
- Modify: `frontend/lib/probets/rules.test.mts`
- Replace: `frontend/lib/probets/settle.ts`

**Interfaces:**
- Produces:
  - `interface OutcomePool { outcomeId: number; label: string; stakeEth: number }`
  - `interface OutcomeOdds extends OutcomePool { impliedProbability: number; decimalOdds: number | null; americanOdds: number | null; payoutPer100: number | null }`
  - `computeOdds(pools: OutcomePool[]): OutcomeOdds[]`
  - `interface Settlement { payouts: { betId: number; stakeEth: number; payoutEth: number; feeEth: number }[]; totalPoolEth: number; totalFeeEth: number; refunded: boolean }`
  - `settleMarket(bets: { betId: number; outcomeId: number; stakeEth: number; weightMultiplier?: number }[], winningOutcomeId: number): Settlement`
  - `ETH_DECIMALS = 9`; `roundEth(eth: number): number`; `weiToEth(wei: bigint): number` (truncates to whole gwei)
  - `roundSettlementToGwei(s: Settlement): { betId: number; payoutEth: number; feeEth: number }[]`
  - `checkSkew(pools: { label: string; stakeEth: number }[]): { skewed: boolean; topShare: number | null; topLabel: string | null; poolEth: number }`
  - `boostTokenAddresses(): string[]`; `isBoostToken(address: string): boolean`; `boostMultiplierFor(holdingsUsd: number, stakeUsd: number): number` (1 to `BOOST_MULTIPLIER`, 4 decimals)
  - `settleProbetsMarket(db, marketId, winningOutcomeId, source, attempt?)` — same signature; writes `payout_eth`/`fee_eth`

- [ ] **Step 1: Update the odds test to the ETH names and gwei rounding (it will fail first)**

Run from `frontend/`:

```bash
sed -i 's/stakeUsd/stakeEth/g; s/payoutUsd/payoutEth/g; s/feeUsd/feeEth/g; s/totalPoolUsd/totalPoolEth/g; s/totalFeeUsd/totalFeeEth/g; s/payoutPer100Usd/payoutPer100/g; s/roundSettlementToCents/roundSettlementToGwei/g' lib/probets/odds.test.mts
```

Then in `frontend/lib/probets/odds.test.mts`, change the import line to:

```ts
import { computeOdds, settleMarket, roundSettlementToGwei, roundEth, weiToEth, PLATFORM_FEE_BPS } from "./odds.js";
```

and replace everything from the line `console.log("\nRounding to cents doesn't lose or invent money");` down to (not including) the final `console.log(failures === 0 ? ...` line with:

```ts
console.log("\nRounding to gwei doesn't lose or invent money");
{
  // Three-way split of an awkward pool: a third of an ETH does not divide into gwei.
  const bets = [
    { betId: 1, outcomeId: 1, stakeEth: 0.333333333 },
    { betId: 2, outcomeId: 1, stakeEth: 0.333333333 },
    { betId: 3, outcomeId: 1, stakeEth: 0.333333334 },
    { betId: 4, outcomeId: 2, stakeEth: 1 },
  ];
  const s = settleMarket(bets, 1);
  const g = roundSettlementToGwei(s);
  const units = (x: number) => Math.round(x * 1e9);

  check(
    "every figure is whole gwei",
    g.every((p) => Math.abs(p.payoutEth * 1e9 - units(p.payoutEth)) < 1e-3 && Math.abs(p.feeEth * 1e9 - units(p.feeEth)) < 1e-3)
  );
  const total = g.reduce((sum, p) => sum + units(p.payoutEth) + units(p.feeEth), 0);
  check("payouts plus fees equal the pool to the gwei", total === units(s.totalPoolEth), `${total} vs ${units(s.totalPoolEth)}`);
  check("nobody is paid more than the pool", g.every((p) => p.payoutEth <= s.totalPoolEth));

  // A lone winner with an odd pool: the residue has nowhere else to go.
  const solo = settleMarket(
    [
      { betId: 1, outcomeId: 1, stakeEth: 0.010000001 },
      { betId: 2, outcomeId: 2, stakeEth: 0.000000007 },
    ],
    1
  );
  const soloG = roundSettlementToGwei(solo);
  const soloTotal = soloG.reduce((sum, p) => sum + units(p.payoutEth) + units(p.feeEth), 0);
  check("single winner still reconciles exactly", soloTotal === units(solo.totalPoolEth), `${soloTotal} vs ${units(solo.totalPoolEth)}`);

  check("an empty settlement rounds to nothing", roundSettlementToGwei(settleMarket([], 1)).length === 0);
}

console.log("\nETH amounts");
{
  check("roundEth keeps nine decimals", roundEth(0.1234567894) === 0.123456789, String(roundEth(0.1234567894)));
  check("weiToEth truncates to whole gwei", weiToEth(123456789987654321n) === 0.123456789, String(weiToEth(123456789987654321n)));
  check("weiToEth of one ETH is exactly one", weiToEth(10n ** 18n) === 1);
  check("weiToEth never rounds up", weiToEth(999999999n) === 0);
}
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd frontend && npx tsx lib/probets/odds.test.mts`
Expected: FAIL — `roundSettlementToGwei` / `roundEth` / `weiToEth` are not exported (SyntaxError), or checks fail on `stakeEth`.

- [ ] **Step 3: Replace `odds.ts`**

Overwrite `frontend/lib/probets/odds.ts` with:

```ts
// lib/probets/odds.ts
//
// Parimutuel odds: the odds ARE the pool. Bettors are matched against each
// other rather than against the house, so the platform never takes a position
// and can never lose on a result — it only takes its cut of the winnings.
//
// Every amount here is ETH, PROBETS' unit of account. The maths itself does
// not care about the unit; the names say ETH so nobody reading a payout has to
// wonder what it is in.
//
// The consequence bettors must understand, and the UI must therefore state:
// **the price you see is not the price you get.** Odds shown before kickoff
// are a snapshot of the pool as it stands; a large bet arriving after yours on
// the same side dilutes your share. Your actual return is only fixed when
// betting closes.

/** 10% of the GAIN, never of the stake. A winner who stakes 1 ETH and gets
 *  1.5 back is charged on the 0.5, not the 1.5 — so a bet that merely breaks
 *  even is never charged at all. */
export const PLATFORM_FEE_BPS = 1000;
const BPS = 10000;

/** ETH is written to the ledger to whole gwei. Nine decimals is far below any
 *  amount anyone bets, and small enough that integer arithmetic on it stays
 *  exact in a JavaScript number. */
export const ETH_DECIMALS = 9;
const UNIT = 10 ** ETH_DECIMALS;

/** Round an ETH amount to whole gwei. */
export function roundEth(eth: number): number {
  return Math.round(eth * UNIT) / UNIT;
}

/** Wei to ETH, truncated to whole gwei — never rounded up, so a deposit is
 *  never credited more than actually arrived. Done in bigint so 0.1 ETH is
 *  exactly 0.1, not 0.09999999 after a float multiply. */
export function weiToEth(wei: bigint): number {
  return Number(wei / 1_000_000_000n) / UNIT;
}

export interface OutcomePool {
  outcomeId: number;
  label: string;
  /** Total staked on this outcome, in ETH. */
  stakeEth: number;
}

export interface OutcomeOdds extends OutcomePool {
  /** Share of the whole pool, 0..1 — the market's implied probability. */
  impliedProbability: number;
  /** Gross multiple on stake before fee. 1 staked returns this much. */
  decimalOdds: number | null;
  /** The same as bettors coming from a sportsbook expect to read it. */
  americanOdds: number | null;
  /** What 100 staked on this outcome would return in total, net of the fee,
   *  at the pool as it currently stands. Unit-free. Null when nothing is on
   *  the other side. */
  payoutPer100: number | null;
}

/**
 * Odds for every outcome from the pool as it stands.
 *
 * A one-sided pool has no odds at all: with nothing staked against you there
 * is nothing to win, and the honest answer is null rather than a made-up
 * number.
 */
export function computeOdds(pools: OutcomePool[]): OutcomeOdds[] {
  const total = pools.reduce((sum, p) => sum + Math.max(0, p.stakeEth), 0);

  return pools.map((p) => {
    const stake = Math.max(0, p.stakeEth);
    const opposing = total - stake;
    const hasOdds = total > 0 && stake > 0 && opposing > 0;

    const grossMultiple = hasOdds ? total / stake : null;
    const netProfitMultiple = hasOdds ? (opposing / stake) * (1 - PLATFORM_FEE_BPS / BPS) : null;

    return {
      ...p,
      impliedProbability: total > 0 ? stake / total : 0,
      decimalOdds: grossMultiple,
      americanOdds: grossMultiple !== null ? toAmerican(grossMultiple) : null,
      payoutPer100: netProfitMultiple !== null ? 100 + 100 * netProfitMultiple : null,
    };
  });
}

/** Decimal to American, the format a US sportsbook bettor reads. */
function toAmerican(decimal: number): number {
  if (decimal >= 2) return Math.round((decimal - 1) * 100);
  return Math.round(-100 / (decimal - 1));
}

export interface Settlement {
  /** Per winning bet: what it gets back in total, and the fee charged. */
  payouts: { betId: number; stakeEth: number; payoutEth: number; feeEth: number }[];
  totalPoolEth: number;
  totalFeeEth: number;
  /** True when nobody backed the winner and every stake is returned. */
  refunded: boolean;
}

/**
 * Split the whole pool among the winners, pro-rata by weight, charging the fee
 * only on each winner's profit.
 *
 * When nobody backed the winning outcome there is no one to pay, so every
 * stake is returned in full and no fee is taken.
 */
export function settleMarket(
  bets: { betId: number; outcomeId: number; stakeEth: number; weightMultiplier?: number }[],
  winningOutcomeId: number
): Settlement {
  const totalPoolEth = bets.reduce((sum, b) => sum + b.stakeEth, 0);
  const winners = bets.filter((b) => b.outcomeId === winningOutcomeId);

  // The pot is divided by WEIGHT, not by stake. A boosted bet (see rules.ts)
  // takes a larger slice; the pot itself never grows, so the extra comes out
  // of the other winners' share, never the platform's.
  const weightOf = (b: { stakeEth: number; weightMultiplier?: number }) => b.stakeEth * (b.weightMultiplier ?? 1);
  const winnersStake = winners.reduce((sum, b) => sum + b.stakeEth, 0);
  const winnersWeight = winners.reduce((sum, b) => sum + weightOf(b), 0);

  if (winnersStake <= 0) {
    return {
      payouts: bets.map((b) => ({ betId: b.betId, stakeEth: b.stakeEth, payoutEth: b.stakeEth, feeEth: 0 })),
      totalPoolEth,
      totalFeeEth: 0,
      refunded: true,
    };
  }

  let totalFeeEth = 0;
  const payouts = winners.map((b) => {
    const share = weightOf(b) / winnersWeight;
    const gross = totalPoolEth * share;
    const profit = Math.max(0, gross - b.stakeEth);
    const feeEth = (profit * PLATFORM_FEE_BPS) / BPS;
    totalFeeEth += feeEth;
    return { betId: b.betId, stakeEth: b.stakeEth, payoutEth: gross - feeEth, feeEth };
  });

  return { payouts, totalPoolEth, totalFeeEth, refunded: false };
}

/**
 * The same settlement, in whole gwei — the unit the ledger is written in.
 *
 * Done in integer gwei, not in floats: rounding each payout on its own leaves
 * the parts a gwei or two off the whole, so the difference goes to the largest
 * winner, and the identity that matters — payouts + fees == pool, to the gwei —
 * holds exactly rather than only in the floating-point maths above.
 */
export function roundSettlementToGwei(settlement: Settlement): { betId: number; payoutEth: number; feeEth: number }[] {
  const units = settlement.payouts.map((p) => ({
    betId: p.betId,
    payout: Math.round(p.payoutEth * UNIT),
    fee: Math.round(p.feeEth * UNIT),
  }));
  if (units.length === 0) return [];

  const residue = Math.round(settlement.totalPoolEth * UNIT) - units.reduce((sum, p) => sum + p.payout + p.fee, 0);
  if (residue !== 0) {
    const largest = units.reduce((a, b) => (b.payout > a.payout ? b : a));
    largest.payout += residue;
  }
  return units.map((p) => ({ betId: p.betId, payoutEth: p.payout / UNIT, feeEth: p.fee / UNIT }));
}
```

- [ ] **Step 4: Run the odds test to verify it passes**

Run: `cd frontend && npx tsx lib/probets/odds.test.mts`
Expected: every line `ok`, ending `All odds checks passed.`

- [ ] **Step 5: Update the rules test (it will fail first)**

Run from `frontend/`:

```bash
sed -i 's/stakeUsd/stakeEth/g; s/poolUsd/poolEth/g' lib/probets/rules.test.mts
```

Then in `frontend/lib/probets/rules.test.mts`, add to the existing import from `./rules.js` the names `boostTokenAddresses, isBoostToken, boostMultiplierFor` (keep what is already imported), and insert immediately before the file's final summary line (the line that prints "All rule checks passed." or the failure count):

```ts
console.log("\nBoost tokens and eligibility");
{
  process.env.NEXT_PUBLIC_PROBETS_BOOST_TOKENS =
    "0xcC142366735c882F7885d3c747db99e45E13E453, 0x5E453647539D4DD766D7C4c3D6CE589900D39415,not-an-address";
  delete process.env.NEXT_PUBLIC_PROBETS_BOOST_TOKEN;
  const list = boostTokenAddresses();
  check("both boost tokens are read, lowercased", list.length === 2 && list.includes("0xcc142366735c882f7885d3c747db99e45e13e453"), JSON.stringify(list));
  check("a malformed entry is ignored", !list.some((a) => a.includes("not")));
  check("isBoostToken matches regardless of case", isBoostToken("0x5E453647539D4DD766D7C4c3D6CE589900D39415"));
  check("isBoostToken refuses others", !isBoostToken("0x0000000000000000000000000000000000000001"));

  process.env.NEXT_PUBLIC_PROBETS_BOOST_TOKENS = "";
  process.env.NEXT_PUBLIC_PROBETS_BOOST_TOKEN = "0xcC142366735c882F7885d3c747db99e45E13E453";
  check("the older single-token setting is still read", boostTokenAddresses().length === 1);
  delete process.env.NEXT_PUBLIC_PROBETS_BOOST_TOKEN;
  check("nothing configured means no boost tokens", boostTokenAddresses().length === 0);

  check("holdings worth the stake give the full boost", boostMultiplierFor(100, 100) === 1.5);
  check("holdings worth more are capped at the full boost", boostMultiplierFor(250, 100) === 1.5);
  check("holdings worth half the stake boost half of it", boostMultiplierFor(50, 100) === 1.25, String(boostMultiplierFor(50, 100)));
  check("a quarter covered", boostMultiplierFor(25, 100) === 1.125, String(boostMultiplierFor(25, 100)));
  check("stored to four decimals", boostMultiplierFor(1, 3) === 1.1667, String(boostMultiplierFor(1, 3)));
  check("nothing held is an ordinary bet", boostMultiplierFor(0, 100) === 1);
  check("a zero stake is an ordinary bet", boostMultiplierFor(100, 0) === 1);
  check("an unpriced holding is an ordinary bet", boostMultiplierFor(NaN, 10) === 1);
}
```

- [ ] **Step 6: Run the rules test to verify it fails**

Run: `cd frontend && npx tsx lib/probets/rules.test.mts`
Expected: FAIL — `boostTokenAddresses` / `boostMultiplierFor` not exported, and skew checks fail on `stakeEth`.

- [ ] **Step 7: Update `rules.ts`**

In `frontend/lib/probets/rules.ts`:

Replace the comment block and declaration starting `/**\n * Staking the platform's own token counts for more` through the end of `isBoostToken` (i.e. the `BOOST_MULTIPLIER` doc comment, `BOOST_MULTIPLIER`, the `boostTokenAddress()` doc comment and function, and `isBoostToken`) with:

```ts
/**
 * Holding the platform's boost tokens makes a bet count for more when the
 * winnings are divided: a 1 ETH bet takes the same share of the pot as a
 * 1.5 ETH bet without the boost.
 *
 * WHERE THE EXTRA COMES FROM, because this must not be misread as free money:
 * it comes out of the OTHER winners' share, not from the platform. The pot is
 * still divided in full — boosted bets simply take a bigger slice of it.
 */
export const BOOST_MULTIPLIER = 1.5;

/**
 * The tokens that earn it, from NEXT_PUBLIC_PROBETS_BOOST_TOKENS
 * (comma-separated; on mainnet STAG and BRACKETS). The older single-token
 * NEXT_PUBLIC_PROBETS_BOOST_TOKEN is still read. Unset means no boost anywhere
 * — the perk is off rather than silently applying to some default token.
 *
 * NEXT_PUBLIC_ because the bet slip mentions the perk before a bet is placed;
 * token addresses are not secrets. Eligibility itself is decided server-side.
 * Both names are written out in full so Next.js inlines them at build time.
 */
export function boostTokenAddresses(): string[] {
  const raw = [process.env.NEXT_PUBLIC_PROBETS_BOOST_TOKENS, process.env.NEXT_PUBLIC_PROBETS_BOOST_TOKEN]
    .filter(Boolean)
    .join(",");
  const valid = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((a) => /^0x[0-9a-f]{40}$/.test(a));
  return [...new Set(valid)];
}

export function isBoostToken(tokenAddress: string): boolean {
  return boostTokenAddresses().includes(tokenAddress.toLowerCase());
}

/**
 * The weight a bet is placed at, from the wallet's combined holdings of the
 * boost tokens (STAG and BRACKETS add together), both sides valued in dollars
 * at bet time on the server.
 *
 * The boost covers the part of the stake the holdings are worth: holdings
 * worth the whole stake or more give the full BOOST_MULTIPLIER; holdings worth
 * half the stake boost half of it, so the bet counts 1 + 0.5 × 0.5 = 1.25×.
 * Nothing held, nothing priced, or no stake gives 1 — an ordinary bet.
 *
 * Rounded to 4 decimals: it is stored on the bet and must read back exactly
 * the value the settlement maths uses.
 */
export function boostMultiplierFor(holdingsUsd: number, stakeUsd: number): number {
  if (!Number.isFinite(holdingsUsd) || !Number.isFinite(stakeUsd) || stakeUsd <= 0 || holdingsUsd <= 0) return 1;
  const covered = Math.min(1, holdingsUsd / stakeUsd);
  return Math.round((1 + (BOOST_MULTIPLIER - 1) * covered) * 10000) / 10000;
}
```

Replace the `SkewCheck` interface's `poolUsd: number;` line with `poolEth: number;`, and replace the whole `checkSkew` function with:

```ts
export function checkSkew(pools: { label: string; stakeEth: number }[]): SkewCheck {
  const poolEth = pools.reduce((sum, p) => sum + Math.max(0, p.stakeEth), 0);
  if (poolEth <= 0) return { skewed: false, topShare: null, topLabel: null, poolEth: 0 };

  const top = pools.reduce((a, b) => (b.stakeEth > a.stakeEth ? b : a));
  const topShare = top.stakeEth / poolEth;
  return { skewed: topShare > MAX_OUTCOME_SHARE, topShare, topLabel: top.label, poolEth };
}
```

- [ ] **Step 8: Run the rules test to verify it passes**

Run: `cd frontend && npx tsx lib/probets/rules.test.mts`
Expected: `All rule checks passed.`

- [ ] **Step 9: Replace `settle.ts`**

Overwrite `frontend/lib/probets/settle.ts` with:

```ts
// Turning a result into money. SERVER ONLY.
//
// The arithmetic lives in odds.ts and is tested; this file is the plumbing
// around it — read the bets, run settleMarket, hand the payouts to
// apply_probets_settlement, which applies them in one transaction or none.
// Everything is ETH, written to whole gwei.
//
// Settling is the one operation here that is genuinely irreversible: once a
// winner's balance is credited they can request it out. So the source of the
// result is recorded alongside it (settlement_source), and the function
// refuses a market that is already settled rather than paying twice.
import type { SupabaseClient } from "@supabase/supabase-js";
// Relative, not "@/lib/...": the PROBETS worker in indexer/ imports this file
// directly, and the @/ alias only exists inside the Next.js app.
import { settleMarket, roundSettlementToGwei, roundEth } from "./odds";

export interface SettleResult {
  ok: boolean;
  error?: string;
  paid?: number;
  totalPoolEth?: number;
  totalFeeEth?: number;
  refunded?: boolean;
}

/**
 * Settle a market on a winning outcome.
 *
 * Pass winningOutcomeId = null to VOID: every stake comes back, no fee. Use
 * that when the market itself was wrong — a fixture cancelled, a question
 * that turned out to be ambiguous — never as a way to unwind a result
 * somebody dislikes.
 */
export async function settleProbetsMarket(
  db: SupabaseClient,
  marketId: number,
  winningOutcomeId: number | null,
  source: string,
  attempt = 0
): Promise<SettleResult> {
  const { data: bets, error } = await db
    .from("probets_bets")
    .select("id, outcome_id, stake_eth, status, weight_multiplier")
    .eq("market_id", marketId)
    .eq("status", "open");

  if (error) return { ok: false, error: error.message };

  const open = (bets ?? []).map((b: any) => ({
    betId: b.id,
    outcomeId: b.outcome_id,
    stakeEth: Number(b.stake_eth),
    // Read from the row, never recomputed: whether a wallet still holds the
    // boost tokens now has nothing to do with what it was promised when it
    // staked.
    weightMultiplier: Number(b.weight_multiplier ?? 1),
  }));

  let payouts: { bet_id: number; payout_eth: number; fee_eth: number }[];
  let refunded: boolean;
  let totalPoolEth: number;
  let totalFeeEth: number;

  if (winningOutcomeId === null) {
    // Void: hand every stake back untouched. Not routed through settleMarket
    // — there is no pool to divide, just money to return.
    payouts = open.map((b) => ({ bet_id: b.betId, payout_eth: roundEth(b.stakeEth), fee_eth: 0 }));
    refunded = true;
    totalPoolEth = open.reduce((s, b) => s + b.stakeEth, 0);
    totalFeeEth = 0;
  } else {
    const settlement = settleMarket(open, winningOutcomeId);
    payouts = roundSettlementToGwei(settlement).map((p) => ({
      bet_id: p.betId,
      payout_eth: p.payoutEth,
      fee_eth: p.feeEth,
    }));
    refunded = settlement.refunded;
    totalPoolEth = settlement.totalPoolEth;
    totalFeeEth = payouts.reduce((s, p) => s + p.fee_eth, 0);
  }

  const { data, error: applyError } = await db.rpc("apply_probets_settlement", {
    p_market_id: marketId,
    p_winning_outcome_id: winningOutcomeId,
    p_source: source,
    p_payouts: payouts,
    p_refunded: refunded,
    // The function refuses on a count mismatch (a bet landed between our read
    // and its transaction); re-reading and retrying is the whole fix.
    p_expected_open_bets: open.length,
  });

  if (applyError) {
    if (applyError.message.includes("bets changed while settling") && attempt < 3) {
      return settleProbetsMarket(db, marketId, winningOutcomeId, source, attempt + 1);
    }
    return { ok: false, error: applyError.message.replace(/^.*probets: /, "") };
  }

  return { ok: true, paid: Number(data ?? 0), totalPoolEth, totalFeeEth, refunded };
}
```

- [ ] **Step 10: Run every pure test**

Run: `cd frontend && for t in odds rules schedule espn lifecycle resolve; do npx tsx lib/probets/$t.test.mts | tail -1; done`
Expected: six `All … checks passed.` lines.

- [ ] **Step 11: Commit**

`npx tsc` will now fail in routes, components and the worker that still use the USD names — Tasks 3–7 fix them.

```bash
git add frontend/lib/probets/odds.ts frontend/lib/probets/odds.test.mts frontend/lib/probets/rules.ts frontend/lib/probets/rules.test.mts frontend/lib/probets/settle.ts
git commit -m "PROBETS: settlement maths and rules in ETH, rounded to whole gwei; boost from STAG and BRACKETS holdings"
```

---

### Task 3: Shared types, display helpers and signed actions in ETH

**Files:**
- Modify: `frontend/lib/probets/types.ts`
- Modify: `frontend/lib/probets/theme.ts`
- Modify: `frontend/lib/probets/auth.ts`
- Create: `frontend/lib/probets/useEthUsd.ts`

**Interfaces:**
- Produces:
  - `MarketOutcome`: `stakeEth: number`, `payoutPer100: number | null` (replacing `stakeUsd`, `payoutPer100Usd`)
  - `MarketView.poolEth: number` (replacing `poolUsd`)
  - `BetView { id; marketId; question; outcomeLabel; stakeEth: number; status; payoutEth: number | null; feeEth: number | null; placedAt; settledAt }` (no token fields)
  - `DepositView { id: number; tokenSymbol: string | null; tokenAmount: number; status: "credited" | "pending_conversion" | "converted"; ethCredited: number | null; txHash: string; createdAt: string }`
  - `AccountView { wallet; balanceEth: number; bets: BetView[]; deposits: DepositView[]; withdrawals: { id; amountEth: number; payoutAddress; status; txHash; note; requestedAt }[] }`
  - `WorkerReport.voided: { marketId: number; topShare: number; poolEth: number }[]`
  - `fmtEth(n: number | null | undefined, dp?: number): string`
  - `useEthUsd(chain: ChainUiConfig): number | undefined`
  - `ProbetsAction`: `{ kind: "bet"; marketId: number; outcomeId: number; stakeEth: string }` | `{ kind: "deposit"; txHash: string }` | `{ kind: "withdraw"; amountEth: string; payoutAddress: string }`

- [ ] **Step 1: `types.ts`**

In `frontend/lib/probets/types.ts`:

In `MarketOutcome`, replace `stakeUsd: number;` with `stakeEth: number;` and `payoutPer100Usd: number | null;` with `payoutPer100: number | null;`.

In `MarketView`, replace `poolUsd: number;` with `poolEth: number;`.

Replace the whole `BetView` interface with:

```ts
export interface BetView {
  id: number;
  marketId: number;
  question: string;
  outcomeLabel: string;
  /** ETH, from the player's balance. */
  stakeEth: number;
  status: "open" | "won" | "lost" | "refunded";
  payoutEth: number | null;
  feeEth: number | null;
  placedAt: string;
  settledAt: string | null;
}

/** A deposit as it arrived. Non-ETH deposits show as pending until they have
 *  been converted, and are then credited exactly the ETH the conversion
 *  returned. */
export interface DepositView {
  id: number;
  tokenSymbol: string | null;
  tokenAmount: number;
  status: "credited" | "pending_conversion" | "converted";
  ethCredited: number | null;
  txHash: string;
  createdAt: string;
}
```

Replace the whole `AccountView` interface with:

```ts
export interface AccountView {
  wallet: string;
  balanceEth: number;
  bets: BetView[];
  deposits: DepositView[];
  withdrawals: {
    id: number;
    amountEth: number;
    payoutAddress: string;
    status: "pending" | "paid" | "rejected";
    txHash: string | null;
    note: string | null;
    requestedAt: string;
  }[];
}
```

In `WorkerReport`, replace `voided: { marketId: number; topShare: number; poolUsd: number }[];` with `voided: { marketId: number; topShare: number; poolEth: number }[];`.

- [ ] **Step 2: `theme.ts`**

In `frontend/lib/probets/theme.ts`, add after the `fmtUsd` function:

```ts
/** ETH the way PROBETS shows it: the unit of account, so it is the headline
 *  figure, with dollars beside it only as a conversion. */
export function fmtEth(n: number | null | undefined, dp = 4): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return `${n.toLocaleString(undefined, { minimumFractionDigits: Math.min(dp, 2), maximumFractionDigits: dp })} ETH`;
}
```

- [ ] **Step 3: `useEthUsd.ts`**

Create `frontend/lib/probets/useEthUsd.ts`:

```ts
"use client";

// The current ETH price in dollars, for display only.
//
// PROBETS keeps every amount in ETH; a dollar figure beside it is a reading
// aid at today's price, never the amount of record. Priced off WETH, the same
// pool the server uses.
import { ChainUiConfig } from "@/config/chains";
import { useTokenPrices } from "@/hooks/useTokenPrices";

export function useEthUsd(chain: ChainUiConfig): number | undefined {
  const { data } = useTokenPrices([
    { address: chain.wethAddress, decimals: 18, symbol: "WETH", isNative: false, name: "WETH" } as any,
  ]);
  return data?.[chain.wethAddress.toLowerCase()];
}
```

- [ ] **Step 4: `auth.ts`**

In `frontend/lib/probets/auth.ts`, replace the `ProbetsAction` type with:

```ts
export type ProbetsAction =
  | { kind: "bet"; marketId: number; outcomeId: number; stakeEth: string }
  | { kind: "deposit"; txHash: string }
  | { kind: "withdraw"; amountEth: string; payoutAddress: string };
```

In `buildProbetsPayload`, replace the `case "bet":` block's `lines.push(...)` with:

```ts
      lines.push(`market:${action.marketId}`, `outcome:${action.outcomeId}`, `stake_eth:${action.stakeEth}`);
```

and the `case "withdraw":` block's `lines.push(...)` with:

```ts
      lines.push(`amount_eth:${action.amountEth}`, `to:${action.payoutAddress.toLowerCase()}`);
```

Update the comment above `buildProbetsPayload`'s first doc line to say the message names "the exact action and its ETH amounts". Change the sentence "A signature for a $5 bet on one market therefore cannot be replayed as a $500 bet on another" at the top of the file to "A signature for a 0.01 ETH bet on one market therefore cannot be replayed as a 1 ETH bet on another".

- [ ] **Step 5: Type-check the changed files' consumers are the only errors**

Run: `cd frontend && npx tsc --noEmit --incremental false -p . 2>&1 | grep -o "^[^(]*" | sort -u`
Expected: errors only in these files (fixed by later tasks): `app/[chain]/bet/admin/page.tsx`, `app/[chain]/bet/page.tsx`, `app/api/probets/account/route.ts`, `app/api/probets/admin/custody/route.ts`, `app/api/probets/admin/withdrawals/route.ts`, `app/api/probets/bet/route.ts`, `app/api/probets/deposit/route.ts`, `app/api/probets/markets/route.ts`, `app/api/probets/withdraw/route.ts`, `components/probets/AccountPanel.tsx`, `components/probets/BetSlip.tsx`, `components/probets/CustodyPanel.tsx`, `components/probets/DepositForm.tsx`, `components/probets/MarketCard.tsx`. Any other file erroring is a defect of this task.

- [ ] **Step 6: Commit**

```bash
git add frontend/lib/probets/types.ts frontend/lib/probets/theme.ts frontend/lib/probets/auth.ts frontend/lib/probets/useEthUsd.ts
git commit -m "PROBETS: ETH types, display helpers, and signed actions that name ETH amounts"
```

---

### Task 4: API routes in ETH — bets, deposits, withdrawals, account, markets, payout queue

**Files:**
- Replace: `frontend/app/api/probets/bet/route.ts`
- Replace: `frontend/app/api/probets/deposit/route.ts`
- Replace: `frontend/app/api/probets/withdraw/route.ts`
- Replace: `frontend/app/api/probets/account/route.ts`
- Modify: `frontend/app/api/probets/markets/route.ts`
- Modify: `frontend/app/api/probets/admin/withdrawals/route.ts`

**Interfaces:**
- Consumes: Task 1 functions; Task 2 `roundEth`, `weiToEth`, `boostTokenAddresses`, `boostMultiplierFor`; Task 3 types and `ProbetsAction`; existing `quoteToken`, `valueInUsd`, `isRefusal` (`lib/probets/pricing.ts`), `verifyProbetsSignature`, `isProbetsAllowedWallet`, `custodialAddress`.
- Produces:
  - `POST /api/probets/bet` body `{ chainId, wallet, signature, timestamp, marketId, outcomeId, stakeEth }` → `{ betId, stakeEth, weightMultiplier }`
  - `POST /api/probets/deposit` body `{ chainId, wallet, signature, timestamp, txHash }` → `{ creditedEth: number, pendingConversion: { symbol: string; amount: number }[], alreadyRecorded: boolean, skipped: string[] }`
  - `POST /api/probets/withdraw` body `{ chainId, wallet, signature, timestamp, amountEth, payoutAddress }` → `{ withdrawalId }`
  - `GET /api/probets/account?wallet=` → `AccountView`
  - `GET /api/probets/admin/withdrawals` → `{ withdrawals, owedToUsersEth, platformFeesEth, custodyRequiredEth }`

- [ ] **Step 1: Bet route**

Overwrite `frontend/app/api/probets/bet/route.ts` with:

```ts
// Place a bet.
//
// Three things have to be true before money moves, and all three are checked
// here rather than in the browser: the wallet signed for THIS market, outcome
// and ETH amount; the boost was decided on the server from what the wallet
// really holds; and the debit and the bet row happen together or not at all
// (place_probets_bet).
//
// The stake is ETH from the player's PROBETS balance — the unit the pool, the
// odds and the payout are kept in.
import { NextRequest, NextResponse } from "next/server";
import { isAddress, createPublicClient, http, formatUnits, parseAbi } from "viem";
import { getChainConfigByChainId, toViemChain } from "@/config/chains";
import { probetsDb } from "@/lib/probets/db";
import { verifyProbetsSignature } from "@/lib/probets/auth";
import { quoteToken, isRefusal } from "@/lib/probets/pricing";
import { isProbetsAllowedWallet, PROBETS_CLOSED_MESSAGE } from "@/lib/probets/access";
import { boostTokenAddresses, boostMultiplierFor } from "@/lib/probets/rules";
import { roundEth } from "@/lib/probets/odds";

const ERC20_ABI = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
]);

/** Small enough to keep the pool meaningful, large enough not to be a wall of
 *  dust bets that make the odds unreadable. A dollar rule, checked at the
 *  current ETH price. */
const MIN_STAKE_USD = 1;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { chainId, wallet, signature, timestamp, marketId, outcomeId, stakeEth } = body ?? {};

  if (!wallet || !isAddress(wallet)) return NextResponse.json({ error: "Invalid wallet" }, { status: 400 });

  const stake = roundEth(Number(stakeEth));
  if (!Number.isFinite(stake) || stake <= 0) {
    return NextResponse.json({ error: "Invalid stake" }, { status: 400 });
  }

  const chain = getChainConfigByChainId(Number(chainId));
  if (!chain) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });

  const ok = await verifyProbetsSignature(
    wallet,
    { kind: "bet", marketId: Number(marketId), outcomeId: Number(outcomeId), stakeEth: String(stakeEth) },
    Number(timestamp),
    signature
  );
  if (!ok) return NextResponse.json({ error: "Signature doesn't match this bet" }, { status: 403 });

  if (!isProbetsAllowedWallet(wallet)) {
    return NextResponse.json({ error: PROBETS_CLOSED_MESSAGE }, { status: 403 });
  }

  // The ETH price is needed for the two dollar rules — the minimum and the
  // boost — and never for the stake itself, which is ETH.
  const eth = await quoteToken(chain, chain.wethAddress);
  if (isRefusal(eth)) return NextResponse.json({ error: eth.reason }, { status: 400 });
  const stakeUsd = stake * eth.priceUsd;
  if (stakeUsd < MIN_STAKE_USD) {
    return NextResponse.json({ error: `Minimum stake is $${MIN_STAKE_USD} worth of ETH.` }, { status: 400 });
  }

  // --- boost, decided here and only here -----------------------------------
  // The wallet's combined holdings of the boost tokens, valued on the server,
  // boost the part of the stake they are worth (boostMultiplierFor). Read
  // on-chain, never taken from the request; an RPC or price failure leaves the
  // bet at ordinary weight rather than either handing out the boost or
  // blocking the bet.
  let weightMultiplier = 1;
  const boostTokens = boostTokenAddresses();
  if (boostTokens.length) {
    try {
      const client = createPublicClient({ chain: toViemChain(chain), transport: http(chain.rpcUrl) });
      let holdingsUsd = 0;
      for (const token of boostTokens) {
        const [held, decimals] = await Promise.all([
          client.readContract({ address: token as `0x${string}`, abi: ERC20_ABI, functionName: "balanceOf", args: [wallet as `0x${string}`] }) as Promise<bigint>,
          client.readContract({ address: token as `0x${string}`, abi: ERC20_ABI, functionName: "decimals" }) as Promise<number>,
        ]);
        if (held === 0n) continue;
        const quote = await quoteToken(chain, token);
        if (isRefusal(quote)) continue;
        holdingsUsd += Number(formatUnits(held, decimals)) * quote.priceUsd;
      }
      weightMultiplier = boostMultiplierFor(holdingsUsd, stakeUsd);
    } catch {
      weightMultiplier = 1;
    }
  }

  const { data, error } = await probetsDb.rpc("place_probets_bet", {
    p_wallet: wallet,
    p_market_id: Number(marketId),
    p_outcome_id: Number(outcomeId),
    p_stake_eth: stake,
    p_weight_multiplier: weightMultiplier,
  });

  if (error) {
    // Closed markets, wrong outcomes and overdrafts are the user's business to
    // see, not a generic 500.
    return NextResponse.json({ error: error.message.replace(/^.*probets: /, "") }, { status: 400 });
  }

  return NextResponse.json({ betId: data, stakeEth: stake, weightMultiplier });
}
```

> Superseded: see Global Constraints — holder boost. The RPC is `place_probets_bet(p_wallet, p_market_id, p_outcome_id, p_stake_eth, p_boost_holdings_eth, p_boost_multiplier)` and returns `jsonb` (`bet_id`, `weight_multiplier`, `boost_cover_eth`); the code above predates that.

- [ ] **Step 2: Deposit route**

Overwrite `frontend/app/api/probets/deposit/route.ts` with:

```ts
// Record a deposit by reading the chain, not by believing the browser.
//
// The user sends ETH, WETH, USDG or a launched token to the PROBETS wallet and
// hands us the transaction hash. We fetch the receipt ourselves, find the
// transfers that actually landed in that wallet from this depositor, and
// record each once per (tx_hash, log_index).
//
// ETH and WETH are credited at once, the exact amount received (to whole
// gwei). Every other token is recorded as pending_conversion and credited
// only once it has been swapped to ETH — exactly what the swap returned, never
// an estimate (see credit_probets_conversion). The token still has to be
// sellable: one we could not price or that sits in a thin pool is refused
// outright, because accepting it would strand funds nobody can convert.
import { NextRequest, NextResponse } from "next/server";
import { isAddress, createPublicClient, http, decodeEventLog, formatUnits, parseAbi } from "viem";
import { getChainConfigByChainId, toViemChain } from "@/config/chains";
import { probetsDb, custodialAddress } from "@/lib/probets/db";
import { verifyProbetsSignature } from "@/lib/probets/auth";
import { valueInUsd, isRefusal } from "@/lib/probets/pricing";
import { isProbetsAllowedWallet, PROBETS_CLOSED_MESSAGE } from "@/lib/probets/access";
import { weiToEth } from "@/lib/probets/odds";

/** Deep enough that a reorg past it would be an incident, not a Tuesday. */
const MIN_CONFIRMATIONS = 5n;

const ERC20_ABI = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
]);

/** Native transfers produce no log, so they need a log_index that cannot
 *  collide with a real one. -1 is that slot. */
const NATIVE_LOG_INDEX = -1;

type Deposit = {
  logIndex: number;
  tokenAddress: string | null;
  symbol: string;
  amount: number;
  /** Set for ETH and WETH: credited now. Null: waits for conversion. */
  eth: number | null;
};

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { chainId, wallet, signature, timestamp, txHash } = body ?? {};

  if (!wallet || !isAddress(wallet)) return NextResponse.json({ error: "Invalid wallet" }, { status: 400 });
  if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    return NextResponse.json({ error: "Invalid transaction hash" }, { status: 400 });
  }

  const chain = getChainConfigByChainId(Number(chainId));
  if (!chain) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });

  const custodial = custodialAddress();
  if (!custodial) {
    return NextResponse.json({ error: "Deposits are turned off — no PROBETS wallet is configured." }, { status: 503 });
  }

  const ok = await verifyProbetsSignature(wallet, { kind: "deposit", txHash }, Number(timestamp), signature);
  if (!ok) return NextResponse.json({ error: "Signature doesn't match this deposit" }, { status: 403 });

  if (!isProbetsAllowedWallet(wallet)) {
    return NextResponse.json({ error: PROBETS_CLOSED_MESSAGE }, { status: 403 });
  }

  const client = createPublicClient({ chain: toViemChain(chain), transport: http(chain.rpcUrl) });

  let tx, receipt, head;
  try {
    [tx, receipt, head] = await Promise.all([
      client.getTransaction({ hash: txHash as `0x${string}` }),
      client.getTransactionReceipt({ hash: txHash as `0x${string}` }),
      client.getBlockNumber(),
    ]);
  } catch {
    return NextResponse.json({ error: "That transaction isn't on this chain yet." }, { status: 404 });
  }

  if (receipt.status !== "success") {
    return NextResponse.json({ error: "That transaction failed on-chain." }, { status: 400 });
  }
  if (head - receipt.blockNumber < MIN_CONFIRMATIONS) {
    return NextResponse.json(
      { error: `Waiting for confirmations (${head - receipt.blockNumber} of ${MIN_CONFIRMATIONS}). Try again shortly.` },
      { status: 425 }
    );
  }
  if (tx.from.toLowerCase() !== wallet.toLowerCase()) {
    return NextResponse.json({ error: "That transaction was not sent by this wallet." }, { status: 403 });
  }

  const deposits: Deposit[] = [];
  const skipped: string[] = [];
  const weth = chain.wethAddress.toLowerCase();

  // 1. Native ETH sent straight to the PROBETS wallet.
  if (tx.to && tx.to.toLowerCase() === custodial.toLowerCase() && tx.value > 0n) {
    const eth = weiToEth(tx.value);
    if (eth > 0) {
      deposits.push({ logIndex: NATIVE_LOG_INDEX, tokenAddress: null, symbol: chain.nativeCurrencyLabel, amount: eth, eth });
    }
  }

  // 2. ERC-20 transfers into the PROBETS wallet, from this wallet.
  for (const log of receipt.logs) {
    let decoded;
    try {
      decoded = decodeEventLog({ abi: ERC20_ABI, data: log.data, topics: log.topics });
    } catch {
      continue;
    }
    if (decoded.eventName !== "Transfer") continue;

    const args = decoded.args as unknown as { from: string; to: string; value: bigint };
    if (args.to.toLowerCase() !== custodial.toLowerCase()) continue;
    if (args.from.toLowerCase() !== wallet.toLowerCase()) continue;
    if (args.value === 0n) continue;

    const token = log.address.toLowerCase();

    // WETH is ETH: credited exactly, like native.
    if (token === weth) {
      const eth = weiToEth(args.value);
      if (eth > 0) deposits.push({ logIndex: Number(log.logIndex), tokenAddress: token, symbol: "WETH", amount: eth, eth });
      continue;
    }

    let decimals = 18;
    let symbol: string | null = null;
    try {
      [decimals, symbol] = await Promise.all([
        client.readContract({ address: log.address, abi: ERC20_ABI, functionName: "decimals" }) as Promise<number>,
        client.readContract({ address: log.address, abi: ERC20_ABI, functionName: "symbol" }) as Promise<string>,
      ]);
    } catch {
      skipped.push(`A token at ${token} didn't report its decimals, so it wasn't recorded.`);
      continue;
    }

    const amount = Number(formatUnits(args.value, decimals));
    // Eligibility only: the token must be sellable. What it is credited is
    // decided by the conversion, not by this quote.
    const eligible = await valueInUsd(chain, token, amount);
    if (isRefusal(eligible)) {
      skipped.push(eligible.reason);
      continue;
    }
    deposits.push({ logIndex: Number(log.logIndex), tokenAddress: token, symbol: symbol ?? "token", amount, eth: null });
  }

  if (deposits.length === 0) {
    return NextResponse.json(
      { error: skipped[0] ?? "Nothing in that transaction was sent to the PROBETS wallet from this address." },
      { status: 400 }
    );
  }

  let creditedEth = 0;
  const pendingConversion: { symbol: string; amount: number }[] = [];
  let duplicates = 0;
  for (const d of deposits) {
    const { data: outcome, error } = await probetsDb.rpc("record_probets_deposit", {
      p_wallet: wallet,
      p_tx_hash: txHash,
      p_log_index: d.logIndex,
      p_token_address: d.tokenAddress,
      p_token_symbol: d.symbol,
      p_token_amount: d.amount,
      p_eth_amount: d.eth,
    });
    if (error) return NextResponse.json({ error: error.message.replace(/^.*probets: /, "") }, { status: 500 });
    if (outcome === "credited") creditedEth += d.eth ?? 0;
    else if (outcome === "pending_conversion") pendingConversion.push({ symbol: d.symbol, amount: d.amount });
    else duplicates += 1;
  }

  return NextResponse.json({
    creditedEth,
    pendingConversion,
    alreadyRecorded: duplicates === deposits.length,
    skipped,
  });
}
```

- [ ] **Step 3: Withdraw route**

Overwrite `frontend/app/api/probets/withdraw/route.ts` with:

```ts
// Request a payout, in ETH, the exact amount requested.
//
// This queues a request; it does not send anything. An operator pays it from
// the PROBETS wallet and records the hash (Plan 2b automates the small ones).
// The balance is debited the moment the request is made, so the same ETH
// cannot be both queued for payout and staked while the payout is pending.
// Rejecting a request credits it back through the ledger.
import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { getChainConfigByChainId } from "@/config/chains";
import { probetsDb } from "@/lib/probets/db";
import { verifyProbetsSignature } from "@/lib/probets/auth";
import { quoteToken, isRefusal } from "@/lib/probets/pricing";
import { roundEth } from "@/lib/probets/odds";

/** A dollar rule, checked at the current ETH price: below this the gas of
 *  sending it would be a meaningful share of the payout. */
const MIN_WITHDRAWAL_USD = 10;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { chainId, wallet, signature, timestamp, amountEth, payoutAddress } = body ?? {};

  if (!wallet || !isAddress(wallet)) return NextResponse.json({ error: "Invalid wallet" }, { status: 400 });
  if (!payoutAddress || !isAddress(payoutAddress)) {
    return NextResponse.json({ error: "Invalid payout address" }, { status: 400 });
  }
  const chain = getChainConfigByChainId(Number(chainId));
  if (!chain) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });

  const amount = roundEth(Number(amountEth));
  if (!Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ error: "Invalid amount" }, { status: 400 });
  }

  const ok = await verifyProbetsSignature(
    wallet,
    { kind: "withdraw", amountEth: String(amountEth), payoutAddress },
    Number(timestamp),
    signature
  );
  if (!ok) return NextResponse.json({ error: "Signature doesn't match this withdrawal" }, { status: 403 });

  const eth = await quoteToken(chain, chain.wethAddress);
  if (isRefusal(eth)) return NextResponse.json({ error: eth.reason }, { status: 400 });
  if (amount * eth.priceUsd < MIN_WITHDRAWAL_USD) {
    return NextResponse.json({ error: `Minimum withdrawal is $${MIN_WITHDRAWAL_USD} worth of ETH.` }, { status: 400 });
  }

  // Deliberately NOT behind the operator allowlist: whoever holds a balance
  // must always be able to get it out.
  const { data, error } = await probetsDb.rpc("request_probets_withdrawal", {
    p_wallet: wallet,
    p_amount_eth: amount,
    p_payout_address: payoutAddress,
  });

  if (error) {
    return NextResponse.json({ error: error.message.replace(/^.*probets: /, "") }, { status: 400 });
  }

  return NextResponse.json({ withdrawalId: data });
}
```

- [ ] **Step 4: Account route**

Overwrite `frontend/app/api/probets/account/route.ts` with:

```ts
// One wallet's ETH balance, bets, deposits and withdrawal requests.
//
// No signature required to READ: a custodial balance here is the analogue of
// an on-chain balance, which is public by nature. Every route that MOVES the
// balance does demand one.
import { NextRequest, NextResponse } from "next/server";
import { isAddress } from "viem";
import { probetsDb } from "@/lib/probets/db";
import { AccountView } from "@/lib/probets/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const wallet = req.nextUrl.searchParams.get("wallet") ?? "";
  if (!isAddress(wallet)) return NextResponse.json({ error: "Invalid wallet" }, { status: 400 });

  const [balanceRes, betsRes, depositsRes, withdrawalsRes] = await Promise.all([
    probetsDb
      .from("probets_balances")
      .select("amount")
      .ilike("wallet_address", wallet)
      .eq("asset", "ETH")
      .maybeSingle(),
    probetsDb
      .from("probets_bets")
      .select(
        `id, market_id, stake_eth, status, payout_eth, fee_eth, placed_at, settled_at,
         probets_outcomes ( label ),
         probets_markets ( question )`
      )
      .ilike("wallet_address", wallet)
      .order("placed_at", { ascending: false })
      .limit(100),
    probetsDb
      .from("probets_deposits")
      .select("id, token_symbol, token_amount, status, eth_credited, tx_hash, created_at")
      .ilike("wallet_address", wallet)
      .order("created_at", { ascending: false })
      .limit(50),
    probetsDb
      .from("probets_withdrawals")
      .select("id, amount_eth, payout_address, status, tx_hash, note, requested_at")
      .ilike("wallet_address", wallet)
      .order("requested_at", { ascending: false })
      .limit(50),
  ]);

  const failed = balanceRes.error ?? betsRes.error ?? depositsRes.error ?? withdrawalsRes.error;
  if (failed) return NextResponse.json({ error: failed.message }, { status: 500 });

  const first = (v: any) => (Array.isArray(v) ? v[0] : v);
  const num = (v: any) => (v === null || v === undefined ? null : Number(v));

  const view: AccountView = {
    wallet,
    balanceEth: Number(balanceRes.data?.amount ?? 0),
    bets: (betsRes.data ?? []).map((b: any) => ({
      id: b.id,
      marketId: b.market_id,
      question: first(b.probets_markets)?.question ?? "",
      outcomeLabel: first(b.probets_outcomes)?.label ?? "",
      stakeEth: Number(b.stake_eth),
      status: b.status,
      payoutEth: num(b.payout_eth),
      feeEth: num(b.fee_eth),
      placedAt: b.placed_at,
      settledAt: b.settled_at,
    })),
    deposits: (depositsRes.data ?? []).map((d: any) => ({
      id: d.id,
      tokenSymbol: d.token_symbol,
      tokenAmount: Number(d.token_amount),
      status: d.status,
      ethCredited: num(d.eth_credited),
      txHash: d.tx_hash,
      createdAt: d.created_at,
    })),
    withdrawals: (withdrawalsRes.data ?? []).map((w: any) => ({
      id: w.id,
      amountEth: Number(w.amount_eth),
      payoutAddress: w.payout_address,
      status: w.status,
      txHash: w.tx_hash,
      note: w.note,
      requestedAt: w.requested_at,
    })),
  };

  return NextResponse.json(view);
}
```

- [ ] **Step 5: Markets route**

In `frontend/app/api/probets/markets/route.ts`:
- Replace `.select("market_id, outcome_id, label, resolver, sort_order, stake_usd, bet_count")` with `.select("market_id, outcome_id, label, resolver, sort_order, stake_eth, bet_count")`.
- Replace `rows.map((r) => ({ outcomeId: r.outcome_id, label: r.label, stakeUsd: Number(r.stake_usd) }))` with `rows.map((r) => ({ outcomeId: r.outcome_id, label: r.label, stakeEth: Number(r.stake_eth) }))`.
- Replace `poolUsd: odds.reduce((sum, o) => sum + o.stakeUsd, 0),` with `poolEth: odds.reduce((sum, o) => sum + o.stakeEth, 0),`.
- Replace `stakeUsd: o.stakeUsd,` with `stakeEth: o.stakeEth,`.
- Replace `payoutPer100Usd: o.payoutPer100Usd,` with `payoutPer100: o.payoutPer100,`.

- [ ] **Step 6: Admin withdrawals route**

In `frontend/app/api/probets/admin/withdrawals/route.ts`:
- Replace `probetsDb.from("probets_balances").select("wallet_address, amount").eq("asset", "USD"),` with `probetsDb.from("probets_balances").select("wallet_address, amount").eq("asset", "ETH"),`.
- Replace the response object

```ts
  return NextResponse.json({
    withdrawals: queue.data ?? [],
    owedToUsers,
    platformFees,
    custodyRequiredUsd: owedToUsers + platformFees,
  });
```

with

```ts
  return NextResponse.json({
    withdrawals: queue.data ?? [],
    owedToUsersEth: owedToUsers,
    platformFeesEth: platformFees,
    custodyRequiredEth: owedToUsers + platformFees,
  });
```

- Update the comment above `owedToUsers` from "What the custodial wallet must be holding" to "What custody must be holding, in ETH".

- [ ] **Step 7: Type-check**

Run: `cd frontend && npx tsc --noEmit --incremental false -p . 2>&1 | grep -o "^[^(]*" | sort -u`
Expected: errors only in `app/[chain]/bet/admin/page.tsx`, `app/[chain]/bet/page.tsx`, `app/api/probets/admin/custody/route.ts`, `components/probets/AccountPanel.tsx`, `components/probets/BetSlip.tsx`, `components/probets/CustodyPanel.tsx`, `components/probets/DepositForm.tsx`, `components/probets/MarketCard.tsx`. Every file this task touched must be clean.

- [ ] **Step 8: Commit**

```bash
git add frontend/app/api/probets/bet/route.ts frontend/app/api/probets/deposit/route.ts frontend/app/api/probets/withdraw/route.ts frontend/app/api/probets/account/route.ts frontend/app/api/probets/markets/route.ts frontend/app/api/probets/admin/withdrawals/route.ts
git commit -m "PROBETS: API in ETH — ETH stakes and withdrawals, deposits recorded and credited after conversion"
```

---

### Task 5: Custody in ETH — reconciliation and converting pending deposits

**Files:**
- Replace: `frontend/app/api/probets/admin/custody/route.ts`
- Replace: `frontend/components/probets/CustodyPanel.tsx`

**Interfaces:**
- Consumes: Task 1 `credit_probets_conversion`, `record_probets_fee_sweep(p_eth_amount, …)`, table `probets_deposits`; existing `verifyAdmin`, `fetchDexPrice`, `custodialAddress`, `PLATFORM_LEDGER_ACCOUNT`; Task 2 `roundEth`, `weiToEth`; Task 3 `fmtEth`, `fmtUsd`.
- Produces:
  - `GET /api/probets/admin/custody?wallet&signature&timestamp&chainId` → `{ custodialAddress: string | null; feeWallet: string; heldEth: number | null; otherHoldings: { address: string; symbol: string; amount: number; valueEth: number | null }[]; owedToUsersEth: number; platformFeesEth: number; requiredEth: number; surplusEth: number | null; pendingConversions: { id: number; wallet: string; tokenAddress: string; tokenSymbol: string | null; tokenAmount: number; createdAt: string }[]; recentConversions: { id: number; tokenSymbol: string | null; tokenAmount: number; ethCredited: number; conversionTxHash: string; creditedAt: string }[]; actions: any[]; ethUsd: number | null; problems: string[] }`
  - `POST /api/probets/admin/custody` with `kind: "convert"` (`depositId`, `ethAmount`, `txHash`) or `kind: "fee_sweep"` (`ethAmount`, `destination`, `txHash`)

- [ ] **Step 1: Replace the custody route**

Overwrite `frontend/app/api/probets/admin/custody/route.ts` with:

```ts
// What custody holds, in ETH, against what it owes, in ETH.
//
// This is the reconciliation view: nothing on-chain enforces PROBETS
// balances, so the only thing that would ever reveal a shortfall is comparing
// the wallet's real ETH against the ledger's own total. Both sides are ETH, so
// a move in the ETH price can never open or close a gap here.
//
// It also drives the operator's two jobs until Plan 2b automates them:
//   CONVERT — a deposit in another token, sold to ETH by the operator, is
//   credited to its depositor exactly the ETH the sale returned.
//   FEE SWEEP — the platform's accrued ETH sent to the fee wallet.
// Neither is performed here; this app holds no key that can spend custody.
import { NextRequest, NextResponse } from "next/server";
import { isAddress, createPublicClient, http, formatUnits, parseAbi } from "viem";
import { getChainConfigByChainId, toViemChain } from "@/config/chains";
import { verifyAdmin } from "@/lib/adminAuth";
import { probetsDb, custodialAddress, PLATFORM_LEDGER_ACCOUNT } from "@/lib/probets/db";
import { fetchDexPrice } from "@/lib/probets/pricing";
import { roundEth, weiToEth } from "@/lib/probets/odds";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ERC20_ABI = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
]);

export async function GET(req: NextRequest) {
  const wallet = req.nextUrl.searchParams.get("wallet") ?? "";
  const signature = req.nextUrl.searchParams.get("signature") ?? "";
  const timestamp = Number(req.nextUrl.searchParams.get("timestamp") ?? 0);
  const chainId = Number(req.nextUrl.searchParams.get("chainId") ?? 0);

  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  const chain = getChainConfigByChainId(chainId);
  if (!chain) return NextResponse.json({ error: "Unsupported chain" }, { status: 400 });

  const problems: string[] = [];

  // --- What the ledger says is owed, in ETH --------------------------------
  const [balancesRes, pendingRes, recentRes, actionsRes] = await Promise.all([
    probetsDb.from("probets_balances").select("wallet_address, amount").eq("asset", "ETH"),
    probetsDb
      .from("probets_deposits")
      .select("id, wallet_address, token_address, token_symbol, token_amount, created_at")
      .eq("status", "pending_conversion")
      .order("created_at", { ascending: true }),
    probetsDb
      .from("probets_deposits")
      .select("id, token_symbol, token_amount, eth_credited, conversion_tx_hash, credited_at")
      .eq("status", "converted")
      .order("credited_at", { ascending: false })
      .limit(20),
    probetsDb.from("probets_treasury_actions").select("*").order("created_at", { ascending: false }).limit(30),
  ]);
  const readError = balancesRes.error ?? pendingRes.error ?? recentRes.error ?? actionsRes.error;
  if (readError) return NextResponse.json({ error: readError.message }, { status: 500 });

  const rows = balancesRes.data ?? [];
  const owedToUsersEth = rows
    .filter((b: any) => b.wallet_address !== PLATFORM_LEDGER_ACCOUNT)
    .reduce((sum: number, b: any) => sum + Number(b.amount), 0);
  const platformFeesEth = Number(rows.find((b: any) => b.wallet_address === PLATFORM_LEDGER_ACCOUNT)?.amount ?? 0);
  const requiredEth = owedToUsersEth + platformFeesEth;

  const pendingConversions = (pendingRes.data ?? []).map((d: any) => ({
    id: d.id,
    wallet: d.wallet_address,
    tokenAddress: d.token_address,
    tokenSymbol: d.token_symbol,
    tokenAmount: Number(d.token_amount),
    createdAt: d.created_at,
  }));
  const recentConversions = (recentRes.data ?? []).map((d: any) => ({
    id: d.id,
    tokenSymbol: d.token_symbol,
    tokenAmount: Number(d.token_amount),
    ethCredited: Number(d.eth_credited),
    conversionTxHash: d.conversion_tx_hash,
    creditedAt: d.credited_at,
  }));

  const ethPrice = await fetchDexPrice(chain, chain.wethAddress);
  const ethUsd = ethPrice?.priceUsd ?? null;

  const custodial = custodialAddress();
  if (!custodial) {
    return NextResponse.json({
      custodialAddress: null,
      feeWallet: chain.platformFeeRecipient,
      heldEth: null,
      otherHoldings: [],
      owedToUsersEth,
      platformFeesEth,
      requiredEth,
      surplusEth: null,
      pendingConversions,
      recentConversions,
      actions: actionsRes.data ?? [],
      ethUsd,
      problems: ["No PROBETS wallet is configured, so there is nothing to reconcile against."],
    });
  }

  // --- What custody holds: ETH (native + WETH) counts; the rest is listed --
  const client = createPublicClient({ chain: toViemChain(chain), transport: http(chain.rpcUrl) });
  let heldEth: number | null = 0;
  try {
    const [nativeWei, wethWei] = await Promise.all([
      client.getBalance({ address: custodial }),
      client.readContract({ address: chain.wethAddress, abi: ERC20_ABI, functionName: "balanceOf", args: [custodial] }) as Promise<bigint>,
    ]);
    heldEth = weiToEth(nativeWei + wethWei);
  } catch (err: any) {
    heldEth = null;
    problems.push(`Couldn't read the ETH balance: ${err?.message ?? "RPC error"}`);
  }

  // Tokens waiting for conversion are held, but they are not ETH yet: shown
  // with an estimate, never counted as cover for what is owed.
  const tokens = [...new Set(pendingConversions.map((p) => String(p.tokenAddress).toLowerCase()))];
  const otherHoldings: { address: string; symbol: string; amount: number; valueEth: number | null }[] = [];
  for (const token of tokens) {
    try {
      const [raw, decimals] = await Promise.all([
        client.readContract({ address: token as `0x${string}`, abi: ERC20_ABI, functionName: "balanceOf", args: [custodial] }) as Promise<bigint>,
        client.readContract({ address: token as `0x${string}`, abi: ERC20_ABI, functionName: "decimals" }) as Promise<number>,
      ]);
      const amount = Number(formatUnits(raw, decimals));
      const price = await fetchDexPrice(chain, token);
      const symbol = pendingConversions.find((p) => String(p.tokenAddress).toLowerCase() === token)?.tokenSymbol ?? "token";
      otherHoldings.push({
        address: token,
        symbol,
        amount,
        valueEth: price && ethUsd ? roundEth((amount * price.priceUsd) / ethUsd) : null,
      });
    } catch {
      problems.push(`Couldn't read the balance of ${token}.`);
    }
  }

  return NextResponse.json({
    custodialAddress: custodial,
    feeWallet: chain.platformFeeRecipient,
    heldEth,
    otherHoldings,
    owedToUsersEth,
    platformFeesEth,
    requiredEth,
    surplusEth: heldEth === null ? null : heldEth - requiredEth,
    pendingConversions,
    recentConversions,
    actions: actionsRes.data ?? [],
    ethUsd,
    problems,
  });
}

/** Record a conversion or a fee sweep an operator has already made. */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp, kind, txHash, note } = body ?? {};

  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }
  if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    return NextResponse.json({ error: "Record the transaction hash." }, { status: 400 });
  }

  const ethAmount = roundEth(Number(body?.ethAmount));
  if (!Number.isFinite(ethAmount) || ethAmount <= 0) {
    return NextResponse.json({ error: "How much ETH, exactly?" }, { status: 400 });
  }

  if (kind === "convert") {
    const depositId = Number(body?.depositId);
    if (!Number.isFinite(depositId)) return NextResponse.json({ error: "Missing deposit" }, { status: 400 });
    const { error } = await probetsDb.rpc("credit_probets_conversion", {
      p_deposit_id: depositId,
      p_eth_amount: ethAmount,
      p_conversion_tx_hash: txHash,
      p_operator: wallet,
    });
    if (error) return NextResponse.json({ error: error.message.replace(/^.*probets: /, "") }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  if (kind === "fee_sweep") {
    const destination = String(body?.destination ?? "");
    if (!isAddress(destination)) return NextResponse.json({ error: "Invalid destination" }, { status: 400 });
    const { data, error } = await probetsDb.rpc("record_probets_fee_sweep", {
      p_eth_amount: ethAmount,
      p_destination: destination,
      p_tx_hash: txHash.toLowerCase(),
      p_operator: wallet,
      p_note: String(note ?? "").slice(0, 500) || null,
    });
    if (error) {
      const message = error.message.includes("overdraw")
        ? "That's more than the fees that have actually accrued."
        : error.message.replace(/^.*probets: /, "");
      return NextResponse.json({ error: message }, { status: 400 });
    }
    return NextResponse.json({ ok: true, id: data });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
```

- [ ] **Step 2: Replace the custody panel**

Overwrite `frontend/components/probets/CustodyPanel.tsx` with:

```tsx
"use client";

// Custody, in ETH: held versus owed, the deposits waiting to become ETH, and
// the fee sweep.
//
// Both sides of the headline are ETH, so the gap it shows is real and a move
// in the ETH price never changes it. Conversions and sweeps are RECORDED here,
// not performed: the operator makes the transfer from the PROBETS wallet,
// because nothing in this app holds a key that can spend it.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { PB, panelStyle, fmtEth, fmtUsd } from "@/lib/probets/theme";
import { CopyIconButton } from "@/components/CopyableAddress";

type Auth = { wallet: string; signature: string; timestamp: number };

interface Custody {
  custodialAddress: string | null;
  feeWallet: string;
  heldEth: number | null;
  otherHoldings: { address: string; symbol: string; amount: number; valueEth: number | null }[];
  owedToUsersEth: number;
  platformFeesEth: number;
  requiredEth: number;
  surplusEth: number | null;
  pendingConversions: {
    id: number;
    wallet: string;
    tokenAddress: string;
    tokenSymbol: string | null;
    tokenAmount: number;
    createdAt: string;
  }[];
  recentConversions: {
    id: number;
    tokenSymbol: string | null;
    tokenAmount: number;
    ethCredited: number;
    conversionTxHash: string;
    creditedAt: string;
  }[];
  actions: any[];
  ethUsd: number | null;
  problems: string[];
}

async function post(path: string, body: unknown) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? "Request failed");
  return data;
}

const isHash = (s: string) => /^0x[0-9a-fA-F]{64}$/.test(s.trim());
const field = "bg-transparent border rounded-lg px-2 py-1.5 text-xs text-white min-w-0";
const fieldStyle = { borderColor: `${PB.gold}44` };

export function CustodyPanel({ chain, auth }: { chain: ChainUiConfig; auth: Auth }) {
  const custody = useQuery<Custody>({
    queryKey: ["probetsCustody", chain.chainId, auth.timestamp],
    queryFn: async () => {
      const q = new URLSearchParams({
        wallet: auth.wallet,
        signature: auth.signature,
        timestamp: String(auth.timestamp),
        chainId: String(chain.chainId),
      });
      const res = await fetch(`/api/probets/admin/custody?${q}`);
      if (!res.ok) throw new Error("Unauthorized");
      return res.json();
    },
    refetchInterval: 60_000,
  });

  const d = custody.data;
  const short = d && d.surplusEth !== null && d.surplusEth < 0;
  const usd = (eth: number | null) => (eth === null || !d?.ethUsd ? "" : ` ≈ ${fmtUsd(eth * d.ethUsd)}`);

  return (
    <section className="rounded-panel border p-4 space-y-3" style={panelStyle}>
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <h2 className="text-sm font-black uppercase tracking-wide text-white">Custody</h2>
        {d?.custodialAddress && (
          <a
            href={`${chain.explorerUrl}/address/${d.custodialAddress}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[11px] font-mono"
            style={{ color: PB.ink }}
          >
            {d.custodialAddress} ↗
          </a>
        )}
      </div>

      {custody.isLoading ? (
        <p className="text-xs" style={{ color: PB.ink }}>Reading the wallet…</p>
      ) : !d ? (
        <p className="text-xs text-red-400">Couldn&rsquo;t load custody.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-center">
            <Stat label="ETH held" value={fmtEth(d.heldEth)} sub={usd(d.heldEth)} />
            <Stat label="Owed to players" value={fmtEth(d.owedToUsersEth)} sub={usd(d.owedToUsersEth)} />
            <Stat label="Platform fees" value={fmtEth(d.platformFeesEth)} sub={usd(d.platformFeesEth)} />
            <Stat
              label={short ? "SHORTFALL" : "Surplus"}
              value={fmtEth(d.surplusEth)}
              sub={usd(d.surplusEth)}
              tone={short ? "bad" : "good"}
            />
          </div>

          {short && (
            <p className="text-xs text-red-400 leading-relaxed">
              Custody holds less ETH than it owes. Every balance is a promise this platform has to keep from that
              wallet — until this is positive again, PROBETS cannot pay everyone out.
            </p>
          )}

          {d.problems.map((p, i) => (
            <p key={i} className="text-[11px] text-amber-400">{p}</p>
          ))}

          <PendingConversions custody={d} chain={chain} auth={auth} onDone={() => custody.refetch()} />
          <FeeSweep custody={d} auth={auth} onDone={() => custody.refetch()} />
          <History custody={d} />
        </>
      )}
    </section>
  );
}

function PendingConversions({
  custody,
  chain,
  auth,
  onDone,
}: {
  custody: Custody;
  chain: ChainUiConfig;
  auth: Auth;
  onDone: () => void;
}) {
  const [openFor, setOpenFor] = useState<number | null>(null);
  const list = custody.pendingConversions;

  return (
    <div className="pt-3 border-t space-y-2" style={{ borderColor: `${PB.gold}22` }}>
      <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: PB.gold }}>
        Deposits waiting to become ETH
      </h3>

      {list.length === 0 ? (
        <p className="text-xs" style={{ color: PB.ink }}>Nothing waiting.</p>
      ) : (
        list.map((p) => {
          const est = custody.otherHoldings.find((h) => h.address === String(p.tokenAddress).toLowerCase());
          const estEth = est && est.valueEth !== null && est.amount > 0 ? (est.valueEth * p.tokenAmount) / est.amount : null;
          return (
            <div key={p.id} className="text-xs">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <span className="text-white font-bold">
                    {Number(p.tokenAmount).toPrecision(6)} {p.tokenSymbol ?? "token"}
                  </span>{" "}
                  <span style={{ color: PB.ink }}>
                    from <span className="font-mono">{p.wallet.slice(0, 6)}…{p.wallet.slice(-4)}</span> ·{" "}
                    {new Date(p.createdAt).toLocaleString()}
                    {estEth !== null ? ` · about ${fmtEth(estEth)} at today's price` : ""}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <CopyIconButton value={p.tokenAddress} title="Copy token address" />
                  <button
                    type="button"
                    onClick={() => setOpenFor(openFor === p.id ? null : p.id)}
                    className="px-2 py-1 rounded-full text-[11px] font-bold border"
                    style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
                  >
                    Record conversion
                  </button>
                </div>
              </div>
              {openFor === p.id && (
                <ConvertForm
                  depositId={p.id}
                  chain={chain}
                  auth={auth}
                  onDone={() => {
                    setOpenFor(null);
                    onDone();
                  }}
                />
              )}
            </div>
          );
        })
      )}

      {list.length > 0 && (
        <p className="text-[11px] leading-relaxed" style={{ color: PB.ink }}>
          Sell each deposit to {chain.nativeCurrencyLabel} from the PROBETS wallet, then record the ETH the sale
          returned. The depositor is credited exactly that — not the estimate above.
        </p>
      )}
    </div>
  );
}

function ConvertForm({
  depositId,
  chain,
  auth,
  onDone,
}: {
  depositId: number;
  chain: ChainUiConfig;
  auth: Auth;
  onDone: () => void;
}) {
  const [ethAmount, setEthAmount] = useState("");
  const [txHash, setTxHash] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await post("/api/probets/admin/custody", { ...auth, kind: "convert", depositId, ethAmount, txHash: txHash.trim() });
      onDone();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 mb-3 flex flex-wrap gap-2 items-center">
      <input
        value={ethAmount}
        onChange={(e) => setEthAmount(e.target.value.replace(/[^0-9.]/g, ""))}
        placeholder={`${chain.nativeCurrencyLabel} received`}
        className={`${field} w-36`}
        style={fieldStyle}
      />
      <input
        value={txHash}
        onChange={(e) => setTxHash(e.target.value)}
        placeholder="Swap tx hash"
        className={`${field} flex-1 min-w-[14rem] font-mono`}
        style={fieldStyle}
      />
      <button
        type="button"
        disabled={busy || !(Number(ethAmount) > 0) || !isHash(txHash)}
        onClick={save}
        className="px-3 py-1.5 rounded-full text-[11px] font-black uppercase disabled:opacity-40"
        style={{ background: PB.orange, color: PB.navyDeep }}
      >
        {busy ? "…" : "Credit"}
      </button>
      {error && <p className="w-full text-[11px] text-red-400">{error}</p>}
    </div>
  );
}

function FeeSweep({ custody, auth, onDone }: { custody: Custody; auth: Auth; onDone: () => void }) {
  const [ethAmount, setEthAmount] = useState("");
  const [txHash, setTxHash] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await post("/api/probets/admin/custody", {
        ...auth,
        kind: "fee_sweep",
        ethAmount,
        destination: custody.feeWallet,
        txHash: txHash.trim(),
      });
      setEthAmount("");
      setTxHash("");
      onDone();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pt-3 border-t space-y-2" style={{ borderColor: `${PB.gold}22` }}>
      <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: PB.gold }}>
        Sweep fees to the platform wallet
      </h3>
      <p className="text-[11px] leading-relaxed" style={{ color: PB.ink }}>
        {fmtEth(custody.platformFeesEth)} has accrued. Send it from the PROBETS wallet to{" "}
        <span className="font-mono text-white">{custody.feeWallet}</span>, then record it here — that debits the
        accrued balance, so the ledger stops claiming custody holds ETH that has left it. Sweeping more than has
        accrued is refused.
      </p>

      <div className="flex flex-wrap gap-2 items-center">
        <input
          value={ethAmount}
          onChange={(e) => setEthAmount(e.target.value.replace(/[^0-9.]/g, ""))}
          placeholder="ETH sent"
          className={`${field} w-28`}
          style={fieldStyle}
        />
        <button
          type="button"
          onClick={() => setEthAmount(String(custody.platformFeesEth))}
          className="px-2.5 py-1.5 rounded-full text-[11px] font-bold border"
          style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
        >
          All
        </button>
        <input
          value={txHash}
          onChange={(e) => setTxHash(e.target.value)}
          placeholder="Transfer tx hash"
          className={`${field} flex-1 min-w-[14rem] font-mono`}
          style={fieldStyle}
        />
        <button
          type="button"
          disabled={busy || !(Number(ethAmount) > 0) || !isHash(txHash)}
          onClick={save}
          className="px-3 py-1.5 rounded-full text-[11px] font-black uppercase disabled:opacity-40"
          style={{ background: PB.orange, color: PB.navyDeep }}
        >
          {busy ? "…" : "Record sweep"}
        </button>
      </div>
      {error && <p className="text-[11px] text-red-400">{error}</p>}
    </div>
  );
}

function History({ custody }: { custody: Custody }) {
  const sweeps = (custody.actions ?? []).filter((a) => a.kind === "fee_sweep");
  if (!sweeps.length && !custody.recentConversions.length) return null;
  return (
    <div className="pt-3 border-t space-y-1" style={{ borderColor: `${PB.gold}22` }}>
      <h3 className="text-[11px] font-bold uppercase tracking-wider" style={{ color: PB.gold }}>
        Recent treasury activity
      </h3>
      {custody.recentConversions.map((c) => (
        <div key={`c${c.id}`} className="flex items-center justify-between gap-3 text-[11px]">
          <span className="text-white">
            Converted {Number(c.tokenAmount).toPrecision(4)} {c.tokenSymbol ?? "token"} → {fmtEth(c.ethCredited)}
          </span>
          <span style={{ color: PB.ink }}>{new Date(c.creditedAt).toLocaleString()}</span>
        </div>
      ))}
      {sweeps.map((a) => (
        <div key={`s${a.id}`} className="flex items-center justify-between gap-3 text-[11px]">
          <span className="text-white">Swept {fmtEth(Number(a.eth_amount))} to the fee wallet</span>
          <span style={{ color: PB.ink }}>{new Date(a.created_at).toLocaleString()}</span>
        </div>
      ))}
    </div>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "good" | "bad" }) {
  return (
    <div className="border rounded-xl px-2 py-2" style={{ borderColor: tone === "bad" ? "#F8717155" : `${PB.gold}22` }}>
      <div className="text-[10px] uppercase tracking-wider" style={{ color: tone === "bad" ? "#F87171" : PB.ink }}>
        {label}
      </div>
      <div
        className="font-display font-black text-lg"
        style={{ color: tone === "bad" ? "#F87171" : tone === "good" ? "#46E08A" : "#fff" }}
      >
        {value}
      </div>
      {sub && <div className="text-[10px]" style={{ color: PB.ink }}>{sub}</div>}
    </div>
  );
}
```

- [ ] **Step 3: Type-check**

Run: `cd frontend && npx tsc --noEmit --incremental false -p . 2>&1 | grep -o "^[^(]*" | sort -u`
Expected: errors only in `app/[chain]/bet/admin/page.tsx`, `app/[chain]/bet/page.tsx`, `components/probets/AccountPanel.tsx`, `components/probets/BetSlip.tsx`, `components/probets/DepositForm.tsx`, `components/probets/MarketCard.tsx`.

- [ ] **Step 4: Commit**

```bash
git add frontend/app/api/probets/admin/custody/route.ts frontend/components/probets/CustodyPanel.tsx
git commit -m "PROBETS: custody reconciled in ETH; pending deposits converted and credited exactly what they sold for"
```

---

### Task 6: The bet page in ETH — bet slip, account, deposits, market cards

**Files:**
- Replace: `frontend/components/probets/BetSlip.tsx`
- Replace: `frontend/components/probets/AccountPanel.tsx`
- Modify: `frontend/components/probets/DepositForm.tsx`
- Modify: `frontend/components/probets/MarketCard.tsx`
- Modify: `frontend/app/[chain]/bet/page.tsx`

**Interfaces:**
- Consumes: Task 3 `fmtEth`, `useEthUsd`, `AccountView`, `DepositView`, `ProbetsAction`; Task 2 `PLATFORM_FEE_BPS`, `BOOST_MULTIPLIER`, `boostTokenAddresses`; Task 4 routes.
- Produces: `BetSlip` props `{ chain, market, outcome, balanceEth, onPlaced, onCancel }`; `MarketCard` prop `balanceEth` (replacing `balanceUsd`).

- [ ] **Step 1: Replace the bet slip**

Overwrite `frontend/components/probets/BetSlip.tsx` with:

```tsx
"use client";

// The stake box that drops out of an outcome when you pick it.
//
// Every stake is ETH from your PROBETS balance — the unit the pool, the odds
// and the payout are kept in. Dollar figures beside it are a conversion at
// today's ETH price, for reading, and are labelled as such.
import { useMemo, useState } from "react";
import { useAccount, useSignMessage } from "wagmi";
import { ChainUiConfig } from "@/config/chains";
import { buildProbetsPayload } from "@/lib/probets/auth";
import { PLATFORM_FEE_BPS } from "@/lib/probets/odds";
import { BOOST_MULTIPLIER, boostTokenAddresses } from "@/lib/probets/rules";
import { MarketOutcome, MarketView } from "@/lib/probets/types";
import { PB, fmtEth, fmtUsd } from "@/lib/probets/theme";
import { useEthUsd } from "@/lib/probets/useEthUsd";

const QUICK_USD = [10, 25, 100];

export function BetSlip({
  chain,
  market,
  outcome,
  balanceEth,
  onPlaced,
  onCancel,
}: {
  chain: ChainUiConfig;
  market: MarketView;
  outcome: MarketOutcome;
  balanceEth: number;
  onPlaced: () => void;
  onCancel: () => void;
}) {
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const ethUsd = useEthUsd(chain);

  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stakeEth = Number(amount) > 0 ? Number(amount) : null;
  const boostOffered = boostTokenAddresses().length > 0;

  // What this stake would return AT THE CURRENT POOL, at ordinary weight. Not
  // a locked price — a parimutuel quote moves every time someone else bets —
  // and not counting the boost, which the server decides when the bet lands.
  const projected = useMemo(() => {
    if (!stakeEth) return null;
    const others = market.outcomes.reduce((s, o) => s + o.stakeEth, 0) - outcome.stakeEth;
    if (others <= 0) return null;
    const pot = others + outcome.stakeEth + stakeEth;
    const mine = (pot * stakeEth) / (outcome.stakeEth + stakeEth);
    const profit = Math.max(0, mine - stakeEth);
    return mine - profit * (PLATFORM_FEE_BPS / 10000);
  }, [stakeEth, market.outcomes, outcome.stakeEth]);

  async function place() {
    if (!address || !stakeEth) return;
    setBusy(true);
    setError(null);
    try {
      const timestamp = Date.now();
      const action = { kind: "bet" as const, marketId: market.id, outcomeId: outcome.id, stakeEth: amount };
      const signature = await signMessageAsync({ message: buildProbetsPayload(address, action, timestamp) });

      const res = await fetch("/api/probets/bet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chainId: chain.chainId,
          wallet: address,
          signature,
          timestamp,
          marketId: market.id,
          outcomeId: outcome.id,
          stakeEth: amount,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Bet failed");

      setAmount("");
      onPlaced();
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Bet failed");
    } finally {
      setBusy(false);
    }
  }

  const overBalance = stakeEth !== null && stakeEth > balanceEth;
  const asUsd = (eth: number | null) => (eth !== null && ethUsd ? ` ≈ ${fmtUsd(eth * ethUsd)}` : "");

  return (
    <div className="mt-3 rounded-xl border p-3 space-y-3" style={{ borderColor: `${PB.orange}55`, background: "#00000033" }}>
      <div className="flex items-center justify-between">
        <div className="text-sm font-bold text-white">
          Backing <span style={{ color: PB.orange }}>{outcome.label}</span>
        </div>
        <button type="button" onClick={onCancel} className="text-xs" style={{ color: PB.ink }}>
          Cancel
        </button>
      </div>

      <div className="flex gap-2 items-center">
        <input
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
          placeholder="0.0"
          inputMode="decimal"
          className="flex-1 min-w-0 bg-transparent border rounded-lg px-3 py-2 text-sm text-white"
          style={{ borderColor: `${PB.gold}44` }}
        />
        <span className="text-sm font-bold text-white">ETH</span>
        <button
          type="button"
          onClick={() => setAmount(String(balanceEth))}
          disabled={balanceEth <= 0}
          className="px-2.5 py-1 rounded-full text-xs font-bold border disabled:opacity-40"
          style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
        >
          Max
        </button>
      </div>

      <div className="flex gap-2">
        {QUICK_USD.map((usd) => (
          <button
            key={usd}
            type="button"
            disabled={!ethUsd}
            onClick={() => ethUsd && setAmount(String(Number((usd / ethUsd).toPrecision(4))))}
            className="px-2.5 py-1 rounded-full text-xs font-bold border disabled:opacity-40"
            style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
          >
            ${usd}
          </button>
        ))}
        <div className="ml-auto text-xs self-center" style={{ color: PB.ink }}>
          Balance {fmtEth(balanceEth)}
        </div>
      </div>

      <div className="text-xs space-y-1" style={{ color: PB.ink }}>
        <div>
          Stake <span className="text-white font-bold">{fmtEth(stakeEth)}</span>
          {asUsd(stakeEth)}
        </div>
        {projected !== null && (
          <div>
            Returns <span className="text-white font-bold">{fmtEth(projected)}</span>
            {asUsd(projected)} if it wins, at the pool as it stands. More ETH on this side before kickoff means less
            each.
          </div>
        )}
        {boostOffered && (
          <div style={{ color: PB.gold }}>
            ★ Hold STAG and BRACKETS (they add together) worth your stake and this bet counts{" "}
            <b>{BOOST_MULTIPLIER}&times;</b> when the winnings are divided; worth half your stake, half of it is
            boosted ({1 + (BOOST_MULTIPLIER - 1) / 2}&times;). Holdings already backing your other open bets
            don&rsquo;t count twice. Checked when it lands. The extra comes out of the other winners&rsquo; share, not
            from the platform.
          </div>
        )}
      </div>

      {overBalance && (
        <p className="text-xs text-amber-400">That&rsquo;s more than your balance. Deposit first, or stake less.</p>
      )}
      {error && <p className="text-xs text-red-400">{error}</p>}

      <button
        type="button"
        disabled={busy || !address || !stakeEth || overBalance}
        onClick={place}
        className="w-full py-2.5 rounded-full text-sm font-black uppercase tracking-wide disabled:opacity-40"
        style={{ background: PB.orange, color: PB.navyDeep }}
      >
        {busy ? "Placing…" : "Place bet"}
      </button>
    </div>
  );
}
```

- [ ] **Step 2: Replace the account panel**

Overwrite `frontend/components/probets/AccountPanel.tsx` with:

```tsx
"use client";

// Money in, money out, and what you have riding — all in ETH.
//
// The honest part of this panel is the warning at the bottom of the deposit
// tab. PROBETS holds player funds in an ordinary wallet — there is no contract
// enforcing the balance, only a ledger the platform keeps — and anyone putting
// money in deserves to read that in plain words before they do.
import { useState } from "react";
import { useAccount, useSignMessage } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { ChainUiConfig } from "@/config/chains";
import { buildProbetsPayload } from "@/lib/probets/auth";
import { AccountView } from "@/lib/probets/types";
import { PB, panelStyle, fmtEth, fmtUsd } from "@/lib/probets/theme";
import { useEthUsd } from "@/lib/probets/useEthUsd";
import { DepositForm, ProbetsConfig } from "@/components/probets/DepositForm";

export function AccountPanel({
  chain,
  account,
  onChanged,
}: {
  chain: ChainUiConfig;
  account: AccountView | null;
  onChanged: () => void;
}) {
  const { address } = useAccount();
  const ethUsd = useEthUsd(chain);
  const [tab, setTab] = useState<"bets" | "deposit" | "withdraw">("bets");

  const { data: config } = useQuery<ProbetsConfig>({
    queryKey: ["probetsConfig"],
    queryFn: async () => (await fetch("/api/probets/config")).json(),
    staleTime: 5 * 60_000,
  });

  const balance = account?.balanceEth ?? 0;
  const openStake = (account?.bets ?? []).filter((b) => b.status === "open").reduce((s, b) => s + b.stakeEth, 0);

  return (
    <div className="rounded-panel border px-4 py-3" style={panelStyle}>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-[11px] uppercase tracking-wider font-bold" style={{ color: PB.gold }}>
            Your balance
          </div>
          <div className="font-display font-black text-2xl text-white">{fmtEth(balance)}</div>
          <div className="text-[11px]" style={{ color: PB.ink }}>
            {ethUsd ? `≈ ${fmtUsd(balance * ethUsd)} at today's ETH price` : " "}
            {openStake > 0 ? ` · ${fmtEth(openStake)} riding on open markets` : ""}
          </div>
        </div>
        <div className="flex gap-2">
          {(["bets", "deposit", "withdraw"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className="px-3 py-1.5 rounded-full text-xs font-bold border capitalize"
              style={
                tab === t
                  ? { background: PB.orange, borderColor: PB.orange, color: PB.navyDeep }
                  : { borderColor: `${PB.gold}44`, color: PB.ink }
              }
            >
              {t === "bets" ? "My bets" : t}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-3 pt-3 border-t" style={{ borderColor: `${PB.gold}22` }}>
        {tab === "bets" && <BetHistory account={account} />}
        {tab === "deposit" && (
          <>
            <DepositForm chain={chain} config={config} onChanged={onChanged} />
            <DepositHistory account={account} />
          </>
        )}
        {tab === "withdraw" && (
          <WithdrawForm chain={chain} balance={balance} account={account} wallet={address} onChanged={onChanged} />
        )}
      </div>
    </div>
  );
}

function BetHistory({ account }: { account: AccountView | null }) {
  const bets = account?.bets ?? [];
  if (bets.length === 0) return <p className="text-xs" style={{ color: PB.ink }}>No bets yet.</p>;
  return (
    <div className="space-y-1.5 max-h-72 overflow-y-auto">
      {bets.map((b) => (
        <div key={b.id} className="flex items-center justify-between gap-3 text-xs">
          <div className="min-w-0">
            <div className="text-white truncate">
              {b.outcomeLabel} <span style={{ color: PB.ink }}>— {b.question}</span>
            </div>
            <div style={{ color: PB.ink }}>{fmtEth(b.stakeEth)}</div>
          </div>
          <div className="text-right shrink-0">
            <div
              className="font-bold"
              style={{
                color: b.status === "won" ? "#4ADE80" : b.status === "lost" ? "#F87171" : b.status === "refunded" ? PB.gold : PB.ink,
              }}
            >
              {b.status === "open" ? "Open" : b.status}
            </div>
            {b.payoutEth !== null && b.status !== "lost" && (
              <div style={{ color: PB.ink }}>
                {fmtEth(b.payoutEth)}
                {b.feeEth ? ` (fee ${fmtEth(b.feeEth)})` : ""}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function DepositHistory({ account }: { account: AccountView | null }) {
  const deposits = account?.deposits ?? [];
  if (deposits.length === 0) return null;
  return (
    <div className="mt-3 pt-3 border-t space-y-1" style={{ borderColor: `${PB.gold}22` }}>
      <div className="text-[11px] uppercase tracking-wider font-bold" style={{ color: PB.gold }}>
        Your deposits
      </div>
      {deposits.map((d) => (
        <div key={d.id} className="flex items-center justify-between gap-3 text-xs">
          <span className="text-white">
            {Number(d.tokenAmount).toPrecision(6)} {d.tokenSymbol ?? "token"}
          </span>
          <span style={{ color: d.status === "pending_conversion" ? "#FBBF24" : PB.ink }}>
            {d.status === "pending_conversion"
              ? "Converting to ETH…"
              : `Credited ${fmtEth(d.ethCredited)}`}
          </span>
        </div>
      ))}
    </div>
  );
}

function WithdrawForm({
  chain,
  balance,
  account,
  wallet,
  onChanged,
}: {
  chain: ChainUiConfig;
  balance: number;
  account: AccountView | null;
  wallet: string | undefined;
  onChanged: () => void;
}) {
  const { signMessageAsync } = useSignMessage();
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const payoutAddress = to.trim() || wallet || "";
  const pending = (account?.withdrawals ?? []).filter((w) => w.status === "pending");

  async function request() {
    if (!wallet) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const timestamp = Date.now();
      const action = { kind: "withdraw" as const, amountEth: amount, payoutAddress };
      const signature = await signMessageAsync({ message: buildProbetsPayload(wallet, action, timestamp) });
      const res = await fetch("/api/probets/withdraw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chainId: chain.chainId, wallet, signature, timestamp, amountEth: amount, payoutAddress }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Withdrawal failed");
      setStatus("Requested. It's queued for payout — your balance already reflects it.");
      setAmount("");
      onChanged();
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Withdrawal failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 text-xs">
      <div className="flex gap-2 items-center">
        <input
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
          placeholder="Amount"
          inputMode="decimal"
          className="flex-1 min-w-0 bg-transparent border rounded-lg px-3 py-2 text-white"
          style={{ borderColor: `${PB.gold}44` }}
        />
        <span className="font-bold text-white">ETH</span>
        <button
          type="button"
          onClick={() => setAmount(String(balance))}
          className="px-3 py-2 rounded-full font-bold border"
          style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
        >
          Max
        </button>
      </div>

      <input
        value={to}
        onChange={(e) => setTo(e.target.value)}
        placeholder={wallet ? `Pay to ${wallet} (leave blank)` : "Payout address"}
        className="w-full bg-transparent border rounded-lg px-3 py-2 text-white font-mono"
        style={{ borderColor: `${PB.gold}44` }}
      />

      <button
        type="button"
        disabled={busy || !(Number(amount) > 0) || Number(amount) > balance}
        onClick={request}
        className="w-full py-2.5 rounded-full font-black uppercase tracking-wide disabled:opacity-40"
        style={{ background: PB.orange, color: PB.navyDeep }}
      >
        {busy ? "Requesting…" : "Request payout"}
      </button>

      {status && <p style={{ color: PB.gold }}>{status}</p>}
      {error && <p className="text-red-400">{error}</p>}

      {pending.length > 0 && (
        <div className="pt-2 border-t space-y-1" style={{ borderColor: `${PB.gold}22` }}>
          <div style={{ color: PB.ink }}>Pending payouts</div>
          {pending.map((w) => (
            <div key={w.id} className="flex justify-between text-white">
              <span>{fmtEth(w.amountEth)}</span>
              <span style={{ color: PB.ink }}>{new Date(w.requestedAt).toLocaleDateString()}</span>
            </div>
          ))}
        </div>
      )}

      <p className="pt-2 border-t leading-relaxed" style={{ color: PB.ink, borderColor: `${PB.gold}22` }}>
        Payouts are made in ETH, exactly the amount you request — the network fee is paid by PROBETS, never taken
        from it. Your balance is debited when you request, not when it lands; if a request is rejected the ETH goes
        straight back.
      </p>
    </div>
  );
}
```

- [ ] **Step 3: Deposit form**

In `frontend/components/probets/DepositForm.tsx`:

1. Replace the import `import { PB, fmtUsd } from "@/lib/probets/theme";` with `import { PB, fmtUsd, fmtEth } from "@/lib/probets/theme";`.

2. In `credit()`, replace:

```tsx
        setStatus(
          data.creditedUsd > 0 ? `Credited ${fmtUsd(data.creditedUsd)}.` : "That deposit was already credited."
        );
```

with:

```tsx
        const parts: string[] = [];
        if (data.creditedEth > 0) parts.push(`Credited ${fmtEth(data.creditedEth)}.`);
        for (const p of data.pendingConversion ?? []) {
          parts.push(`${p.amount} ${p.symbol} received — it is being converted to ETH and you will be credited exactly what it sells for.`);
        }
        setStatus(parts.length ? parts.join(" ") : "That deposit was already recorded.");
```

3. Replace the whole closing paragraph (the `<p className="pt-2 border-t leading-relaxed" ...>` that starts with `<strong className="text-amber-400">Read this first.</strong>`) with:

```tsx
      <p className="pt-2 border-t leading-relaxed" style={{ color: PB.ink, borderColor: `${PB.gold}22` }}>
        <strong className="text-amber-400">Read this first.</strong> Your PROBETS balance is ETH. ETH and WETH are
        credited as soon as they arrive. Any other token — USDG or a token launched here — is converted to ETH first,
        and you are credited exactly what the conversion returns. Deposits are held in an ordinary wallet the platform
        controls, not in a smart contract: your balance is a record PROBETS keeps, and paying it out depends on
        PROBETS being solvent and able to. Only deposit what you would be willing to lose entirely if that wallet were
        compromised. Launched tokens need at least {fmtUsd(config.minLiquidityUsd, 0)} of liquidity and one deposit
        can&rsquo;t exceed {config.maxPoolSharePct}% of their pool.
      </p>
```

- [ ] **Step 4: Market card**

In `frontend/components/probets/MarketCard.tsx`, run from `frontend/`:

```bash
sed -i 's/balanceUsd/balanceEth/g; s/stakeUsd: o\.stakeUsd/stakeEth: o.stakeEth/g; s/fmtUsd(market\.poolUsd, 0)/fmtEth(market.poolEth, 3)/g; s/fmtUsd(o\.stakeUsd, 0)/fmtEth(o.stakeEth, 3)/g' components/probets/MarketCard.tsx
```

Then replace `fmtUsd` with `fmtEth` in its `@/lib/probets/theme` import line (`import { PB, panelStyle, fmtEth, fmtAmerican, fmtPct, fmtKickoff } from "@/lib/probets/theme";`).

Check: `grep -n "Usd\|usd" components/probets/MarketCard.tsx` — expected no matches.

- [ ] **Step 5: Bet page**

In `frontend/app/[chain]/bet/page.tsx`:
- Replace `balanceUsd={account.data?.balanceUsd ?? 0}` with `balanceEth={account.data?.balanceEth ?? 0}`.
- Replace the two lines

```tsx
            NFL and NCAA, settled from the scoreboard. Bet with ETH, USDG or any token launched on HoodXchange —
            everything is priced in dollars the moment you bet.
```

with

```tsx
            NFL and NCAA, settled from the scoreboard. Your balance is ETH: deposit ETH, USDG or any token launched on
            HoodXchange and it becomes ETH you bet with and are paid in.
```

- [ ] **Step 6: Type-check**

Run: `cd frontend && npx tsc --noEmit --incremental false -p . 2>&1 | grep -o "^[^(]*" | sort -u`
Expected: errors only in `app/[chain]/bet/admin/page.tsx` (Task 7).

- [ ] **Step 7: Commit**

```bash
git add frontend/components/probets/BetSlip.tsx frontend/components/probets/AccountPanel.tsx frontend/components/probets/DepositForm.tsx frontend/components/probets/MarketCard.tsx "frontend/app/[chain]/bet/page.tsx"
git commit -m "PROBETS: the bet page in ETH — ETH stakes, balance, deposits and payouts, dollars as a conversion"
```

---

### Task 7: The ops console and the worker in ETH

**Files:**
- Modify: `frontend/app/[chain]/bet/admin/page.tsx`
- Modify: `indexer/src/probets/closeAndVoid.ts`

**Interfaces:**
- Consumes: Task 3 `fmtEth`, `WorkerReport.voided[].poolEth`, `MarketView.poolEth`, `MarketOutcome.stakeEth`; Task 4 admin withdrawals response (`owedToUsersEth`, `amount_eth`); Task 2 `checkSkew` with `stakeEth` / `poolEth`.

- [ ] **Step 1: Ops console**

In `frontend/app/[chain]/bet/admin/page.tsx`:
- In the theme import, replace `fmtUsd` with `fmtEth` (`import { PB, panelStyle, fmtEth, fmtKickoff } from "@/lib/probets/theme";`).
- Replace `of a ${v.poolUsd.toFixed(2)} pot.` with `of a ${fmtEth(v.poolEth)} pot.` — the full line becomes:

```tsx
              Market {v.marketId} voided — one side held {(v.topShare * 100).toFixed(1)}% of a {fmtEth(v.poolEth)} pot.
```

- Replace `{fmtUsd(market.poolUsd)} in the pot` with `{fmtEth(market.poolEth)} in the pot`.
- Replace `{o.label} ({fmtUsd(o.stakeUsd, 0)})` with `{o.label} ({fmtEth(o.stakeEth, 3)})`.
- In `PayoutPanel`, replace the query type

```tsx
  const queue = useQuery<{
    withdrawals: any[];
    owedToUsers: number;
    platformFees: number;
    custodyRequiredUsd: number;
  }>({
```

with

```tsx
  const queue = useQuery<{
    withdrawals: any[];
    owedToUsersEth: number;
    platformFeesEth: number;
    custodyRequiredEth: number;
  }>({
```

- Replace `{fmtUsd(queue.data?.owedToUsers ?? 0)} owed to users. Send each payout from the custodial wallet, then record` with `{fmtEth(queue.data?.owedToUsersEth ?? 0)} owed to players. Send each payout in ETH, the exact amount, from the PROBETS wallet, then record`.
- Replace `{fmtUsd(Number(w.amount_usd))} in {w.payout_asset}` with `{fmtEth(Number(w.amount_eth))}`.

Check: `grep -n "Usd\b\|fmtUsd\|amount_usd\|payout_asset" "app/[chain]/bet/admin/page.tsx"` — expected no matches.

- [ ] **Step 2: Worker close-and-void**

In `indexer/src/probets/closeAndVoid.ts`:
- Replace `.select("label, stake_usd")` with `.select("label, stake_eth")`.
- Replace `checkSkew((pools ?? []).map((p: any) => ({ label: p.label, stakeUsd: Number(p.stake_usd) })))` with `checkSkew((pools ?? []).map((p: any) => ({ label: p.label, stakeEth: Number(p.stake_eth) })))`.
- Replace

```ts
      `auto-void: ${skew.topLabel} held ${(skew.topShare! * 100).toFixed(1)}% of a ` +
      `$${skew.poolUsd.toFixed(2)} pool at close, over the ${MAX_OUTCOME_SHARE * 100}% limit`;
```

with

```ts
      `auto-void: ${skew.topLabel} held ${(skew.topShare! * 100).toFixed(1)}% of a ` +
      `${skew.poolEth} ETH pool at close, over the ${MAX_OUTCOME_SHARE * 100}% limit`;
```

- Replace `voided.push({ marketId: m.id, topShare: skew.topShare!, poolUsd: skew.poolUsd });` with `voided.push({ marketId: m.id, topShare: skew.topShare!, poolEth: skew.poolEth });`.

- [ ] **Step 3: Whole-repo checks**

Run: `cd frontend && npx tsc --noEmit --incremental false -p .`
Expected: exit code 0, no output.

Run: `cd indexer && npm run test:probets`
Expected: seven `All … checks passed.` lines.

Run: `cd frontend && grep -rn "stake_usd\|payout_usd\|fee_usd\|amount_usd\|stakeUsd\|poolUsd\|payoutUsd\|balanceUsd\|\"USD\"" app components lib ../indexer/src/probets --include=*.ts --include=*.tsx --include=*.mts`
Expected: no matches.

- [ ] **Step 4: Commit**

```bash
git add "frontend/app/[chain]/bet/admin/page.tsx" indexer/src/probets/closeAndVoid.ts
git commit -m "PROBETS: ops console and worker in ETH"
```

---

### Task 8: Runbook, configuration, and the switch-over

**Files:**
- Modify: `docs/probets-worker.md`

- [ ] **Step 1: Runbook**

In `docs/probets-worker.md`, add before the `## Alerts` heading:

````markdown
## ETH accounting (Plan 2a)

Every PROBETS amount is ETH. To switch an environment over:

1. Set the boost tokens in `frontend/.env.local` (STAG and BRACKETS on
   mainnet), then rebuild the frontend — the value is read at build time:

   ```
   NEXT_PUBLIC_PROBETS_BOOST_TOKENS=0xcC142366735c882F7885d3c747db99e45E13E453,0x5E453647539D4DD766D7C4c3D6CE589900D39415
   ```

2. Run `indexer/migrations/2026-10-02-probets-eth.sql` in the Supabase SQL
   editor. It refuses to run if any USD money exists.
3. Immediately rebuild and restart the frontend, and restart the worker — the
   old build reads the USD columns the migration renames:

   ```bash
   cd ~/hoodxchange && git pull && cd frontend && npm run build && pm2 restart hoodxchange && pm2 restart hoodxchange-probets
   ```

Token deposits (anything but ETH or WETH) wait as "pending conversion" in the
ops console (Custody → Deposits waiting to become ETH). Sell each from the
PROBETS wallet, then record the ETH the sale returned; the depositor is
credited exactly that.
````

- [ ] **Step 2: Commit and push**

```bash
git add docs/probets-worker.md
git commit -m "PROBETS: runbook for the ETH switch-over"
git push origin main
```

- [ ] **Step 3: Switch production over (operator)**

Follow the runbook section above, in order: env var, migration, rebuild/restart.

Expected:
- `pm2 logs hoodxchange-probets --lines 20` shows ticks and no `tick failed`.
- `/4663/bet` loads; balance shows `0 ETH`; the market cards show pots in ETH.

- [ ] **Step 4: End-to-end smoke test with a small real amount (operator, admin wallet)**

1. Deposit 0.002 ETH from the bet page. Expected: "Credited 0.002 ETH."; balance 0.002 ETH; the deposit appears under "Your deposits" as credited.
2. Deposit a small amount of a launched token with ≥ $20,000 liquidity. Expected: "… received — it is being converted to ETH"; it appears in the console under "Deposits waiting to become ETH".
3. Sell that token for ETH from the PROBETS wallet; record the ETH received and the swap hash. Expected: the deposit moves to "Credited X ETH"; the balance rises by exactly X.
4. Place a 0.001 ETH bet on an open market. Expected: balance drops by 0.001; the market's pot shows 0.001 ETH.
5. Request a withdrawal of 0.004 ETH (above the $10 minimum at current prices) or adjust to the minimum. Expected: it appears in the console's payout queue as an ETH amount; mark it paid after sending exactly that ETH.
6. Console Custody: "ETH held" ≥ "Owed to players" + "Platform fees"; no shortfall.
