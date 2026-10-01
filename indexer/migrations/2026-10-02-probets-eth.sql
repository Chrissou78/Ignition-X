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

begin;

-- A queued ACCESS EXCLUSIVE lock blocks every read of the pools while it
-- waits behind a long-running query; give up after 5s instead of stalling them.
set local lock_timeout = '5s';

-- The old build keeps running until the redeploy, so nothing may write money
-- between the check and the renames.
lock table public.probets_ledger, public.probets_bets, public.probets_withdrawals, public.probets_balances in access exclusive mode;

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

-- How much of the stake the boost tokens covered, in ETH. Holdings cover a
-- wallet's open bets once, not once per bet: a new bet is boosted only on the
-- cover its earlier open bets have not already used. Released when a bet
-- settles, because only status = 'open' bets count.
alter table public.probets_bets
  add column if not exists boost_cover_eth numeric not null default 0 check (boost_cover_eth >= 0);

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

-- One payout transaction closes one request: the same on-chain transfer can
-- never be recorded as the payment of two withdrawals.
create unique index if not exists probets_withdrawals_paid_tx_idx
  on public.probets_withdrawals (lower(tx_hash)) where status = 'paid';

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

-- One swap, one deposit: a conversion transaction can only ever be recorded
-- against a single deposit, so the same sale cannot be credited twice.
create unique index if not exists probets_deposits_conversion_tx_idx
  on public.probets_deposits (conversion_tx_hash) where conversion_tx_hash is not null;

alter table public.probets_deposits disable row level security;
revoke all on public.probets_deposits from anon, authenticated;
grant all on public.probets_deposits to service_role;

-- ---------------------------------------------------------------------------
-- The ledger, corrected. The original wrote the balance with an upsert
-- ("insert ... on conflict do update"). Postgres checks balances.amount >= 0
-- against the PROPOSED insert row before it looks for the conflict, so every
-- debit — a bet, a withdrawal request, a fee sweep — failed the constraint
-- even when the balance was funded. Nobody had bet yet, so it never showed.
-- Now: lock the row, read it, and add the delta to what was read.
--
-- The wallet is stored lowercase. The balance's unique key is the exact
-- string, so a checksummed and a lowercase spelling of one address would
-- otherwise get two balances. The reserved 'PLATFORM' account is not an
-- address and keeps its spelling.
-- ---------------------------------------------------------------------------
create or replace function public.apply_probets_ledger(
  p_wallet text,
  p_asset text,
  p_delta numeric,
  p_kind text,
  p_bet_id bigint,
  p_tx_hash text,
  p_log_index bigint,
  p_note text
) returns boolean
language plpgsql
as $$
declare
  v_wallet text;
  v_balance numeric;
begin
  v_wallet := case when p_wallet ~* '^0x[0-9a-f]{40}$' then lower(p_wallet) else p_wallet end;

  if p_tx_hash is not null then
    insert into public.probets_ledger (wallet_address, asset, delta, kind, bet_id, tx_hash, log_index, note)
    values (v_wallet, p_asset, p_delta, p_kind, p_bet_id, p_tx_hash, p_log_index, p_note)
    on conflict (tx_hash, log_index) do nothing;
    if not found then
      return false;
    end if;
  else
    insert into public.probets_ledger (wallet_address, asset, delta, kind, bet_id, tx_hash, log_index, note)
    values (v_wallet, p_asset, p_delta, p_kind, p_bet_id, null, null, p_note);
  end if;

  select amount into v_balance
    from public.probets_balances
   where wallet_address = v_wallet and asset = p_asset
     for update;

  if found then
    if v_balance + p_delta < 0 then
      raise exception 'probets: ledger entry would overdraw %, balance would be %', v_wallet, v_balance + p_delta;
    end if;
    update public.probets_balances
       set amount = v_balance + p_delta, updated_at = now()
     where wallet_address = v_wallet and asset = p_asset;
  else
    if p_delta < 0 then
      raise exception 'probets: ledger entry would overdraw %, balance would be %', v_wallet, p_delta;
    end if;
    -- Two first credits can race for the same new row; the conflict clause
    -- adds to whichever got there first. Safe because delta is not negative
    -- on this path.
    insert into public.probets_balances (wallet_address, asset, amount, updated_at)
    values (v_wallet, p_asset, p_delta, now())
    on conflict (wallet_address, asset) do update set
      amount = public.probets_balances.amount + excluded.amount,
      updated_at = now();
  end if;

  return true;
end;
$$;

