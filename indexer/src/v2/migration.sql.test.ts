// The V2 launches migration, run in a real Postgres (PGlite). The tables
// predate the migrations folder, so minimal stand-ins are created first with
// the columns copied one-for-one from the live schema dump (only the ones
// the migration and get_token_holders touch matter, but the lists are kept
// whole so a clash with a new column name would show up here).
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
async function raises(db: PGlite, sql: string, pattern: RegExp): Promise<boolean> {
  try { await db.query(sql); return false; } catch (e: any) { return pattern.test(String(e?.message)); }
}

const here = dirname(fileURLToPath(import.meta.url));
const migration = readFileSync(join(here, "..", "..", "migrations", "2026-10-09-v2-launches.sql"), "utf8");

const POOL_MANAGER = "0x8366a39cc670b4001a1121b8f6a443a643e40951";

const db = new PGlite();
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin;

  create table public.launches (
    id bigint generated always as identity primary key,
    chain_id bigint not null,
    position_id bigint not null,
    token_address text not null,
    pool_address text not null,
    creator text not null,
    name text not null,
    symbol text not null,
    nft_token_id bigint not null,
    tx_hash text not null,
    block_number bigint not null,
    "timestamp" timestamp with time zone not null,
    project_token_is_token0 boolean,
    graduated boolean default false not null,
    graduated_at timestamp with time zone,
    eth_collected_running numeric default 0 not null,
    fee_mode text,
    cto_at timestamp with time zone,
    cto_reason text,
    constraint launches_fee_mode_check check ((fee_mode = any (array['stakers'::text, 'creator'::text]))),
    constraint launches_chain_token_unique unique (chain_id, token_address)
  );
  create table public.fee_locker_positions (
    id bigint generated always as identity primary key,
    launch_id bigint not null references public.launches (id),
    creator_owner text not null,
    creator_recipient text not null,
    recipient_renounced boolean default false not null,
    updated_at timestamp with time zone default now() not null,
    staking_pool_address text
  );
  create table public.staking_reward_events (
    id bigint generated always as identity primary key,
    chain_id bigint not null,
    launch_id bigint not null references public.launches (id),
    staking_pool_address text not null,
    weth_amount numeric not null,
    token_to_rewards numeric not null,
    token_to_bonus_reserve numeric not null,
    tx_hash text not null,
    log_index bigint not null,
    block_number bigint not null,
    "timestamp" timestamp with time zone not null,
    unique (tx_hash, log_index)
  );
  create table public.swaps (
    id bigint generated always as identity primary key,
    chain_id bigint not null,
    launch_id bigint not null references public.launches (id),
    pool_address text not null,
    sender text not null,
    amount0 text not null,
    amount1 text not null,
    sqrt_price_x96 text not null,
    tick integer not null,
    tx_hash text not null,
    log_index integer not null,
    block_number bigint not null,
    "timestamp" timestamp with time zone not null,
    recipient text,
    wallet text,
    is_fee_liquidation boolean default false not null,
    unique (tx_hash, log_index)
  );
  create table public.token_balances (
    id bigint generated always as identity primary key,
    chain_id bigint not null,
    launch_id bigint not null references public.launches (id),
    token_address text not null,
    wallet_address text not null,
    balance numeric default 0 not null,
    updated_at timestamp with time zone default now() not null,
    unique (launch_id, wallet_address)
  );
  create table public.token_burns (
    id bigint generated always as identity primary key,
    chain_id bigint not null,
    launch_id bigint not null references public.launches (id),
    burner text not null,
    amount numeric not null,
    tx_hash text not null,
    log_index integer not null,
    block_number bigint not null,
    "timestamp" timestamp with time zone not null,
    source text default 'spontaneous'::text not null,
    position_id numeric,
    claim_tx_hash text,
    fee_locker_position_id bigint references public.fee_locker_positions (id),
    constraint token_burns_source_check check ((source = any (array['spontaneous'::text, 'auto_claim'::text]))),
    unique (tx_hash, log_index)
  );

  -- The other tables that hang off a launch (by launch_id, or by chain and token address), and the per-event
  -- marker tables keyed by (tx_hash, log_index), as the live dump has them, for the rollback's deletes.
  create table public.candles (
    id bigint generated always as identity primary key,
    chain_id bigint not null,
    launch_id bigint not null references public.launches (id),
    interval text not null,
    bucket_start timestamp with time zone not null,
    close numeric,
    unique (launch_id, interval, bucket_start)
  );
  create table public.candle_swap_events (tx_hash text not null, log_index bigint not null, primary key (tx_hash, log_index));
  create table public.graduation_tracking_events (tx_hash text not null, log_index bigint not null, primary key (tx_hash, log_index));
  create table public.stake_events (tx_hash text not null, log_index bigint not null, primary key (tx_hash, log_index));
  create table public.token_transfer_events (tx_hash text not null, log_index bigint not null, primary key (tx_hash, log_index));
  create table public.staked_balances (
    id bigint generated always as identity primary key,
    chain_id bigint not null,
    launch_id bigint not null references public.launches (id),
    wallet_address text not null,
    balance numeric default 0 not null,
    unique (launch_id, wallet_address)
  );
  create table public.hidden_launches (
    id bigint generated always as identity primary key,
    chain_id bigint not null,
    launch_id bigint not null references public.launches (id),
    hidden_by text not null default '0xadmin'
  );
  create table public.rugged_launches (
    id bigint generated always as identity primary key,
    chain_id bigint not null,
    launch_id bigint not null references public.launches (id),
    flagged_by text not null default '0xadmin'
  );
  create table public.launch_metadata (
    id bigint generated always as identity primary key,
    chain_id bigint not null,
    token_address text not null,
    description text,
    constraint launch_metadata_fk foreign key (chain_id, token_address) references public.launches (chain_id, token_address) on delete cascade
  );
  create table public.launch_cto_history (
    id bigint generated always as identity primary key,
    chain_id integer not null,
    token_address text not null,
    reason text not null default 'takeover',
    admin_wallet text not null default '0xadmin'
  );
  create table public.fee_collections (
    id bigint generated always as identity primary key,
    position_id bigint not null references public.fee_locker_positions (id),
    amount_to_creator numeric
  );

  create table public.chains (id bigint primary key, slug text not null unique);
  insert into public.chains (id, slug) values (4663, 'robinhood');

  -- The live leaderboards, copied from the dump: the originals as the migration finds them, and the same bodies
  -- under reference names so V1 behaviour can be compared after the migration replaces the originals.
  create function public.get_builder_leaderboard(p_chain_slug text, p_limit integer default 20) returns table(creator text, launch_count bigint, total_burned numeric)
    language sql stable as $$
    select l.creator, count(distinct l.id) as launch_count, coalesce(sum(tb.amount::numeric), 0) / 1e18 as total_burned
    from launches l join chains c on c.id = l.chain_id and c.slug = p_chain_slug left join token_burns tb on tb.launch_id = l.id
    group by l.creator order by launch_count desc, total_burned desc limit p_limit;
  $$;
  create function public.get_builder_leaderboard_v1_reference(p_chain_slug text, p_limit integer default 20) returns table(creator text, launch_count bigint, total_burned numeric)
    language sql stable as $$
    select l.creator, count(distinct l.id) as launch_count, coalesce(sum(tb.amount::numeric), 0) / 1e18 as total_burned
    from launches l join chains c on c.id = l.chain_id and c.slug = p_chain_slug left join token_burns tb on tb.launch_id = l.id
    group by l.creator order by launch_count desc, total_burned desc limit p_limit;
  $$;
  create function public.get_creator_leaderboard(p_chain_slug text, p_limit integer default 20) returns table(creator text, launch_count bigint)
    language sql stable as $$
    select l.creator, count(*) as launch_count from launches l join chains c on c.id = l.chain_id where c.slug = p_chain_slug
    group by l.creator order by launch_count desc limit p_limit;
  $$;
  create function public.get_creator_leaderboard_v1_reference(p_chain_slug text, p_limit integer default 20) returns table(creator text, launch_count bigint)
    language sql stable as $$
    select l.creator, count(*) as launch_count from launches l join chains c on c.id = l.chain_id where c.slug = p_chain_slug
    group by l.creator order by launch_count desc limit p_limit;
  $$;
  grant all on function public.get_builder_leaderboard(text, integer) to anon, authenticated, service_role;
  grant all on function public.get_creator_leaderboard(text, integer) to anon, authenticated, service_role;

  -- The live get_token_holders, copied from the dump, kept under another name as the reference for V1 behaviour.
  create function public.get_token_holders_v1_reference(p_launch_id bigint, p_project_token_is_token0 boolean, p_limit integer default 20)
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
      and tb.wallet_address <> lower(l.pool_address)
      and (flp.staking_pool_address is null or tb.wallet_address <> lower(flp.staking_pool_address))
    order by tb.balance desc
    limit p_limit;
  $$;
  create function public.get_token_holders(p_launch_id bigint, p_project_token_is_token0 boolean, p_limit integer default 20)
  returns table(address text, balance numeric)
  language sql stable security definer
  set search_path to 'public'
  as $$ select * from public.get_token_holders_v1_reference(p_launch_id, p_project_token_is_token0, p_limit) $$;
  grant all on function public.get_token_holders(bigint, boolean, integer) to anon, authenticated, service_role;
