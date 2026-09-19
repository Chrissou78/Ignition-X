-- Position engine tables for the perp venue.
--
-- RLS POSTURE — READ THIS BEFORE ADDING A TABLE HERE.
--
-- Postgres does not refuse an RLS-filtered read; it returns ZERO ROWS. A table
-- with RLS enabled and no SELECT policy is not "forbidden" to the anon key the
-- frontend uses — it is silently, permanently EMPTY, and every diagnostic run
-- against it honestly reports "0 rows". That already cost this repo real
-- debugging time once; see 2026-09-02-lock-and-staking-read-grants.sql.
--
-- These tables hold user positions and collateral, so the posture here is the
-- OPPOSITE of the mirror tables in that migration: RLS ON, no anon grants, no
-- SELECT policy, service-role only. The frontend must NEVER read these with the
-- anon key — it reads through an API route that holds the service-role key and
-- filters by the authenticated account. If a frontend query against these
-- tables ever returns an empty array, that is this policy working, not a bug.
--
-- AMOUNTS are numeric(78,0), holding integer wei at the engine's fixed scales:
-- USD amounts at 6dp, prices at 8dp. They are never float, and they arrive from
-- the engine as strings so that JS bigint precision survives the round trip.

-- ---------------------------------------------------------------------------
-- Accounts and markets
-- ---------------------------------------------------------------------------
create table if not exists public.perp_accounts (
  id            uuid primary key default gen_random_uuid(),
  wallet        text        not null unique,
  chain         text        not null,
  kyc_tier      int         not null default 0,
  created_at    timestamptz not null default now()
);

