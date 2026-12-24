-- 2026-10-16: stop the browser (public key) writing rows other people rely on.
--
-- This file holds one section per table. Each section is idempotent (safe to run twice) and says when it may run.
-- Add new sections at the bottom.

-- =====================================================================================================================
-- 1. public.launch_metadata: drop the "public insert" policy
-- =====================================================================================================================
-- The create flows used to insert a new token's metadata straight from the browser with the anon key. With that
-- policy anyone watching new launches could insert the row first, with a phishing website or description, and the
-- creator's own insert then failed (the indexer's backfill only fills rows whose logo is missing).
--
-- The row is now created by the server (/api/launch-metadata/sync, service role) from the token's on-chain TokenInfo,
-- and the banner and extra links are saved by /api/save-metadata with the creator's wallet signature. Neither needs
-- a public insert. Reads stay public (the "public select" policy is not touched) and the service role bypasses row
-- security, so nothing else changes.
--
-- RUN THIS AFTER the site is deployed with the new create flow. Before that deploy the old create flow still inserts
-- from the browser, and without this policy every launch made in the gap would lose its metadata row (the sync would
-- later fix the on-chain part, but not the banner or extra links).
drop policy if exists "public insert" on public.launch_metadata;
-- Belt and braces: also take the write privileges away from the browser roles, so a policy added later by mistake
-- (or a different one that was already there) cannot reopen the table. SELECT is not touched.
revoke insert, update, delete, truncate on public.launch_metadata from anon, authenticated;

-- =====================================================================================================================
-- 2. public.chat_messages: drop the "chat insert" policy
-- =====================================================================================================================
-- Token-page chat used to insert straight from the browser with the anon key and a sender_address the browser chose,
-- so anyone could post as any wallet (a token's creator, an admin).
--
-- Messages are now posted through /api/chat/send, which checks a wallet signature (one per week) and inserts with the
-- service role, setting sender_address from the wallet that signed. Reads stay public (the select policy is not
-- touched, and the realtime subscription keeps working) and the service role bypasses row security.
--
-- RUN THIS AFTER the site with the signed chat is deployed. Before that deploy the old chat still inserts from the
-- browser, and without this policy every message sent in the gap would be refused.
drop policy if exists "chat insert" on public.chat_messages;
-- Same belt and braces as section 1. The sequence behind the id column is not touched: nothing but the service role
-- inserts now, and it bypasses these grants.
revoke insert, update, delete, truncate on public.chat_messages from anon, authenticated;

-- =====================================================================================================================
-- 3. Guard: fail loudly if either table can still be written from the browser
-- =====================================================================================================================
-- The drops above only remove the policies by the names this repo knows. If production also carries an INSERT (or
-- ALL) policy for anon or public under another name, the table would still be open, so stop here and say which one.
do $$
declare
  p record;
begin
  for p in
    select tablename, policyname
      from pg_policies
     where schemaname = 'public'
       and tablename in ('launch_metadata', 'chat_messages')
       and cmd in ('INSERT', 'ALL')
       and roles && array['anon', 'public']::name[]
  loop
    raise exception 'public.% still has an insert-capable policy for anon/public: "%". Drop it, then run this file again.',
      p.tablename, p.policyname;
  end loop;
end
$$;