`);

// A V1 launch, inserted exactly the way the indexer does today: none of the new columns are named.
const V1_POOL = "0xAAAA000000000000000000000000000000000001";
const V1_STAKING = "0x5555000000000000000000000000000000000001";
await db.exec(`
  insert into public.launches (chain_id, position_id, token_address, pool_address, creator, name, symbol, nft_token_id, tx_hash, block_number, "timestamp")
  values (4663, 7, '0x1111000000000000000000000000000000000001', '${V1_POOL}', '0xc', 'One', 'ONE', 70, '0xtx1', 100, now());
  insert into public.fee_locker_positions (launch_id, creator_owner, creator_recipient, staking_pool_address) values (1, '0xo', '0xr', '${V1_STAKING}');
  insert into public.token_balances (chain_id, launch_id, token_address, wallet_address, balance) values
    (4663, 1, '0x1111000000000000000000000000000000000001', '${V1_POOL.toLowerCase()}', 1000),
    (4663, 1, '0x1111000000000000000000000000000000000001', '${V1_STAKING}', 900),
    (4663, 1, '0x1111000000000000000000000000000000000001', '${POOL_MANAGER}', 50),
    (4663, 1, '0x1111000000000000000000000000000000000001', '0xaaaa00000000000000000000000000000000000a', 300),
    (4663, 1, '0x1111000000000000000000000000000000000001', '0xbbbb00000000000000000000000000000000000b', 200),
    (4663, 1, '0x1111000000000000000000000000000000000001', '0xcccc00000000000000000000000000000000000c', 0);
