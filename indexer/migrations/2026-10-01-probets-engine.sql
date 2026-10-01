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

notify pgrst, 'reload schema';
