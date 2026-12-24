import assert from "node:assert/strict";
import { REGISTRY } from "../../config/chains.generated.js";
import { INDEXED_FEATURES, staticEntries, tokenEntries } from "./sitemapEntries.js";

for (const f of ["rwa", "bet", "nft"]) assert.ok(!INDEXED_FEATURES.includes(f), `${f} is noindex while it is admin-only`);
const robinhood = REGISTRY.find((c) => c.slug === "robinhood")!;
const base = REGISTRY.find((c) => c.slug === "base")!;
const s = staticEntries(robinhood).map((e) => e.url);
assert.ok(s.includes("https://ignition-x.com/4663"));
assert.ok(s.includes("https://ignition-x.com/4663/calculator"));
assert.ok(s.includes("https://ignition-x.com/docs"));
assert.ok(s.includes("https://ignition-x.com/disclaimer"));
assert.ok(s.includes("https://lock.ignition-x.com"));
assert.ok(!s.some((u) => /\/\/(rwa|nft|bet)\./.test(u)));
assert.ok(!s.some((u) => u.includes("/robinhood")));

// A chain lists only the features it has: a coming-soon chain none, a live chain without lock no lock page.
const soon = staticEntries(base).map((e) => e.url);
assert.ok(!soon.some((u) => u.includes("8453") || u.includes("lock.")), "coming-soon chain lists no chain page");
const noLock = staticEntries({ ...robinhood, features: robinhood.features.filter((f) => f !== "lock") }).map((e) => e.url);
assert.ok(!noLock.includes("https://lock.ignition-x.com") && noLock.includes("https://bridge.ignition-x.com"));
const noLaunchpad = staticEntries({ ...robinhood, features: robinhood.features.filter((f) => f !== "launchpad") }).map((e) => e.url);
assert.ok(!noLaunchpad.includes("https://ignition-x.com/4663") && !noLaunchpad.includes("https://create.ignition-x.com"));

const t = tokenEntries("4663", [{ token_address: "0x5e453647539d4dd766d7c4c3d6ce589900d39415", timestamp: "2026-08-04T10:00:00Z" }]);
assert.equal(t[0].url, "https://ignition-x.com/4663/token/0x5E453647539D4DD766D7C4c3D6CE589900D39415");
assert.equal((t[0].lastModified as Date).toISOString(), "2026-08-04T10:00:00.000Z");

console.log("sitemapEntries: all ok");
