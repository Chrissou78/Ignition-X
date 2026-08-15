-- PROBETS part 2: placing a bet, settling a market, and paying money out.
--
-- Everything here exists for one reason: money must never move in half.
-- Placing a bet is a debit AND a row; settling is dozens of credits AND a
-- status change. The Supabase JS client cannot wrap several statements in a
-- transaction, so each of those sequences is a single plpgsql function
-- instead. A crash halfway through then rolls the whole thing back rather
-- than leaving a user debited for a bet that does not exist, or a market
-- marked settled with half its winners unpaid.
--
-- The payout ARITHMETIC deliberately stays in TypeScript
-- (frontend/lib/probets/odds.ts, which has tests). Re-implementing it here
-- would give two versions that could drift. The function takes the computed
-- payouts and is responsible only for applying them atomically.

-- ---------------------------------------------------------------------------
-- Pool totals per outcome — the input to the odds. Refunded bets are excluded
-- because a voided bet never had a claim on the pot.
-- ---------------------------------------------------------------------------
create or replace view public.probets_market_pools as
select
  o.market_id,
  o.id as outcome_id,
  o.label,
  o.resolver,
  o.sort_order,
  coalesce(sum(b.stake_usd) filter (where b.status <> 'refunded'), 0) as stake_usd,
  count(b.id) filter (where b.status <> 'refunded') as bet_count
from public.probets_outcomes o
left join public.probets_bets b on b.outcome_id = o.id
group by o.id, o.market_id, o.label, o.resolver, o.sort_order;

-- ---------------------------------------------------------------------------
-- Withdrawals are a REQUEST QUEUE, not an automatic send.
--
-- The balance is debited the moment the request is made, so the same money
-- cannot also be bet while a payout is pending. The actual transfer is made
-- by a human from the custodial wallet and recorded here. A rejected request
-- credits the balance back through the ledger, never by editing the balance
-- directly.
-- ---------------------------------------------------------------------------
create table if not exists public.probets_withdrawals (
  id bigint generated always as identity primary key,
  wallet_address text not null,
  amount_usd numeric not null check (amount_usd > 0),
  -- What the user wants paying out in, and where. Address is echoed from the
  -- signed request rather than assumed to equal wallet_address.
  payout_asset text not null default 'ETH',
  payout_address text not null,
  status text not null default 'pending' check (status in ('pending', 'paid', 'rejected')),
  tx_hash text,
  note text,
  requested_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by text
);
create index if not exists probets_withdrawals_status_idx on public.probets_withdrawals (status, requested_at);
create index if not exists probets_withdrawals_wallet_idx on public.probets_withdrawals (lower(wallet_address));

alter table public.probets_withdrawals disable row level security;

-- ---------------------------------------------------------------------------
-- Place a bet: debit the balance and record the bet, or do neither.
-- ---------------------------------------------------------------------------
create or replace function public.place_probets_bet(
  p_wallet text,
  p_market_id bigint,
  p_outcome_id bigint,
  p_stake_usd numeric,
  p_token_address text,
  p_token_symbol text,
  p_token_amount numeric,
  p_token_usd_price numeric
) returns bigint
language plpgsql
as $$
declare
  v_market public.probets_markets%rowtype;
  v_balance numeric;
  v_bet_id bigint;
begin
  if p_stake_usd is null or p_stake_usd <= 0 then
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
   where lower(wallet_address) = lower(p_wallet) and asset = 'USD'
     for update;
  if coalesce(v_balance, 0) < p_stake_usd then
    raise exception 'probets: insufficient balance (have %, need %)', coalesce(v_balance, 0), p_stake_usd;
  end if;

  insert into public.probets_bets (
    market_id, outcome_id, wallet_address, token_address, token_symbol,
    token_amount, token_usd_price, stake_usd, status
  ) values (
    p_market_id, p_outcome_id, p_wallet, p_token_address, p_token_symbol,
    p_token_amount, p_token_usd_price, p_stake_usd, 'open'
  ) returning id into v_bet_id;

  perform public.apply_probets_ledger(
    p_wallet, 'USD', -p_stake_usd, 'bet', v_bet_id, null, null,
    format('bet %s on market %s', v_bet_id, p_market_id)
  );

  return v_bet_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Apply a settlement computed by lib/probets/odds.ts.
