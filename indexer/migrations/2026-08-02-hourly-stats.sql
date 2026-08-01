-- Same idea as daily_stats (see 2026-08-01-daily-stats.sql) but for the
-- analytics modal's "daily" (last 24h) view, which was the one tier still
-- doing a live, unbounded-until-50k paginated scan of swaps/launches with
-- all aggregation done client-side in the browser on every modal open —
-- see frontend/hooks/useLaunchpadAnalytics.ts's old fetchDaily(). That was
-- the remaining source of slow loads once monthly/all-time were already
-- served from daily_stats.
--
-- Written by the indexer (service-role key, bypasses RLS) on a timer — see
-- indexer/src/hourlyStats.ts. Only ever refreshes the current + previous
-- UTC hour going forward (a rolling window, not full history); rows older
-- than ~2 days are irrelevant to the 24h view and pruned by the same job so
-- this table doesn't grow unbounded.
create table if not exists public.hourly_stats (
  chain_id bigint not null references public.chains(id),
  hour timestamptz not null,
  volume_weth numeric not null default 0,
  trades integer not null default 0,
  launches integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (chain_id, hour)
);

-- security definer + explicit search_path, same pattern as get_daily_stats —
-- lets the anon role read this without needing a direct RLS policy.
create or replace function public.get_hourly_stats(p_chain_id bigint, p_since timestamptz)
returns table(hour timestamptz, volume_weth numeric, trades integer, launches integer)
language sql
stable
security definer
set search_path = public
as $function$
  select hour, volume_weth, trades, launches
  from public.hourly_stats
  where chain_id = p_chain_id and hour >= p_since
  order by hour asc;
$function$;
