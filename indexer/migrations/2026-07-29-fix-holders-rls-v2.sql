-- SECURITY DEFINER alone didn't fix it (confirmed prosecdef=true on both
-- functions, still returned [] for the anon role) — in this project the
-- function owner isn't BYPASSRLS either, so SECURITY DEFINER doesn't bypass
-- RLS the way it would with a true superuser owner. token_balances is the
-- only one of the three tables involved (token_balances, launches,
-- fee_locker_positions) that never got an RLS policy at all — launches
-- already works fine for anon, it just needs the same treatment here.
create policy "Public read access" on public.token_balances
  for select
  to anon, authenticated
  using (true);
