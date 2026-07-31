-- get_wallet_holdings() only ever looked at token_balances (a wallet's own
-- ERC20 balance). Staking moves tokens OUT of the wallet and into the
-- StakingPool contract via a normal Transfer, so a wallet that staked its
-- entire balance dropped to a balance of 0 and vanished from "Projects
-- you're invested in" entirely — with no way back to that token's Stake tab
-- to see or unstake what's still theirs, just locked in the pool.
--
-- token_balances can't answer "how much of the pool's total does THIS wallet
-- own" — it only has the pool CONTRACT's own aggregate balance as one row,
-- not a per-depositor breakdown. That per-wallet figure only exists on-chain
-- in StakingPool.userInfo(wallet).staked, so it needs its own ledger, built
-- from Staked/Unstaked/BonusConverted (BonusConverted locks pending-reward
-- tokens into the same staked balance, same as a deposit) — same idempotent,
-- delta-based pattern as apply_token_transfer.

create table if not exists public.staked_balances (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  launch_id bigint not null references public.launches(id),
  wallet_address text not null,
  balance numeric not null default 0,
  updated_at timestamptz not null default now(),
  unique (launch_id, wallet_address)
);
create index if not exists idx_staked_balances_launch on public.staked_balances (launch_id);
create index if not exists idx_staked_balances_wallet on public.staked_balances (lower(wallet_address));

create table if not exists public.stake_events (
  tx_hash text not null,
  log_index bigint not null,
  primary key (tx_hash, log_index)
);

create or replace function public.apply_stake_delta(
  p_chain_id bigint,
  p_launch_id bigint,
  p_wallet text,
  p_delta numeric,
  p_tx_hash text,
  p_log_index bigint
) returns void
language plpgsql
as $function$
declare
  v_rows int;
begin
  insert into public.stake_events (tx_hash, log_index)
  values (p_tx_hash, p_log_index)
  on conflict (tx_hash, log_index) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return; -- already applied
  end if;

  insert into public.staked_balances (chain_id, launch_id, wallet_address, balance)
  values (p_chain_id, p_launch_id, lower(p_wallet), p_delta)
  on conflict (launch_id, wallet_address)
  do update set balance = staked_balances.balance + p_delta, updated_at = now();
end;
$function$;

-- create or replace can't change a function's return columns (this adds
-- `staked`) — drop first so this migration can be re-run cleanly.
drop function if exists public.get_wallet_holdings(bigint, text);

create or replace function public.get_wallet_holdings(
  p_chain_id bigint,
  p_wallet text
)
returns table(launch_id bigint, token_address text, symbol text, name text, balance numeric, staked numeric)
language sql
stable
security definer
set search_path = public
as $function$
  select
    l.id as launch_id,
    l.token_address,
    l.symbol,
    l.name,
    coalesce(tb.balance, 0) as balance,
    coalesce(sb.balance, 0) as staked
  from public.launches l
  left join public.token_balances tb on tb.launch_id = l.id and tb.wallet_address = lower(p_wallet)
  left join public.staked_balances sb on sb.launch_id = l.id and sb.wallet_address = lower(p_wallet)
  where l.chain_id = p_chain_id
    and (coalesce(tb.balance, 0) > 0 or coalesce(sb.balance, 0) > 0)
  order by (coalesce(tb.balance, 0) + coalesce(sb.balance, 0)) desc;
$function$;
