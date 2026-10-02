-- Fee modes and community takeovers (CTO).
--
-- See docs/superpowers/specs/2026-10-02-create-page-fee-modes-cto-design.md.
-- fee_mode says where a launch's LP fees go now; the indexer keeps it current
-- from LaunchFactory's LaunchRewardMode and PositionRewardTargetChanged
-- events. cto_at / cto_reason are public: the card and token page show them.
-- What a takeover replaced is kept in launch_cto_history, which only the
-- service role can read — the rugger's old links are a record, not content.

alter table public.launches
  add column if not exists fee_mode text check (fee_mode in ('stakers', 'creator')),
  add column if not exists cto_at timestamptz,
  add column if not exists cto_reason text;

create table if not exists public.launch_cto_history (
  id bigint generated always as identity primary key,
  chain_id int not null,
  token_address text not null,
  reason text not null,
  admin_wallet text not null,
  previous_metadata jsonb,
  created_at timestamptz not null default now()
);
alter table public.launch_cto_history enable row level security; -- no policies: only the service role, which bypasses RLS, can touch it
revoke all on public.launch_cto_history from anon, authenticated;
grant all on public.launch_cto_history to service_role;

-- Record a takeover in one transaction: mark the launch, keep what is being
-- replaced, and put the community's metadata in place. One-way by
-- construction — a launch that already has cto_at is refused, and nothing
-- here or anywhere else clears it. The logo is deliberately left alone: the
-- indexer's metadata self-heal only rewrites rows with no logo, so keeping it
-- is what keeps the community's links from being overwritten.
create or replace function public.record_launch_cto(
  p_chain_id int,
  p_token_address text,
  p_reason text,
  p_admin_wallet text,
  p_metadata jsonb
) returns timestamptz
language plpgsql
as $$
declare
  v_launch public.launches%rowtype;
  v_previous jsonb;
  v_now timestamptz := now();
begin
  if p_reason is null or length(btrim(p_reason)) < 10 or length(btrim(p_reason)) > 280 then
    raise exception 'cto: the reason must be 10 to 280 characters';
  end if;

  select * into v_launch
    from public.launches
   where chain_id = p_chain_id and lower(token_address) = lower(p_token_address)
     for update;
  if not found then
    raise exception 'cto: launch % not found', p_token_address;
  end if;
  if v_launch.cto_at is not null then
    raise exception 'cto: this project was already taken over on %', v_launch.cto_at;
  end if;

  select to_jsonb(m) - 'id' into v_previous
    from public.launch_metadata m
   where m.chain_id = p_chain_id and lower(m.token_address) = lower(p_token_address);

  insert into public.launch_cto_history (chain_id, token_address, reason, admin_wallet, previous_metadata)
  values (p_chain_id, v_launch.token_address, btrim(p_reason), p_admin_wallet, v_previous);

  update public.launches
     set cto_at = v_now, cto_reason = btrim(p_reason), fee_mode = 'stakers'
   where id = v_launch.id;

  insert into public.launch_metadata (
    chain_id, token_address, description, website_url, twitter_url, telegram_url, discord_url, extra_socials
  ) values (
    p_chain_id, v_launch.token_address,
    nullif(p_metadata->>'description', ''),
    nullif(p_metadata->>'website_url', ''),
    nullif(p_metadata->>'twitter_url', ''),
    nullif(p_metadata->>'telegram_url', ''),
    nullif(p_metadata->>'discord_url', ''),
    case when jsonb_typeof(p_metadata->'extra_socials') = 'array' then p_metadata->'extra_socials' else '[]'::jsonb end
  )
  on conflict (chain_id, token_address) do update set
    description = excluded.description,
    website_url = excluded.website_url,
    twitter_url = excluded.twitter_url,
    telegram_url = excluded.telegram_url,
    discord_url = excluded.discord_url,
    extra_socials = excluded.extra_socials;

  return v_now;
end;
$$;

revoke all on function public.record_launch_cto(int, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_launch_cto(int, text, text, text, jsonb) to service_role;

notify pgrst, 'reload schema';
