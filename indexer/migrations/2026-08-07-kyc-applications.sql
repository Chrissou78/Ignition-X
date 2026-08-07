-- KYC applications + documents (Phase 3.2 of the Music RWA plan). Two
-- tiers only — Investor (level 1) and Artist (level 2), matching
-- KYCVerifier.sol's LEVEL_INVESTOR/LEVEL_ARTIST constants.
--
-- Deliberately NO anon/authenticated grant, same exception as
-- project_drafts (2026-08-01-project-drafts.sql) — this holds real PII
-- (encrypted at the field level below) and wallet-linked KYC status, so
-- every read/write goes through a Next.js API route using the service-role
-- key, never a direct client-side query. This is the opposite of this
-- session's usual "disable RLS + grant to anon" fix for tables that were
-- WRONGLY locked down — here the lockdown is intentional.

create table if not exists public.kyc_applications (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id), -- which chain's KYCVerifier this was/will be registered against
  wallet_address text not null,
  level integer not null, -- 1 = Investor, 2 = Artist
  status text not null default 'pending', -- pending | approved | rejected
  -- PII fields encrypted at rest via a server-side key (AES via Node's
  -- crypto, same approach Qwilon's encryptField() uses) — the DB itself
  -- never sees plaintext name/DOB/email.
  first_name_encrypted text,
  last_name_encrypted text,
  date_of_birth_encrypted text,
  email_encrypted text,
  -- Not encrypted: needed as a plain value for the restricted-country
  -- check before a proof is even generated, and alone it's low-sensitivity
  -- (ISO 3166-1 numeric country code, not an address).
  country_code integer,
  ocr_confidence numeric, -- from client-side document OCR validation, 0-100
  auto_approved boolean not null default false,
  rejection_reason text,
  reviewed_by text, -- admin wallet address
  reviewed_at timestamptz,
  -- Proves wallet ownership at submission time — plain signed message
  -- (not EIP-712), same pattern as adminAuth.ts's buildAdminSignPayload.
  wallet_signature text,
  wallet_signature_timestamp bigint,
  -- The EIP-712 KYCProof signature returned by /api/kyc/generate-proof,
  -- kept for audit even though the authoritative check happens on-chain
  -- via KYCVerifier.verify() at registerWithProof time.
  proof_signature text,
  proof_expiry timestamptz,
  onchain_registered boolean not null default false,
  onchain_tx_hash text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (chain_id, wallet_address, level)
);

create index if not exists kyc_applications_status_idx on public.kyc_applications (status);
create index if not exists kyc_applications_wallet_idx on public.kyc_applications (wallet_address);

alter table public.kyc_applications disable row level security;
-- No grant statement here — service-role only, by design (see comment above).

create table if not exists public.kyc_documents (
  id bigint generated always as identity primary key,
  application_id bigint not null references public.kyc_applications(id) on delete cascade,
  -- id_front | id_back | selfie | liveness_frame_N | proof_of_address
  document_type text not null,
  storage_path text not null, -- Supabase Storage path, bucket created manually (see deploy notes) — service-role signs short-lived URLs for admin review
  file_size bigint,
  mime_type text,
  uploaded_at timestamptz not null default now()
);

create index if not exists kyc_documents_application_id_idx on public.kyc_documents (application_id);

alter table public.kyc_documents disable row level security;
-- No grant here either — documents are exactly as sensitive as the
-- application they belong to.

notify pgrst, 'reload schema';
