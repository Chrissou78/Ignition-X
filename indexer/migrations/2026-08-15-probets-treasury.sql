-- PROBETS treasury: liquifying deposited tokens, and sweeping the platform's
-- own cut out to the fee wallet.
--
-- Both are done BY AN OPERATOR, from the custodial wallet, by hand. Nothing
-- in the app holds a key that can spend that wallet, and this migration does
-- not change that — it gives those actions a record, and makes the fee sweep
-- move the ledger at the same time so the books stay true.
--
-- The distinction that matters:
--
--   LIQUIFY changes what the wallet is holding, not what it owes. Selling a
--   deposited token for ETH leaves every user balance exactly where it was.
--   So a liquify is an audit row and nothing else — writing a ledger entry
--   for it would invent money that never moved.
--
--   A FEE SWEEP does move the ledger. The platform's cut accrues to the
--   reserved PLATFORM balance at settlement; sending it out to the fee wallet
--   has to debit that balance, or the sum of every balance would keep
--   claiming the custodial wallet holds money that has left it.

create table if not exists public.probets_treasury_actions (
  id bigint generated always as identity primary key,
  -- 'liquify' | 'fee_sweep'
  kind text not null check (kind in ('liquify', 'fee_sweep')),
  -- What was sold (liquify) or sent (fee_sweep). Null for a native sweep.
  token_address text,
  token_symbol text,
  token_amount numeric,
  -- What came back from the sale, or what was sent to the fee wallet.
  eth_amount numeric,
  usd_value numeric,
  destination text,
  tx_hash text not null,
  note text,
  operator text not null,
  created_at timestamptz not null default now(),
  unique (kind, tx_hash)
);
create index if not exists probets_treasury_actions_at_idx
  on public.probets_treasury_actions (created_at desc);

alter table public.probets_treasury_actions disable row level security;

-- Record a sweep of the platform's accrued fees, and debit them in the same
-- transaction. apply_probets_ledger refuses to take the PLATFORM balance
-- below zero, so a sweep larger than what has actually accrued fails rather
-- than quietly reporting a negative float.
create or replace function public.record_probets_fee_sweep(
  p_usd_value numeric,
  p_eth_amount numeric,
  p_destination text,
  p_tx_hash text,
  p_operator text,
  p_note text
) returns bigint
language plpgsql
as $$
declare
  v_id bigint;
begin
  if p_usd_value is null or p_usd_value <= 0 then
    raise exception 'probets: sweep must be a positive amount';
  end if;

  insert into public.probets_treasury_actions
    (kind, eth_amount, usd_value, destination, tx_hash, operator, note)
  values
    ('fee_sweep', p_eth_amount, p_usd_value, p_destination, p_tx_hash, p_operator, p_note)
  returning id into v_id;

  -- log_index -1 is the same "no log, it was a plain transfer" slot the
  -- deposit route uses, and keeps the (tx_hash, log_index) uniqueness that
  -- stops one sweep being booked twice.
  perform public.apply_probets_ledger(
    'PLATFORM', 'USD', -p_usd_value, 'fee_sweep', null, p_tx_hash, -1,
    format('swept to %s', p_destination)
  );

  return v_id;
end;
$$;

notify pgrst, 'reload schema';
