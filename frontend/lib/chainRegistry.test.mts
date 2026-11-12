import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { REGISTRY } from "../config/chains.generated.js";
import { validateRegistry, registryBySegment, liveChains, pickerChains, routeSlugFor, isLegacyChainSlug, featureForSegment, canonicalSubdomain, publicSubdomain, FEATURE_SUBDOMAINS, SUBDOMAIN_ALIASES } from "./chainRegistry.js";

assert.deepEqual(validateRegistry(REGISTRY), [], "registry is valid");

// No drift: the generated modules are exactly the registry file (re-run scripts/gen-chains.mjs if this fails).
const here = (rel: string) => new URL(rel, import.meta.url);
assert.deepEqual(JSON.parse(readFileSync(here("../../config/chains/registry.json"), "utf8")), REGISTRY, "chains.generated.ts matches registry.json");
assert.equal(
  readFileSync(here("../../indexer/src/config/chains.generated.ts"), "utf8"),
  readFileSync(here("../config/chains.generated.ts"), "utf8"),
  "the indexer copy is byte-identical to the frontend copy",
);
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
const base = REGISTRY.find((c) => c.slug === "base")!;
const live = REGISTRY[0];
assert.ok(validateRegistry([{ ...base, rpcUrl: "http://mainnet.base.org" }]).some((p) => /https/i.test(p)), "http rpc is rejected");
assert.ok(validateRegistry([{ ...base, explorerUrl: "http://basescan.org" }]).some((p) => /https/i.test(p)), "http explorer is rejected");
for (const keyed of [
  "https://base-mainnet.g.alchemy.com/v2/abcdefghijklmnop",
  "https://mainnet.infura.io/v3/abc",
  "https://x.quiknode.pro/abc",
  "https://base.drpc.org",
  "https://base.blastapi.io/abc",
  "https://go.getblock.io/abc",
  "https://rpc.example.com/?apikey=abc",
  "https://rpc.example.com/?api_key=abc",
  "https://rpc.example.com/v2/abcdefghijklmnop1234",
]) assert.ok(validateRegistry([{ ...base, rpcUrl: keyed }]).some((p) => /public endpoint/i.test(p)), `keyed rpc is rejected: ${keyed}`);
assert.deepEqual(validateRegistry([{ ...base, rpcUrl: "https://ethereum-rpc.publicnode.com" }]), [], "a public rpc passes");
assert.ok(validateRegistry([{ ...REGISTRY[1], chainId: REGISTRY[0].chainId, routeSlug: String(REGISTRY[0].chainId) }, REGISTRY[0]]).some((p) => /duplicate id/i.test(p)), "duplicate chainId");
assert.ok(validateRegistry([{ ...live, features: [] }]).some((p) => /at least one feature/i.test(p)), "live without features");
assert.ok(validateRegistry([{ ...live, wrappedNative: null }]).some((p) => /wrappedNative/i.test(p)), "live without wrapped native");
assert.ok(validateRegistry([{ ...base, wrappedNative: "0x123" }]).some((p) => /wrappedNative/i.test(p)), "malformed wrapped native");
assert.ok(validateRegistry([{ ...base, isTestnet: true }]).some((p) => /testnet cannot be coming-soon/i.test(p)), "coming-soon testnet");
// reserved paths and feature subdomain names are not valid chain slugs
for (const word of ["admin", "api", "docs", "kyc", "disclaimer", "_next", "lock", "swap", "bet"]) {
  assert.ok(validateRegistry([{ ...base, slug: word }]).some((p) => /reserved|subdomain/i.test(p)), `slug "${word}" is rejected`);
  assert.ok(validateRegistry([{ ...base, routeSlug: word }]).some((p) => /reserved|subdomain/i.test(p)), `routeSlug "${word}" is rejected`);
}
assert.ok(!validateRegistry(REGISTRY).some((p) => /reserved|subdomain/i.test(p)), "no real chain collides");
// registry-aware slug helpers know coming-soon chains too
assert.equal(routeSlugFor("base"), "8453");
assert.equal(routeSlugFor("8453"), "8453");
assert.equal(routeSlugFor("nope"), "nope");
assert.equal(isLegacyChainSlug("base"), true);
assert.equal(isLegacyChainSlug("8453"), false);
assert.equal(isLegacyChainSlug("nope"), false);
assert.equal(featureForSegment("create"), "launchpad");
assert.equal(featureForSegment("constructor"), undefined);
console.log("chainRegistry: all ok");

// bridge.ignition-x.com serves the swap page; other labels pass through unchanged.
assert.equal(canonicalSubdomain("bridge"), "swap");
assert.equal(canonicalSubdomain("swap"), "swap");
assert.equal(canonicalSubdomain("lock"), "lock");
assert.equal(canonicalSubdomain("constructor"), "constructor");
for (const [alias, target] of Object.entries(SUBDOMAIN_ALIASES)) {
  assert.ok((FEATURE_SUBDOMAINS as readonly string[]).includes(target), `${alias} points at a feature subdomain`);
  assert.ok(!(FEATURE_SUBDOMAINS as readonly string[]).includes(alias), `${alias} is not itself a feature subdomain`);
  assert.ok(!REGISTRY.some((c) => c.slug === alias || c.routeSlug === alias), `${alias} is not a chain slug`);
}
// The swap feature's public host is bridge; every other feature keeps its own name, and the two maps are inverse.
assert.equal(publicSubdomain("swap"), "bridge");
assert.equal(publicSubdomain("lock"), "lock");
for (const f of FEATURE_SUBDOMAINS) assert.equal(canonicalSubdomain(publicSubdomain(f)), f);
console.log("subdomain aliases ok");