`);

const holders = async (fn: string, launchId: number) =>
  JSON.stringify((await db.query(`select * from public.${fn}(${launchId}, true, 20)`)).rows);

// Supabase hands every new public table to anon and authenticated; the migration must take that away from launch_whitelist.
await db.exec(`alter default privileges in schema public grant all on tables to anon, authenticated;`);
await db.exec(migration);

console.log("V1 rows");
const v1 = (await db.query<any>(`select version, pool_id, position_id, pool_address from public.launches where id = 1`)).rows[0];
check("the existing V1 row reads version = 1", v1.version === 1);
check("the V1 row's pool_id is null", v1.pool_id === null);
check("the V1 row keeps its position and pool", String(v1.position_id) === "7" && v1.pool_address === V1_POOL);
await db.exec(`
  insert into public.launches (chain_id, position_id, token_address, pool_address, creator, name, symbol, nft_token_id, tx_hash, block_number, "timestamp")
  values (4663, 8, '0x1111000000000000000000000000000000000002', '0xAAAA000000000000000000000000000000000002', '0xc', 'Two', 'TWO', 80, '0xtx2', 101, now());
`);
check("a V1 insert with no new column still works and defaults to version 1", (await db.query<any>(`select version from public.launches where token_address = '0x1111000000000000000000000000000000000002'`)).rows[0].version === 1);

// The leaderboards before any V2 row exists: the migrated functions with their default must return exactly what the
// live ones returned. Two V1 creators with burns, so grouping and sums are exercised.
await db.exec(`
  update public.launches set creator = '0xd' where id = 2;
  insert into public.token_burns (chain_id, launch_id, burner, amount, tx_hash, log_index, block_number, "timestamp")
  values (4663, 1, '0xb', 2500000000000000000, '0xb1', 0, 120, now()), (4663, 2, '0xb', 1000000000000000000, '0xb2', 0, 121, now());
