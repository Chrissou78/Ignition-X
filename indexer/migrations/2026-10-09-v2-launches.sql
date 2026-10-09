-- Ignition X V2 launches (Uniswap V4 launchpad), recorded beside V1 in the same database.
--
-- Purely additive: every V1 row, query and writer keeps working untouched.
-- V2 rows are marked launches.version = 2. A V4 pool has no pool contract and
-- no position NFT, so the three columns that only make sense for V1
-- (position_id, nft_token_id, pool_address) become nullable, and a V2 row is
-- instead identified by its V4 pool id (launches_v2_has_pool_id requires one,
-- and launches_chain_pool_id_key keeps it unique per chain). The V2 launch
-- terms (pair currency, tick range, creator tax, destinations, stealth window,
-- whitelist, first buy) live in new nullable columns; swaps and staking reward
-- events gain the per-swap fee split, snipe tax and reward currency V2 emits.
--
-- get_token_holders is replaced with the same signature (and the same
-- SECURITY DEFINER / search_path settings, so its grants and callers are
-- unchanged). A V2 launch has no pool contract to exclude, so it excludes
-- the PoolManager (which custodies every V4 pool's tokens) and the launch's
-- own staking pool instead; a V1 launch behaves exactly as before.
-- swaps.pool_address also becomes nullable: a V2 swap is identified by pool_id.
-- indexer_skipped_ranges records any block range the live indexer gave up on
-- for V2 (so V1 kept going), until the V2 backfill heals it.
-- get_wallet_holdings, get_24h_baseline_ticks and apply_graduation_tracking
-- need no change: they only read launch_id, tick and caller-supplied deltas.
-- Run it twice and nothing happens the second time. It sets a 5 second lock
-- timeout, so if it cannot get its table locks it fails and rolls back whole;
-- that is safe, simply run it again later.
--
-- To roll back (only once no V2 rows exist, or after deleting them):
--   begin;
--   drop table if exists public.indexer_skipped_ranges;
--   drop table if exists public.launch_whitelist;
--   drop index if exists public.launches_chain_pool_id_key;
--   alter table public.launches drop constraint if exists launches_v2_has_pool_id;
--   alter table public.launches
--     drop column if exists version, drop column if exists pool_id, drop column if exists pair_currency,
--     drop column if exists pair_symbol, drop column if exists pair_decimals, drop column if exists token_is_currency0,
--     drop column if exists tick_spacing, drop column if exists range_tick_lower, drop column if exists range_tick_upper,
--     drop column if exists oracle_mean_tick, drop column if exists creator_tax_bps, drop column if exists base_dest,
--     drop column if exists tax_dest, drop column if exists stealth_until, drop column if exists staking_pool_address,
--     drop column if exists creator_vault_address, drop column if exists first_buy_amount, drop column if exists first_buy_tokens_out;
--   alter table public.launches
--     alter column position_id set not null, alter column nft_token_id set not null, alter column pool_address set not null;
--   alter table public.swaps
--     drop column if exists pool_id, drop column if exists fee_platform, drop column if exists fee_base,
--     drop column if exists fee_tax, drop column if exists snipe_tax_tokens, drop column if exists volume_eth;
--   alter table public.swaps alter column pool_address set not null;
--   alter table public.staking_reward_events
--     drop column if exists reward_currency, drop column if exists reward_decimals, drop column if exists dest;
--   create or replace function public.get_token_holders(p_launch_id bigint, p_project_token_is_token0 boolean, p_limit integer default 20)
--   returns table(address text, balance numeric)
--   language sql stable security definer
--   set search_path to 'public'
--   as $fn$
--     select tb.wallet_address as address, tb.balance
--     from public.token_balances tb
--     join public.launches l on l.id = tb.launch_id
--     left join public.fee_locker_positions flp on flp.launch_id = l.id
--     where tb.launch_id = p_launch_id
--       and tb.balance > 0
--       and tb.wallet_address <> lower(l.pool_address)
--       and (flp.staking_pool_address is null or tb.wallet_address <> lower(flp.staking_pool_address))
--     order by tb.balance desc
--     limit p_limit;
--   $fn$;
--   notify pgrst, 'reload schema';
--   commit;
-- (The set not null statements fail while any V2 launch or swap row has nulls there; delete those rows first.)

begin;
-- Fail fast rather than queue behind a long transaction and block every reader of launches, swaps and staking_reward_events.
set local lock_timeout = '5s';

alter table public.launches
  alter column position_id drop not null,
  alter column nft_token_id drop not null,
  alter column pool_address drop not null;

alter table public.launches
  add column if not exists version smallint not null default 1,
  add column if not exists pool_id text,
  add column if not exists pair_currency text,
  add column if not exists pair_symbol text,
  add column if not exists pair_decimals smallint,
  add column if not exists token_is_currency0 boolean,
  add column if not exists tick_spacing integer,
  add column if not exists range_tick_lower integer,
  add column if not exists range_tick_upper integer,
  add column if not exists oracle_mean_tick integer,
  add column if not exists creator_tax_bps smallint,
  add column if not exists base_dest smallint,
  add column if not exists tax_dest smallint,
  add column if not exists stealth_until timestamptz,
  add column if not exists staking_pool_address text,
  add column if not exists creator_vault_address text,
  add column if not exists first_buy_amount text,
  add column if not exists first_buy_tokens_out text;

-- add constraint has no "if not exists", so drop-then-add keeps a rerun harmless.
alter table public.launches drop constraint if exists launches_v2_has_pool_id;
alter table public.launches
  add constraint launches_v2_has_pool_id check (version = 1 or pool_id is not null);

create unique index if not exists launches_chain_pool_id_key
  on public.launches (chain_id, pool_id) where pool_id is not null;

-- Wallets allowed to buy during a launch's stealth window (at most ten per launch, enforced by the contract).
create table if not exists public.launch_whitelist (
  launch_id bigint not null references public.launches (id),
  wallet text not null,
  primary key (launch_id, wallet)
);
alter table public.launch_whitelist enable row level security;
drop policy if exists "public read" on public.launch_whitelist;
create policy "public read" on public.launch_whitelist for select using (true);
revoke all on public.launch_whitelist from anon, authenticated;
grant select on public.launch_whitelist to anon, authenticated;
grant all on public.launch_whitelist to service_role;

alter table public.swaps alter column pool_address drop not null;

alter table public.swaps
  add column if not exists pool_id text,
  add column if not exists fee_platform text,
  add column if not exists fee_base text,
  add column if not exists fee_tax text,
  add column if not exists snipe_tax_tokens text,
  add column if not exists volume_eth numeric;

alter table public.staking_reward_events
  add column if not exists reward_currency text,
  add column if not exists reward_decimals smallint,
  add column if not exists dest smallint;

-- Same signature, language, volatility and SECURITY DEFINER / search_path as before, so existing grants and callers keep working.
create or replace function public.get_token_holders(p_launch_id bigint, p_project_token_is_token0 boolean, p_limit integer default 20)
returns table(address text, balance numeric)
language sql stable security definer
set search_path to 'public'
as $$
  select tb.wallet_address as address, tb.balance
  from public.token_balances tb
  join public.launches l on l.id = tb.launch_id
  left join public.fee_locker_positions flp on flp.launch_id = l.id
  where tb.launch_id = p_launch_id
    and tb.balance > 0
    and (l.pool_address is null or tb.wallet_address <> lower(l.pool_address))
    and (l.version = 1 or tb.wallet_address <> '0x8366a39cc670b4001a1121b8f6a443a643e40951')
    and (l.staking_pool_address is null or tb.wallet_address <> lower(l.staking_pool_address))
    and (flp.staking_pool_address is null or tb.wallet_address <> lower(flp.staking_pool_address))
  order by tb.balance desc
  limit p_limit;
$$;

-- Block ranges the live indexer gave up on for one component (today only 'v2') after its failures
-- persisted, so V1 could keep indexing. One row per give-up; scripts/backfill-v2.ts --apply sets healed_at
-- on every row its range covers. Operator-only: the indexer writes it with the service role, and nobody
-- else may read or write it (row level security on, no policy, no grants to anon or authenticated).
create table if not exists public.indexer_skipped_ranges (
  id bigserial primary key,
  chain_id bigint not null,
  from_block bigint not null,
  to_block bigint not null,
  component text not null,
  error text not null,
  created_at timestamptz not null default now(),
  healed_at timestamptz
);
alter table public.indexer_skipped_ranges enable row level security;
revoke all on public.indexer_skipped_ranges from anon, authenticated;
revoke all on sequence public.indexer_skipped_ranges_id_seq from anon, authenticated;
grant all on public.indexer_skipped_ranges to service_role;
grant usage, select on sequence public.indexer_skipped_ranges_id_seq to service_role;

notify pgrst, 'reload schema';

commit;
