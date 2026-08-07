-- Music RWA (Phase 3 of the calculator/NFT/RWA plan) — indexer support.
-- Mirrors the NFT launchpad migration's conventions throughout: chain_id
-- always references chains(id), every event-log table is keyed
-- (tx_hash, log_index) for idempotent upserts, RLS disabled + explicit
-- grants (never RLS-enabled-with-no-policy — see nft-launchpad migration's
-- comment for why that silently breaks instead of erroring).
--
-- Campaigns are keyed (chain_id, token_address) — MusicCampaignFactory's own
-- CampaignCreated event names its first field "campaign" but it's just an
-- alias for the token address (see MusicCampaignFactory.sol's emit line);
-- token address is what RevenueShareToken/DividendDistributor both key on
-- downstream, so that's the natural key here too, same reasoning as
-- launches.token_address.
--
-- KYCVerifier itself has no tables here — it's a shared singleton with no
-- events worth mirroring beyond what the frontend already writes directly
-- to kyc_applications (see config/chains.ts's comment on the same point).

create table if not exists public.music_campaigns (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  token_address text not null, -- checksummed, via viem's getAddress()
  sale_address text not null,
  distributor_address text not null,
  artist text not null,
  name text not null,
  symbol text not null,
  total_supply_for_sale numeric not null,
  funding_goal numeric not null, -- USDG, same decimals as the USDG token itself
  deadline timestamptz not null,
  revenue_share_bps integer not null,
  platform_fee_bps integer not null,
  agreement_doc_hash text not null,
  state text not null default 'active', -- active | funded | failed, kept in sync with MusicRevenueSale.state via SaleClosed
  total_raised numeric not null default 0,
  artist_withdrawn boolean not null default false,
  tx_hash text not null,
  block_number bigint not null,
  timestamp timestamptz not null,
  unique (chain_id, token_address)
);
create index if not exists music_campaigns_sale_address_idx on public.music_campaigns (sale_address);
create index if not exists music_campaigns_distributor_address_idx on public.music_campaigns (distributor_address);

-- Append-only investment ledger — the "funding activity" feed on a
-- campaign's detail page reads this directly, same role nft_sales plays for
-- a collection's sale history.
create table if not exists public.music_investments (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  campaign_id bigint not null references public.music_campaigns(id),
  investor text not null,
  amount_usdg numeric not null,
  token_allocation numeric not null, -- informational at invest() time — see MusicRevenueSale.invest()'s own comment on why this isn't final until claimTokens()
  tx_hash text not null,
  log_index bigint not null,
  block_number bigint not null,
  timestamp timestamptz not null,
  unique (tx_hash, log_index)
);
create index if not exists music_investments_campaign_id_idx on public.music_investments (campaign_id);
create index if not exists music_investments_investor_idx on public.music_investments (lower(investor));

-- Per-investor aggregate: total contributed across every Invested event
-- (an investor can invest multiple times before the sale closes), plus
-- claim status — TokensClaimed/RefundClaimed apply to the WHOLE
-- accumulated contribution, not a single investment row, so this can't
-- live on music_investments itself.
create table if not exists public.music_investor_positions (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  campaign_id bigint not null references public.music_campaigns(id),
  investor text not null,
  total_contributed numeric not null default 0,
  tokens_claimed boolean not null default false,
  tokens_claimed_amount numeric not null default 0,
  tokens_claim_tx_hash text,
  refund_claimed boolean not null default false,
  refund_amount numeric not null default 0,
  refund_tx_hash text,
  updated_at timestamptz not null default now(),
  unique (campaign_id, investor)
);
create index if not exists music_investor_positions_investor_idx on public.music_investor_positions (lower(investor));

-- Same delta-then-ledger idempotency pattern as apply_token_transfer /
-- apply_stake_delta: the (tx_hash, log_index) unique constraint on
-- music_investments IS the dedup ledger — if this exact event reprocesses
-- after a crash right before the indexer's checkpoint advances, the insert
-- no-ops and neither downstream update runs a second time.
create or replace function public.apply_music_investment(
  p_chain_id bigint,
  p_campaign_id bigint,
  p_investor text,
  p_amount_usdg numeric,
  p_token_allocation numeric,
  p_tx_hash text,
  p_log_index bigint,
  p_block_number bigint,
  p_timestamp timestamptz
) returns void
language plpgsql
as $function$
declare
  v_rows int;
begin
  insert into public.music_investments (chain_id, campaign_id, investor, amount_usdg, token_allocation, tx_hash, log_index, block_number, timestamp)
  values (p_chain_id, p_campaign_id, lower(p_investor), p_amount_usdg, p_token_allocation, p_tx_hash, p_log_index, p_block_number, p_timestamp)
  on conflict (tx_hash, log_index) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return; -- already applied
  end if;

  update public.music_campaigns
  set total_raised = total_raised + p_amount_usdg
  where id = p_campaign_id;

  insert into public.music_investor_positions (chain_id, campaign_id, investor, total_contributed)
  values (p_chain_id, p_campaign_id, lower(p_investor), p_amount_usdg)
  on conflict (campaign_id, investor)
  do update set total_contributed = music_investor_positions.total_contributed + p_amount_usdg, updated_at = now();
end;
$function$;

-- One row per createDistribution[WithSnapshot] call.
create table if not exists public.music_distributions (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  campaign_id bigint not null references public.music_campaigns(id),
  distribution_id numeric not null, -- DividendDistributor's own 1-indexed on-chain counter, safe to key on directly (one fixed contract per campaign, never redeployed)
  payment_token text not null,
  total_amount numeric not null,
  snapshot_id numeric not null,
  description text not null default '',
  claimed_amount numeric not null default 0, -- kept in sync via apply_dividend_claim below
  reclaimed boolean not null default false,
  cancelled boolean not null default false,
  tx_hash text not null,
  block_number bigint not null,
  timestamp timestamptz not null,
  unique (campaign_id, distribution_id)
);
create index if not exists music_distributions_campaign_id_idx on public.music_distributions (campaign_id);

-- Append-only claim ledger, doubling as the idempotency check for the
-- claimed_amount increment below — same shape as music_investments.
create table if not exists public.music_dividend_claims (
  id bigint generated always as identity primary key,
  chain_id bigint not null references public.chains(id),
  campaign_id bigint not null references public.music_campaigns(id),
  distribution_id numeric not null,
  investor text not null,
  amount numeric not null, -- net, after dividendFeeBps
  fee numeric not null,
  tx_hash text not null,
  log_index bigint not null,
  block_number bigint not null,
  timestamp timestamptz not null,
  unique (tx_hash, log_index)
);
create index if not exists music_dividend_claims_campaign_distribution_idx on public.music_dividend_claims (campaign_id, distribution_id);
create index if not exists music_dividend_claims_investor_idx on public.music_dividend_claims (lower(investor));

create or replace function public.apply_dividend_claim(
  p_chain_id bigint,
  p_campaign_id bigint,
  p_distribution_id numeric,
  p_investor text,
  p_amount numeric,
  p_fee numeric,
  p_tx_hash text,
  p_log_index bigint,
  p_block_number bigint,
  p_timestamp timestamptz
) returns void
language plpgsql
as $function$
declare
  v_rows int;
begin
  insert into public.music_dividend_claims (chain_id, campaign_id, distribution_id, investor, amount, fee, tx_hash, log_index, block_number, timestamp)
  values (p_chain_id, p_campaign_id, p_distribution_id, lower(p_investor), p_amount, p_fee, p_tx_hash, p_log_index, p_block_number, p_timestamp)
  on conflict (tx_hash, log_index) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return; -- already applied
  end if;

  -- claimedAmount on-chain accumulates the full dividend (amount + fee),
  -- not just the net payout — mirrors DividendDistributor._claim()'s own
  -- `dist.claimedAmount += dividend` line exactly.
  update public.music_distributions
  set claimed_amount = claimed_amount + p_amount + p_fee
  where campaign_id = p_campaign_id and distribution_id = p_distribution_id;
end;
$function$;

alter table public.music_campaigns disable row level security;
alter table public.music_investments disable row level security;
alter table public.music_investor_positions disable row level security;
alter table public.music_distributions disable row level security;
alter table public.music_dividend_claims disable row level security;

grant select on public.music_campaigns to anon, authenticated;
grant select on public.music_investments to anon, authenticated;
grant select on public.music_investor_positions to anon, authenticated;
grant select on public.music_distributions to anon, authenticated;
grant select on public.music_dividend_claims to anon, authenticated;

notify pgrst, 'reload schema';
