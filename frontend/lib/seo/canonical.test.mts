import assert from "node:assert/strict";
import { featureCanonical, apexCanonical, FEATURE_SUBDOMAINS } from "./canonical.js";

assert.equal(featureCanonical("lock", "4663"), "https://lock.ignition-x.com");
assert.equal(featureCanonical("lock", "46630"), "https://lock.ignition-x.com/46630");
assert.equal(featureCanonical("nft", "4663", "/marketplace"), "https://nft.ignition-x.com/marketplace");
assert.equal(featureCanonical("swap", "99901"), "https://bridge.ignition-x.com/99901");
assert.equal(featureCanonical("nft", "46630", "/collection/0xAbC"), "https://nft.ignition-x.com/46630/collection/0xAbC");
assert.equal(apexCanonical("/4663"), "https://ignition-x.com/4663");
assert.equal(apexCanonical("/docs"), "https://ignition-x.com/docs");
assert.throws(() => apexCanonical("docs"), /must start with \//);
assert.deepEqual([...FEATURE_SUBDOMAINS].sort(), ["bet", "create", "disperse", "leaderboard", "lock", "nft", "pool", "rwa", "stake", "swap"]);
console.log("canonical: all ok");
