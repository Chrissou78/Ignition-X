-- Precomputed OHLC candles per launch, per fixed interval — replaces the
-- token page's PriceChart client-side bucketing of raw swap rows (capped at
-- 5000 most-recent via lib/api.ts's getToken(), and re-bucketed into
-- variable-width candles in the browser on every load). That approach
-- couldn't show more than ~1 day of real depth without a slow unbounded
-- re-fetch, and produced odd-looking synthetic "flat" candles to fill gaps.
-- This table is written incrementally by the indexer as swaps come in (see
-- indexer/src/candles.ts) and backfilled once by backfillCandles.ts —
-- same precompute-then-serve pattern as daily_stats/hourly_stats.
--
-- open/high/low/close store the pool's implied MARKET CAP IN ETH
-- (price-per-token-in-ETH * PROJECT_SUPPLY, a fixed constant) rather than a
-- raw per-token price or a USD figure — PROJECT_SUPPLY is a constant scalar,
-- so the frontend gets USD by multiplying by the CURRENT live ETH/USD rate
-- at render time, instead of baking a since-changed historical rate into
-- every candle. volume_weth/trade_count exclude PlatformFeeRouterV2's
-- in-kind fee-liquidation swaps (not real trades) from volume/count, but
-- NOT from open/high/low/close — the pool's tick still moves on those, so
-- excluding them from price would create incorrect gaps in the OHLC series.
create table if not exists public.candles (
  chain_id bigint not null references public.chains(id),
  launch_id bigint not null references public.launches(id),
  interval text not null check (interval in ('1m','5m','15m','1h','4h','1d')),
  bucket_start timestamptz not null,
  open numeric not null,
  high numeric not null,
  low numeric not null,
  close numeric not null,
  volume_weth numeric not null default 0,
  trade_count integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (launch_id, interval, bucket_start)
);
create index if not exists idx_candles_lookup on public.candles (launch_id, interval, bucket_start);

-- No RLS here, matching swaps/launches (readable directly via the anon key
-- today) rather than daily_stats/hourly_stats's security-definer-RPC
-- approach — the frontend needs flexible range/limit queries on this table,
-- not a single fixed shape, so a plain SELECT grant fits better than a
-- rigid RPC signature.
grant select on public.candles to anon, authenticated;

-- Atomic insert-or-merge for one (launch, interval, bucket) — on first
-- trade in a bucket the whole OHLC opens at p_price; every trade after
-- that only ever widens high/low and moves close, same math a candle merge
-- always is. security definer only matters for consistency with this
-- codebase's other RPCs — as with apply_token_transfer, only ever called
-- with the indexer's own service-role key, which bypasses grants anyway.
create or replace function public.upsert_candle(
  p_chain_id bigint,
  p_launch_id bigint,
  p_interval text,
  p_bucket_start timestamptz,
  p_price numeric,
  p_volume_weth numeric,
  p_trade_count_delta integer
) returns void
language sql
security definer
set search_path = public
as $function$
  insert into public.candles (chain_id, launch_id, interval, bucket_start, open, high, low, close, volume_weth, trade_count, updated_at)
  values (p_chain_id, p_launch_id, p_interval, p_bucket_start, p_price, p_price, p_price, p_price, p_volume_weth, p_trade_count_delta, now())
  on conflict (launch_id, interval, bucket_start) do update set
    high = greatest(public.candles.high, excluded.high),
    low = least(public.candles.low, excluded.low),
    close = excluded.close,
    volume_weth = public.candles.volume_weth + excluded.volume_weth,
    trade_count = public.candles.trade_count + excluded.trade_count,
    updated_at = now();
$function$;
