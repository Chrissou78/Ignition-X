-- Turn on row security for the public tables that had none. Supabase grants the anon and authenticated roles full
-- table privileges, so without row security anyone holding the public (anon) key, which every visitor's browser has,
-- could insert, change or delete rows in these tables: fake token locks, launches marked as rugged, rewritten candles,
-- burns or staking rewards, NFT and RWA records.
--
-- After this, the public key can only read them (the site reads all of them). Every writer is unaffected: the indexer
-- and the site's API routes use the service role, which bypasses row security.
--
-- One exception keeps working as before: the NFT create page saves a collection's banner and socials straight from
-- the browser (lib/nftApi.ts saveNftCollectionMetadata), so nft_collection_metadata keeps a public INSERT policy until
-- that save moves to a signed server route. NFT creation is admin-only for now.
--
-- Idempotent: safe to run more than once.
do $$
declare
  t text;
begin
  foreach t in array array[
    'candles', 'music_campaigns', 'music_distributions', 'music_investments', 'music_investor_positions',
    'nft_collection_metadata', 'nft_collections', 'nft_listings', 'nft_tokens', 'nft_transfers',
    'rugged_launches', 'staking_reward_events', 'token_burns', 'token_locks'
  ] loop
    if to_regclass('public.' || t) is null then
      raise notice 'skipped %: no such table', t;
      continue;
    end if;
    execute format('alter table public.%I enable row level security', t);
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_public_read') then
      execute format('create policy %I on public.%I for select to anon, authenticated using (true)', t || '_public_read', t);
    end if;
  end loop;

  if to_regclass('public.nft_collection_metadata') is not null
     and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'nft_collection_metadata'
                     and policyname = 'nft_collection_metadata_public_insert') then
    create policy nft_collection_metadata_public_insert on public.nft_collection_metadata
      for insert to anon, authenticated with check (true);
  end if;
end $$;
