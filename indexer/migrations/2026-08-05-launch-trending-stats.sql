-- Backs the KotH ("King of the Hood") trending score and the project
-- leaderboard — one aggregate RPC instead of computing volume/ATH/holders
-- per launch client-side across N separate queries. Reuses data this
-- session already built:
--   - total_volume_weth / total_trades / ath_mcap_eth: summed/maxed from
--     the 1d candles (migrations/2026-08-02-candles.sql) — one row per
--     calendar day since launch, so summing volume_weth across all of a
--     launch's 1d rows is its all-time volume, and MAX(high) across those
--     same rows is its all-time-high market cap (in ETH-market-cap terms,
--     same units candles already use — multiply by a live ETH/USD rate at
--     render time for a USD figure, same convention as the candles table).
--   - holder_count: a simple count of token_balances rows with a positive
--     balance for that launch (the same ledger table get_token_holders()
--     already reads from).
create or replace function public.get_launch_trending_stats(p_chain_id bigint)
returns table(
  launch_id bigint,
  total_volume_weth numeric,
  total_trades integer,
  ath_mcap_eth numeric,
  holder_count integer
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
    coalesce(h.holder_count, 0)::integer as holder_count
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
  where l.chain_id = p_chain_id;
$function$;
