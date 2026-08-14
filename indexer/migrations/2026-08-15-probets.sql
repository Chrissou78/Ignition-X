-- PROBETS: sports betting and prediction markets (bet.hoodxchange.com).
--
-- Custodial by decision: user funds sit in a platform wallet between deposit
-- and withdrawal, and every balance change is a row in probets_ledger. That
-- makes the ledger the single source of truth for what is owed to whom, and
-- it must always reconcile against the wallet's real holdings — there is no
-- contract enforcing it, so the accounting has to be auditable by inspection.
--
-- Pools are accounted in USD. A bet placed in any token is priced at bet time
-- and (for launched tokens) liquified to ETH/USDG immediately, so a token
-- moving between bet and kickoff cannot distort a payout. The USD figure is
-- stored per bet and never recomputed.

-- ---------------------------------------------------------------------------
-- Fixtures, synced from ESPN's public API (no key, no cost). event_id is
-- ESPN's own id, which is stable and is what settlement keys off.
-- ---------------------------------------------------------------------------
create table if not exists public.probets_events (
  id bigint generated always as identity primary key,
  league text not null check (league in ('nfl', 'ncaaf')),
  event_id text not null,
  name text not null,
  short_name text,
  starts_at timestamptz not null,
  season_year int,
  season_type int,
  week int,
  home_team text not null,
  home_abbr text,
  home_logo text,
  away_team text not null,
  away_abbr text,
  away_logo text,
  home_score int,
  away_score int,
  -- ESPN's own status vocabulary: pre / in / post.
  state text not null default 'pre',
  completed boolean not null default false,
  synced_at timestamptz not null default now(),
  unique (league, event_id)
);
create index if not exists probets_events_starts_idx on public.probets_events (starts_at);
create index if not exists probets_events_state_idx on public.probets_events (state, starts_at);

-- ---------------------------------------------------------------------------
-- A market is one question with two or more outcomes. Game markets attach to
-- an event; platform markets (will this token bond, who bonds next) do not,
-- which is why event_id is nullable.
-- ---------------------------------------------------------------------------
create table if not exists public.probets_markets (
  id bigint generated always as identity primary key,
  event_row_id bigint references public.probets_events(id) on delete cascade,
  -- 'moneyline' | 'first_score' | 'total_touchdowns' | 'token_bonds' | 'next_bond'
  kind text not null,
  question text not null,
  -- Free-form per kind: the token address for token_bonds, a line for totals.
  subject jsonb,
  -- Betting closes here. Kickoff for game markets; explicit for platform ones.
  closes_at timestamptz not null,
  -- open -> closed -> settled, or voided (refunds every stake in full).
  status text not null default 'open' check (status in ('open', 'closed', 'settled', 'voided')),
  winning_outcome_id bigint,
  settled_at timestamptz,
  -- What the result was read from, so a settlement can be checked later.
  settlement_source text,
  created_by text,
  created_at timestamptz not null default now()
);
create index if not exists probets_markets_status_idx on public.probets_markets (status, closes_at);
create index if not exists probets_markets_event_idx on public.probets_markets (event_row_id);

create table if not exists public.probets_outcomes (
  id bigint generated always as identity primary key,
  market_id bigint not null references public.probets_markets(id) on delete cascade,
  label text not null,
  -- Ties an outcome to something checkable: {"side":"home"} for a moneyline,
  -- so settlement is a lookup rather than a human reading a label.
  resolver jsonb,
  sort_order int not null default 0
);
create index if not exists probets_outcomes_market_idx on public.probets_outcomes (market_id);

-- ---------------------------------------------------------------------------
-- Bets. stake_usd is the pool's unit of account and is frozen at bet time;
-- token_address/token_amount record what was actually handed over, for the
-- audit trail and for the liquify step.
-- ---------------------------------------------------------------------------
create table if not exists public.probets_bets (
  id bigint generated always as identity primary key,
  market_id bigint not null references public.probets_markets(id) on delete cascade,
  outcome_id bigint not null references public.probets_outcomes(id) on delete cascade,
  wallet_address text not null,
  token_address text not null,
  token_symbol text,
  token_amount numeric not null,
  -- Price used to value the stake, kept so a payout can be explained.
  token_usd_price numeric not null,
  stake_usd numeric not null check (stake_usd > 0),
  payout_usd numeric,
  -- 10% of the GAIN, not of the stake — charged only on winnings.
  fee_usd numeric,
  status text not null default 'open' check (status in ('open', 'won', 'lost', 'refunded')),
  placed_at timestamptz not null default now(),
  settled_at timestamptz
);
create index if not exists probets_bets_market_idx on public.probets_bets (market_id);
create index if not exists probets_bets_wallet_idx on public.probets_bets (lower(wallet_address));
create index if not exists probets_bets_outcome_idx on public.probets_bets (outcome_id);

