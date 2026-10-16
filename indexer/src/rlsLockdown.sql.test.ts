// Run: npx tsx src/rlsLockdown.sql.test.ts
// Executes the RLS lockdown migration against an in-memory Postgres (pglite) set up like production: the anon role
// holds full table grants and row security is off. After the migration anon can read every table and write none,
// except the one INSERT the NFT create page still needs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const TABLES = [
  "candles", "music_campaigns", "music_distributions", "music_investments", "music_investor_positions",
  "nft_collection_metadata", "nft_collections", "nft_listings", "nft_tokens", "nft_transfers",
  "rugged_launches", "staking_reward_events", "token_burns", "token_locks",
];

const sql = readFileSync(new URL("../migrations/2026-10-16-rls-lockdown.sql", import.meta.url), "utf8");
const db = new PGlite();
await db.exec(`create role anon; create role authenticated;`);
for (const t of TABLES) {
  await db.exec(`create table ${t} (id int primary key, v text); insert into ${t} values (1, 'x');
                 grant all on ${t} to anon, authenticated;`);
}

// Before: anon can rewrite a table (the hole being closed).
await db.exec("set role anon");
await db.exec(`update token_locks set v = 'tampered' where id = 1`);
await db.exec("reset role");
assert.equal((await db.query<{ v: string }>(`select v from token_locks`)).rows[0].v, "tampered", "precondition: writable before");

await db.exec(sql);
await db.exec(sql); // idempotent

await db.exec("set role anon");
for (const t of TABLES) {
  assert.equal((await db.query(`select * from ${t}`)).rows.length, 1, `${t}: anon still reads`);
  // Under row security an UPDATE/DELETE with no policy matches no rows (no error); an INSERT is refused.
  await db.exec(`update ${t} set v = 'tampered2' where id = 1`);
  await db.exec(`delete from ${t} where id = 1`);
  if (t === "nft_collection_metadata") {
    await db.exec(`insert into ${t} values (2, 'banner')`); // still allowed: NFT create page
  } else {
    await assert.rejects(() => db.exec(`insert into ${t} values (2, 'fake')`), /row-level security/i, `${t}: anon cannot insert`);
  }
}
await db.exec("reset role");
for (const t of TABLES) {
  const rows = (await db.query<{ v: string }>(`select v from ${t} where id = 1`)).rows;
  assert.equal(rows.length, 1, `${t}: anon could not delete`);
  assert.notEqual(rows[0].v, "tampered2", `${t}: anon could not update`);
}
console.log("rlsLockdown.sql: ok");
