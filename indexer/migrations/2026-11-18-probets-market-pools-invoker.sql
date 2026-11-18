-- probets_market_pools runs with the caller's rights, not its owner's.
--
-- The view was created without security_invoker (2026-10-02-probets-eth.sql), so it read probets_bets with the
-- owner's rights and skipped that table's row-level security, which keeps bets away from anon. Supabase flags this as
-- a "Security Definer View". Both readers, the site's /api/probets/markets and the worker's closeAndVoid, use the
-- service role, which is unaffected. The anon/authenticated grant goes too: nothing reads the view with those roles,
-- and with the caller's rights they would only see empty pools.
--
-- Safe to re-run.

begin;

alter view public.probets_market_pools set (security_invoker = true);
revoke select on public.probets_market_pools from anon, authenticated;
grant select on public.probets_market_pools to service_role;

notify pgrst, 'reload schema';

commit;
