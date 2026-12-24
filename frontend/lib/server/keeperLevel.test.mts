// Run: npx tsx lib/server/keeperLevel.test.mts
import assert from "node:assert/strict";
import { KEEPER_CRITICAL, KEEPER_LOW, keeperLevel } from "./keeperLevel.js";

assert.equal(KEEPER_LOW, 0.004);
assert.equal(KEEPER_CRITICAL, 0.0015);

assert.equal(keeperLevel(0.01), "ok", "the funding it ran dry from");
assert.equal(keeperLevel(0.004), "ok", "exactly the low line is still ok");
assert.equal(keeperLevel(0.0039999), "low");
assert.equal(keeperLevel(0.0015), "low", "exactly the critical line is still low");
assert.equal(keeperLevel(0.0014999), "critical");
assert.equal(keeperLevel(0), "critical", "an empty wallet is critical, not unknown");
assert.equal(keeperLevel(null), "unknown", "a failed read is unknown");
assert.equal(keeperLevel(Number.NaN), "unknown");
assert.equal(keeperLevel(Number.POSITIVE_INFINITY), "unknown");

console.log("keeperLevel: all checks passed");
