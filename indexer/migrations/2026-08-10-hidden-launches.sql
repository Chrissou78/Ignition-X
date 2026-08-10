-- Admin-declared "hide this project" flag — the counterpart to
-- rugged_launches (2026-08-08), same shape and same reasoning, but for a
-- different purpose: a rug flag WARNS visitors a project is still listed;
-- hiding REMOVES a project from every public listing entirely (main page,
-- leaderboard, the token-locker create/search dropdowns, etc.) without
-- touching its on-chain state or deleting any indexed history — reversible
-- from the admin UI at any time via /api/admin/projects/unhide.
--
-- Public read grant is required here, not just harmless — getLaunches()
-- (frontend/lib/api.ts) runs from the browser under the anon key and needs
-- to know which launch ids to exclude. No anon/authenticated write grant at
-- all — only an admin-signature-verified API route can ever hide/unhide
-- (see verifyAdmin in frontend/lib/adminAuth.ts).
create table if not exists public.hidden_launches (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  launch_id bigint not null references public.launches(id),
  hidden_by text not null, -- admin wallet address that hid it, for an audit trail
  hidden_at timestamptz not null default now(),
  unique (launch_id)
);
create index if not exists hidden_launches_chain_id_idx on public.hidden_launches (chain_id);

alter table public.hidden_launches disable row level security;
grant select on public.hidden_launches to anon, authenticated;

notify pgrst, 'reload schema';
