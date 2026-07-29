-- get_token_holders()/get_wallet_holdings() previously reconstructed balances
-- by summing swap deltas from the `swaps` table. That has no visibility into
-- plain wallet-to-wallet transfers, staking deposits/withdrawals, or disperse
-- sends — all of which move real tokens outside of a DEX swap. Any wallet
-- that staked, received a disperse, or was sent tokens directly showed a
-- silently wrong balance, not just a stale one.
--
-- This migration replaces that reconstruction with an exact ledger built
-- from every ERC20 Transfer event on each launched token (see indexer.ts's
-- "Transfers" section, and the one-time backfillTokenBalances.ts script for
-- populating history that predates this migration).

create table if not exists public.token_balances (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  launch_id bigint not null references public.launches(id),
  token_address text not null,
  wallet_address text not null,
  balance numeric not null default 0,
  updated_at timestamptz not null default now(),
  unique (launch_id, wallet_address)
);
create index if not exists idx_token_balances_launch on public.token_balances (launch_id);
create index if not exists idx_token_balances_wallet on public.token_balances (lower(wallet_address));

-- Every (tx_hash, log_index) transfer is recorded here before its delta is
-- applied, so reprocessing a block range (e.g. after a crash right before
-- the indexer's checkpoint advances) can never double-apply the same event.
create table if not exists public.token_transfer_events (
  tx_hash text not null,
  log_index bigint not null,
  primary key (tx_hash, log_index)
);

create or replace function public.apply_token_transfer(
  p_chain_id bigint,
  p_launch_id bigint,
  p_token_address text,
  p_from text,
  p_to text,
  p_value numeric,
  p_tx_hash text,
  p_log_index bigint
) returns void
language plpgsql
as $function$
declare
  v_rows int;
  v_zero constant text := '0x0000000000000000000000000000000000000000';
begin
  insert into public.token_transfer_events (tx_hash, log_index)
  values (p_tx_hash, p_log_index)
  on conflict (tx_hash, log_index) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return; -- already applied
  end if;

  if lower(p_from) <> v_zero then
    insert into public.token_balances (chain_id, launch_id, token_address, wallet_address, balance)
    values (p_chain_id, p_launch_id, p_token_address, lower(p_from), -p_value)
    on conflict (launch_id, wallet_address)
    do update set balance = token_balances.balance - p_value, updated_at = now();
  end if;

  if lower(p_to) <> v_zero then
    insert into public.token_balances (chain_id, launch_id, token_address, wallet_address, balance)
    values (p_chain_id, p_launch_id, p_token_address, lower(p_to), p_value)
    on conflict (launch_id, wallet_address)
    do update set balance = token_balances.balance + p_value, updated_at = now();
  end if;
end;
$function$;

-- Track each launch's own StakingPool address so holder queries can exclude
-- it — it legitimately custodies every staker's tokens collectively, and
-- showing it as a single "top holder" would misrepresent a broadly-held
-- token as one whale.
alter table public.fee_locker_positions add column if not exists staking_pool_address text;

create or replace function public.get_token_holders(
  p_launch_id bigint,
  p_project_token_is_token0 boolean, -- unused now (kept so existing call sites don't need updating)
  p_limit integer default 20
)
returns table(address text, balance numeric)
language sql
stable
as $function$
  select tb.wallet_address as address, tb.balance
  from public.token_balances tb
  join public.launches l on l.id = tb.launch_id
  left join public.fee_locker_positions flp on flp.launch_id = l.id
  where tb.launch_id = p_launch_id
    and tb.balance > 0
    and tb.wallet_address <> lower(l.pool_address)
    and (flp.staking_pool_address is null or tb.wallet_address <> lower(flp.staking_pool_address))
  order by tb.balance desc
  limit p_limit;
$function$;

create or replace function public.get_wallet_holdings(
  p_chain_id bigint,
  p_wallet text
)
returns table(launch_id bigint, token_address text, symbol text, name text, balance numeric)
language sql
stable
as $function$
  select l.id as launch_id, l.token_address, l.symbol, l.name, tb.balance
  from public.token_balances tb
  join public.launches l on l.id = tb.launch_id
  where l.chain_id = p_chain_id
    and tb.wallet_address = lower(p_wallet)
    and tb.balance > 0
  order by tb.balance desc;
$function$;