-- Everything custody owes, in ETH, totalled in the database so no row limit
-- can cut it short. Staked ETH in open markets and queued withdrawals have
-- already left the players' balances but are still sitting in custody, still
-- owed.
create or replace function public.probets_custody_owed()
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'owed_to_players', coalesce((select sum(amount) from public.probets_balances where wallet_address <> 'PLATFORM' and asset = 'ETH'), 0),
    'platform_fees',   coalesce((select sum(amount) from public.probets_balances where wallet_address = 'PLATFORM' and asset = 'ETH'), 0),
    'open_stakes',     coalesce((select sum(stake_eth) from public.probets_bets where status = 'open'), 0),
    'pending_withdrawals', coalesce((select sum(amount_eth) from public.probets_withdrawals where status = 'pending'), 0)
  );
$$;

-- ---------------------------------------------------------------------------
-- Place a bet: debit ETH and record the bet, or do neither.
--
-- Boost holdings cover a wallet's open bets once, shared across them: a new
-- bet is boosted only by the unused portion of the wallet's boost-token
-- holdings. The boost weight is computed here from the holdings and used
-- open-bets cover, then stored on the bet and never changed. It is released
-- when the bet settles (only status = 'open' bets are counted as using cover).
-- ---------------------------------------------------------------------------
drop function if exists public.place_probets_bet(text, bigint, bigint, numeric, text, text, numeric, numeric, numeric);

create or replace function public.place_probets_bet(
  p_wallet text,
  p_market_id bigint,
  p_outcome_id bigint,
  p_stake_eth numeric,
  p_boost_holdings_eth numeric,
  p_boost_multiplier numeric
) returns jsonb
language plpgsql
as $$
declare
  v_market public.probets_markets%rowtype;
  v_balance numeric;
  v_bet_id bigint;
  v_used numeric;
  v_cover numeric;
  v_weight numeric;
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

  -- Cover already backing this wallet's open bets; only the rest is free.
  select coalesce(sum(boost_cover_eth), 0) into v_used
    from public.probets_bets
   where lower(wallet_address) = lower(p_wallet) and status = 'open';
  v_cover := least(p_stake_eth, greatest(0, coalesce(p_boost_holdings_eth, 0) - v_used));
  v_weight := round(1 + (coalesce(p_boost_multiplier, 1) - 1) * v_cover / p_stake_eth, 4);

  insert into public.probets_bets (market_id, outcome_id, wallet_address, stake_eth, boost_cover_eth, weight_multiplier, status)
  values (p_market_id, p_outcome_id, p_wallet, p_stake_eth, v_cover, v_weight, 'open')
  returning id into v_bet_id;

  perform public.apply_probets_ledger(
    p_wallet, 'ETH', -p_stake_eth, 'bet', v_bet_id, null, null,
    format('bet %s on market %s', v_bet_id, p_market_id)
  );

  return jsonb_build_object('bet_id', v_bet_id, 'weight_multiplier', v_weight, 'boost_cover_eth', v_cover);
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
  v_listed bigint;
  v_distinct bigint;
  v_malformed bigint;
  v_sum_payout numeric;
  v_sum_fee numeric;
  v_stake_total numeric;
  v_stray bigint;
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

  -- The identity this function exists to protect: what is paid out plus what
  -- is taken as fee equals what was staked, to the gwei. The caller computes
  -- the payouts; nothing below trusts them until they have been checked here,
  -- before any money moves.
  select count(*),
         count(distinct x.bet_id),
         count(*) filter (where x.bet_id is null or x.payout_eth is null
                             or x.payout_eth < 0 or coalesce(x.fee_eth, 0) < 0),
         coalesce(sum(x.payout_eth), 0),
         coalesce(sum(coalesce(x.fee_eth, 0)), 0)
    into v_listed, v_distinct, v_malformed, v_sum_payout, v_sum_fee
    from jsonb_to_recordset(coalesce(p_payouts, '[]'::jsonb))
         as x(bet_id bigint, payout_eth numeric, fee_eth numeric);
  if v_malformed > 0 then
    raise exception 'probets: every payout needs a bet_id and a payout_eth and fee_eth of zero or more';
  end if;
  if v_distinct <> v_listed then
    raise exception 'probets: a bet appears more than once in the payouts for market %', p_market_id;
  end if;

  select x.bet_id into v_stray
    from jsonb_to_recordset(coalesce(p_payouts, '[]'::jsonb))
         as x(bet_id bigint, payout_eth numeric, fee_eth numeric)
   where not exists (
     select 1 from public.probets_bets b
      where b.id = x.bet_id and b.market_id = p_market_id and b.status = 'open')
   limit 1;
  if found then
    raise exception 'probets: payout references bet % which is not an open bet of market %', v_stray, p_market_id;
  end if;

  select coalesce(sum(stake_eth), 0) into v_stake_total
    from public.probets_bets where market_id = p_market_id and status = 'open';

  if p_winning_outcome_id is null or p_refunded then
    -- A void or refund hands every stake back untouched: every open bet is
    -- listed, at exactly its stake, with no fee.
    if exists (
      select 1 from public.probets_bets b
       where b.market_id = p_market_id and b.status = 'open'
         and not exists (
           select 1 from jsonb_to_recordset(coalesce(p_payouts, '[]'::jsonb))
                  as x(bet_id bigint, payout_eth numeric, fee_eth numeric)
            where x.bet_id = b.id)
    ) then
      raise exception 'probets: a void or refund must list every open bet of market %', p_market_id;
    end if;
    if exists (
      select 1
        from jsonb_to_recordset(coalesce(p_payouts, '[]'::jsonb))
             as x(bet_id bigint, payout_eth numeric, fee_eth numeric)
        join public.probets_bets b on b.id = x.bet_id
       where x.payout_eth <> b.stake_eth or coalesce(x.fee_eth, 0) <> 0
    ) then
      raise exception 'probets: a void or refund must return each stake in full with no fee';
    end if;
  else
    if v_sum_payout + v_sum_fee <> v_stake_total then
      raise exception 'probets: payouts % + fees % do not add up to the % ETH staked on market %',
        v_sum_payout, v_sum_fee, v_stake_total, p_market_id;
    end if;
    if exists (
      select 1
        from jsonb_to_recordset(coalesce(p_payouts, '[]'::jsonb))
             as x(bet_id bigint, payout_eth numeric, fee_eth numeric)
        join public.probets_bets b on b.id = x.bet_id
       where b.outcome_id <> p_winning_outcome_id
    ) then
      raise exception 'probets: a payout is for a bet that is not on the winning outcome';
    end if;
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
  v_accrued numeric;
