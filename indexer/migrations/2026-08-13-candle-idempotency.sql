-- Candle volume was being counted more than once per swap.
--
-- The indexer commits its block cursor (chains.last_indexed_block) only at
-- the very END of a pass, after every section. Any throw before that — an RPC
-- 429 on getLogs, a Supabase hiccup, a PM2 restart — abandons the pass without
-- advancing the cursor, so the next pass re-reads the SAME block range.
--
-- Every other write in that pass survives a re-read: swaps upsert on
-- (tx_hash, log_index), apply_token_transfer and apply_stake_delta each keep
-- their own processed-event key. upsert_candle was the one write with no key
-- at all — it is unconditionally additive:
--
--     volume_weth = candles.volume_weth + excluded.volume_weth
--
-- so every retry added the same swap's volume again. Measured on launch 17
-- (Pnut) over 24h: 198 swap rows, all distinct, totalling 7.67 WETH, while the
-- 1h candles claimed 32.12 WETH (4.19x) and 767 trades against 195 real
-- (3.93x). The per-bucket multiplier varied (5.78, 3.37, 3.77, 3.32), which is
-- what re-reading different ranges a different number of times looks like —
-- not a fixed double-count.
--
-- Fix: give the candle write the same idempotency key everything else uses,
-- and apply all six intervals inside ONE function so a crash cannot leave a
-- swap counted in some granularities but not others. A Postgres function body
-- is a single transaction, so the claim and the six merges commit together.

create table if not exists public.candle_swap_events (
  tx_hash text not null,
  log_index bigint not null,
  primary key (tx_hash, log_index)
);

-- p_buckets is [{"interval": "1m", "bucket_start": "2026-08-13T00:00:00Z"}, ...]
-- — one entry per interval, computed by the caller, so the bucket maths stays
-- in one place (indexer/src/candles.ts) rather than being duplicated in SQL.
create or replace function public.apply_swap_to_candles(
  p_chain_id bigint,
  p_launch_id bigint,
  p_price numeric,
  p_volume_weth numeric,
  p_trade_count_delta integer,
  p_tx_hash text,
  p_log_index bigint,
  p_buckets jsonb
) returns boolean
language plpgsql
as $$
declare
  v_bucket jsonb;
begin
  -- Claim this swap. A row already present means a previous pass already
  -- folded it into the candles, so this is a re-read and must do nothing.
  insert into public.candle_swap_events (tx_hash, log_index)
  values (p_tx_hash, p_log_index)
  on conflict (tx_hash, log_index) do nothing;

  if not found then
    return false;
  end if;

  for v_bucket in select * from jsonb_array_elements(p_buckets)
  loop
    insert into public.candles (
      chain_id, launch_id, interval, bucket_start,
      open, high, low, close, volume_weth, trade_count, updated_at
    )
    values (
      p_chain_id, p_launch_id,
      v_bucket->>'interval', (v_bucket->>'bucket_start')::timestamptz,
      p_price, p_price, p_price, p_price,
      p_volume_weth, p_trade_count_delta, now()
    )
    on conflict (launch_id, interval, bucket_start) do update set
      high = greatest(public.candles.high, excluded.high),
      low = least(public.candles.low, excluded.low),
      close = excluded.close,
      volume_weth = public.candles.volume_weth + excluded.volume_weth,
      trade_count = public.candles.trade_count + excluded.trade_count,
      updated_at = now();
  end loop;

  return true;
end;
$$;

-- Backfilling the key for swaps already folded in is deliberately NOT done
-- here: the existing candle totals are wrong by an unknown per-bucket factor,
-- so marking those swaps as applied would freeze the inflation in place. The
-- repair is indexer/src/backfillCandles.ts, which recomputes every bucket from
-- the swaps table and REPLACES the rows; it also populates this table as it
-- goes, so live indexing picks up cleanly afterwards.

alter table public.candle_swap_events disable row level security;
grant select on public.candle_swap_events to anon, authenticated;

notify pgrst, 'reload schema';
