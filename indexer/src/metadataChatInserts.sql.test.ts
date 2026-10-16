// Run: npx tsx src/metadataChatInserts.sql.test.ts
// Executes the metadata/chat insert migration against an in-memory Postgres (pglite) set up like production for
// launch_metadata: anon holds full table grants, row security is on, and the old "public insert" policy plus a public
// select policy exist. Before the migration anon can insert a row (the hole); after it anon cannot, can still read,
// and running the migration again is harmless.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const sql = readFileSync(new URL("../migrations/2026-10-16-metadata-chat-inserts.sql", import.meta.url), "utf8");
const db = new PGlite();
await db.exec(`
  create role anon; create role authenticated;
  create table public.launch_metadata (
    chain_id int not null, token_address text not null, description text, website_url text,
    primary key (chain_id, token_address)
  );
  insert into public.launch_metadata values (1, '0xreal', 'the creator''s own text', 'https://real.example');
  grant all on public.launch_metadata to anon, authenticated;
  alter table public.launch_metadata enable row level security;
  create policy "public select" on public.launch_metadata for select to public using (true);
  create policy "public insert" on public.launch_metadata for insert to public with check (true);
`);

// Before: anon can insert a row for someone else's token (the hole being closed).
await db.exec("set role anon");
await db.exec(`insert into public.launch_metadata values (1, '0xnew', 'phishing', 'https://evil.example')`);
await db.exec("reset role");
assert.equal(
  (await db.query(`select 1 from public.launch_metadata where token_address = '0xnew'`)).rows.length, 1,
  "precondition: anon can insert before",
);
await db.exec(`delete from public.launch_metadata where token_address = '0xnew'`);

await db.exec(sql);
await db.exec(sql); // idempotent

await db.exec("set role anon");
await assert.rejects(
  () => db.exec(`insert into public.launch_metadata values (1, '0xnew2', 'phishing', 'https://evil.example')`),
  /row-level security/i,
  "anon cannot insert after",
);
const readable = await db.query<{ token_address: string }>(`select token_address from public.launch_metadata`);
assert.deepEqual(readable.rows.map((r) => r.token_address), ["0xreal"], "anon still reads");
await db.exec("reset role");
assert.equal(
  (await db.query(`select 1 from public.launch_metadata where token_address = '0xnew2'`)).rows.length, 0,
  "no row was written",
);
// The policy is gone and the select policy remains.
const policies = await db.query<{ policyname: string }>(
  `select policyname from pg_policies where tablename = 'launch_metadata' order by policyname`,
);
assert.deepEqual(policies.rows.map((r) => r.policyname), ["public select"]);
console.log("metadataChatInserts.sql: ok");