begin
  if p_eth_amount is null or p_eth_amount <= 0 then
    raise exception 'probets: sweep must be a positive amount';
  end if;

  -- Named check before the debit, so sweeping more than has accrued reads as
  -- exactly that rather than as a ledger overdraw.
  select coalesce(sum(amount), 0) into v_accrued
    from public.probets_balances where wallet_address = 'PLATFORM' and asset = 'ETH';
  if v_accrued < p_eth_amount then
    raise exception 'probets: sweep of % ETH exceeds the % ETH of fees accrued', p_eth_amount, v_accrued;
  end if;

  insert into public.probets_treasury_actions (kind, eth_amount, destination, tx_hash, operator, note)
  values ('fee_sweep', p_eth_amount, p_destination, p_tx_hash, p_operator, p_note)
  returning id into v_id;

  -- apply_probets_ledger returns false if (tx_hash, log_index) already exists,
  -- which would log a sweep without debiting PLATFORM. Raise loudly.
  if not public.apply_probets_ledger(
    'PLATFORM', 'ETH', -p_eth_amount, 'fee_sweep', null, p_tx_hash, -1,
    format('swept to %s', p_destination)
  ) then
    raise exception 'probets: fee sweep % was already recorded', p_tx_hash;
  end if;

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

  -- apply_probets_ledger returns false if (tx_hash, log_index) already exists,
  -- which would mark a deposit credited without moving any balance. Raise loudly.
  if not public.apply_probets_ledger(
    p_wallet, 'ETH', p_eth_amount, 'deposit', null, lower(p_tx_hash), p_log_index,
    format('deposit %s', v_id)
  ) then
    raise exception 'probets: deposit % was already credited', v_id;
  end if;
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
  v_other bigint;
begin
  if p_eth_amount is null or p_eth_amount <= 0 then
    raise exception 'probets: the conversion must return a positive amount of ETH';
  end if;
  if p_conversion_tx_hash is null or btrim(p_conversion_tx_hash) = '' then
    raise exception 'probets: a conversion needs the transaction hash of the swap';
  end if;
  if p_operator is null or btrim(p_operator) = '' then
    raise exception 'probets: a conversion needs the operator who made it';
  end if;

  -- The unique index backstops this; checking first gives a legible message.
  select id into v_other from public.probets_deposits
   where conversion_tx_hash = lower(btrim(p_conversion_tx_hash)) and id <> p_deposit_id;
  if found then
    raise exception 'probets: conversion % already credited deposit %', p_conversion_tx_hash, v_other;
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
         conversion_tx_hash = lower(btrim(p_conversion_tx_hash)),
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

commit;
