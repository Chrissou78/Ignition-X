// The CTO record function, run in a real Postgres (PGlite). launches and
// launch_metadata predate the migrations folder, so minimal stand-ins with
// the columns record_launch_cto touches are created first.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
// jsonb does not keep object key order, so compare links by content, not by their serialised text.
const links = (v: unknown) => JSON.stringify((v as { platform: string; url: string }[] | null)?.map((x) => [x.platform, x.url]));
async function raises(db: PGlite, sql: string, params: unknown[], pattern: RegExp): Promise<boolean> {
  try { await db.query(sql, params); return false; } catch (e: any) { return pattern.test(String(e?.message)); }
}

const here = dirname(fileURLToPath(import.meta.url));
const migration = readFileSync(join(here, "..", "migrations", "2026-10-02-launch-fee-mode-cto.sql"), "utf8");

const db = new PGlite();
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
  create table public.launches (id serial primary key, chain_id int not null, token_address text not null);
  create table public.launch_metadata (
    id serial primary key, chain_id int not null, token_address text not null,
    description text, logo_url text, website_url text, twitter_url text, telegram_url text,
    discord_url text, extra_socials jsonb, dex_paid boolean,
    unique (chain_id, token_address)
  );
  insert into public.launches (chain_id, token_address) values (1, '0xAbC0000000000000000000000000000000000001');
  insert into public.launch_metadata (chain_id, token_address, description, logo_url, twitter_url, extra_socials)
  values (1, '0xAbC0000000000000000000000000000000000001', 'rug', 'https://logo', 'x.com/rugger', '[{"platform":"tiktok","url":"t"}]');
`);
await db.exec(migration);

const TOKEN = "0xabc0000000000000000000000000000000000001"; // lowercase on purpose: matching is case-insensitive
const meta = { description: "Community-run now", website_url: "https://community.xyz", twitter_url: "x.com/community", telegram_url: "", discord_url: "", extra_socials: [{ platform: "github", url: "https://github.com/c" }] };
const call = `select public.record_launch_cto($1, $2, $3, $4, $5::jsonb) as at`;

console.log("Validation");
check("a short reason is refused", await raises(db, call, [1, TOKEN, "too short", "0xadmin", JSON.stringify(meta)], /cto: the reason must be 10 to 280/));
check("a too-long reason is refused", await raises(db, call, [1, TOKEN, "x".repeat(281), "0xadmin", JSON.stringify(meta)], /cto: the reason must be 10 to 280/));
check("an unknown launch is refused", await raises(db, call, [1, "0x0000000000000000000000000000000000000009", "dev sold everything on day two", "0xadmin", JSON.stringify(meta)], /cto: launch .* not found/));

console.log("\nRecording a takeover");
const r = await db.query<{ at: string }>(call, [1, TOKEN, "  dev sold everything on day two  ", "0xadmin", JSON.stringify(meta)]);
check("returns the takeover time", Boolean(r.rows[0]?.at));
const l = (await db.query<any>(`select cto_at, cto_reason, fee_mode from public.launches where id = 1`)).rows[0];
check("cto_at set", Boolean(l.cto_at));
check("reason trimmed", l.cto_reason === "dev sold everything on day two", l.cto_reason);
check("fee_mode is stakers", l.fee_mode === "stakers");
const m = (await db.query<any>(`select * from public.launch_metadata where chain_id = 1`)).rows[0];
check("description replaced", m.description === "Community-run now");
check("twitter replaced", m.twitter_url === "x.com/community");
check("empty telegram stored as null", m.telegram_url === null);
check("extra links replaced", links(m.extra_socials) === links(meta.extra_socials), JSON.stringify(m.extra_socials));
check("logo kept", m.logo_url === "https://logo");
check("dex_paid untouched", m.dex_paid === null);
const h = (await db.query<any>(`select * from public.launch_cto_history`)).rows;
check("one history row", h.length === 1);
check("history keeps the old twitter", h[0]?.previous_metadata?.twitter_url === "x.com/rugger");
check("history keeps the old extra links", links(h[0]?.previous_metadata?.extra_socials) === links([{ platform: "tiktok", url: "t" }]));
check("history records the admin", h[0]?.admin_wallet === "0xadmin");

console.log("\nOne-way");
check("a second takeover is refused", await raises(db, call, [1, TOKEN, "trying to take it over again", "0xadmin", JSON.stringify(meta)], /cto: this project was already taken over/));
check("still one history row", (await db.query<any>(`select count(*)::int n from public.launch_cto_history`)).rows[0].n === 1);

console.log("\nPrivacy");
const priv = (await db.query<any>(`select has_table_privilege('anon', 'public.launch_cto_history', 'select') as s, has_function_privilege('anon', 'public.record_launch_cto(int, text, text, text, jsonb)', 'execute') as e`)).rows[0];
check("anon cannot read the history", priv.s === false);
check("anon cannot record a takeover", priv.e === false);

console.log("\nA launch with no metadata row yet");
await db.exec(`insert into public.launches (chain_id, token_address) values (1, '0xAbC0000000000000000000000000000000000002')`);
await db.query(call, [1, "0xabc0000000000000000000000000000000000002", "abandoned by the deployer", "0xadmin", JSON.stringify(meta)]);
const m2 = (await db.query<any>(`select * from public.launch_metadata where lower(token_address) = '0xabc0000000000000000000000000000000000002'`)).rows;
check("metadata row created", m2.length === 1 && m2[0].description === "Community-run now");
check("history previous_metadata is null", (await db.query<any>(`select previous_metadata from public.launch_cto_history order by id desc limit 1`)).rows[0].previous_metadata === null);

console.log(failures === 0 ? "\nAll launch CTO SQL checks passed." : `\n${failures} check(s) failed.`);
// Close the database before exiting: process.exit with PGlite still open trips a libuv assertion on Windows.
await db.close();
process.exitCode = failures === 0 ? 0 : 1;
