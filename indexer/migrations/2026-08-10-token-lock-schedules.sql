-- Groups a vesting schedule's tranche locks together.
--
-- lockVesting() (contracts/TokenLocker.sol) creates N ordinary locks in one
-- transaction. On-chain that's exactly right — each tranche is independently
-- unlockable and accrues its own staking yield — but without a grouping key
-- the UI would show a 10-part schedule as 10 unrelated rows in "My locks",
-- with nothing indicating they're one commitment.
--
-- Nullable: a plain single-cliff lock() has no schedule and leaves this
-- null, which is the overwhelmingly common case.
alter table public.token_locks
  add column if not exists schedule_id numeric,
  add column if not exists schedule_index smallint; -- 0-based position within the schedule, for "part 3 of 10"

create index if not exists token_locks_schedule_idx
  on public.token_locks (chain_id, schedule_id)
  where schedule_id is not null;

notify pgrst, 'reload schema';
