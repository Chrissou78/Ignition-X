-- The analytics modal's Monthly/All-time views were re-scanning the full
-- swaps/launches history client-side on every open (useLaunchpadAnalytics.ts
-- pages through raw rows with no server-side aggregation) — on any chain
-- with real trading history this is slow enough to read as "shows nothing"
-- rather than "still loading." Daily is unaffected (it's already a small,
-- recent window) and keeps reading live data directly; Monthly/All-time now
-- read this small, pre-aggregated table instead.
--
-- Written by the indexer (service-role key, bypasses RLS) on a timer —
-- see indexer/src/dailyStats.ts. Only ever refreshes "today" going forward,
-- so a past day's row is effectively frozen once its UTC day ends.
create table if not exists public.daily_stats (
  chain_id bigint not null references public.chains(id),
  day date not null,
  volume_weth numeric not null default 0,
  trades integer not null default 0,
  launches integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (chain_id, day)
);

-- security definer + explicit search_path, same pattern as
-- get_wallet_holdings — lets the anon role read this without needing a
-- direct RLS policy on the table itself.
create or replace function public.get_daily_stats(p_chain_id bigint, p_since date)
returns table(day date, volume_weth numeric, trades integer, launches integer)
language sql
stable
security definer
set search_path = public
as $function$
  select day, volume_weth, trades, launches
  from public.daily_stats
  where chain_id = p_chain_id and day >= p_since
  order by day asc;
$function$;
