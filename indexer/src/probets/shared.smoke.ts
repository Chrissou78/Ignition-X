// Run: npx tsx src/probets/shared.smoke.ts  (from indexer/)
// The worker imports the PROBETS rules from frontend/lib/probets/. An "@/"
// import or a new dependency added there would break the worker at runtime
// and nothing in frontend/ would notice; this does.
import * as shared from "./shared.js";

const names = [
  "bettingClosesAt", "checkSkew", "decideSync", "describeNextDue", "fetchAllFixtures",
  "isAutoOpenEligible", "planCloseTime", "resolveMarket", "roundEth", "settleProbetsMarket",
] as const;
let failures = 0;
for (const n of names) {
  const ok = typeof (shared as Record<string, unknown>)[n] === "function";
  console.log(`  ${ok ? "ok  " : "FAIL"} ${n}`);
  if (!ok) failures++;
}
if (typeof shared.MAX_OUTCOME_SHARE !== "number") { console.log("  FAIL MAX_OUTCOME_SHARE"); failures++; }
if (failures) { console.log(`\n${failures} shared-import check(s) failed.`); process.exit(1); }
console.log("\nAll shared-import checks passed.");
