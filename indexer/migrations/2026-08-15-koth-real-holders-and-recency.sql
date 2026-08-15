-- KotH scoring: count real holders, and make the crown reflect this week.
--
-- Two problems, both visible in live data on 2026-08-15.
--
-- 1. holder_count counted every wallet with a balance above zero, with no
--    size floor. STAG showed 41,041 holders against BRACKETS' 329 — but a
--    floor of one millionth of supply collapses STAG to 122 and leaves
--    BRACKETS at 67. Measured across every launch on the chain:
--
--      symbol      any  >=1e-6 of supply
--      STAG      41041      122
--      TROLLCAT    975        5
--      DBTS       3109       75
--      BRACKETS    329       67
--
--    In other words STAG's entire lead was wallets holding dust — 41,041 of
--    them together held about 0.02% of the supply. Because the score
--    normalises each metric against the platform's current maximum, that one
--    number saturated at 1.000 and pushed every other project to ~0.008,
--    which decided the crown on its own: BRACKETS leads on volume AND
--    all-time-high market cap and was still second.
--
--    A relative floor (of supply, not a fixed token count) is what makes this
--    comparable across launches with different supplies. One millionth of
--    supply is roughly a dollar's worth at a $1m market cap — low enough that
--    a genuine small buyer still counts, high enough that an airdrop to
--    thousands of empty wallets does not.
--
-- 2. Every input was lifetime-cumulative, so KotH meant "biggest ever" and a
--    new launch could essentially never take the crown. Seven-day volume and
--    trades are added here so half the score can reflect what is actually
--    trading now.
--
-- Same additive-column pattern as 2026-08-06-trending-stats-add-burns.sql:
-- Postgres will not let CREATE OR REPLACE change an OUT-parameter row type,
-- so the old function is dropped first. Every caller reads fields by name.
drop function if exists public.get_launch_trending_stats(bigint);

create function public.get_launch_trending_stats(p_chain_id bigint)
returns table(
  launch_id bigint,
  total_volume_weth numeric,
  total_trades integer,
  ath_mcap_eth numeric,
  holder_count integer,
  total_burned_wei numeric,
  volume_7d_weth numeric,
  trades_7d integer
)
language sql
stable
security definer
set search_path = public
as $function$
  with supply as (
    -- The indexer's own ledger total, not the token's declared supply: it is
    -- what the holder balances are actually drawn from, so a floor derived
    -- from it can never exceed the sum of the balances being filtered.
    select launch_id, sum(balance) as total
    from public.token_balances
    where balance > 0
    group by launch_id
  )
  select
    l.id as launch_id,
    coalesce(c.total_volume_weth, 0) as total_volume_weth,
    coalesce(c.total_trades, 0)::integer as total_trades,
    coalesce(c.ath_mcap_eth, 0) as ath_mcap_eth,
    coalesce(h.holder_count, 0)::integer as holder_count,
    coalesce(b.total_burned_wei, 0) as total_burned_wei,
    coalesce(r.volume_7d_weth, 0) as volume_7d_weth,
    coalesce(r.trades_7d, 0)::integer as trades_7d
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
    -- Seven whole days back from the start of today's bucket, so the window
    -- does not shrink and grow through the day the way "now() - 7 days"
    -- would against daily buckets.
    select
      launch_id,
      sum(volume_weth) as volume_7d_weth,
      sum(trade_count) as trades_7d
    from public.candles
    where interval = '1d'
      and bucket_start >= date_trunc('day', now()) - interval '7 days'
    group by launch_id
  ) r on r.launch_id = l.id
  left join (
    select tb.launch_id, count(*) as holder_count
    from public.token_balances tb
    join supply s on s.launch_id = tb.launch_id
    -- The floor that makes this a holder count rather than a wallet count.
    where tb.balance >= s.total * 0.000001
    group by tb.launch_id
  ) h on h.launch_id = l.id
  left join (
    select launch_id, sum(amount) as total_burned_wei
    from public.token_burns
    group by launch_id
  ) b on b.launch_id = l.id
  where l.chain_id = p_chain_id;
$function$;

notify pgrst, 'reload schema';
