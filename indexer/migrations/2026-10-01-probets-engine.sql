-- PROBETS engine: what the worker in indexer/src/probets/ needs.
--
-- See docs/superpowers/specs/2026-10-01-probets-automation-design.md.
-- Safe to re-run: every statement is idempotent.

-- Rankings decide which college games open automatically; the sportsbook
-- line is shown beside the pool odds as a reference and never used to pay.
alter table public.probets_events
  add column if not exists home_rank int,
  add column if not exists away_rank int,
  add column if not exists line_provider text,
  add column if not exists home_moneyline int,
  add column if not exists away_moneyline int,
  add column if not exists spread numeric,
  add column if not exists over_under numeric,
  add column if not exists line_read_at timestamptz;

-- One match-winner market per game. The worker opens them automatically and
-- an operator can still open one by hand; whichever comes second is refused
-- here instead of producing two pools for the same question.
create unique index if not exists probets_markets_one_moneyline_per_event
  on public.probets_markets (event_row_id)
  where kind = 'moneyline' and event_row_id is not null;

-- When the 80% rule was checked for a market at its close. A closed market
-- cannot be settled until this is set, so a skew check that failed — a read
-- error, a crash between closing and checking — is retried on the next tick
-- instead of being skipped and the market paid out as if it had passed.
alter table public.probets_markets
  add column if not exists skew_checked_at timestamptz;

-- When a game moves earlier than its market thought, bets placed after the
-- real close are refunded in full. They were placed in good faith, but on a
-- game that was about to start — the same reason betting closes 30 minutes
-- before kickoff in the first place.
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
       set status = 'refunded', payout_usd = v_bet.stake_usd, fee_usd = 0, settled_at = now()
     where id = v_bet.id;

    perform public.apply_probets_ledger(
      v_bet.wallet_address, 'USD', v_bet.stake_usd, 'refund', v_bet.id, null, null,
      format('placed after the corrected close of market %s', p_market_id)
    );
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- What the worker last did, for the ops console, and how long the ESPN feed
-- has been failing (null while it works).
alter table public.probets_sync_state
  add column if not exists last_report jsonb,
  add column if not exists feed_failing_since timestamptz;

-- Alerts already sent, so a condition that persists alerts once, not every
-- minute.
create table if not exists public.probets_alerts (
  key text primary key,
  message text not null,
  sent_at timestamptz not null default now()
);
alter table public.probets_alerts disable row level security;
revoke all on public.probets_alerts from anon, authenticated;

-- Correct a game market's close in one transaction, under the same row lock
-- place_probets_bet takes, so no bet can land between the check and the move.
-- Later only while the market has no bets; earlier always; when the corrected
-- close has already passed, bets placed after it are refunded in the same
-- transaction.
create or replace function public.correct_probets_close(
  p_market_id bigint,
  p_closes_at timestamptz
) returns jsonb
language plpgsql
as $$
declare
  v_market public.probets_markets%rowtype;
  v_has_bets boolean;
  v_refunded int := 0;
begin
  select * into v_market from public.probets_markets where id = p_market_id for update;
  if not found or v_market.status <> 'open' or v_market.closes_at = p_closes_at then
    return jsonb_build_object('moved', false, 'refunded', 0);
  end if;

  if p_closes_at > v_market.closes_at then
    select exists (select 1 from public.probets_bets where market_id = p_market_id) into v_has_bets;
    if v_has_bets then
      return jsonb_build_object('moved', false, 'refunded', 0);
    end if;
  end if;

  update public.probets_markets set closes_at = p_closes_at where id = p_market_id;

  if p_closes_at <= now() then
    v_refunded := public.refund_probets_late_bets(p_market_id, p_closes_at);
  end if;

  return jsonb_build_object('moved', true, 'refunded', v_refunded);
end;
$$;

-- The retry for anything the correction above did not finish: every open bet
-- placed after its market's close is refunded. place_probets_bet refuses bets
-- after closes_at, so the only way such a bet exists is a close that moved
-- earlier — which makes this safe to run on every tick.
create or replace function public.refund_probets_bets_after_close()
returns int
language plpgsql
as $$
declare
  v_market record;
  v_total int := 0;