`);
const sameAsLive = async (fn: string) =>
  JSON.stringify((await db.query(`select * from public.${fn}('robinhood', 20)`)).rows) === JSON.stringify((await db.query(`select * from public.${fn}_v1_reference('robinhood', 20)`)).rows);
check("get_builder_leaderboard with the default equals the live function for V1 data", await sameAsLive("get_builder_leaderboard"));
check("get_creator_leaderboard with the default equals the live function for V1 data", await sameAsLive("get_creator_leaderboard"));
check("the V1 figures are what they should be (two creators, burns summed)", (await db.query<any>(`select creator, launch_count::int n, total_burned::float8 b from public.get_builder_leaderboard('robinhood')`)).rows.map((r: any) => `${r.creator}:${r.n}:${r.b}`).sort().join() === "0xc:1:2.5,0xd:1:1");

console.log("\nV2 rows");
const v2insert = (token: string, poolId: string | null, version = 2) => `
  insert into public.launches (chain_id, token_address, creator, name, symbol, tx_hash, block_number, "timestamp", version, pool_id, staking_pool_address, pair_currency, pair_symbol, pair_decimals, token_is_currency0, tick_spacing, creator_tax_bps, base_dest, tax_dest)
  values (4663, '${token}', '0xc', 'Three', 'THR', '0xtx-${token.slice(-4)}', 200, now(), ${version}, ${poolId === null ? "null" : `'${poolId}'`}, '0x5555000000000000000000000000000000000009', '0xdead', 'USDG', 6, false, 200, 300, 0, 1)`;
await db.exec(v2insert("0x2222000000000000000000000000000000000001", "0xpool1"));
const v2 = (await db.query<any>(`select version, pool_id, position_id, nft_token_id, pool_address, pair_symbol, pair_decimals, creator_tax_bps from public.launches where token_address = '0x2222000000000000000000000000000000000001'`)).rows[0];
check("a V2 row inserts with position_id, nft_token_id and pool_address null", v2.position_id === null && v2.nft_token_id === null && v2.pool_address === null);
check("the V2 row reads version = 2 and its pool_id", v2.version === 2 && v2.pool_id === "0xpool1");
check("the V2 terms are stored", v2.pair_symbol === "USDG" && v2.pair_decimals === 6 && v2.creator_tax_bps === 300);
check("a V2 row without a pool_id is rejected", await raises(db, v2insert("0x2222000000000000000000000000000000000002", null), /launches_v2_has_pool_id/));
check("two V2 rows with the same (chain_id, pool_id) are rejected", await raises(db, v2insert("0x2222000000000000000000000000000000000003", "0xpool1"), /launches_chain_pool_id_key/));
await db.exec(v2insert("0x2222000000000000000000000000000000000004", "0xpool2"));
check("a different pool_id is accepted", (await db.query<any>(`select count(*)::int n from public.launches where version = 2`)).rows[0].n === 2);
check("V1 rows share a null pool_id without clashing (partial index)", (await db.query<any>(`select count(*)::int n from public.launches where version = 1 and pool_id is null`)).rows[0].n === 2);

console.log("\nSwaps and staking reward events");
await db.exec(`
  insert into public.swaps (chain_id, launch_id, pool_address, sender, amount0, amount1, sqrt_price_x96, tick, tx_hash, log_index, block_number, "timestamp", pool_id, fee_platform, fee_base, fee_tax, snipe_tax_tokens, volume_eth)
  values (4663, 3, '0xpm', '0xs', '1', '-1', '1', 5, '0xs1', 0, 300, now(), '0xpool1', '5', '5', '3', '0', 0.25);
  insert into public.swaps (chain_id, launch_id, pool_address, sender, amount0, amount1, sqrt_price_x96, tick, tx_hash, log_index, block_number, "timestamp")
  values (4663, 1, '0xaaaa', '0xs', '1', '-1', '1', 5, '0xs2', 0, 301, now());
  insert into public.staking_reward_events (chain_id, launch_id, staking_pool_address, weth_amount, token_to_rewards, token_to_bonus_reserve, tx_hash, log_index, block_number, "timestamp", reward_currency, reward_decimals, dest)
  values (4663, 3, '0xsp', 1, 1, 0, '0xr1', 0, 300, now(), '0xdead', 6, 0);
  insert into public.staking_reward_events (chain_id, launch_id, staking_pool_address, weth_amount, token_to_rewards, token_to_bonus_reserve, tx_hash, log_index, block_number, "timestamp")
  values (4663, 1, '0xsp', 1, 1, 0, '0xr2', 0, 300, now());
