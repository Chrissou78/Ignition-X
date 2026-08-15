-- PROBETS: a stake in the platform's own token counts for more.
--
-- A boosted bet takes a 1.5x slice when the winnings are divided. The pot is
-- NOT enlarged — settlement divides it by weight instead of by stake, so the
-- extra comes out of the other winners' share. See lib/probets/rules.ts and
-- the settleMarket tests, which pin exactly that: payouts plus fees still
-- equal the pot to the cent, and the unboosted winner is paid less than they
-- would have been.
--
-- The multiplier is frozen on the row at bet time. It must never be
-- recomputed at settlement: whether a wallet still holds the token an hour
-- later has nothing to do with what it was promised when it staked.

alter table public.probets_bets
  add column if not exists weight_multiplier numeric not null default 1
  check (weight_multiplier >= 1 and weight_multiplier <= 3);

comment on column public.probets_bets.weight_multiplier is
  'Share weight at settlement = stake_usd * this. 1 for an ordinary bet. Frozen at bet time.';

-- place_probets_bet gains a parameter. The old signature is dropped rather
-- than left as an overload — two functions with the same name and a
-- defaulted argument is exactly how a caller ends up silently hitting the
-- version that ignores the boost.
drop function if exists public.place_probets_bet(text, bigint, bigint, numeric, text, text, numeric, numeric);

create or replace function public.place_probets_bet(
  p_wallet text,
  p_market_id bigint,
  p_outcome_id bigint,
  p_stake_usd numeric,
  p_token_address text,
  p_token_symbol text,
  p_token_amount numeric,
  p_token_usd_price numeric,
  p_weight_multiplier numeric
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
    token_amount, token_usd_price, stake_usd, weight_multiplier, status
  ) values (
    p_market_id, p_outcome_id, p_wallet, p_token_address, p_token_symbol,
    p_token_amount, p_token_usd_price, p_stake_usd, coalesce(p_weight_multiplier, 1), 'open'
  ) returning id into v_bet_id;

  perform public.apply_probets_ledger(
    p_wallet, 'USD', -p_stake_usd, 'bet', v_bet_id, null, null,
    format('bet %s on market %s', v_bet_id, p_market_id)
  );

  return v_bet_id;
end;
$$;

-- The pools view is unchanged on purpose: it reports what is STAKED on each
-- outcome, which is what the displayed odds are built from and what a bettor
-- can check against the bet list. Weighting it would show a pool bigger than
-- the money actually in it.

notify pgrst, 'reload schema';