begin
  for v_market in
    select distinct m.id, m.closes_at
      from public.probets_markets m
      join public.probets_bets b on b.market_id = m.id
     where b.status = 'open'
       and b.placed_at > m.closes_at
       and m.status in ('open', 'closed')
  loop
    v_total := v_total + public.refund_probets_late_bets(v_market.id, v_market.closes_at);
  end loop;
  return v_total;
end;
$$;

-- A market and its outcomes in one transaction: a market with no outcomes can
-- be neither bet on nor settled, and must never exist. Raises unique_violation
-- (23505) when the game already has a match-winner market.
create or replace function public.open_probets_market(
  p_event_row_id bigint,
  p_kind text,
  p_question text,
  p_subject jsonb,
  p_closes_at timestamptz,
  p_created_by text,
  p_outcomes jsonb
) returns bigint
language plpgsql
as $$
declare
  v_id bigint;
  v_outcome jsonb;
begin
  if jsonb_array_length(coalesce(p_outcomes, '[]'::jsonb)) < 2 then
    raise exception 'probets: a market needs at least two outcomes';
  end if;

  insert into public.probets_markets (event_row_id, kind, question, subject, closes_at, created_by)
  values (p_event_row_id, p_kind, p_question, p_subject, p_closes_at, p_created_by)
  returning id into v_id;

  for v_outcome in select * from jsonb_array_elements(p_outcomes)
  loop
    insert into public.probets_outcomes (market_id, label, resolver, sort_order)
    values (v_id, v_outcome->>'label', v_outcome->'resolver', coalesce((v_outcome->>'sort_order')::int, 0));
  end loop;

  return v_id;
end;
$$;

-- These move money or create markets; only the service role (the worker and
-- the API routes) may call them. PostgREST would otherwise expose them to
-- anyone holding the public anon key.
revoke all on function public.refund_probets_late_bets(bigint, timestamptz) from public, anon, authenticated;
revoke all on function public.correct_probets_close(bigint, timestamptz) from public, anon, authenticated;
revoke all on function public.refund_probets_bets_after_close() from public, anon, authenticated;
revoke all on function public.open_probets_market(bigint, text, text, jsonb, timestamptz, text, jsonb) from public, anon, authenticated;
grant execute on function public.refund_probets_late_bets(bigint, timestamptz) to service_role;
grant execute on function public.correct_probets_close(bigint, timestamptz) to service_role;
grant execute on function public.refund_probets_bets_after_close() to service_role;
grant execute on function public.open_probets_market(bigint, text, text, jsonb, timestamptz, text, jsonb) to service_role;

-- Close a bond market the moment its answer is public: the token graduated.
-- Bets placed after the graduation are refunded — they were placed on an
-- answer anyone watching the chain could already see. The 80% check and
-- settlement then follow the normal path. Same row lock as place_probets_bet.
create or replace function public.close_probets_market_early(
  p_market_id bigint,
  p_cutoff timestamptz
) returns int
language plpgsql
as $$
declare
  v_market public.probets_markets%rowtype;
begin
  select * into v_market from public.probets_markets where id = p_market_id for update;
  if not found or v_market.status <> 'open' then
    return 0;
  end if;

  update public.probets_markets
     set status = 'closed', closes_at = least(v_market.closes_at, now())
   where id = p_market_id;

  return public.refund_probets_late_bets(p_market_id, p_cutoff);
end;
$$;

-- What the public anon key may do with PROBETS: read fixtures, markets,
-- outcomes and bets for display, and nothing else. This deployment grants anon
-- ALL on new tables by default (see 2026-08-15-probets-lock-down-reads.sql),
-- which until now let anyone holding the public key rewrite a final score or a
-- market — and the worker would have paid on it. Every write goes through the
-- service role (the API routes and the worker).
revoke insert, update, delete, truncate on
  public.probets_events,
  public.probets_markets,
  public.probets_outcomes,
  public.probets_bets,
  public.probets_sync_state
from anon, authenticated;

-- The worker's run report carries raw error text; only the admin route reads it.
revoke select on public.probets_sync_state from anon, authenticated;

grant all on
  public.probets_events,
  public.probets_markets,
  public.probets_outcomes,
  public.probets_bets,
  public.probets_sync_state
to service_role;

-- Every PROBETS function — settlement, bets, ledger, withdrawals, refunds —
-- callable by the service role only. Postgres grants EXECUTE to PUBLIC by
-- default, which PostgREST then exposes as an RPC to the anon key.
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
