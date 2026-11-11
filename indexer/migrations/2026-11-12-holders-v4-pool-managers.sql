-- get_token_holders: leave out every chain's Uniswap V4 PoolManager, not only Robinhood Chain's.
--
-- A V2 launch's liquidity sits in the V4 PoolManager, which custodies every V4 pool's tokens, so it is never a holder.
-- The 2026-10-09 migration hard-coded Robinhood Chain's PoolManager; on Elysium (live 2026-11-12) the launch's own
-- pool therefore topped its holders list. This replaces the function with the same signature, language, volatility
-- and SECURITY DEFINER / search_path, so grants and callers are unchanged, and lists both chains' PoolManagers.
-- A chain added later adds its PoolManager here (docs/multichain/adding-a-chain.md). The site also drops them
-- client-side (hooks/useTokenHolders.ts), so this only restores the full count of rows returned.
--
-- Run it twice and nothing happens the second time.
--
-- To roll back: re-run the get_token_holders definition from 2026-10-09-v2-launches.sql.

create or replace function public.get_token_holders(p_launch_id bigint, p_project_token_is_token0 boolean, p_limit integer default 20)
returns table(address text, balance numeric)
language sql stable security definer
set search_path to 'public'
as $$
  select tb.wallet_address as address, tb.balance
  from public.token_balances tb
  join public.launches l on l.id = tb.launch_id
  left join public.fee_locker_positions flp on flp.launch_id = l.id
  where tb.launch_id = p_launch_id
    and tb.balance > 0
    and (l.pool_address is null or tb.wallet_address <> lower(l.pool_address))
    and (l.version = 1 or tb.wallet_address not in (
      '0x8366a39cc670b4001a1121b8f6a443a643e40951', -- Robinhood Chain (4663)
      '0xe2e105d3f7209a9da11f83ccf3e7398a753823f1'  -- Elysium (99901)
    ))
    and (l.staking_pool_address is null or tb.wallet_address <> lower(l.staking_pool_address))
    and (flp.staking_pool_address is null or tb.wallet_address <> lower(flp.staking_pool_address))
  order by tb.balance desc
  limit p_limit;
$$;
