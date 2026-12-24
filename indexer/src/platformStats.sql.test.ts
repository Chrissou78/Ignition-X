// Run: npx tsx src/platformStats.sql.test.ts
// Executes the migration against an in-memory Postgres (pglite) seeded with the few columns the function reads.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const sql = readFileSync(new URL("../migrations/2026-10-14-platform-stats.sql", import.meta.url), "utf8");
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated;
  create table launches (id bigint primary key, chain_id bigint, token_address text, version smallint, graduated boolean default false, stealth_until timestamptz);
  create table hidden_launches (launch_id bigint primary key, chain_id bigint, hidden_by text default '0xadmin', hidden_at timestamptz default now());
  -- As in production: anon has table grants, row security is on, and (before this migration) no read policy.
  grant all on hidden_launches to anon, authenticated;
  alter table hidden_launches enable row level security;
  create table swaps (chain_id bigint, launch_id bigint, wallet text, is_fee_liquidation boolean default false, amount0 numeric, amount1 numeric, volume_eth numeric, block_number bigint, log_index int);
`);
await db.exec(sql);
await db.exec(sql); // idempotent: running the migration twice must not fail

const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
await db.exec(`
  -- 1: token sorts before WETH -> WETH is amount1
  insert into launches values (1, 2, '0x0000000000000000000000000000000000000001', 1, true, null);
  -- 2: token sorts after WETH -> WETH is amount0
  insert into launches values (2, 2, '0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF', 1, false, null);
  -- 3: pair launch, volume_eth
  insert into launches values (3, 2, '0x00000000000000000000000000000000000000A3', 2, false, null);
  -- 4: hidden; 5: still in stealth; 6: other chain
  insert into launches values (4, 2, '0x00000000000000000000000000000000000000A4', 1, true, null);
  insert into hidden_launches values (4);
  insert into launches values (5, 2, '0x00000000000000000000000000000000000000A5', 2, false, now() + interval '1 hour');
  insert into launches values (6, 1, '0x00000000000000000000000000000000000000A6', 1, false, null);

  insert into swaps values (2, 1, '0xA', false, -1000, 2000000000000000000, null);   -- 2 ETH
  insert into swaps values (2, 1, '0xB', false, 500, -500000000000000000, null);     -- 0.5 ETH
  insert into swaps values (2, 1, null, true, 1, -9000000000000000000, null);         -- fee liquidation: ignored
  insert into swaps values (2, 2, '0xA', false, 3000000000000000000, -7, null);       -- 3 ETH (amount0)
  insert into swaps values (2, 3, '0xC', false, 7, -7, 1.25);                          -- 1.25 ETH
  insert into swaps values (2, 3, '0xD', false, 7, -7, null);                          -- no price: counts as a trader, 0 volume
  insert into swaps values (2, 1, '0xa', false, 0, 0, null);                           -- same wallet as 0xA in another case: one trader
  insert into swaps values (2, 4, '0xE', false, -1, 9000000000000000000, null);       -- hidden launch: ignored
  insert into swaps values (2, 5, '0xF', false, 1, -1, 4);                             -- stealth launch: ignored
  insert into swaps values (1, 6, '0xG', false, -1, 9000000000000000000, null);       -- other chain: ignored
`);

const r = await db.query<{ coins_launched: number; coins_graduated: number; volume_eth: string; traders: number }>(
  `select * from public.get_platform_stats(2, $1)`, [WETH]);
const row = r.rows[0];
assert.equal(Number(row.coins_launched), 3, "launches 1,2,3 (hidden and stealth excluded)");
assert.equal(Number(row.coins_graduated), 1, "launch 1 (launch 4 is hidden)");
assert.equal(Number(row.volume_eth), 6.75, `2 + 0.5 + 3 + 1.25 = 6.75, got ${row.volume_eth}`);
assert.equal(Number(row.traders), 4, "0xA (also seen as 0xa), 0xB, 0xC, 0xD");

// The public key can now see which launches are hidden (row security had no read policy, so it saw none), and still
// cannot write.
await db.exec("set role anon");
const pub = await db.query(`select launch_id from hidden_launches`);
assert.equal(pub.rows.length, 1, "anon reads the hidden launch");
await db.exec(`insert into hidden_launches (launch_id, chain_id) values (99, 2)`).then(
  () => assert.fail("anon must not insert"),
  (e: Error) => assert.match(e.message, /row-level security|permission denied/i),
);
await db.exec("reset role");

const body = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
assert.match(body, /swaps_chain_block_log_idx/, "recent-trades index");
assert.match(body, /grant execute on function public\.get_platform_stats\(bigint, text\) to anon, authenticated/);
assert.match(body, /security definer/);
assert.doesNotMatch(body, /drop table|truncate|delete from|alter table/i, "read-only function only");
console.log("platformStats.sql: ok");
