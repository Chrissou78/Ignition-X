-- Take the anon key back off the PROBETS tables that hold people's money.
--
-- The first PROBETS migration disabled RLS on every table (the pattern every
-- other table in this repo follows) but granted select on only four of them:
-- events, markets, outcomes and bets. That was meant to leave balances, the
-- ledger and the payout queue unreadable.
--
-- It did not. Verified against the live database on 2026-08-15 with nothing
-- but the public anon key: probets_balances, probets_ledger,
-- probets_withdrawals and probets_treasury_actions all returned rows rather
-- than a permission error. This deployment grants the anon role select on
-- new public tables by default, so withholding a grant withholds nothing —
-- the permission has to be revoked explicitly.
--
-- What that would have exposed, once the tables had anything in them:
--   - every user's balance, keyed to their wallet address
--   - the complete ledger: every deposit, stake, payout and fee
--   - the payout queue, including the addresses people are paid out to
--
-- None of that is public information. An on-chain balance is public because
-- the chain is; a custodial balance is a private record the platform keeps.
--
-- The four read-only tables above KEEP their grant on purpose. Fixtures,
-- markets, outcomes and bet rows are what the odds are computed from, and a
-- parimutuel book that hides them is asking to be taken on trust — anyone
-- should be able to check that the pool is what the page says it is.
revoke all on public.probets_balances from anon, authenticated;
revoke all on public.probets_ledger from anon, authenticated;
revoke all on public.probets_withdrawals from anon, authenticated;
revoke all on public.probets_treasury_actions from anon, authenticated;

-- The service role is what the API routes use, and it bypasses grants; these
-- statements are here so the intent survives a future default-privileges
-- change rather than because they are load-bearing today.
grant all on public.probets_balances to service_role;
grant all on public.probets_ledger to service_role;
grant all on public.probets_withdrawals to service_role;
grant all on public.probets_treasury_actions to service_role;

notify pgrst, 'reload schema';