`);
check("a V2 swap stores its fee split, snipe tax and ETH volume", (await db.query<any>(`select fee_platform, fee_tax, volume_eth::text v from public.swaps where tx_hash = '0xs1'`)).rows[0].v === "0.25");
check("a V2 swap with no pool_address but a pool_id inserts", (await raises(db, `insert into public.swaps (chain_id, launch_id, pool_address, sender, amount0, amount1, sqrt_price_x96, tick, tx_hash, log_index, block_number, "timestamp", pool_id) values (4663, 3, null, '0xs', '1', '-1', '1', 5, '0xs3', 0, 302, now(), '0xpool1')`, /./)) === false);
check("a V1 swap still inserts without the new columns", (await db.query<any>(`select pool_id from public.swaps where tx_hash = '0xs2'`)).rows[0].pool_id === null);
check("a V2 staking reward event stores currency, decimals and destination", (await db.query<any>(`select reward_decimals, dest from public.staking_reward_events where tx_hash = '0xr1'`)).rows[0].dest === 0);
check("a V1 staking reward event still inserts without the new columns", (await db.query<any>(`select reward_currency from public.staking_reward_events where tx_hash = '0xr2'`)).rows[0].reward_currency === null);

console.log("\nWhitelist");
await db.exec(`insert into public.launch_whitelist (launch_id, wallet) select 3, '0xw' || g from generate_series(1, 10) g`);
check("a launch accepts many whitelist rows", (await db.query<any>(`select count(*)::int n from public.launch_whitelist where launch_id = 3`)).rows[0].n === 10);
check("a duplicate (launch_id, wallet) is rejected", await raises(db, `insert into public.launch_whitelist (launch_id, wallet) values (3, '0xw1')`, /duplicate key|launch_whitelist_pkey/));
check("the same wallet on another launch is accepted", (await raises(db, `insert into public.launch_whitelist (launch_id, wallet) select id, '0xw1' from public.launches where pool_id = '0xpool2'`, /./)) === false);
check("a whitelist row for an unknown launch is rejected", await raises(db, `insert into public.launch_whitelist (launch_id, wallet) values (999, '0xw1')`, /foreign key|violates/));
const g = (await db.query<any>(`select has_table_privilege('anon', 'public.launch_whitelist', 'select') as a, has_table_privilege('authenticated', 'public.launch_whitelist', 'select') as b, has_table_privilege('anon', 'public.launch_whitelist', 'insert') as c, has_table_privilege('authenticated', 'public.launch_whitelist', 'insert') as d, has_table_privilege('service_role', 'public.launch_whitelist', 'insert') as e, has_table_privilege('service_role', 'public.launch_whitelist', 'delete') as f`)).rows[0];
check("anon and authenticated can read the whitelist", g.a === true && g.b === true);
check("anon and authenticated cannot write the whitelist", g.c === false && g.d === false);
check("service_role can write the whitelist", g.e === true && g.f === true);
check("row level security is on for the whitelist", (await db.query<any>(`select relrowsecurity from pg_class where oid = 'public.launch_whitelist'::regclass`)).rows[0].relrowsecurity === true);

// ---- indexer_skipped_ranges: operator-only ----
const skipCols = (await db.query<any>(`select column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = 'public' and table_name = 'indexer_skipped_ranges' order by ordinal_position`)).rows;
check("indexer_skipped_ranges has exactly its eight columns", skipCols.map((c: any) => c.column_name).join() === "id,chain_id,from_block,to_block,component,error,created_at,healed_at", skipCols.map((c: any) => c.column_name).join());
check("only healed_at is nullable", skipCols.filter((c: any) => c.is_nullable === "YES").map((c: any) => c.column_name).join() === "healed_at");
check("created_at defaults to now()", /now\(\)/.test(skipCols.find((c: any) => c.column_name === "created_at").column_default ?? ""));
await db.exec(`insert into public.indexer_skipped_ranges (chain_id, from_block, to_block, component, error) values (1, 100, 199, 'v2', 'boom')`);
const skipRow = (await db.query<any>(`select id, healed_at, created_at from public.indexer_skipped_ranges`)).rows[0];
check("a skipped range gets an id and a created_at, and starts unhealed", Number(skipRow.id) > 0 && skipRow.created_at !== null && skipRow.healed_at === null);
check("a skipped range needs its error text", await raises(db, `insert into public.indexer_skipped_ranges (chain_id, from_block, to_block, component) values (1, 1, 2, 'v2')`, /null value|not-null/));
const sp = (await db.query<any>(`select
  has_table_privilege('anon', 'public.indexer_skipped_ranges', 'select') as a_sel, has_table_privilege('anon', 'public.indexer_skipped_ranges', 'insert') as a_ins,
  has_table_privilege('authenticated', 'public.indexer_skipped_ranges', 'select') as u_sel, has_table_privilege('authenticated', 'public.indexer_skipped_ranges', 'update') as u_upd,
  has_table_privilege('service_role', 'public.indexer_skipped_ranges', 'insert') as s_ins, has_table_privilege('service_role', 'public.indexer_skipped_ranges', 'update') as s_upd,
  has_sequence_privilege('anon', 'public.indexer_skipped_ranges_id_seq', 'usage') as a_seq, has_sequence_privilege('service_role', 'public.indexer_skipped_ranges_id_seq', 'usage') as s_seq`)).rows[0];
check("anon and authenticated cannot read or write skipped ranges, even with Supabase's default grants", !sp.a_sel && !sp.a_ins && !sp.u_sel && !sp.u_upd && !sp.a_seq);
check("service_role can insert and update skipped ranges and use their sequence", sp.s_ins && sp.s_upd && sp.s_seq);
check("row level security is on for skipped ranges, with no policy", (await db.query<any>(`select relrowsecurity from pg_class where oid = 'public.indexer_skipped_ranges'::regclass`)).rows[0].relrowsecurity === true
  && (await db.query<any>(`select count(*)::int n from pg_policies where tablename = 'indexer_skipped_ranges'`)).rows[0].n === 0);

console.log("\nLeaderboards with V2 rows (p_include_v2)");
// V2 rows 3 and 4 get their own creator and a burn, so a leak would show in both the counts and the totals.
await db.exec(`
  update public.launches set creator = '0xv2' where version = 2;
  insert into public.token_burns (chain_id, launch_id, burner, amount, tx_hash, log_index, block_number, "timestamp")
  values (4663, 3, '0xb', 7000000000000000000, '0xb3', 0, 122, now());
