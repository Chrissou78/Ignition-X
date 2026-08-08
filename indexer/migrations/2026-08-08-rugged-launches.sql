-- Admin-declared "this project/builder rugged" flag — shown as a warning
-- badge on the leaderboard (both the project row itself, and any builder
-- row for a wallet that has at least one flagged launch). Keyed on
-- launch_id (one flag per launch) rather than a separate creator-level
-- table — a builder's "rugged" status on the Builders tab is derived by
-- checking whether ANY of their launches has a row here, so one table
-- covers both asks ("declare the builders that rug... or the projects
-- that rug...") without duplicating the same fact two ways.
--
-- Public read (the badge is meant to warn every visitor, not just admins)
-- + no anon/authenticated write grant at all — same "service-role-only
-- writes via an admin API route" pattern as every other admin-mutated
-- table in this codebase (see save-metadata's dual-auth comment for the
-- general shape; here it's simpler still since only an admin signature can
-- ever call the flag/unflag routes at all, see verifyAdmin in
-- frontend/lib/adminAuth.ts).
create table if not exists public.rugged_launches (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  launch_id bigint not null references public.launches(id),
  reason text,
  flagged_by text not null, -- admin wallet address that flagged it, for an audit trail
  flagged_at timestamptz not null default now(),
  unique (launch_id)
);
create index if not exists rugged_launches_chain_id_idx on public.rugged_launches (chain_id);

alter table public.rugged_launches disable row level security;
grant select on public.rugged_launches to anon, authenticated;

notify pgrst, 'reload schema';
