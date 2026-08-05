-- Tracks every StakingPool.RewardNotified event — the only real inflow of
-- rewards into a launch's staking pool (FeeLocker's collectAndDistribute
-- splits WETH/token fees, and the staking-side share lands here). Needed to
-- compute a trailing-window APY on the stake page from actual historical
-- reward flow, instead of a single instantaneous on-chain snapshot that
-- can't tell you a rate. See indexer/src/indexer.ts section 5 and
-- frontend/hooks/useStakingApy.ts.
create table if not exists public.staking_reward_events (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  launch_id bigint not null references public.launches(id),
  staking_pool_address text not null,
  weth_amount numeric not null,
  token_to_rewards numeric not null,
  token_to_bonus_reserve numeric not null,
  tx_hash text not null,
  log_index bigint not null,
  block_number bigint not null,
  timestamp timestamptz not null,
  unique (tx_hash, log_index)
);

create index if not exists staking_reward_events_launch_id_timestamp_idx
  on public.staking_reward_events (launch_id, timestamp desc);

-- Same class of bug bit token_burns and candles earlier — RLS enabled with
-- no policy (or a missing grant) silently returns an empty result set to
-- the anon key instead of an error, so the frontend would show "no reward
-- history" forever even with real rows present. Disabling RLS + an
-- explicit grant up front avoids re-learning that lesson a third time.
alter table public.staking_reward_events disable row level security;
grant select on public.staking_reward_events to anon, authenticated;
notify pgrst, 'reload schema';
