-- When the sync job last pulled the scoreboard.
--
-- One row, forever. It exists so the job can be put on a frequent cron
-- without calling ESPN's undocumented public API every tick around the clock:
-- see lib/probets/schedule.ts, which polls hard around kickoffs and only a few
-- times a day otherwise.
--
-- Deliberately NOT derived from max(probets_events.synced_at). That would
-- read as "recently synced" forever once the table has rows, even if every
-- fetch since had failed — the job would then go quiet precisely because it
-- was broken. This records the attempt, separately from its result.
create table if not exists public.probets_sync_state (
  id int primary key default 1 check (id = 1),
  last_fixture_sync_at timestamptz,
  last_run_at timestamptz,
  last_reason text
);

insert into public.probets_sync_state (id) values (1) on conflict (id) do nothing;

alter table public.probets_sync_state disable row level security;

notify pgrst, 'reload schema';
