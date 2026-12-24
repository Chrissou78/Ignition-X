import assert from "node:assert/strict";
import { resolveChain, featureAvailable, featureForSegment, defaultLiveChain } from "./resolveChain.js";

const live = resolveChain("4663");
assert.equal(live.kind, "live");
assert.equal(live.kind === "live" && live.config.chainId, 4663);
assert.equal(resolveChain("robinhood").kind, "live");
const soon = resolveChain("8453");
assert.equal(soon.kind, "coming-soon");
assert.equal(resolveChain("base").kind, "coming-soon");
assert.equal(resolveChain("999999").kind, "unknown");
assert.equal(live.kind === "live" && featureAvailable(live.entry, "lock"), true);
assert.equal(soon.kind === "coming-soon" && featureAvailable(soon.entry, "lock"), false);
assert.equal(featureForSegment("create"), "launchpad");
assert.equal(featureForSegment("lock"), "lock");
assert.equal(featureForSegment("nope"), undefined);
assert.equal(defaultLiveChain().slug, "robinhood");
console.log("resolveChain: all ok");
