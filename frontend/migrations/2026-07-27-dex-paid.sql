-- Dexscreener "Enhanced Token Info" purchase flag.
--
-- Latched, never unset: paying for a token profile is a one-way, permanent
-- state, so once Dexscreener has confirmed it we persist it here and stop
-- hitting their API for that token entirely (see /api/dex-paid).
alter table launch_metadata
  add column if not exists dex_paid boolean not null default false;
