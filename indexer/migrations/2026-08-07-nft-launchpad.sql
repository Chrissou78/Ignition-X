-- NFT launchpad + marketplace (Phase 2 of the calculator/NFT/RWA plan).
-- Mirrors the token launchpad's conventions throughout:
--   - chain_id always references chains(id) (the internal row id), never
--     the raw EVM chain id — the FK gotcha that's bitten this codebase
--     before (see save-metadata/route.ts's comment on the same mistake).
--   - Collections are keyed (chain_id, collection_address), never any
--     on-chain counter — LaunchNFTFactory has no such counter anyway
--     (collections are content-addressed clones), but this also matches
--     the `launches` table's own lesson: never key on something that could
--     reset or collide across a factory redeploy.
--   - Every event-log table is keyed (tx_hash, log_index) for idempotent
--     upserts, same as swaps/token_burns/staking_reward_events.
--   - RLS disabled + explicit grants rather than a policy — RLS enabled
--     with no matching policy silently returns an empty result set to the
--     anon key instead of an error, which is exactly the bug that made
--     candles/token_burns/staking_reward_events all appear "empty" the
--     first time each shipped.

create table if not exists public.nft_collections (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  collection_address text not null, -- checksummed, via viem's getAddress() same as launches.token_address
  creator text not null,
  name text not null,
  symbol text not null,
  max_supply numeric not null,
  mint_price numeric not null, -- wei
  max_per_wallet numeric not null default 0, -- 0 = unlimited, matches LaunchNFT's own convention
  royalty_bps integer not null default 0,
  base_uri text,
  cover_image_url text,
  description text,
  tx_hash text not null,
  block_number bigint not null,
  timestamp timestamptz not null,
  unique (chain_id, collection_address)
);

-- Live ownership ledger, one row per minted tokenId, kept current by every
-- Transfer event (mint, marketplace sale, or a plain wallet-to-wallet
-- transfer) — same idea as token_balances for fungible tokens, except NFTs
-- don't need an RPC-based delta function since each tokenId only ever has
-- exactly one owner (a plain upsert on the latest Transfer is sufficient,
-- unlike token_balances' additive apply_token_transfer).
create table if not exists public.nft_tokens (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  collection_id bigint not null references public.nft_collections(id),
  token_id numeric not null,
  owner text not null,
  minted_by text not null,
  minted_price numeric not null default 0,
  image_url text, -- per-token override; falls back to the collection's cover_image_url in the frontend if null
  minted_tx_hash text not null,
  minted_block_number bigint not null,
  minted_timestamp timestamptz not null,
  unique (chain_id, collection_id, token_id)
);

-- Full transfer history (mint + every resale/plain transfer after) — the
-- "Transfer history" panel on a single-NFT view page reads this directly
-- rather than trying to reconstruct it from nft_tokens' current-owner-only
-- row.
create table if not exists public.nft_transfers (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  collection_id bigint not null references public.nft_collections(id),
  token_id numeric not null,
  from_address text not null,
  to_address text not null,
  tx_hash text not null,
  log_index bigint not null,
  block_number bigint not null,
  timestamp timestamptz not null,
  unique (tx_hash, log_index)
);

-- listing_id is NFTMarketplace's own on-chain counter — safe to key on
-- directly (unlike launches.position_id) because NFTMarketplace is one
-- fixed contract per chain, never redeployed per-collection, so its
-- counter never resets underneath an existing listing.
create table if not exists public.nft_listings (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  listing_id numeric not null,
  collection_id bigint not null references public.nft_collections(id),
  token_id numeric not null,
  seller text not null,
  price numeric not null,
  active boolean not null default true,
  tx_hash text not null,
  block_number bigint not null,
  timestamp timestamptz not null,
  unique (chain_id, listing_id)
);

create table if not exists public.nft_sales (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  listing_id numeric, -- null when the sale came from an accepted offer, not a listing
  collection_id bigint not null references public.nft_collections(id),
  token_id numeric not null,
  seller text not null,
  buyer text not null,
  price numeric not null,
  royalty_paid numeric not null default 0,
  platform_fee_paid numeric not null default 0,
  tx_hash text not null,
  log_index bigint not null,
  block_number bigint not null,
  timestamp timestamptz not null,
  unique (tx_hash, log_index)
);

create table if not exists public.nft_offers (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  offer_id numeric not null,
  collection_id bigint not null references public.nft_collections(id),
  token_id numeric not null,
  buyer text not null,
  amount numeric not null,
  expires_at timestamptz not null,
  status text not null default 'open', -- open | cancelled | accepted | expired
  tx_hash text not null,
  block_number bigint not null,
  timestamp timestamptz not null,
  unique (chain_id, offer_id)
);

-- Off-chain cache, same philosophy as launch_metadata: on-chain baseURI/
-- royalty/description always win when available (LaunchNFT.getCollectionInfo()
-- is the real source of truth), this table only carries fields with no
-- on-chain equivalent at all (banner, extended socials).
create table if not exists public.nft_collection_metadata (
  chain_id bigint not null references public.chains(id),
  collection_address text not null,
  banner_url text,
  website_url text,
  twitter_url text,
  discord_url text,
  telegram_url text,
  extra_socials jsonb,
  primary key (chain_id, collection_address)
);

create index if not exists nft_tokens_collection_id_idx on public.nft_tokens (collection_id);
create index if not exists nft_transfers_collection_id_token_id_idx on public.nft_transfers (collection_id, token_id);
create index if not exists nft_listings_active_idx on public.nft_listings (collection_id, active);
create index if not exists nft_sales_collection_id_idx on public.nft_sales (collection_id);
create index if not exists nft_offers_collection_id_token_id_idx on public.nft_offers (collection_id, token_id);

alter table public.nft_collections disable row level security;
alter table public.nft_tokens disable row level security;
alter table public.nft_transfers disable row level security;
alter table public.nft_listings disable row level security;
alter table public.nft_sales disable row level security;
alter table public.nft_offers disable row level security;
alter table public.nft_collection_metadata disable row level security;

grant select on public.nft_collections to anon, authenticated;
grant select on public.nft_tokens to anon, authenticated;
grant select on public.nft_transfers to anon, authenticated;
grant select on public.nft_listings to anon, authenticated;
grant select on public.nft_sales to anon, authenticated;
grant select on public.nft_offers to anon, authenticated;
grant select on public.nft_collection_metadata to anon, authenticated;

notify pgrst, 'reload schema';