`);
const lb = async (fn: "get_builder_leaderboard" | "get_creator_leaderboard", extra = "") =>
  (await db.query<any>(`select creator, launch_count::int as n, ${fn === "get_builder_leaderboard" ? "total_burned::float8" : "0"} as b from public.${fn}('robinhood', 20${extra})`)).rows;
const summary = (rows: any[]) => rows.map((r) => `${r.creator}:${r.n}:${r.b}`).sort().join();
check("builders, default: V2 launches and burns are left out", summary(await lb("get_builder_leaderboard")) === "0xc:1:2.5,0xd:1:1", summary(await lb("get_builder_leaderboard")));
check("creators, default: V2 launches are left out", summary(await lb("get_creator_leaderboard")) === "0xc:1:0,0xd:1:0", summary(await lb("get_creator_leaderboard")));
check("p_include_v2 = false is the same as the default", summary(await lb("get_builder_leaderboard", ", false")) === summary(await lb("get_builder_leaderboard")) && summary(await lb("get_creator_leaderboard", ", false")) === summary(await lb("get_creator_leaderboard")));
check("builders, p_include_v2 = true: V2 launches and burns are included, V1 unchanged", summary(await lb("get_builder_leaderboard", ", true")) === "0xc:1:2.5,0xd:1:1,0xv2:2:7", summary(await lb("get_builder_leaderboard", ", true")));
check("creators, p_include_v2 = true: V2 launches are included", summary(await lb("get_creator_leaderboard", ", true")) === "0xc:1:0,0xd:1:0,0xv2:2:0", summary(await lb("get_creator_leaderboard", ", true")));
await db.exec(`update public.launches set stealth_until = now() + interval '1 hour' where pool_id = '0xpool2'`);
check("a launch still in its stealth window is left out even with p_include_v2 = true (both functions)", summary(await lb("get_creator_leaderboard", ", true")) === "0xc:1:0,0xd:1:0,0xv2:1:0" && summary(await lb("get_builder_leaderboard", ", true")) === "0xc:1:2.5,0xd:1:1,0xv2:1:7");
await db.exec(`update public.launches set stealth_until = now() - interval '1 second' where pool_id = '0xpool2'`);
check("it is counted once its window has ended", summary(await lb("get_creator_leaderboard", ", true")) === "0xc:1:0,0xd:1:0,0xv2:2:0");
await db.exec(`update public.launches set stealth_until = null where pool_id = '0xpool2'`);
const lbFns = (await db.query<any>(`select proname, prosecdef, provolatile, proconfig, pronargdefaults, pg_get_function_identity_arguments(oid) as args from pg_proc where proname in ('get_builder_leaderboard', 'get_creator_leaderboard') and pronamespace = 'public'::regnamespace order by proname`)).rows;
check("each leaderboard exists exactly once, with the old two parameters first and p_include_v2 last", lbFns.length === 2 && lbFns.every((f: any) => f.args === "p_chain_slug text, p_limit integer, p_include_v2 boolean" && f.pronargdefaults === 2), JSON.stringify(lbFns));
check("they are still plain STABLE functions (not SECURITY DEFINER, no search_path override)", lbFns.every((f: any) => f.prosecdef === false && f.provolatile === "s" && f.proconfig === null), JSON.stringify(lbFns));
const lbGrants = (await db.query<any>(`select has_function_privilege('anon', 'public.get_builder_leaderboard(text, integer, boolean)', 'execute') as a, has_function_privilege('authenticated', 'public.get_creator_leaderboard(text, integer, boolean)', 'execute') as b, has_function_privilege('service_role', 'public.get_builder_leaderboard(text, integer, boolean)', 'execute') as c`)).rows[0];
check("anon, authenticated and service_role can execute them", lbGrants.a && lbGrants.b && lbGrants.c);
check("a call with only the old two arguments still resolves (no ambiguity)", (await db.query<any>(`select * from public.get_creator_leaderboard('robinhood', 5)`)).rows.length === 2);

console.log("\nget_token_holders");
await db.exec(`
  insert into public.token_balances (chain_id, launch_id, token_address, wallet_address, balance) values
    (4663, 3, '0x2222000000000000000000000000000000000001', '${POOL_MANAGER}', 5000),
    (4663, 3, '0x2222000000000000000000000000000000000001', '0x5555000000000000000000000000000000000009', 800),
    (4663, 3, '0x2222000000000000000000000000000000000001', '0xaaaa00000000000000000000000000000000000a', 400),
    (4663, 3, '0x2222000000000000000000000000000000000001', '0xbbbb00000000000000000000000000000000000b', 100),
    (4663, 3, '0x2222000000000000000000000000000000000001', '0xcccc00000000000000000000000000000000000c', 0);
