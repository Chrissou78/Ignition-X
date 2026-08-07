-- Binding artist-commitment agreements (Phase 3.5 of the Music RWA plan).
-- No PII lives here (that's kyc_applications' job) — just campaign deal
-- terms, which become public anyway the moment MusicCampaignFactory.
-- createCampaign succeeds with this row's documentHash+signature, so this
-- table gets the normal public-read treatment (disable RLS + grant select),
-- not the locked-down no-grant exception kyc_applications uses.

create table if not exists public.artist_agreements (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  artist_wallet text not null,
  campaign_name text not null,
  revenue_share_bps integer not null,
  funding_goal_usdg numeric not null,
  duration_days integer not null,
  platform_fee_bps integer not null,
  pdf_storage_path text not null, -- Supabase Storage path (private bucket "artist-agreements"), signed URLs only
  document_hash text not null, -- 0x-prefixed keccak256 of the exact PDF bytes — what the EIP-712 signature commits to
  signature text, -- EIP-712 signature over ArtistCommitment, null until the artist actually signs
  -- The exact `timestamp` field value the signature commits to (part of the
  -- typed message) — MusicCampaignFactory.createCampaign (Phase 3.6) needs
  -- this passed back verbatim alongside documentHash+signature, since the
  -- signature only recovers correctly against the identical struct that was
  -- actually signed.
  commitment_timestamp bigint,
  signed_at timestamptz,
  used_onchain boolean not null default false, -- flips true once MusicCampaignFactory.createCampaign confirms with this hash+signature
  campaign_address text,
  created_at timestamptz not null default now(),
  -- One row per (artist, campaign name) — re-generating the PDF for the
  -- same named campaign (e.g. terms changed before signing) overwrites the
  -- draft rather than accumulating orphaned rows, as long as it hasn't
  -- been used on-chain yet (enforced in the API route, not here).
  unique (chain_id, artist_wallet, campaign_name)
);

create index if not exists artist_agreements_wallet_idx on public.artist_agreements (artist_wallet);

alter table public.artist_agreements disable row level security;
grant select on public.artist_agreements to anon, authenticated;

notify pgrst, 'reload schema';
