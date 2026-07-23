-- Fix: swaps.recipient is always PlatformFeeRouterV2 (it receives the pool's
-- output itself before forwarding the net amount on to the real trader), so
-- both the Trades tab and get_token_holders() have been attributing every
-- trade to the router instead of the user, and crediting the router with
-- the router's own in-kind fee-liquidation swaps as if they were holdings.
-- See PlatformFeeRouterV2's own SwapExecuted event for the real trader.

alter table swaps add column if not exists wallet text;
alter table swaps add column if not exists is_fee_liquidation boolean not null default false;
create index if not exists idx_swaps_wallet on swaps (wallet);

create or replace function public.get_token_holders(
  p_launch_id bigint,
  p_project_token_is_token0 boolean,
  p_limit integer default 20
)
returns table(address text, balance numeric)
language sql
stable
as $function$
  select
    lower(wallet) as address,
    sum(
      case when p_project_token_is_token0 then -amount0::numeric
           else -amount1::numeric end
    ) as balance
  from swaps
  where launch_id = p_launch_id
    and wallet is not null
    and not is_fee_liquidation
  group by lower(wallet)
  having sum(
      case when p_project_token_is_token0 then -amount0::numeric
           else -amount1::numeric end
    ) > 0
  order by balance desc
  limit p_limit;
$function$;
