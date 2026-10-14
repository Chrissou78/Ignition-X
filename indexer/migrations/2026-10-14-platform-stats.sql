-- Home page counters: coins launched, coins graduated, all-time volume (ETH value) and unique traders on one chain.
-- Run by the operator. The function only reads; the index at the end (for the recent-trades feed) briefly blocks
-- writes to swaps while it builds (seconds at today's size), so the indexer just waits.
-- Same visibility rules as the public lists: admin-hidden launches and launches still inside their stealth window
-- are left out.
--   volume: a first-generation swap's WETH leg (amount1 when the token sorts before WETH, else amount0, the pool's
--           own deltas, as frontend/hooks/useTradesHistory.ts reads them), a pair launch's indexer-computed
--           volume_eth (null, i.e. 0 here, when the pair had no ETH price at that block);
--   traders: distinct non-null wallets, compared case-insensitively; fee-liquidation and buy-back rows have none and are excluded anyway.
create or replace function public.get_platform_stats(p_chain_id bigint, p_weth text)
returns table(coins_launched bigint, coins_graduated bigint, volume_eth numeric, traders bigint)
language sql stable security definer
set search_path to 'public'
as $$
  with visible as (
    select l.id, l.token_address, l.version, l.graduated
    from public.launches l
    where l.chain_id = p_chain_id
      and not exists (select 1 from public.hidden_launches h where h.launch_id = l.id)
      and (l.stealth_until is null or l.stealth_until <= now())
  ),
  trades as (
    select s.wallet,
           case
             when v.version = 2 then coalesce(s.volume_eth, 0)
             when lower(v.token_address) < lower(p_weth) then abs(s.amount1::numeric) / 1e18
             else abs(s.amount0::numeric) / 1e18
           end as eth
    from public.swaps s
    join visible v on v.id = s.launch_id
    where s.chain_id = p_chain_id
      and not coalesce(s.is_fee_liquidation, false)
  )
  select (select count(*) from visible)::bigint,
         (select count(*) from visible where graduated)::bigint,
         (select coalesce(sum(eth), 0) from trades)::numeric,
         (select count(distinct lower(wallet)) from trades where wallet is not null)::bigint;
$$;

grant execute on function public.get_platform_stats(bigint, text) to anon, authenticated;

-- Serves the home page's recent-trades feed (latest swaps on a chain, newest first).
create index if not exists swaps_chain_block_log_idx on public.swaps (chain_id, block_number desc, log_index desc);

-- hidden_launches has row security on but no read policy, so the public (anon) key sees no rows and every public
-- list (board, sitemap, token page metadata) treats an admin-hidden launch as visible. Which launches are hidden is
-- not secret (it only removes them from lists), so anyone may read it; writes stay with the service role.
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'hidden_launches' and policyname = 'hidden_launches_public_read') then
    create policy hidden_launches_public_read on public.hidden_launches for select to anon, authenticated using (true);
  end if;
end $$;

-- The public key may read only which launches are hidden. hidden_by (the admin's wallet) and hidden_at stay private:
-- column grants, not just the row policy above, so even `select *` or an embed that names them is refused to anon.
-- The admin routes use the service role and are unaffected.
revoke select on public.hidden_launches from anon, authenticated;
grant select (launch_id, chain_id) on public.hidden_launches to anon, authenticated;
