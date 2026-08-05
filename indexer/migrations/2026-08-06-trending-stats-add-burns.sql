-- Extends get_launch_trending_stats (2026-08-05-launch-trending-stats.sql)
-- with a burnt-token total per launch — needed for the project leaderboard's
-- 4-column display (ATH / volume / holders / burnt) and the builder
-- leaderboard's cumulative totals across all of a creator's launches.
-- Same function name/signature contract, just one more output column —
-- every existing caller (KotH scoring) already reads fields by name off the
-- returned rows so this is additive/non-breaking for them. Postgres won't
-- let CREATE OR REPLACE change the OUT-parameter row type though (adding a
-- column counts as a different return type), so the old version has to be
-- dropped first.
drop function if exists public.get_launch_trending_stats(bigint);

create function public.get_launch_trending_stats(p_chain_id bigint)
returns table(
  launch_id bigint,
  total_volume_weth numeric,
  total_trades integer,
  ath_mcap_eth numeric,
  holder_count integer,
  total_burned_wei numeric
)
language sql
stable
security definer
set search_path = public
as $function$
  select
    l.id as launch_id,
    coalesce(c.total_volume_weth, 0) as total_volume_weth,
    coalesce(c.total_trades, 0)::integer as total_trades,
    coalesce(c.ath_mcap_eth, 0) as ath_mcap_eth,
    coalesce(h.holder_count, 0)::integer as holder_count,
    coalesce(b.total_burned_wei, 0) as total_burned_wei
  from public.launches l
  left join (
    select
      launch_id,
      sum(volume_weth) as total_volume_weth,
      sum(trade_count) as total_trades,
      max(high) as ath_mcap_eth
    from public.candles
    where interval = '1d'
    group by launch_id
  ) c on c.launch_id = l.id
  left join (
    select launch_id, count(*) as holder_count
    from public.token_balances
    where balance > 0
    group by launch_id
  ) h on h.launch_id = l.id
  left join (
    select launch_id, sum(amount) as total_burned_wei
    from public.token_burns
    group by launch_id
  ) b on b.launch_id = l.id
  where l.chain_id = p_chain_id;
$function$;