--
-- p_payouts is [{"bet_id":1,"payout_usd":705,"fee_usd":45}, ...]. Bets in the
-- market that are not in that list lost and are marked so. The platform's fee
-- is credited to the reserved PLATFORM row rather than vanishing, so the sum
-- of every balance still equals what the custodial wallet must be holding —
-- that identity is the whole point of the ledger.
--
-- p_winning_outcome_id null means the market was VOIDED: every bet is
-- refunded in full and no fee is taken.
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
  -- outside this transaction. If a bet landed in between — possible while a
  -- market is still open — it is missing from p_payouts and the catch-all
  -- "everything else lost" below would wrongly mark a winner as a loser. So
  -- the caller says how many open bets it saw, and a mismatch aborts rather
  -- than settling on a stale picture. The caller re-reads and tries again.
  select count(*) into v_open_now
    from public.probets_bets where market_id = p_market_id and status = 'open';
  if v_open_now <> p_expected_open_bets then
    raise exception 'probets: bets changed while settling market % (% open, expected %)',
      p_market_id, v_open_now, p_expected_open_bets;
  end if;

  -- A void refunds; a settlement with nobody on the winner also refunds, but
  -- the market itself did resolve. The two are recorded differently on
  -- purpose: one is "we cancelled it", the other is "it happened and no one
  -- had it".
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
           payout_usd = (v_row->>'payout_usd')::numeric,
           fee_usd = coalesce((v_row->>'fee_usd')::numeric, 0),
           settled_at = now()
     where id = v_bet.id;

    if (v_row->>'payout_usd')::numeric > 0 then
      perform public.apply_probets_ledger(
        v_bet.wallet_address, 'USD', (v_row->>'payout_usd')::numeric,
        case when v_status = 'won' then 'payout' else 'refund' end,
        v_bet.id, null, null,
        format('market %s settled', p_market_id)
      );
    end if;

    v_fee_total := v_fee_total + coalesce((v_row->>'fee_usd')::numeric, 0);
    v_paid := v_paid + 1;
  end loop;

  -- Everything still open in this market backed a losing outcome.
  update public.probets_bets
     set status = 'lost', payout_usd = 0, fee_usd = 0, settled_at = now()
   where market_id = p_market_id and status = 'open';

  if v_fee_total > 0 then
    perform public.apply_probets_ledger(
      'PLATFORM', 'USD', v_fee_total, 'fee', null, null, null,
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
-- Request a withdrawal: debit now, pay later. Debiting at request time is
-- what stops the same dollar being both queued for payout and staked on a
-- game while the payout is pending.
-- ---------------------------------------------------------------------------
create or replace function public.request_probets_withdrawal(
  p_wallet text,
  p_amount_usd numeric,
  p_payout_asset text,
  p_payout_address text
) returns bigint
language plpgsql
as $$
declare
  v_balance numeric;
  v_id bigint;
begin
  if p_amount_usd is null or p_amount_usd <= 0 then
    raise exception 'probets: withdrawal must be positive';
  end if;

  select amount into v_balance
    from public.probets_balances
   where lower(wallet_address) = lower(p_wallet) and asset = 'USD'
     for update;
  if coalesce(v_balance, 0) < p_amount_usd then
    raise exception 'probets: insufficient balance (have %, need %)', coalesce(v_balance, 0), p_amount_usd;
  end if;

  insert into public.probets_withdrawals (wallet_address, amount_usd, payout_asset, payout_address)
  values (p_wallet, p_amount_usd, p_payout_asset, p_payout_address)
  returning id into v_id;

  perform public.apply_probets_ledger(
    p_wallet, 'USD', -p_amount_usd, 'withdrawal', null, null, null,
    format('withdrawal request %s', v_id)
  );

  return v_id;
end;
$$;

-- Rejecting a queued withdrawal puts the money back through the ledger, so
-- the balance is still nothing but the sum of its entries.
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
    v_w.wallet_address, 'USD', v_w.amount_usd, 'refund', null, null, null,
    format('withdrawal %s rejected', p_id)
  );
end;
$$;

grant select on public.probets_market_pools to anon, authenticated;

notify pgrst, 'reload schema';