`);
const h2 = (await db.query<any>(`select * from public.get_token_holders(3, false, 20)`)).rows;
check("a V2 launch returns its real holders, largest first", h2.length === 2 && h2[0].address === "0xaaaa00000000000000000000000000000000000a" && h2[1].address === "0xbbbb00000000000000000000000000000000000b", JSON.stringify(h2));
check("a V2 launch excludes the PoolManager", !h2.some((r: any) => r.address === POOL_MANAGER));
check("a V2 launch excludes its staking pool", !h2.some((r: any) => r.address === "0x5555000000000000000000000000000000000009"));
check("the limit is honoured", (await db.query<any>(`select * from public.get_token_holders(3, false, 1)`)).rows.length === 1);
check("the default limit is still 20", (await db.query<any>(`select * from public.get_token_holders(3, false)`)).rows.length === 2);
const oldV1 = await holders("get_token_holders_v1_reference", 1);
const newV1 = await holders("get_token_holders", 1);
check("a V1 launch returns exactly what the old function returned", oldV1 === newV1, `${oldV1} vs ${newV1}`);
check("a V1 launch still excludes its pool and fee-locker staking pool", !newV1.includes(V1_POOL.toLowerCase()) && !newV1.includes(V1_STAKING));
check("a V1 launch is not subject to the PoolManager exclusion", newV1.includes(POOL_MANAGER));
const fn = (await db.query<any>(`select prosecdef, provolatile, proconfig, pg_get_function_identity_arguments(oid) as args from pg_proc where proname = 'get_token_holders' and pronamespace = 'public'::regnamespace`)).rows;
check("there is still exactly one get_token_holders with the same arguments", fn.length === 1 && fn[0].args === "p_launch_id bigint, p_project_token_is_token0 boolean, p_limit integer", JSON.stringify(fn));
check("it is still SECURITY DEFINER, STABLE, search_path public", fn[0].prosecdef === true && fn[0].provolatile === "s" && JSON.stringify(fn[0].proconfig) === JSON.stringify(["search_path=public"]), JSON.stringify(fn[0]));
const ex = (await db.query<any>(`select has_function_privilege('anon', 'public.get_token_holders(bigint, boolean, integer)', 'execute') as a, has_function_privilege('authenticated', 'public.get_token_holders(bigint, boolean, integer)', 'execute') as b`)).rows[0];
check("anon and authenticated can still execute it", ex.a === true && ex.b === true);

console.log("\nIdempotency");
let again = true;
try { await db.exec(migration); } catch (e: any) { again = false; console.log(String(e?.message)); }
check("the migration runs a second time without error", again);
check("rows are untouched by the rerun", (await db.query<any>(`select count(*)::int n from public.launches`)).rows[0].n === 4 && (await holders("get_token_holders", 1)) === newV1);
const once = (await db.query<any>(`select (select count(*) from pg_constraint where conname = 'launches_v2_has_pool_id')::int c, (select count(*) from pg_indexes where indexname = 'launches_chain_pool_id_key')::int i`)).rows[0];
check("the constraint and index are still there once each", once.c === 1 && once.i === 1);
check("the leaderboards are still one function each after the rerun", (await db.query<any>(`select count(*)::int n from pg_proc where proname in ('get_builder_leaderboard', 'get_creator_leaderboard') and pronamespace = 'public'::regnamespace`)).rows[0].n === 2);

console.log("\nRollback (the header's script, run exactly as the runbook prints it)");
// Every table that hangs off a launch gets a row for every launch, V1 and V2, so the checks can tell that the
// deletes take the V2 rows and only those. The swap markers get every swap's key.
await db.exec(`
  insert into public.candles (chain_id, launch_id, interval, bucket_start, close) select 4663, id, '1h', now(), 1 from public.launches;
  insert into public.candle_swap_events select tx_hash, log_index from public.swaps;
  insert into public.graduation_tracking_events select tx_hash, log_index from public.swaps;
  insert into public.staked_balances (chain_id, launch_id, wallet_address, balance) select 4663, id, '0xw', 1 from public.launches;
  insert into public.hidden_launches (chain_id, launch_id) select 4663, id from public.launches;
  insert into public.rugged_launches (chain_id, launch_id) select 4663, id from public.launches;
  insert into public.launch_metadata (chain_id, token_address) select chain_id, token_address from public.launches;
  insert into public.launch_cto_history (chain_id, token_address) select chain_id, token_address from public.launches;
  insert into public.token_burns (chain_id, launch_id, burner, amount, tx_hash, log_index, block_number, "timestamp")
    select 4663, id, '0xb', 1, '0xrollback-burn-' || id, 0, 1, now() from public.launches;
  insert into public.fee_collections (position_id, amount_to_creator) select id, 1 from public.fee_locker_positions;
