-- Fixes a real bug: the frontend's "Graduated" status (main page badges,
-- MarketCapBar, docs/FAQ language) was computed LIVE off the pool's CURRENT
-- WETH balance (hooks/useEthCollected.ts's own comment: "buys add to it,
-- sells subtract from it") — meaning a token that legitimately crossed
-- GRADUATION_ETH_THRESHOLD could flip back to "graduating" or even "new"
-- later if net sells pulled the live balance back down. Graduation is
-- supposed to be a one-way, permanent milestone (the docs already describe
-- it as one: "no separate migration step", "graduated just means the curve
-- has progressed far enough") — this column makes that actually true by
-- persisting the fact the moment it's ever observed, instead of re-deriving
-- it from a number that can legitimately decrease.
alter table public.launches add column if not exists graduated boolean not null default false;
alter table public.launches add column if not exists graduated_at timestamptz;
-- Running net WETH balance, tracked incrementally from swap deltas (see
-- indexer.ts section 3) rather than re-read from chain each time — internal
-- bookkeeping only, not the same thing frontend/hooks/useEthCollected.ts
-- shows (that's still a live, reversible on-chain read for the market-cap
-- display itself; this column exists purely to detect the FIRST time that
-- live number ever crossed the threshold, and never forget it).
alter table public.launches add column if not exists eth_collected_running numeric not null default 0;

create index if not exists launches_graduated_idx on public.launches (graduated);

-- Idempotency ledger for apply_graduation_tracking below — same
-- (tx_hash, log_index) dedup pattern as apply_token_transfer/apply_stake_delta.
create table if not exists public.graduation_tracking_events (
  tx_hash text not null,
  log_index bigint not null,
  primary key (tx_hash, log_index)
);

create or replace function public.apply_graduation_tracking(
  p_launch_id bigint,
  p_weth_delta numeric,
  p_threshold numeric,
  p_tx_hash text,
  p_log_index bigint
) returns void
language plpgsql
as $function$
declare
  v_rows int;
  v_new_total numeric;
  v_already_graduated boolean;
begin
  insert into public.graduation_tracking_events (tx_hash, log_index)
  values (p_tx_hash, p_log_index)
  on conflict (tx_hash, log_index) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return; -- already applied
  end if;

  update public.launches
  set eth_collected_running = eth_collected_running + p_weth_delta
  where id = p_launch_id
  returning eth_collected_running, graduated into v_new_total, v_already_graduated;

  if not v_already_graduated and v_new_total >= p_threshold then
    update public.launches
    set graduated = true, graduated_at = now()
    where id = p_launch_id;
  end if;
end;
$function$;
