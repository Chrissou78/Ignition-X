import assert from "node:assert/strict";
import { REGISTRY } from "../config/chains.generated.js";
import { validateRegistry, registryBySegment, liveChains, pickerChains } from "./chainRegistry.js";

assert.deepEqual(validateRegistry(REGISTRY), [], "registry is valid");
assert.equal(registryBySegment("4663")?.slug, "robinhood");
assert.equal(registryBySegment("robinhood")?.chainId, 4663);
assert.equal(registryBySegment("8453")?.status, "coming-soon");
assert.equal(registryBySegment("nope"), undefined);
assert.ok(liveChains().every((c) => c.status === "live"));
const picker = pickerChains();
assert.ok(picker.every((c) => !c.isTestnet));
assert.equal(picker[0].slug, "robinhood");
assert.deepEqual(picker.filter((c) => c.status === "coming-soon").map((c) => c.slug),
  ["base", "arbitrum", "optimism", "unichain", "ethereum", "bsc", "avalanche", "polygon"]);

// validateRegistry catches problems
const bad = [...REGISTRY, { ...REGISTRY[0] }];
assert.ok(validateRegistry(bad).some((p) => /duplicate/i.test(p)));
assert.ok(validateRegistry([{ ...REGISTRY[0], routeSlug: "x" }]).some((p) => /routeSlug/i.test(p)));
assert.ok(validateRegistry([{ ...REGISTRY.find((c) => c.slug === "base")!, features: ["swap"] }]).some((p) => /coming-soon/i.test(p)));
console.log("chainRegistry: all ok");
