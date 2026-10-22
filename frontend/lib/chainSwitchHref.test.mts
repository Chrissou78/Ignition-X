import assert from "node:assert/strict";
import { registryBySegment, featureForSegment } from "./chainRegistry.js";
import { chainSwitchHref, currentFeatureSegment } from "./chainSwitchHref.js";

const rh = registryBySegment("4663")!;
const base = registryBySegment("8453")!;
assert.ok(rh && base && base.status === "coming-soon");

// live target with the feature: the same feature on that chain
assert.equal(chainSwitchHref(rh, "lock", ""), "/4663/lock");
assert.equal(chainSwitchHref(rh, "launchpad", ""), "/4663/create");
assert.equal(chainSwitchHref(rh, "calculator", ""), "/4663/calculator");
// live target, no current feature: its home
assert.equal(chainSwitchHref(rh, null, ""), "/4663");
// live target without the feature: its home
const noLock = { ...rh, features: rh.features.filter((f) => f !== "lock") };
assert.equal(chainSwitchHref(noLock, "lock", ""), "/4663");
// coming-soon target: with no page to carry, its home (from the apex and from a subdomain)
assert.equal(chainSwitchHref(base, null, ""), "/8453");
assert.equal(chainSwitchHref(base, null, "lock"), "https://ignition-x.com/8453");
// ... with a page to carry, the same page there (it shows the coming-soon panel), so the way back lands on it again
assert.equal(chainSwitchHref(base, "lock", ""), "/8453/lock");
assert.equal(chainSwitchHref(base, "lock", "lock"), "/8453");
assert.equal(chainSwitchHref(base, "lock", "swap"), "https://lock.ignition-x.com/8453");
// default chain omits the segment on another feature's subdomain, exactly as featureHref does
assert.equal(chainSwitchHref(rh, "lock", "swap"), "https://lock.ignition-x.com");
// already on that feature's subdomain: path stays on it
assert.equal(chainSwitchHref(rh, "lock", "lock"), "/4663");
// calculator has no subdomain: home + /calculator from a subdomain
assert.equal(chainSwitchHref(rh, "calculator", "swap"), "https://ignition-x.com/4663/calculator");

// current feature segment: subdomain first, else the segment after the chain; token pages and the board have none
assert.equal(currentFeatureSegment("lock", "/8453"), "lock");
assert.equal(currentFeatureSegment("", "/4663/lock"), "lock");
assert.equal(currentFeatureSegment("", "/4663/create"), "create");
assert.equal(currentFeatureSegment("", "/4663/token/0xabc"), undefined);
assert.equal(currentFeatureSegment("", "/4663"), undefined);
assert.equal(currentFeatureSegment("", "/"), undefined);
assert.equal(featureForSegment(currentFeatureSegment("", "/4663/calculator")), "calculator");
console.log("chainSwitchHref: all ok");
