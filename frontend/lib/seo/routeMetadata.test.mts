import assert from "node:assert/strict";
import { REGISTRY } from "../../config/chains.generated.js";
import { SEGMENT_FEATURE } from "../chainRegistry.js";
import { resolveChain, type ResolvedChain } from "../resolveChain.js";
import { comingSoonMetadata, resolvedMetadata } from "./routeMetadata.js";
import { buildPageMetadata, type PageKey } from "./pageMetadata.js";

const titleOf = (m: { title?: unknown }) => (typeof m.title === "string" ? m.title : (m.title as { absolute?: string } | null | undefined)?.absolute ?? "");
const texts = (m: any) => [titleOf(m), m.openGraph?.title ?? "", m.twitter?.title ?? ""];
const indexed = (slug: string) => buildPageMetadata("lock", `https://ignition-x.com/${slug}`);

// Brand rule: no title anywhere names Robinhood, for every chain x feature (and the chain-level page).
const keys: PageKey[] = ["board", "lock"];
for (const entry of REGISTRY) {
  const resolved: ResolvedChain = resolveChain(entry.slug);
  // The real resolution, plus a live chain that lacks each feature (the name-free branch).
  const cases: ResolvedChain[] = [resolved];
  if (resolved.kind === "live") for (const f of Object.values(SEGMENT_FEATURE)) cases.push({ ...resolved, entry: { ...resolved.entry, features: resolved.entry.features.filter((x) => x !== f) } });
  for (const r of cases) {
    for (const feature of [undefined, ...new Set(Object.values(SEGMENT_FEATURE))]) {
      for (const key of keys) {
        for (const t of texts(resolvedMetadata(r, key, feature, indexed))) assert.ok(!/robinhood/i.test(t), `${entry.slug} ${feature}: "${t}" names Robinhood`);
      }
    }
  }
}

// The chain name appears in a title only for a chain that is not live.
const base = REGISTRY.find((c) => c.slug === "base")!;
const robinhood = REGISTRY.find((c) => c.slug === "robinhood")!;
assert.equal(titleOf(comingSoonMetadata(base)), "Coming soon on Base | Ignition X");
assert.equal(titleOf(comingSoonMetadata(robinhood, "lock")), "Token locker — coming soon | Ignition X");
assert.equal(titleOf(comingSoonMetadata(robinhood, "pool")), "Liquidity pools — coming soon | Ignition X");

// A live chain with the feature is indexed as before; without it, noindex and no canonical.
const live = resolveChain("4663");
const ok = resolvedMetadata(live, "lock", "lock", indexed) as any;
assert.equal(ok.robots.index, true);
assert.equal(ok.alternates.canonical, "https://ignition-x.com/4663");
const missing = resolvedMetadata(live.kind === "live" ? { ...live, entry: { ...live.entry, features: [] } } : live, "lock", "lock", indexed) as any;
assert.equal(missing.robots.index, false);
assert.equal(missing.alternates.canonical, null);
const soon = resolvedMetadata(resolveChain("8453"), "lock", "lock", indexed) as any;
assert.equal(soon.robots.index, false);
assert.equal(soon.alternates.canonical, null);
assert.equal((resolvedMetadata(resolveChain("999999"), "lock", "lock", indexed) as any).robots.index, false);
console.log("routeMetadata: all ok");