create table if not exists public.perp_markets (
  id                 text        primary key,      -- 'SOL', 'ETH', 'BTC'
  pyth_feed_id       text        not null,
  max_leverage       int,                          -- null = not listed
  params             jsonb       not null,
  halted             boolean     not null default false,
  drift_since        timestamptz,
  -- Funding is charged hourly, but a tick fires several times a SECOND. This
  -- marker is what stops the same hour being charged on every tick.
  last_funding_at    timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create table if not exists public.perp_depth_samples (
  id          bigserial   primary key,
  market_id   text        not null references public.perp_markets(id),
  depth_usd   numeric(78,0) not null,
  at          timestamptz not null default now()
);

create index if not exists perp_depth_samples_market_at
  on public.perp_depth_samples (market_id, at desc);

-- ---------------------------------------------------------------------------
-- Positions
-- ---------------------------------------------------------------------------
create table if not exists public.perp_positions (
  id            uuid          primary key default gen_random_uuid(),
  account_id    uuid          not null references public.perp_accounts(id),
  market_id     text          not null references public.perp_markets(id),
  side          text          not null check (side in ('long', 'short')),
  collateral    numeric(78,0) not null,
  notional      numeric(78,0) not null,
  entry_price   numeric(78,0) not null,
  funding_owed  numeric(78,0) not null default 0,
  opened_at     timestamptz   not null default now(),
  closed_at     timestamptz,
  close_reason  text          check (close_reason in ('trader','liquidation','force_close','adl'))
);

-- The engine's hottest query: every open position in one market.
create index if not exists perp_positions_open_by_market
  on public.perp_positions (market_id) where closed_at is null;

create index if not exists perp_positions_by_account
  on public.perp_positions (account_id, opened_at desc);

-- ---------------------------------------------------------------------------
-- Ledgers
-- ---------------------------------------------------------------------------
create table if not exists public.perp_funding_accruals (
  id           bigserial     primary key,
  position_id  uuid          not null references public.perp_positions(id),
  amount       numeric(78,0) not null,   -- signed; positive means the trader owes
  at           timestamptz   not null default now()
);

create index if not exists perp_funding_accruals_position
  on public.perp_funding_accruals (position_id, at desc);

create table if not exists public.perp_closes (
  id               bigserial     primary key,
  position_id      uuid          not null references public.perp_positions(id),
  reason           text          not null,
  fraction_bps     numeric(78,0) not null,
  close_price      numeric(78,0) not null,
  realised_pnl     numeric(78,0) not null,
  performance_fee  numeric(78,0) not null,
  penalty          numeric(78,0) not null,
  -- The part of this close's shortfall the insurance fund could not absorb.
  --
  -- A close below the bankruptcy price leaves a hole: under internalisation the
  -- counterparty's profit has no source. The fund covers what it can and the
  -- REMAINDER IS RECORDED HERE, not dropped — ADL execution is deferred to a
  -- later spec, and a hole that exists only as a smaller fund balance is one
  -- nobody can find afterwards.
  shortfall_uncovered numeric(78,0) not null default 0,
  at               timestamptz   not null default now()
);

-- The table above is created `if not exists`, so a re-run against a database
-- that already has it would silently skip the column.
alter table public.perp_closes
  add column if not exists shortfall_uncovered numeric(78,0) not null default 0;

-- Single-row running balance. The insurance fund is accounted SEPARATELY from
-- fund equity and is NOT distributable — it is not part of the 50/50 split.
create table if not exists public.perp_insurance_fund (
  id          int           primary key default 1,
  balance     numeric(78,0) not null default 0,
  updated_at  timestamptz   not null default now(),
  constraint perp_insurance_fund_singleton check (id = 1)
);

insert into public.perp_insurance_fund (id, balance)
  values (1, 0) on conflict (id) do nothing;

-- Platform revenue, recorded per accrual WITH ITS SOURCE rather than as a
-- single running total.
--
-- The source breakdown is not bookkeeping nicety: the fund's 50% is net of
-- direct trading costs, so the split cannot be computed from one opaque
-- number, and an investor is entitled to know whether the return came from
-- borrow interest, performance fees or liquidation penalties. Those three
-- lines behave completely differently across a market cycle.
create table if not exists public.perp_revenue (
  id         bigserial     primary key,
  market_id  text          not null references public.perp_markets(id),
  source     text          not null check (source in ('borrow', 'performance_fee', 'penalty_share')),
  amount     numeric(78,0) not null check (amount >= 0),
  at         timestamptz   not null default now()
);

create index if not exists perp_revenue_market_source
  on public.perp_revenue (market_id, source, at desc);

-- What the execution layer (Spec 2) consumes. This engine publishes; it does
-- not hedge.
create table if not exists public.perp_net_exposure (
  market_id   text          primary key references public.perp_markets(id),
  net_usd     numeric(78,0) not null,
  updated_at  timestamptz   not null default now()
);

-- ---------------------------------------------------------------------------
-- RLS: on everywhere, granted to nobody. Service role bypasses RLS regardless.
-- ---------------------------------------------------------------------------
alter table public.perp_accounts         enable row level security;
alter table public.perp_markets          enable row level security;
alter table public.perp_depth_samples    enable row level security;
alter table public.perp_positions        enable row level security;
alter table public.perp_funding_accruals enable row level security;
alter table public.perp_closes           enable row level security;
alter table public.perp_insurance_fund   enable row level security;
alter table public.perp_net_exposure     enable row level security;
alter table public.perp_revenue          enable row level security;

revoke all on public.perp_accounts, public.perp_markets, public.perp_depth_samples,
               public.perp_positions, public.perp_funding_accruals, public.perp_closes,
               public.perp_insurance_fund, public.perp_net_exposure, public.perp_revenue
  from public, anon, authenticated;

-- Sequences too. A bigserial's sequence carries its own grants, so revoking
-- the table alone can still leave nextval() and the current counter reachable.
--
-- NAMED, never `all sequences in schema public`. This database already holds
-- the launchpad's tables, and a schema-wide revoke would strip anon and
-- authenticated of USAGE on sequences backing those tables — silently breaking
-- any insert path the frontend legitimately has. Only the four sequences this
-- migration creates belong to it.
revoke all on sequence
  public.perp_depth_samples_id_seq,
  public.perp_funding_accruals_id_seq,
  public.perp_closes_id_seq,
  public.perp_revenue_id_seq
  from public, anon, authenticated;

-- Verification: NEITHER anon NOR authenticated may hold any privilege on these
-- tables. Expect zero rows.
--
-- Checking only 'anon' would miss exactly the failure this file exists to
-- prevent: the revoke above names both roles, so a verification that inspects
-- one of them cannot detect the other being granted back.
select grantee, table_name, privilege_type
  from information_schema.role_table_grants
 where grantee in ('anon', 'authenticated')
   and table_schema = 'public'
   and table_name like 'perp\_%';

-- ---------------------------------------------------------------------------
-- One tick, one transaction.
--
-- Funding, closes and the insurance delta must land together or not at all. At
-- 20x, a book that is "briefly inconsistent" is a book being liquidated against
-- numbers that are already wrong.
-- ---------------------------------------------------------------------------
-- `create or replace` matches on the full argument list, so adding
-- p_expected_funding_from would leave the previous 9-argument version in place
-- as a second overload rather than replacing it. Two overloads make both the
-- unqualified `revoke all on function` below and PostgREST's RPC resolution
-- ambiguous — and the old one is precisely the version without the guard.
drop function if exists public.apply_perp_tick(
  text, timestamptz, jsonb, numeric, jsonb, numeric, timestamptz, timestamptz, jsonb
);

create or replace function public.apply_perp_tick(
  p_market_id       text,
  p_at              timestamptz,
  p_funding         jsonb,
  p_insurance_delta numeric,
  p_revenue         jsonb,
  p_net_exposure    numeric,
  p_drift_since     timestamptz,
  p_expected_funding_from timestamptz,
  p_funding_through timestamptz,
  p_closes          jsonb
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  rec jsonb;
  v_rows int;
begin
  for rec in select * from jsonb_array_elements(p_funding) loop
    update public.perp_positions
       set funding_owed = funding_owed + (rec->>'amount')::numeric
     where id = (rec->>'position_id')::uuid;

    insert into public.perp_funding_accruals (position_id, amount, at)
      values ((rec->>'position_id')::uuid, (rec->>'amount')::numeric, p_at);
  end loop;

  for rec in select * from jsonb_array_elements(p_closes) loop
    insert into public.perp_closes
      (position_id, reason, fraction_bps, close_price, realised_pnl, performance_fee,
       penalty, shortfall_uncovered, at)
    values
      ((rec->>'position_id')::uuid, rec->>'reason', (rec->>'fraction_bps')::numeric,
       (rec->>'close_price')::numeric, (rec->>'realised_pnl')::numeric,
       (rec->>'performance_fee')::numeric, (rec->>'penalty')::numeric,
       coalesce((rec->>'shortfall_uncovered')::numeric, 0), p_at);

    if (rec->>'fraction_bps')::numeric >= 10000 then
      update public.perp_positions
         set closed_at = p_at, close_reason = rec->>'reason'
       where id = (rec->>'position_id')::uuid;
    else
      -- A partial SETTLES, it does not merely shrink.
      --
      -- The ladder picks the fraction by solving E − f·P = T·M·(1 − f), and
      -- that identity only holds if post-close collateral is
      -- C + realised_pnl − performance_fee − penalty. Updating notional alone
      -- erases the trader's realised loss and pays the penalty — which the same
      -- tick credits to perp_revenue and perp_insurance_fund — out of nothing.
      -- All three values are already on this close row.
      update public.perp_positions
         set notional   = notional - (notional * (rec->>'fraction_bps')::numeric / 10000),
             collateral = collateral
                        + (rec->>'realised_pnl')::numeric
                        - (rec->>'performance_fee')::numeric
                        - (rec->>'penalty')::numeric
       where id = (rec->>'position_id')::uuid;
    end if;
  end loop;

  for rec in select * from jsonb_array_elements(p_revenue) loop
    insert into public.perp_revenue (market_id, source, amount, at)
      values (p_market_id, rec->>'source', (rec->>'amount')::numeric, p_at);
  end loop;

  update public.perp_insurance_fund
     set balance = balance + p_insurance_delta, updated_at = p_at
   where id = 1;

  insert into public.perp_net_exposure (market_id, net_usd, updated_at)
       values (p_market_id, p_net_exposure, p_at)
  on conflict (market_id)
    do update set net_usd = excluded.net_usd, updated_at = excluded.updated_at;

  -- OPTIMISTIC CONCURRENCY on the funding marker.
  --
  -- Setting last_funding_at unconditionally makes this function safe only for
  -- as long as exactly one process ever calls it. Two — a pm2 restart with
  -- overlap, a blue/green deploy, someone running `npm start` locally against
  -- prod — read the same marker, compute the same elapsed hours, and both
  -- apply them. The engine's own comment calls re-charging the same hour
  -- confiscatory, and the in-process guard that prevents it cannot see a
  -- second process.
  --
  -- The guard is the marker itself: the update lands only if it still holds
  -- the value the caller read. The loser of the race updates zero rows.
  --
  -- Compared at MILLISECOND precision, which is not a nicety. timestamptz keeps
  -- microseconds and a JS Date does not, so a marker written by `default now()`
  -- comes back to the engine truncated and would never compare equal to the
  -- stored value — the guard would reject every tick forever, starting with the
  -- first one after a market is inserted, and there would be no path out of it.
  -- The engine only ever writes whole milliseconds, so nothing is lost.
  update public.perp_markets
     set drift_since     = p_drift_since,
         last_funding_at = p_funding_through,
         updated_at      = p_at
   where id = p_market_id
     and date_trunc('milliseconds', last_funding_at)
       = date_trunc('milliseconds', p_expected_funding_from);

  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    -- RAISE, not return. Everything above — the funding accruals, the closes,
    -- the revenue rows, the insurance delta — was written by this same
    -- transaction, and a tick whose marker moved under it must land NONE of
    -- it. The exception propagates out of the function uncaught (there is
    -- deliberately no begin/exception block wrapping this body: catching it
    -- would open a subtransaction and roll back only the part inside it), so
    -- the whole statement, and with it the transaction, aborts.
    --
    -- 40001 serialization_failure: the caller sees a retriable conflict rather
    -- than a silent double-charge, and standard client retry logic recognises
    -- the code.
    raise exception
      'apply_perp_tick(%): funding marker moved, expected % — tick discarded',
      p_market_id, p_expected_funding_from
      using errcode = '40001';
  end if;
end;
$$;

-- PUBLIC, not just the two named roles.
--
-- CREATE FUNCTION grants EXECUTE to PUBLIC by default, and every role is
-- implicitly a member of PUBLIC — so revoking from anon and authenticated
-- alone leaves the grant they inherit through PUBLIC intact. This function is
-- SECURITY DEFINER with unrestricted write access to positions, collateral and
-- the insurance fund, and PostgREST exposes it as an RPC endpoint. Revoking the
-- tables and leaving this reachable would hand the anon key a writable door
-- into everything the tables were locked down to protect.
revoke all on function public.apply_perp_tick from public, anon, authenticated;

-- Verification: neither role may execute it, by any route. Expect zero rows.
select grantee, privilege_type
  from information_schema.role_routine_grants
 where routine_schema = 'public'
   and routine_name = 'apply_perp_tick'
   and grantee in ('public', 'PUBLIC', 'anon', 'authenticated');
