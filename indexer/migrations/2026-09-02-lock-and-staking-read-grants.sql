-- Make the indexer's public mirror tables readable by the frontend.
--
-- THE BUG. Postgres does not refuse an RLS-filtered read; it returns ZERO
-- ROWS. So a table with RLS enabled and no SELECT policy is not "forbidden"
-- to the anon key the frontend uses — it is silently, permanently EMPTY.
-- Nothing errors, nothing logs, and every diagnostic run against it with the
-- anon key honestly reports "0 rows".
--
-- That cost real time. token_locks held the ToePix lock (id 1, block
-- 52,745,362) and staking_reward_events held 576 rows the whole time, while:
--
--   * lock.hoodxchange.com's "My Locks" stayed permanently empty;
--   * StakingPanel could never find a RewardNotified row, so the APY was
--     stuck on its flagged "upper bound" path instead of the exact figure;
--   * a missing `Locked` event was hunted across ~2M blocks of history that
--     had been indexed correctly all along.
--
-- The anon key was never at fault and never changed. This is PER-TABLE:
-- swaps, launches, chains, launch_metadata, chat_messages and ad_slots all
-- read fine with the same key because each carries either a SELECT policy or
-- RLS-off. The tables below were applied straight to the database and never
-- committed to this directory, which is exactly how they missed it.
--
-- Read-only by construction: RLS off plus a SELECT-only grant. Writes stay
-- with the indexer's service-role key, which bypasses RLS regardless. The
-- verification query at the bottom asserts anon has no write privilege.

-- ---------------------------------------------------------------------------
-- 1. Already applied 2026-09-02 — kept for the record and re-runnable.
-- ---------------------------------------------------------------------------
alter table public.token_locks           disable row level security;
alter table public.staking_reward_events disable row level security;

grant select on public.token_locks           to anon, authenticated;
grant select on public.staking_reward_events to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. The same fault, in ten more tables the frontend actively reads through
--    the anon client (frontend/lib/supabase.ts is the only anon client in the
--    app, so this list is exhaustive as of this migration).
--
--    NFT launchpad — without these the launchpad renders empty even after a
--    collection is created and indexed successfully.
-- ---------------------------------------------------------------------------
alter table public.nft_collections          disable row level security;
alter table public.nft_collection_metadata  disable row level security;
alter table public.nft_tokens               disable row level security;
alter table public.nft_listings             disable row level security;
alter table public.nft_transfers            disable row level security;

grant select on public.nft_collections         to anon, authenticated;
grant select on public.nft_collection_metadata to anon, authenticated;
grant select on public.nft_tokens              to anon, authenticated;
grant select on public.nft_listings            to anon, authenticated;
grant select on public.nft_transfers           to anon, authenticated;

--    Music RWA (Phase 3).
alter table public.music_campaigns          disable row level security;
alter table public.music_distributions      disable row level security;
alter table public.music_investments        disable row level security;
alter table public.music_investor_positions disable row level security;

grant select on public.music_campaigns          to anon, authenticated;
grant select on public.music_distributions      to anon, authenticated;
grant select on public.music_investments        to anon, authenticated;
grant select on public.music_investor_positions to anon, authenticated;

--    Rug warnings — public safety information, read on launch listings.
alter table public.rugged_launches disable row level security;
grant select on public.rugged_launches to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. HARDENING, and the reason this file is worth reading twice.
--
-- kyc_applications, kyc_documents, artist_agreements and project_drafts are
-- reached ONLY through service-role API routes (app/api/kyc/*,
-- app/api/admin/kyc/*, app/api/music-rwa/agreement/*, lib/projectDrafts.ts).
-- They need no anon grant — yet anon HOLDS a SELECT grant on all four today,
-- and the only thing standing between the internet and that PII is RLS.
--
-- Section 1 of this very file is a worked example of someone disabling RLS on
-- a table to fix an empty-frontend bug. Run that same one-liner against
-- kyc_documents and identity documents become world-readable instantly, with
-- no second barrier and nothing to notice. Revoking the unused grant means
-- RLS is defence in depth rather than the entire defence.
--
-- probets_balances, probets_ledger, probets_treasury_actions and
-- probets_withdrawals already have no anon grant — this brings the PII tables
-- up to the standard those four already meet.
-- ---------------------------------------------------------------------------
revoke select on public.kyc_applications  from anon, authenticated;
revoke select on public.kyc_documents     from anon, authenticated;
revoke select on public.artist_agreements from anon, authenticated;
revoke select on public.project_drafts    from anon, authenticated;

-- PostgREST caches the schema; without this, grants apply only after restart.
notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- Verification. Every row must read: anon_select true, anon_write false.
-- ---------------------------------------------------------------------------
select c.relname                                          as table_name,
       c.relrowsecurity                                   as rls_on,
       has_table_privilege('anon', c.oid, 'SELECT')       as anon_select,
       has_table_privilege('anon', c.oid, 'INSERT')
         or has_table_privilege('anon', c.oid, 'UPDATE')
         or has_table_privilege('anon', c.oid, 'DELETE')  as anon_write
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in (
    'token_locks', 'staking_reward_events',
    'nft_collections', 'nft_collection_metadata', 'nft_tokens',
    'nft_listings', 'nft_transfers',
    'music_campaigns', 'music_distributions', 'music_investments',
    'music_investor_positions', 'rugged_launches'
  )
order by c.relname;
