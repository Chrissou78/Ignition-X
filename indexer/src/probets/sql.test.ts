// Run: npx tsx src/probets/sql.test.ts  (from indexer/)
//
// Loads every PROBETS migration, in the order production applied them, into an
// embedded Postgres (PGlite) and exercises the money functions. Until this
// existed none of the PROBETS SQL had ever been executed by a test.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "migrations");
const PRE_ETH = [
  "2026-08-15-probets.sql",
  "2026-08-15-probets-settlement.sql",
  "2026-08-15-probets-boost.sql",
  "2026-08-15-probets-treasury.sql",
  "2026-08-15-probets-sync-state.sql",
  "2026-08-15-probets-lock-down-reads.sql",
  "2026-10-01-probets-engine.sql",
];
const ETH = "2026-10-02-probets-eth.sql";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}
const near = (a: unknown, b: number, tol = 1e-12) => Math.abs(Number(a) - b) < tol;

// Supabase provides these roles; the migrations grant to and revoke from them.
const ROLES = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin;
`;

// Booting PGlite costs seconds and loading the migrations does not, so one
// instance is reused: each "fresh" database is the public schema dropped and
// rebuilt from the migrations. Sections run one after another, never sharing
// a database. (Roles live outside the schema and are created once.)
let shared: PGlite | undefined;
async function freshDb(files: string[]): Promise<PGlite> {
  if (!shared) {
    shared = new PGlite();
    await shared.exec(ROLES);
  } else {
    await shared.exec("drop schema public cascade; create schema public; grant all on schema public to public;");
  }
  for (const f of files) await shared.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
  return shared;
}
const fullDb = () => freshDb([...PRE_ETH, ETH]);

async function rows<T = any>(db: PGlite, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows;
}
async function one<T = any>(db: PGlite, sql: string, params: unknown[] = []): Promise<T> {
  return (await rows<T>(db, sql, params))[0];
}
// Message of the error `fn` raises, or null when it does not raise.
async function raises(fn: () => Promise<unknown>): Promise<string | null> {
  try { await fn(); return null; } catch (e) { return e instanceof Error ? e.message : String(e); }
}

const ALICE = "0x1111111111111111111111111111111111111111";
const BOB = "0x2222222222222222222222222222222222222222";
let txSeq = 0;
const tx = () => `0x${(++txSeq).toString(16).padStart(64, "0")}`;

async function balance(db: PGlite, wallet: string): Promise<number> {
  const r = await one(db, `select coalesce(sum(amount),0)::text as a from public.probets_balances where lower(wallet_address)=lower($1) and asset='ETH'`, [wallet]);
  return Number(r.a);
}
async function deposit(db: PGlite, wallet: string, eth: number) {
  return (await one(db, `select public.record_probets_deposit($1,$2,0,null,'ETH',$3,$3) as r`, [wallet, tx(), eth])).r as string;
}
async function seedEvent(db: PGlite): Promise<number> {
  return (await one(db, `insert into public.probets_events (league,event_id,name,starts_at,home_team,away_team)
    values ('nfl','e1','Home at Away', now() + interval '2 days','Home','Away') returning id`)).id;
}
// Two-outcome market closing tomorrow. Outcome ids come back in sort order.
async function openMarket(db: PGlite, kind = "first_score", eventId: number | null = null) {
  const id = (await one(db, `select public.open_probets_market($1,$2,'Who?',null,now() + interval '1 day','test',
    '[{"label":"Home","sort_order":0},{"label":"Away","sort_order":1}]'::jsonb) as id`, [eventId, kind])).id as number;
  const o = await rows(db, `select id from public.probets_outcomes where market_id=$1 order by sort_order`, [id]);
  return { id, home: o[0].id as number, away: o[1].id as number };
}
async function bet(db: PGlite, wallet: string, m: { id: number }, outcome: number, stake: number, holdings = 0, mult = 1.5) {
  return (await one(db, `select public.place_probets_bet($1,$2,$3,$4,$5,$6) as r`, [wallet, m.id, outcome, stake, holdings, mult])).r as
    { bet_id: number; weight_multiplier: number; boost_cover_eth: number };
}
async function settle(db: PGlite, marketId: number, winner: number | null, payouts: unknown[], refunded = false) {
  const open = (await one(db, `select count(*)::int as n from public.probets_bets where market_id=$1 and status='open'`, [marketId])).n;
  return (await one(db, `select public.apply_probets_settlement($1,$2,'test',$3::jsonb,$4,$5) as r`,
    [marketId, winner, JSON.stringify(payouts), refunded, open])).r as number;
}

// A section that throws (rather than failing a check) is reported and counted,
// and the remaining sections still run.
async function section(title: string, fn: () => Promise<void>) {
  console.log(`\n${title}`);
  try { await fn(); } catch (e) { check("section ran to completion", false, e instanceof Error ? e.message : String(e)); }
}

// ---------------------------------------------------------------------------
await section("The schema loads, in production's order", async () => {
  const db = await fullDb();
  const cols = await rows(db, `select column_name from information_schema.columns where table_name='probets_bets'`);
  check("bets carry stake_eth, not stake_usd", cols.some((c) => c.column_name === "stake_eth") && !cols.some((c) => c.column_name === "stake_usd"));
});

await section("1. A debit against a funded balance works (the upsert bug)", async () => {
  const db = await fullDb();
  const m = await openMarket(db);
  await deposit(db, ALICE, 1);
  const msg = await raises(() => bet(db, ALICE, m, m.home, 0.4));
  check("placing a 0.4 ETH bet against 1 ETH does not raise", msg === null, msg ?? "");
  check("balance is 0.6 afterwards", near(await balance(db, ALICE), 0.6), String(await balance(db, ALICE)));
});

await section("2. Overdraw is refused and changes nothing", async () => {
  const db = await fullDb();
  const m = await openMarket(db);
  await deposit(db, ALICE, 1);
  const direct = await raises(() => db.query(`select public.apply_probets_ledger($1,'ETH',-1.5,'bet',null,null,null,'x')`, [ALICE]));
  check("a ledger debit past the balance raises the named overdraw message", !!direct && /probets: ledger entry would overdraw/.test(direct), direct ?? "no error");
  const unfunded = await raises(() => db.query(`select public.apply_probets_ledger($1,'ETH',-0.1,'bet',null,null,null,'x')`, [BOB]));
  check("a debit against a wallet with no balance row raises the same message", !!unfunded && /probets: ledger entry would overdraw/.test(unfunded), unfunded ?? "no error");
  const placed = await raises(() => bet(db, ALICE, m, m.home, 1.5));
  check("a bet past the balance raises the named insufficient-balance message", !!placed && /probets: insufficient balance/.test(placed), placed ?? "no error");
  check("balance unchanged", near(await balance(db, ALICE), 1));
  check("no stray ledger row, bet row or balance row was left behind",
    (await one(db, `select count(*)::int as n from public.probets_ledger`)).n === 1
    && (await one(db, `select count(*)::int as n from public.probets_bets`)).n === 0
    && (await one(db, `select count(*)::int as n from public.probets_balances where lower(wallet_address)=lower($1)`, [BOB])).n === 0);
});

await section("3. Deposits: ETH credits once, a duplicate credits nothing, a token waits", async () => {
  const db = await fullDb();
  const h = tx();
  const first = (await one(db, `select public.record_probets_deposit($1,$2,5,null,'ETH',2,2) as r`, [ALICE, h])).r;
  check("an ETH deposit returns credited", first === "credited", String(first));
  check("and credits it", near(await balance(db, ALICE), 2));
  const again = (await one(db, `select public.record_probets_deposit($1,$2,5,null,'ETH',2,2) as r`, [ALICE, h])).r;
  check("the same (tx_hash, log_index) returns duplicate", again === "duplicate", String(again));
  check("and credits nothing more", near(await balance(db, ALICE), 2));
  const tok = (await one(db, `select public.record_probets_deposit($1,$2,1,'0xAbCd00000000000000000000000000000000AbCd','FOO',1000,null) as r`, [ALICE, tx()])).r;
  check("a token deposit (no ETH amount) returns pending_conversion", tok === "pending_conversion", String(tok));
  check("and credits nothing", near(await balance(db, ALICE), 2));
  const stored = await one(db, `select status, eth_credited from public.probets_deposits where token_symbol='FOO'`);
  check("the pending row is recorded with no ETH credited", stored.status === "pending_conversion" && stored.eth_credited === null);
  check("a non-positive ETH deposit is refused", !!(await raises(() => db.query(`select public.record_probets_deposit($1,$2,0,null,'ETH',1,0)`, [ALICE, tx()]))));
});

await section("4. Conversion credits exactly what the swap returned, once", async () => {
  const db = await fullDb();
  for (let i = 0; i < 2; i++) {
    await db.query(`select public.record_probets_deposit($1,$2,7,'0x00000000000000000000000000000000000000aa','FOO',1000,null)`, [ALICE, tx()]);
  }
  const ids = (await rows(db, `select id from public.probets_deposits order by id`)).map((r) => r.id as number);
  const conv = "0xc0de000000000000000000000000000000000000000000000000000000000001";
  await db.query(`select public.credit_probets_conversion($1,0.25,$2,'op')`, [ids[0], conv]);
  check("credits exactly the ETH given", near(await balance(db, ALICE), 0.25), String(await balance(db, ALICE)));
  const d = await one(db, `select status, eth_credited::text as e from public.probets_deposits where id=$1`, [ids[0]]);
  check("the deposit is marked converted with that amount", d.status === "converted" && near(d.e, 0.25));
  const twice = await raises(() => db.query(`select public.credit_probets_conversion($1,0.25,$2,'op')`, [ids[0], conv]));
  check("a second call on the same deposit raises", !!twice && /already converted/.test(twice), twice ?? "no error");
  const reused = await raises(() => db.query(`select public.credit_probets_conversion($1,0.5,$2,'op')`, [ids[1], conv.toUpperCase().replace("0X", "0x")]));
  check("reusing the conversion hash on another pending deposit raises", !!reused && /probets: conversion .* already credited deposit/.test(reused), reused ?? "no error");
  check("and the other deposit stays pending, nothing more credited",
    (await one(db, `select status from public.probets_deposits where id=$1`, [ids[1]])).status === "pending_conversion" && near(await balance(db, ALICE), 0.25));
  const idx = await raises(() => db.query(`update public.probets_deposits set conversion_tx_hash=$1 where id=$2`, [conv, ids[1]]));
  check("the unique index itself refuses a used conversion hash", !!idx && /probets_deposits_conversion_tx_idx/.test(idx), idx ?? "no error");
  const blank = await raises(() => db.query(`select public.credit_probets_conversion($1,0.5,'  ','op')`, [ids[1]]));
  check("a blank conversion hash raises", !!blank && /probets: a conversion needs the transaction hash of the swap/.test(blank), blank ?? "no error");
  const nul = await raises(() => db.query(`select public.credit_probets_conversion($1,0.5,null,'op')`, [ids[1]]));
  check("a null conversion hash raises", !!nul && /probets: a conversion needs the transaction hash of the swap/.test(nul), nul ?? "no error");
  const noop = await raises(() => db.query(`select public.credit_probets_conversion($1,0.5,'0xabc','')`, [ids[1]]));
  check("a blank operator raises", !!noop && /probets: a conversion needs the operator who made it/.test(noop), noop ?? "no error");
  check("a zero-ETH conversion raises", !!(await raises(() => db.query(`select public.credit_probets_conversion($1,0,'0xabc','op')`, [ids[1]]))));
  check("still only 0.25 credited", near(await balance(db, ALICE), 0.25));
});

await section("5. One address, one balance, whatever the spelling", async () => {
  const db = await fullDb();
  const checksummed = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";
  await deposit(db, checksummed, 1);
  await deposit(db, checksummed.toLowerCase(), 0.5);
  const r = await rows(db, `select wallet_address, amount::text as a from public.probets_balances where asset='ETH'`);
  check("a checksummed and a lowercase spelling share one balance row", r.length === 1, JSON.stringify(r));
  check("holding both deposits", r.length === 1 && near(r[0].a, 1.5));
  check("stored in lowercase", r.length === 1 && r[0].wallet_address === checksummed.toLowerCase());
  const m = await openMarket(db);
  await bet(db, checksummed, m, m.home, 0.5);
  check("a bet under the checksummed spelling debits that same row", near(await balance(db, checksummed.toLowerCase()), 1.0));
  await db.query(`select public.apply_probets_ledger('PLATFORM','ETH',0.1,'fee',null,null,null,'x')`);
  const plat = await rows(db, `select wallet_address from public.probets_balances where lower(wallet_address) = 'platform'`);
  check("the reserved PLATFORM account keeps its spelling", plat.length === 1 && plat[0].wallet_address === "PLATFORM");
});

await section("6. Boost cover is shared across open bets and released on settlement", async () => {
  const db = await fullDb();
  const m1 = await openMarket(db);
  await deposit(db, ALICE, 10);
  const a = await bet(db, ALICE, m1, m1.home, 0.5, 1);
  check("bet A 0.5 ETH: weight 1.5, cover 0.5", near(a.weight_multiplier, 1.5) && near(a.boost_cover_eth, 0.5), JSON.stringify(a));
  const b = await bet(db, ALICE, m1, m1.home, 1.0, 1);
  check("bet B 1.0 ETH: cover 0.5, weight 1.25", near(b.weight_multiplier, 1.25) && near(b.boost_cover_eth, 0.5), JSON.stringify(b));
  const c = await bet(db, ALICE, m1, m1.away, 0.2, 1);
  check("bet C 0.2 ETH: cover 0, weight 1", near(c.weight_multiplier, 1) && near(c.boost_cover_eth, 0), JSON.stringify(c));
  const none = await bet(db, ALICE, m1, m1.away, 0.3, 0);
  check("holdings 0: weight 1", near(none.weight_multiplier, 1) && near(none.boost_cover_eth, 0), JSON.stringify(none));

  const open = await rows(db, `select id, stake_eth::text as s from public.probets_bets where market_id=$1 and status='open'`, [m1.id]);
  await settle(db, m1.id, null, open.map((r) => ({ bet_id: r.id, payout_eth: Number(r.s), fee_eth: 0 })), true);

  const m2 = await openMarket(db, "total_touchdowns");
  const after = await bet(db, ALICE, m2, m2.home, 0.5, 1);
  check("after the market settles the cover is free again: 0.5 ETH, holdings 1 -> weight 1.5", near(after.weight_multiplier, 1.5) && near(after.boost_cover_eth, 0.5), JSON.stringify(after));
});

await section("7. Settlement pays the winner, books the fee, and cannot run twice", async () => {
  const db = await fullDb();
  const eventId = await seedEvent(db);
  const m = await openMarket(db, "moneyline", eventId);
  await deposit(db, ALICE, 1); await deposit(db, BOB, 1);
  const a = await bet(db, ALICE, m, m.home, 1);
  const b = await bet(db, BOB, m, m.away, 1);
  // Pool 2.0; Alice's gain is 1.0, so the fee is 10% of that = 0.1.
  const paid = await settle(db, m.id, m.home, [{ bet_id: a.bet_id, payout_eth: 1.9, fee_eth: 0.1 }]);
  check("one payout applied", paid === 1, String(paid));
  check("the winner is credited the pool less the fee", near(await balance(db, ALICE), 1.9));
  check("the fee lands on PLATFORM", near(await balance(db, "PLATFORM"), 0.1));
  check("the loser keeps nothing back", near(await balance(db, BOB), 0));
  const st = await rows(db, `select id, status from public.probets_bets order by id`);
  check("winner marked won, loser marked lost", st[0].status === "won" && st[1].status === "lost" && st[1].id === b.bet_id);
  const mk = await one(db, `select status, winning_outcome_id from public.probets_markets where id=$1`, [m.id]);
  check("market marked settled with its winner", mk.status === "settled" && mk.winning_outcome_id === m.home);
  const again = await raises(() => db.query(`select public.apply_probets_settlement($1,$2,'test','[]'::jsonb,false,0)`, [m.id, m.home]));
  check("a second settlement raises", !!again && /already settled/.test(again), again ?? "no error");
  check("and moves no money", near(await balance(db, ALICE), 1.9) && near(await balance(db, "PLATFORM"), 0.1));

  // Void: every stake back, no fee.
  const v = await openMarket(db, "total_touchdowns");
  await deposit(db, ALICE, 1);
  const before = await balance(db, ALICE);
  const beforeBob = await balance(db, BOB);
  await deposit(db, BOB, 2);
  const va = await bet(db, ALICE, v, v.home, 0.7);
  const vb = await bet(db, BOB, v, v.away, 1.3);
  await settle(db, v.id, null, [
    { bet_id: va.bet_id, payout_eth: 0.7, fee_eth: 0 },
    { bet_id: vb.bet_id, payout_eth: 1.3, fee_eth: 0 },
  ], true);
  check("a void refunds every stake", near(await balance(db, ALICE), before) && near(await balance(db, BOB), beforeBob + 2));
  check("and takes no fee", near(await balance(db, "PLATFORM"), 0.1));
  const vs = await one(db, `select status from public.probets_markets where id=$1`, [v.id]);
  check("the market is marked voided", vs.status === "voided");
});

await section("8. Withdrawals debit, refund on rejection, and cannot exceed the balance", async () => {
  const db = await fullDb();
  await deposit(db, ALICE, 1);
  const id = (await one(db, `select public.request_probets_withdrawal($1,0.3,$1) as id`, [ALICE])).id as number;
  check("a request debits the balance", near(await balance(db, ALICE), 0.7), String(await balance(db, ALICE)));
  await db.query(`select public.reject_probets_withdrawal($1,'admin','nope')`, [id]);
  check("a rejection refunds it", near(await balance(db, ALICE), 1.0));
  check("the withdrawal is marked rejected", (await one(db, `select status from public.probets_withdrawals where id=$1`, [id])).status === "rejected");
  const twice = await raises(() => db.query(`select public.reject_probets_withdrawal($1,'admin','again')`, [id]));
  check("rejecting twice raises and refunds nothing more", !!twice && /already rejected/.test(twice) && near(await balance(db, ALICE), 1.0), twice ?? "no error");
  const over = await raises(() => db.query(`select public.request_probets_withdrawal($1,5,$1)`, [ALICE]));
  check("requesting more than the balance raises the named message", !!over && /probets: insufficient balance/.test(over), over ?? "no error");
  check("and leaves the balance and queue alone",
    near(await balance(db, ALICE), 1.0) && (await one(db, `select count(*)::int as n from public.probets_withdrawals`)).n === 1);
});

await section("9. Fee sweeps debit PLATFORM and cannot exceed what accrued", async () => {
  const db = await fullDb();
  await db.query(`select public.apply_probets_ledger('PLATFORM','ETH',0.5,'fee',null,null,null,'seed')`);
  await db.query(`select public.record_probets_fee_sweep(0.2,'0xfee',$1,'op','n')`, [tx()]);
  check("a sweep debits PLATFORM", near(await balance(db, "PLATFORM"), 0.3), String(await balance(db, "PLATFORM")));
  const over = await raises(() => db.query(`select public.record_probets_fee_sweep(0.4,'0xfee',$1,'op','n')`, [tx()]));
  check("sweeping more than accrued raises a named probets message", !!over && /^probets: sweep of 0.4 ETH exceeds the 0.3 ETH of fees accrued$/.test(over), over ?? "no error");
  check("and leaves PLATFORM and the treasury log alone",
    near(await balance(db, "PLATFORM"), 0.3) && (await one(db, `select count(*)::int as n from public.probets_treasury_actions`)).n === 1);
  check("a zero sweep raises", !!(await raises(() => db.query(`select public.record_probets_fee_sweep(0,'0xfee',$1,'op','n')`, [tx()]))));
});

await section("10. probets_custody_owed totals every claim on custody", async () => {
  const db = await fullDb();
  const m1 = await openMarket(db);
  await deposit(db, ALICE, 3); await deposit(db, BOB, 2);
  const a = await bet(db, ALICE, m1, m1.home, 1);
  await bet(db, BOB, m1, m1.away, 1);
  await settle(db, m1.id, m1.home, [{ bet_id: a.bet_id, payout_eth: 1.9, fee_eth: 0.1 }]);
  const m2 = await openMarket(db, "total_touchdowns");
  await bet(db, ALICE, m2, m2.home, 0.5);
  await bet(db, BOB, m2, m2.away, 0.25);
  await db.query(`select public.request_probets_withdrawal($1,0.4,$1)`, [ALICE]);
  const o = (await one(db, `select public.probets_custody_owed() as o`)).o as Record<string, number>;
  // Alice 3 - 1 + 1.9 - 0.5 - 0.4 = 3.0; Bob 2 - 1 - 0.25 = 0.75.
  check("owed_to_players = 3.75", near(o.owed_to_players, 3.75), JSON.stringify(o));
  check("platform_fees = 0.1", near(o.platform_fees, 0.1), JSON.stringify(o));
  check("open_stakes = 0.75", near(o.open_stakes, 0.75), JSON.stringify(o));
  check("pending_withdrawals = 0.4", near(o.pending_withdrawals, 0.4), JSON.stringify(o));
  check("the four add up to the 5 ETH deposited", near(o.owed_to_players + o.platform_fees + o.open_stakes + o.pending_withdrawals, 5));
  const empty = (await one(await fullDb(), `select public.probets_custody_owed() as o`)).o as Record<string, number>;
  check("an empty book owes nothing", Object.values(empty).length === 4 && Object.values(empty).every((v) => v === 0), JSON.stringify(empty));
});

await section("11. The migration refuses to run over USD money", async () => {
  const db = await freshDb(PRE_ETH);
  await db.query(`insert into public.probets_ledger (wallet_address, asset, delta, kind, note) values ($1,'USD',5,'deposit','legacy')`, [ALICE]);
  const msg = await raises(() => db.exec(readFileSync(join(MIGRATIONS, ETH), "utf8")));
  check("the migration raises", !!msg && /USD money already exists/.test(msg), msg ?? "no error");
  await db.exec("rollback").catch(() => undefined); // the failed script may leave its transaction open
  const cols = (await rows(db, `select column_name from information_schema.columns where table_name='probets_bets'`)).map((c) => c.column_name);
  check("the USD columns are still in place", cols.includes("stake_usd") && !cols.includes("stake_eth"));
  check("no deposits table was left behind",
    (await rows(db, `select 1 from information_schema.tables where table_name='probets_deposits'`)).length === 0);
  check("the USD ledger row is untouched", (await one(db, `select count(*)::int as n from public.probets_ledger where asset='USD'`)).n === 1);
});

// The USD guard above fires before any DDL, so it cannot show the migration is
// atomic. Here nothing is wrong with the data; the script fails at the very end,
// after every rename, drop and create has run, and none of it may survive.
// STRIP_TXN exists to prove this check bites: with begin/commit removed the
// same failure must leave the half-migrated schema behind.
const STRIP_TXN = false;
// PGlite's exec() runs a whole script as one implicit transaction, which would
// make begin/commit redundant. psql -f runs each statement on its own, so the
// script's own transaction is what makes it atomic; run it the same way.
// (Splits on top-level semicolons; knows -- comments, '...' strings and $ bodies.)
function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let cur = "", i = 0, inDollar = false;
  while (i < sql.length) {
    const two = sql.slice(i, i + 2);
    if (!inDollar && two === "--") { const nl = sql.indexOf("\n", i); i = nl < 0 ? sql.length : nl; continue; }
    if (two === "$$") { inDollar = !inDollar; cur += two; i += 2; continue; }
    if (!inDollar && sql[i] === "'") {
      const end = sql.indexOf("'", i + 1);
      cur += sql.slice(i, end + 1); i = end + 1; continue;
    }
    if (!inDollar && sql[i] === ";") { if (cur.trim()) out.push(cur.trim() + ";"); cur = ""; i++; continue; }
    cur += sql[i++];
  }
  if (cur.trim()) out.push(cur.trim() + ";");
  return out;
}
async function runLikePsql(db: PGlite, sql: string) {
  for (const stmt of splitStatements(sql)) await db.exec(stmt); // stops at the first error
}
await section("11b. A migration that fails at the very end leaves nothing behind", async () => {
  const db = await freshDb(PRE_ETH);
  let sql = readFileSync(join(MIGRATIONS, ETH), "utf8");
  const at = sql.lastIndexOf("commit;");
  check("the script splits into whole statements (sanity)", splitStatements(readFileSync(join(MIGRATIONS, ETH), "utf8")).length >= 25);
  check("the migration ends with commit;", at > 0 && sql.slice(at).trim() === "commit;");
  sql = sql.slice(0, at) + "do $$ begin raise exception 'probets: injected'; end $$;\ncommit;\n";
  if (STRIP_TXN) sql = sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "").replace(/^lock table .*;$/m, ""); // lock table needs a transaction block
  const msg = await raises(() => runLikePsql(db, sql));
  check("the injected failure is what stopped it", !!msg && /probets: injected/.test(msg), msg ?? "no error");
  await db.exec("rollback").catch(() => undefined); // the session ends, abandoning any open transaction
  const cols = (await rows(db, `select column_name from information_schema.columns where table_name='probets_bets'`)).map((c) => c.column_name);
  check("probets_bets still has stake_usd and no stake_eth", cols.includes("stake_usd") && !cols.includes("stake_eth"));
  check("probets_deposits does not exist", (await rows(db, `select 1 from information_schema.tables where table_name='probets_deposits'`)).length === 0);
  check("probets_custody_owed does not exist", (await rows(db, `select 1 from pg_proc where proname='probets_custody_owed'`)).length === 0);
  const sig = await rows(db, `select pg_get_function_arguments(oid) as a from pg_proc where proname='place_probets_bet'`);
  check("place_probets_bet is still the pre-ETH version", sig.length === 1 && /p_stake_usd/.test(sig[0].a), JSON.stringify(sig));
});

await section("12. Only the service role can call the money functions", async () => {
  const db = await fullDb();
  for (const name of ["apply_probets_settlement", "record_probets_deposit", "credit_probets_conversion", "place_probets_bet", "probets_custody_owed"]) {
    const r = await one(db, `select count(*)::int as n,
      bool_or(has_function_privilege('anon', p.oid, 'EXECUTE')) as anon,
      bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) as auth,
      bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE')) as svc
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname='public' and p.proname=$1`, [name]);
    check(`${name}: anon and authenticated cannot execute, service_role can`, r.n === 1 && !r.anon && !r.auth && r.svc, JSON.stringify(r));
  }
  const open = await rows(db, `select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname like '%probets%' and has_function_privilege('anon', p.oid, 'EXECUTE')`);
  check("no PROBETS function at all is executable by anon", open.length === 0, JSON.stringify(open));
});

await section("13. Settlement refuses payouts that do not add up to the stakes", async () => {
  const db = await fullDb();
  await deposit(db, ALICE, 10); await deposit(db, BOB, 10);
  const owed = async () => (await one(db, `select public.probets_custody_owed() as o`)).o as Record<string, number>;
  const total = async () => { const o = await owed(); return o.owed_to_players + o.platform_fees + o.open_stakes + o.pending_withdrawals; };
  const attempt = async (marketId: number, winner: number | null, payouts: unknown[], refunded = false) => {
    const before = [await total(), await balance(db, ALICE), await balance(db, BOB), await balance(db, "PLATFORM")];
    const msg = await raises(() => settle(db, marketId, winner, payouts, refunded));
    const status = (await one(db, `select status from public.probets_markets where id=$1`, [marketId])).status;
    const after = [await total(), await balance(db, ALICE), await balance(db, BOB), await balance(db, "PLATFORM")];
    return { msg, untouched: status === "open" && before.every((x, i) => near(x, after[i])) };
  };

  // Won market: Alice 1 on home, Bob 1 on away, Alice 0.5 more on home. Pool 2.5.
  const m = await openMarket(db);
  const a1 = await bet(db, ALICE, m, m.home, 1);
  const b1 = await bet(db, BOB, m, m.away, 1);
  const a2 = await bet(db, ALICE, m, m.home, 0.5);

  const missing = await attempt(m.id, m.home, [{ bet_id: a1.bet_id, fee_eth: 0.1 }, { bet_id: a2.bet_id, payout_eth: 0.5, fee_eth: 0 }]);
  check("a payout row with no payout_eth raises", !!missing.msg && /probets: every payout needs/.test(missing.msg), missing.msg ?? "no error");
  const negative = await attempt(m.id, m.home, [{ bet_id: a1.bet_id, payout_eth: 2.1, fee_eth: 0 }, { bet_id: a2.bet_id, payout_eth: 0.5, fee_eth: -0.1 }]);
  check("a negative fee raises", !!negative.msg && /probets: every payout needs/.test(negative.msg), negative.msg ?? "no error");
  const dup = await attempt(m.id, m.home, [{ bet_id: a1.bet_id, payout_eth: 1.25, fee_eth: 0 }, { bet_id: a1.bet_id, payout_eth: 1.25, fee_eth: 0 }]);
  check("the same bet listed twice raises", !!dup.msg && /probets: a bet appears more than once/.test(dup.msg), dup.msg ?? "no error");
  const over = await attempt(m.id, m.home, [{ bet_id: a1.bet_id, payout_eth: 1.9, fee_eth: 0.1 }, { bet_id: a2.bet_id, payout_eth: 0.500000001, fee_eth: 0 }]);
  check("payouts + fees one gwei over the pool raise", !!over.msg && /do not add up/.test(over.msg), over.msg ?? "no error");
  const under = await attempt(m.id, m.home, [{ bet_id: a1.bet_id, payout_eth: 1.9, fee_eth: 0.1 }, { bet_id: a2.bet_id, payout_eth: 0.499999999, fee_eth: 0 }]);
  check("payouts + fees one gwei under the pool raise", !!under.msg && /do not add up/.test(under.msg), under.msg ?? "no error");
  const wrongSide = await attempt(m.id, m.home, [{ bet_id: a1.bet_id, payout_eth: 1.25, fee_eth: 0 }, { bet_id: b1.bet_id, payout_eth: 1.25, fee_eth: 0 }]);
  check("a payout for a bet on the losing outcome raises", !!wrongSide.msg && /not on the winning outcome/.test(wrongSide.msg), wrongSide.msg ?? "no error");
  check("none of the refused attempts moved anything", missing.untouched && negative.untouched && dup.untouched && over.untouched && under.untouched && wrongSide.untouched);
  const ok = await raises(() => settle(db, m.id, m.home, [{ bet_id: a1.bet_id, payout_eth: 1.9, fee_eth: 0.1 }, { bet_id: a2.bet_id, payout_eth: 0.5, fee_eth: 0 }]));
  check("the exact settlement still passes", ok === null, ok ?? "");

  // Void: every open bet, at its stake, no fee.
  const v = await openMarket(db, "total_touchdowns");
  const va = await bet(db, ALICE, v, v.home, 0.7);
  const vb = await bet(db, BOB, v, v.away, 1.3);
  const omit = await attempt(v.id, null, [{ bet_id: va.bet_id, payout_eth: 0.7, fee_eth: 0 }], true);
  check("a void that omits a bet raises", !!omit.msg && /must list every open bet/.test(omit.msg), omit.msg ?? "no error");
  const short = await attempt(v.id, null, [{ bet_id: va.bet_id, payout_eth: 0.7, fee_eth: 0 }, { bet_id: vb.bet_id, payout_eth: 1.299999999, fee_eth: 0 }], true);
  check("a void that returns a stake short raises", !!short.msg && /each stake in full/.test(short.msg), short.msg ?? "no error");
  const taxed = await attempt(v.id, null, [{ bet_id: va.bet_id, payout_eth: 0.6, fee_eth: 0.1 }, { bet_id: vb.bet_id, payout_eth: 1.3, fee_eth: 0 }], true);
  check("a void that takes a fee raises", !!taxed.msg && /each stake in full/.test(taxed.msg), taxed.msg ?? "no error");
  const voidOk = await raises(() => settle(db, v.id, null, [{ bet_id: va.bet_id, payout_eth: 0.7, fee_eth: 0 }, { bet_id: vb.bet_id, payout_eth: 1.3, fee_eth: 0 }], true));
  check("a complete void still passes", voidOk === null, voidOk ?? "");

  // Nobody backed the winner: the refunded path lists everything at stake.
  const r = await openMarket(db, "moneyline", await seedEvent(db));
  const ra = await bet(db, ALICE, r, r.home, 0.3);
  const rb = await bet(db, BOB, r, r.home, 0.2);
  const partial = await attempt(r.id, r.away, [{ bet_id: ra.bet_id, payout_eth: 0.3, fee_eth: 0 }], true);
  check("a refund (nobody on the winner) that omits a bet raises", !!partial.msg && /must list every open bet/.test(partial.msg), partial.msg ?? "no error");
  const refOk = await raises(() => settle(db, r.id, r.away, [{ bet_id: ra.bet_id, payout_eth: 0.3, fee_eth: 0 }, { bet_id: rb.bet_id, payout_eth: 0.2, fee_eth: 0 }], true));
  check("a complete refund still passes", refOk === null, refOk ?? "");

  // Empty market: a void with no bets lists nothing and passes.
  const e = await openMarket(db, "first_score");
  check("a void of a market with no bets passes", (await raises(() => settle(db, e.id, null, [], true))) === null);
});

await section("14. One payout transaction closes one withdrawal", async () => {
  const db = await fullDb();
  await deposit(db, ALICE, 2);
  const w1 = (await one(db, `select public.request_probets_withdrawal($1,0.3,$1) as id`, [ALICE])).id as number;
  const w2 = (await one(db, `select public.request_probets_withdrawal($1,0.4,$1) as id`, [ALICE])).id as number;
  const H = tx();
  const markPaid = (id: number, hash: string) =>
    db.query(`update public.probets_withdrawals set status='paid', tx_hash=$2, resolved_at=now(), resolved_by='op' where id=$1 and status='pending'`, [id, hash]);
  await markPaid(w1, H);
  const dup = await raises(() => markPaid(w2, H.toUpperCase().replace("0X", "0x")));
  check("marking a second withdrawal paid with the same hash raises on the unique index", !!dup && /probets_withdrawals_paid_tx_idx/.test(dup), dup ?? "no error");
  check("and the second stays pending", (await one(db, `select status from public.probets_withdrawals where id=$1`, [w2])).status === "pending");
  check("a different hash is fine", (await raises(() => markPaid(w2, tx()))) === null);
});

await section("15. A fee sweep whose ledger entry already exists raises", async () => {
  const db = await fullDb();
  await db.query(`select public.apply_probets_ledger('PLATFORM','ETH',0.5,'fee',null,null,null,'seed')`);
  const H = tx();
  // A ledger row already holding (H, -1): the sweep's debit cannot be written.
  await db.query(`select public.apply_probets_ledger($1,'ETH',1,'deposit',null,$2,-1,'native')`, [ALICE, H]);
  const msg = await raises(() => db.query(`select public.record_probets_fee_sweep(0.2,'0xfee',$1,'op','n')`, [H]));
  check("the sweep raises rather than logging without debiting", !!msg && /probets: fee sweep .* was already recorded/.test(msg), msg ?? "no error");
  check("PLATFORM is unchanged", near(await balance(db, "PLATFORM"), 0.5));
});

if (failures) { console.log(`\n${failures} SQL check(s) failed.`); process.exit(1); }
console.log("\nAll SQL checks passed.");