-- ---------------------------------------------------------------------------
-- Custodial balances. The ledger is append-only and authoritative; the
-- balance table is a running total kept in step by apply_probets_ledger so a
-- balance can never drift from the entries that produced it.
-- ---------------------------------------------------------------------------
create table if not exists public.probets_balances (
  id bigint generated always as identity primary key,
  wallet_address text not null,
  -- Withdrawable assets only. Launched tokens are liquified on receipt, so a
  -- balance is always in something the platform can actually pay out.
  asset text not null check (asset in ('USD')),
  amount numeric not null default 0 check (amount >= 0),
  updated_at timestamptz not null default now(),
  unique (wallet_address, asset)
);
create index if not exists probets_balances_wallet_idx on public.probets_balances (lower(wallet_address));

create table if not exists public.probets_ledger (
  id bigint generated always as identity primary key,
  wallet_address text not null,
  asset text not null,
  -- Signed: deposits and winnings positive, stakes and withdrawals negative.
  delta numeric not null,
  -- 'deposit' | 'withdrawal' | 'bet' | 'payout' | 'refund' | 'fee'
  kind text not null,
  bet_id bigint references public.probets_bets(id) on delete set null,
  -- On-chain reference for deposits and withdrawals; unique so a deposit can
  -- never be credited twice, the same idempotency rule the indexer uses.
  tx_hash text,
  log_index bigint,
  note text,
  created_at timestamptz not null default now(),
  unique (tx_hash, log_index)
);
create index if not exists probets_ledger_wallet_idx on public.probets_ledger (lower(wallet_address), created_at);

-- Applies a ledger entry and moves the balance in one transaction, so the two
-- can never disagree. Returns false when the entry already exists (a re-read
-- of the same deposit), true when it was applied.
create or replace function public.apply_probets_ledger(
  p_wallet text,
  p_asset text,
  p_delta numeric,
  p_kind text,
  p_bet_id bigint,
  p_tx_hash text,
  p_log_index bigint,
  p_note text
) returns boolean
language plpgsql
as $$
declare
  v_balance numeric;
begin
  if p_tx_hash is not null then
    insert into public.probets_ledger (wallet_address, asset, delta, kind, bet_id, tx_hash, log_index, note)
    values (p_wallet, p_asset, p_delta, p_kind, p_bet_id, p_tx_hash, p_log_index, p_note)
    on conflict (tx_hash, log_index) do nothing;
    if not found then
      return false;
    end if;
  else
    insert into public.probets_ledger (wallet_address, asset, delta, kind, bet_id, tx_hash, log_index, note)
    values (p_wallet, p_asset, p_delta, p_kind, p_bet_id, null, null, p_note);
  end if;

  insert into public.probets_balances (wallet_address, asset, amount, updated_at)
  values (p_wallet, p_asset, p_delta, now())
  on conflict (wallet_address, asset) do update set
    amount = public.probets_balances.amount + excluded.amount,
    updated_at = now()
  returning amount into v_balance;

  -- The check constraint already refuses a negative balance, but naming it
  -- here makes the failure legible instead of a raw constraint violation.
  if v_balance < 0 then
    raise exception 'probets: ledger entry would overdraw %, balance would be %', p_wallet, v_balance;
  end if;

  return true;
end;
$$;

alter table public.probets_events disable row level security;
alter table public.probets_markets disable row level security;
alter table public.probets_outcomes disable row level security;
alter table public.probets_bets disable row level security;
alter table public.probets_balances disable row level security;
alter table public.probets_ledger disable row level security;

grant select on public.probets_events to anon, authenticated;
grant select on public.probets_markets to anon, authenticated;
grant select on public.probets_outcomes to anon, authenticated;
grant select on public.probets_bets to anon, authenticated;

notify pgrst, 'reload schema';
