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
async function raises(db: PGlite, sql: string, params: unknown[], pattern: RegExp): Promise<boolean> {
  try { await db.query(sql, params); return false; } catch (e: any) { return pattern.test(String(e?.message)); }
}

const here = dirname(fileURLToPath(import.meta.url));
const migration = readFileSync(join(here, "..", "migrations", "2026-10-02-launch-fee-mode-cto.sql"), "utf8");

const db = new PGlite();
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
  create table public.launches (id serial primary key, chain_id int not null, token_address text not null, unique (chain_id, token_address));
  create table public.launch_metadata (
    id serial primary key, chain_id int not null, token_address text not null,
    description text, logo_url text, website_url text, twitter_url text, telegram_url text,
    discord_url text, extra_socials jsonb, banner_url text, dex_paid boolean not null default false,
    unique (chain_id, token_address),
    foreign key (chain_id, token_address) references public.launches (chain_id, token_address)
  );
  insert into public.launches (chain_id, token_address) values (1, '0xAbC0000000000000000000000000000000000001');
  insert into public.launch_metadata (chain_id, token_address, description, logo_url, banner_url, twitter_url, extra_socials, dex_paid)
  values (1, '0xAbC0000000000000000000000000000000000001', 'rug', 'https://logo', 'https://banner', 'x.com/rugger', '[{"platform":"tiktok","url":"t"}]', true);
`);
await db.exec(migration);

const TOKEN = "0xabc0000000000000000000000000000000000001"; // lowercase on purpose: matching is case-insensitive
const meta = { description: "Community-run now", website_url: "https://community.xyz", twitter_url: "x.com/community", telegram_url: "", discord_url: "", extra_socials: [{ platform: "github", url: "https://github.com/c", label: "Code", icon: "gh" }] };
const CHECKSUMMED = "0xAbC0000000000000000000000000000000000001"; // how the launches row spells it; the function must write this, not the caller's lowercase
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
check("the returned time equals launches.cto_at", new Date(r.rows[0].at).getTime() === new Date(l.cto_at).getTime(), `${r.rows[0].at} vs ${l.cto_at}`);
check("reason trimmed", l.cto_reason === "dev sold everything on day two", l.cto_reason);
check("fee_mode is stakers", l.fee_mode === "stakers");
const m = (await db.query<any>(`select * from public.launch_metadata where chain_id = 1`)).rows[0];
check("description replaced", m.description === "Community-run now");
check("twitter replaced", m.twitter_url === "x.com/community");
check("empty telegram stored as null", m.telegram_url === null);
check("extra links replaced exactly, labels and icons included", (await db.query<any>(`select extra_socials = $1::jsonb as eq from public.launch_metadata where chain_id = 1`, [JSON.stringify(meta.extra_socials)])).rows[0].eq === true, JSON.stringify(m.extra_socials));
check("metadata keeps the launch row's exact address", m.token_address === CHECKSUMMED, m.token_address);
check("logo kept", m.logo_url === "https://logo");
check("dex_paid untouched", m.dex_paid === true);
check("banner kept", m.banner_url === "https://banner");
const h = (await db.query<any>(`select * from public.launch_cto_history`)).rows;
check("one history row", h.length === 1);
check("history keeps the old twitter", h[0]?.previous_metadata?.twitter_url === "x.com/rugger");
check("history keeps the old extra links", (await db.query<any>(`select previous_metadata->'extra_socials' = $1::jsonb as eq from public.launch_cto_history where id = $2`, [JSON.stringify([{ platform: "tiktok", url: "t" }]), h[0].id])).rows[0].eq === true);
check("history stores the launch row's exact address", h[0]?.token_address === CHECKSUMMED, h[0]?.token_address);
check("history records the admin", h[0]?.admin_wallet === "0xadmin");

console.log("\nOne-way");
check("a second takeover is refused", await raises(db, call, [1, TOKEN, "trying to take it over again", "0xadmin", JSON.stringify(meta)], /cto: this project was already taken over/));
check("still one history row", (await db.query<any>(`select count(*)::int n from public.launch_cto_history`)).rows[0].n === 1);

console.log("\nPrivacy");
const priv = (await db.query<any>(`select has_table_privilege('anon', 'public.launch_cto_history', 'select') as s, has_function_privilege('anon', 'public.record_launch_cto(int, text, text, text, jsonb)', 'execute') as e, has_table_privilege('authenticated', 'public.launch_cto_history', 'select') as s2, has_function_privilege('authenticated', 'public.record_launch_cto(int, text, text, text, jsonb)', 'execute') as e2, has_function_privilege('service_role', 'public.record_launch_cto(int, text, text, text, jsonb)', 'execute') as e3`)).rows[0];
check("anon cannot read the history", priv.s === false);
check("anon cannot record a takeover", priv.e === false);
check("authenticated cannot read the history", priv.s2 === false);
check("authenticated cannot record a takeover", priv.e2 === false);
check("service_role can record a takeover", priv.e3 === true);

console.log("\nA launch with no metadata row yet");
await db.exec(`insert into public.launches (chain_id, token_address) values (1, '0xAbC0000000000000000000000000000000000002')`);
await db.query(call, [1, "0xabc0000000000000000000000000000000000002", "abandoned by the deployer", "0xadmin", JSON.stringify(meta)]);
const m2 = (await db.query<any>(`select * from public.launch_metadata where lower(token_address) = '0xabc0000000000000000000000000000000000002'`)).rows;
check("metadata row created", m2.length === 1 && m2[0].description === "Community-run now");
check("new metadata row uses the launch row's exact address", m2[0]?.token_address === "0xAbC0000000000000000000000000000000000002", m2[0]?.token_address);
check("new history row stores the launch row's exact address", (await db.query<any>(`select token_address from public.launch_cto_history order by id desc limit 1`)).rows[0].token_address === "0xAbC0000000000000000000000000000000000002");
check("history previous_metadata is null", (await db.query<any>(`select previous_metadata from public.launch_cto_history order by id desc limit 1`)).rows[0].previous_metadata === null);

console.log("\nExtra links that are not an array");
await db.exec(`insert into public.launches (chain_id, token_address) values (1, '0xAbC0000000000000000000000000000000000003')`);
await db.query(call, [1, "0xabc0000000000000000000000000000000000003", "a JSON null must not be stored", "0xadmin", JSON.stringify({ description: "x", extra_socials: null })]);
const m3 = (await db.query<any>(`select extra_socials = '[]'::jsonb as empty from public.launch_metadata where chain_id = 1 and token_address = '0xAbC0000000000000000000000000000000000003'`)).rows[0];
check("a null extra_socials is stored as an empty array", m3.empty === true);

console.log(failures === 0 ? "\nAll launch CTO SQL checks passed." : `\n${failures} check(s) failed.`);
// Close the database before exiting: process.exit with PGlite still open trips a libuv assertion on Windows.
await db.close();
process.exitCode = failures === 0 ? 0 : 1;
