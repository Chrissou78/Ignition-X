import { callWithIncludeV2, isListedLaunch, isV2Row, listFilter, visibleHoldings, withMigrationFallback } from "./listing.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

const now = Date.parse("2026-10-09T12:00:00.000Z");
const v1 = { version: 1 as const, pool_address: "0xAbc", stealth_until: null };
const v1Old = { pool_address: "0xAbc" }; // a row selected before the migration has no version column at all
const v2 = { version: 2 as const, pool_address: null, stealth_until: null };
const v2Stealth = { version: 2 as const, pool_address: null, stealth_until: "2026-10-09T12:10:00.000Z" };
const v2Ended = { version: 2 as const, pool_address: null, stealth_until: "2026-10-09T11:59:00.000Z" };
// A V2 row seen only through a query that did not select version: the missing pool contract still identifies it.
const v2NoVersion = { pool_address: null, stealth_until: null };

check("isV2Row: version 2", isV2Row(v2));
check("isV2Row: null pool address without a version column", isV2Row(v2NoVersion));
check("isV2Row: a V1 row", !isV2Row(v1));
check("isV2Row: a pre-migration V1 row (no version, pool address set)", !isV2Row(v1Old));
check("isV2Row: pool_address not selected is not read as V2", !isV2Row({}));

// Switch off: V2 never reaches a list, V1 always does.
check("off: V1 listed", isListedLaunch(v1, false, now));
check("off: pre-migration V1 listed", isListedLaunch(v1Old, false, now));
check("off: V2 excluded", !isListedLaunch(v2, false, now));
check("off: V2 with an ended window excluded", !isListedLaunch(v2Ended, false, now));
check("off: a V2 row seen without its version is excluded", !isListedLaunch(v2NoVersion, false, now));

// Switch on: V2 listed, minus the stealth window.
check("on: V1 listed", isListedLaunch(v1, true, now));
check("on: V2 listed", isListedLaunch(v2, true, now));
check("on: V2 in stealth hidden", !isListedLaunch(v2Stealth, true, now));
check("on: V2 listed once its window has ended", isListedLaunch(v2Ended, true, now));
check("on: V2 listed at the instant its window ends", isListedLaunch(v2Stealth, true, Date.parse(v2Stealth.stealth_until)));

// listFilter applies the matching PostgREST call.
const calls: string[] = [];
const fake = {
  not(c: string, op: string, v: unknown) { calls.push(`not(${c},${op},${v})`); return fake; },
  or(f: string) { calls.push(`or(${f})`); return fake; },
};
listFilter(fake, false, now);
check("listFilter off: not pool_address is null", calls.join("|") === "not(pool_address,is,null)", calls.join("|"));
calls.length = 0;
listFilter(fake, true, now);
check("listFilter on: the stealth or-filter", calls.join("|") === "or(stealth_until.is.null,stealth_until.lte.2026-10-09T12:00:00.000Z)", calls.join("|"));

const warnings: string[] = [];
const realWarn = console.warn;
console.warn = (m: string) => { warnings.push(String(m)); };

// withMigrationFallback: a missing column (42703) with the switch on is run again as if the switch were off.
const ran: boolean[] = [];
const missingColumn = (on: boolean) => { ran.push(on); return Promise.resolve(on ? { data: null, error: { code: "42703" } } : { data: [1], error: null }); };
const r1 = await withMigrationFallback(missingColumn, true);
check("fallback: a missing column reruns with the switch off", ran.join() === "true,false" && r1.data?.[0] === 1 && r1.error === null, ran.join());
ran.length = 0;
const r2 = await withMigrationFallback((on) => { ran.push(on); return Promise.resolve({ data: [2], error: null }); }, true);
check("fallback: success runs once", ran.join() === "true" && r2.data?.[0] === 2);
ran.length = 0;
const r3 = await withMigrationFallback((on) => { ran.push(on); return Promise.resolve({ data: null, error: { code: "42501" } }); }, true);
check("fallback: another error is returned as it is", ran.join() === "true" && r3.error?.code === "42501");
ran.length = 0;
await withMigrationFallback((on) => { ran.push(on); return Promise.resolve({ data: null, error: { code: "42703" } }); }, false);
check("fallback: with the switch off there is nothing to retry", ran.join() === "false");

check("list fallback: the first fallback warned once", warnings.filter((w) => /stealth_until/.test(w)).length === 1, warnings.join("|"));
warnings.length = 0;

// callWithIncludeV2: the leaderboard RPCs.
const sent: ({ p_include_v2?: boolean })[] = [];
const rpc = (error: { code?: string } | null) => (extra: { p_include_v2?: boolean }) => { sent.push(extra); return Promise.resolve({ data: error ? null : [extra], error }); };
await callWithIncludeV2(rpc(null), false);
check("rpc: with V2 off the argument is not sent (the call V1 always made)", sent.length === 1 && !("p_include_v2" in sent[0]));
sent.length = 0;
const on = await callWithIncludeV2(rpc(null), true);
check("rpc: with V2 on, p_include_v2 = true is sent", sent.length === 1 && sent[0].p_include_v2 === true && on.error === null);
sent.length = 0;
const missing = await callWithIncludeV2((extra) => { sent.push(extra); return Promise.resolve(extra.p_include_v2 ? { data: null, error: { code: "PGRST202" } } : { data: [1], error: null }); }, true);
check("rpc: PGRST202 (no such parameter yet) retries without it and returns the V1 answer", sent.length === 2 && sent[1].p_include_v2 === undefined && missing.data?.[0] === 1 && missing.error === null);
check("rpc: the retry warns", warnings.length === 1 && /p_include_v2/.test(warnings[0]), warnings.join("|"));
sent.length = 0;
await callWithIncludeV2((extra) => { sent.push(extra); return Promise.resolve(extra.p_include_v2 ? { data: null, error: { code: "42883" } } : { data: [1], error: null }); }, true);
check("rpc: 42883 retries too, and the warning is printed only once", sent.length === 2 && warnings.length === 1, String(warnings.length));
sent.length = 0;
const other = await callWithIncludeV2(rpc({ code: "42501" }), true);
check("rpc: any other error is returned without a retry", sent.length === 1 && other.error?.code === "42501");
await withMigrationFallback(missingColumn, true);
await withMigrationFallback(missingColumn, true);
check("list fallback: a second and third fallback do not warn again", warnings.filter((w) => /stealth_until/.test(w)).length === 0, warnings.join("|"));
console.warn = realWarn;

// --- The wallet page's holdings: a failed visibility query is an error, never "nothing visible" -----------------
{
  const holdings = [{ launch_id: "1", symbol: "ONE" }, { launch_id: "2", symbol: "TWO" }, { launch_id: 3, symbol: "V2S" }];
  const kept = visibleHoldings(holdings, { data: [{ id: 1 }, { id: "2" }], error: null });
  check("visibleHoldings keeps the holdings whose launch is listed (ids compared as strings)", kept.map((h) => h.symbol).join() === "ONE,TWO");
  check("visibleHoldings with no listed launch keeps none", visibleHoldings(holdings, { data: [], error: null }).length === 0 && visibleHoldings(holdings, { data: null, error: null }).length === 0);
  let thrown: unknown = null;
  const err = { code: "57014", message: "canceling statement due to statement timeout" };
  try { visibleHoldings(holdings, { data: null, error: err }); } catch (e) { thrown = e; }
  check("a failed visibility query throws its error (react-query retries) instead of hiding every holding", thrown === err);
}

console.log(failures === 0 ? "\nAll listing checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
