// Run: npx tsx lib/server/alchemyUsage.test.mts
import { mapUsageSummary, parseUsageAccounts } from "./alchemyUsageParse.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

check("two accounts", JSON.stringify(parseUsageAccounts("a=k1,b=k2")) === JSON.stringify([{ label: "a", accessKey: "k1" }, { label: "b", accessKey: "k2" }]));
check("spaces are trimmed", JSON.stringify(parseUsageAccounts("  main = k1 ,  backup=k2  ")) === JSON.stringify([{ label: "main", accessKey: "k1" }, { label: "backup", accessKey: "k2" }]));
check("an = inside the key is kept", parseUsageAccounts("a=abc=def==")[0]?.accessKey === "abc=def==" && parseUsageAccounts("a=abc=def==")[0]?.label === "a");
check("empty entries skipped", parseUsageAccounts(",,a=k1,, ,b=k2,").length === 2);
check("entry with no key, or no label, skipped", parseUsageAccounts("a=,=k,nokey,b=k2").length === 1);
const dup = parseUsageAccounts("a=k1,b=k2,a=k3");
check("duplicate label keeps the first key", dup.length === 2 && dup[0].accessKey === "k1" && dup[1].label === "b");
check("unset, empty and null are empty", parseUsageAccounts(undefined).length === 0 && parseUsageAccounts("").length === 0 && parseUsageAccounts(null).length === 0);

const base = {
  billingPeriod: { startTime: "2026-10-01T00:00:00Z", endTime: "2026-11-01T00:00:00Z" },
  totals: { monthToDate: { amount: "12300000", unit: "ALCHEMY_COMPUTE_UNIT", usd: "0" }, last7Days: {}, last30Days: {} },
  freshness: { dataThrough: "2026-10-21T10:00:00Z", containsPartialToday: true, updateCadence: "hourly" },
};
const capped = mapUsageSummary("main", { data: { ...base, usageLimit: { unit: "CU", limit: "30000000", used: "12300000", remaining: "17700000", percentUsed: 41 } } });
check("capped: numbers parsed from strings", capped.used === 12_300_000 && capped.limit === 30_000_000 && capped.remaining === 17_700_000);
check("capped: percent, unit, month to date", Math.round(capped.percentUsed!) === 41 && capped.limitUnit === "CU" && capped.monthToDate === 12_300_000);
check("month to date carries its unit", capped.monthToDateUnit === "ALCHEMY_COMPUTE_UNIT");
check("capped: dates and no error", capped.periodEnd === "2026-11-01T00:00:00Z" && capped.dataThrough === "2026-10-21T10:00:00Z" && capped.error === null && capped.label === "main");

const uncapped = mapUsageSummary("pay", { data: base });
check("no usageLimit: limit and friends null", uncapped.limit === null && uncapped.used === null && uncapped.remaining === null && uncapped.percentUsed === null && uncapped.limitUnit === null);
check("no usageLimit: month to date still there", uncapped.monthToDate === 12_300_000 && uncapped.periodEnd !== null && uncapped.error === null);

const numeric = mapUsageSummary("n", { data: { ...base, usageLimit: { unit: "CU", limit: 100, used: 50, remaining: 50, percentUsed: 50 } } });
check("numeric fields work too", numeric.limit === 100 && numeric.percentUsed === 50);
const noUsed = mapUsageSummary("n", { data: { ...base, usageLimit: { unit: "CU", limit: 100, percentUsed: 7 } } });
check("falls back to Alchemy's percent when used is missing", noUsed.percentUsed === 7 && noUsed.used === null);
check("junk amount becomes null", mapUsageSummary("n", { data: { ...base, totals: { monthToDate: { amount: "abc" } } } }).monthToDate === null);

for (const [name, body] of [["null body", null], ["error body", { error: { message: "x", code: 1, status: "UNAUTHENTICATED" } }], ["string", "x"]] as const) {
  const r = mapUsageSummary("bad", body);
  check(`bad body (${name}) gives an error row`, r.error === "Alchemy bad response" && r.limit === null && r.label === "bad");
}

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall passed");
