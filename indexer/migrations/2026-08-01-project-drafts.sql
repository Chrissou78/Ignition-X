-- Backs the new AI "Launch Wizard" (narrative -> name -> ticker ->
-- description -> logo -> banner -> review -> launch). A draft holds
-- everything generated/paid-for BEFORE a token actually exists on-chain,
-- so it can't live in public.launches (that table is indexer-written,
-- post-launch only). Once the wizard actually launches, the draft's
-- status flips to 'launched' and launched_token_address links it back to
-- the real launches row the indexer creates from the same createToken tx
-- every other launch already goes through.
--
-- All reads/writes go through Next.js API routes using the service-role
-- key (frontend/lib/projectDrafts.ts) — never the browser's anon key —
-- same convention as this app's other server-secret-gated routes
-- (frontend/app/api/moonpay-sign, frontend/app/api/upload-media). No RLS
-- policy is added here on purpose: with none defined, PostgREST's default
-- denies the anon/authenticated roles entirely, and only the service-role
-- key (which bypasses RLS) can touch this table at all.
create table if not exists public.project_drafts (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  creator_wallet text not null,
  slug text not null unique,
  narrative text not null,
  name_options jsonb,
  name_regenerations int not null default 0,
  chosen_name text,
  chosen_ticker text,
  description text,
  logo_url text,
  banner_url text,
  website_html text,
  paid_tiers jsonb not null default '{}'::jsonb,
  status text not null default 'draft',
  launched_token_address text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.project_drafts enable row level security;

create index if not exists idx_project_drafts_wallet on public.project_drafts (lower(creator_wallet));
create index if not exists idx_project_drafts_slug on public.project_drafts (slug);