`);
const v1Ids = (await db.query<any>(`select id from public.launches where version = 1 order by id`)).rows.map((r: any) => Number(r.id));
const v2Count = (await db.query<any>(`select count(*)::int n from public.launches where version = 2`)).rows[0].n;
const perLaunch = async (table: string, where = "") =>
  JSON.stringify((await db.query<any>(`select launch_id::int l, count(*)::int n from public.${table} ${where} group by 1 order by 1`)).rows);
const dependants = ["swaps", "candles", "token_balances", "token_burns", "staked_balances", "staking_reward_events", "hidden_launches", "rugged_launches", "fee_locker_positions"];
const v1Before: Record<string, string> = {};
for (const t of dependants) v1Before[t] = await perLaunch(t, `where launch_id in (${v1Ids.join(",")})`);
const v1SwapKeys = (await db.query<any>(`select tx_hash from public.swaps where launch_id in (${v1Ids.join(",")}) order by 1`)).rows.map((r: any) => r.tx_hash).join();
const v1HoldersBefore = await holders("get_token_holders", 1);
check("before the rollback there are V2 rows and V2 rows hang off them (a V2 swap with a null pool_address among them)",
  v2Count === 2 && (await db.query<any>(`select count(*)::int n from public.swaps where pool_address is null`)).rows[0].n === 1 &&
  (await db.query<any>(`select count(*)::int n from public.launch_whitelist`)).rows[0].n > 0);

// The same extraction as the runbook's sed: the header's "--   " lines, from begin; to commit;.
const stripped = migration.split("\n").filter((l) => l.startsWith("--   ")).map((l) => l.slice(5));
const rollback = stripped.slice(stripped.indexOf("begin;"), stripped.indexOf("commit;") + 1).join("\n");
let rolledBack = true;
try { await db.exec(rollback); } catch (e: any) { rolledBack = false; console.log(String(e?.message)); }
check("the rollback runs to its commit with V2 rows present (its deletes clear the way for the set not null restores)", rolledBack);
check("every V2 launch is gone and every V1 launch is still there",
  JSON.stringify((await db.query<any>(`select id::int id from public.launches order by id`)).rows.map((r: any) => r.id)) === JSON.stringify(v1Ids));
let v1Same = true;
for (const t of dependants) {
  const after = await perLaunch(t);
  if (after !== v1Before[t]) { v1Same = false; console.log(`  ${t}: ${after} vs ${v1Before[t]}`); }
}
check("every table that hangs off a launch keeps exactly its V1 rows (swaps, candles, balances, burns, stakes, rewards, hidden, rugged, positions)", v1Same);
check("launch_metadata and launch_cto_history keep only the V1 tokens' rows",
  (await db.query<any>(`select count(*)::int n from public.launch_metadata`)).rows[0].n === v1Ids.length &&
  (await db.query<any>(`select count(*)::int n from public.launch_cto_history`)).rows[0].n === v1Ids.length);
check("the candle and graduation markers of V2 swaps are gone, those of V1 swaps stay",
  (await db.query<any>(`select string_agg(tx_hash, ',' order by tx_hash) k from public.candle_swap_events`)).rows[0].k === v1SwapKeys &&
  (await db.query<any>(`select string_agg(tx_hash, ',' order by tx_hash) k from public.graduation_tracking_events`)).rows[0].k === v1SwapKeys);
const nullable = (await db.query<any>(`select table_name || '.' || column_name c, is_nullable n from information_schema.columns where table_schema = 'public' and ((table_name = 'launches' and column_name in ('position_id', 'nft_token_id', 'pool_address')) or (table_name = 'swaps' and column_name = 'pool_address')) order by 1`)).rows;
check("position_id, nft_token_id, pool_address and swaps.pool_address are not null again", nullable.length === 4 && nullable.every((r: any) => r.n === "NO"), JSON.stringify(nullable));
check("the V2 columns, launch_whitelist and indexer_skipped_ranges are gone",
  (await db.query<any>(`select count(*)::int n from information_schema.columns where table_schema = 'public' and table_name = 'launches' and column_name in ('version', 'pool_id', 'stealth_until')`)).rows[0].n === 0 &&
  (await db.query<any>(`select count(*)::int n from information_schema.tables where table_schema = 'public' and table_name in ('launch_whitelist', 'indexer_skipped_ranges')`)).rows[0].n === 0);
check("V1 holders and the V1 leaderboards are what they were",
  (await holders("get_token_holders", 1)) === v1HoldersBefore && (await sameAsLive("get_builder_leaderboard")) && (await sameAsLive("get_creator_leaderboard")));

console.log(failures === 0 ? "\nAll V2 migration SQL checks passed." : `\n${failures} check(s) failed.`);
// Close the database before exiting: process.exit with PGlite still open trips a libuv assertion on Windows.
await db.close();
process.exitCode = failures === 0 ? 0 : 1;
