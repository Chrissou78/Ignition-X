-- lock.hoodxchange.com's backing table — see contracts/TokenLocker.sol.
-- Public read deliberately: the whole point of a token locker is letting
-- OTHER people verify a project's tokens are actually locked (same
-- transparency role the "LP Locked" badge already plays for the bonding
-- curve's own liquidity) — token_address + owner need to be publicly
-- browsable, not just visible to the locker's own wallet.
create table if not exists public.token_locks (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  lock_id numeric not null, -- TokenLocker's own 1-indexed on-chain counter
  token_address text not null,
  owner text not null,
  amount numeric not null,
  unlock_time timestamptz not null,
  staking_pool_address text, -- null = plain hold, no staking pool supplied at lock time
  withdrawn boolean not null default false,
  weth_reward numeric not null default 0, -- net, after the 10% fee — populated on Unlocked
  token_reward numeric not null default 0,
  weth_fee numeric not null default 0,
  token_fee numeric not null default 0,
  lock_tx_hash text not null,
  lock_block_number bigint not null,
  lock_timestamp timestamptz not null,
  unlock_tx_hash text,
  unlock_block_number bigint,
  unlock_timestamp timestamptz,
  unique (chain_id, lock_id)
);
create index if not exists token_locks_token_address_idx on public.token_locks (chain_id, lower(token_address));
create index if not exists token_locks_owner_idx on public.token_locks (chain_id, lower(owner));

alter table public.token_locks disable row level security;
grant select on public.token_locks to anon, authenticated;

notify pgrst, 'reload schema';
