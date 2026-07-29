-- Bug in the prior migration: get_token_holders()/get_wallet_holdings() were
-- created without SECURITY DEFINER, so they ran as whichever role called
-- them. The anon role (what the browser actually uses) has no RLS policy
-- granting it SELECT on the new token_balances table, so both functions
-- silently returned an empty array for every real visitor — no error, just
-- zero rows — while working fine when tested with the service_role key
-- (which bypasses RLS entirely). Both functions only ever expose read-only,
-- intentionally-public data, so SECURITY DEFINER (running as the function's
-- owner, which bypasses RLS) is the correct fix here, not opening up direct
-- table access. search_path is pinned explicitly, standard practice for any
-- SECURITY DEFINER function to prevent search-path hijacking.

create or replace function public.get_token_holders(
  p_launch_id bigint,
  p_project_token_is_token0 boolean,
  p_limit integer default 20
)
returns table(address text, balance numeric)
language sql
stable
security definer
set search_path = public
as $function$
  select tb.wallet_address as address, tb.balance
  from public.token_balances tb
  join public.launches l on l.id = tb.launch_id
  left join public.fee_locker_positions flp on flp.launch_id = l.id
  where tb.launch_id = p_launch_id
    and tb.balance > 0
    and tb.wallet_address <> lower(l.pool_address)
    and (flp.staking_pool_address is null or tb.wallet_address <> lower(flp.staking_pool_address))
  order by tb.balance desc
  limit p_limit;
$function$;

create or replace function public.get_wallet_holdings(
  p_chain_id bigint,
  p_wallet text
)
returns table(launch_id bigint, token_address text, symbol text, name text, balance numeric)
language sql
stable
security definer
set search_path = public
as $function$
  select l.id as launch_id, l.token_address, l.symbol, l.name, tb.balance
  from public.token_balances tb
  join public.launches l on l.id = tb.launch_id
  where l.chain_id = p_chain_id
    and tb.wallet_address = lower(p_wallet)
    and tb.balance > 0
  order by tb.balance desc;
$function$;
