import assert from "node:assert/strict";
import { chains } from "../config/chains.js";
import { REGISTRY } from "../config/chains.generated.js";
import { selectChains } from "./chainSelection.js";

// The selection logic the indexer used before it read the registry, kept here verbatim as the reference:
// whatever INDEXER_CHAINS held in production, the new function must pick the same chains.
function previousSelection(raw: string | undefined) {
  const r = raw?.trim();
  if (!r) return chains;
  const wanted = new Set(r.split(",").map((s) => s.trim()).filter(Boolean));
  const selected = chains.filter((c) => wanted.has(c.slug));
  if (selected.length === 0) throw new Error("matched no known chain");
  return selected;
}

const slugs = (xs: { slug: string }[]) => xs.map((c) => c.slug);

// Every configured chain is live in the registry (chains.ts enforces it), so the live filter drops nothing today.
for (const c of chains) assert.equal(REGISTRY.find((r) => r.slug === c.slug)?.status, "live", `${c.slug} is configured but not live`);

// The values production and local dev use today, and the unset default, select exactly what they selected before.
const TODAY: (string | undefined)[] = [
  undefined,
  "",
  "  ",
  "robinhood",
  " robinhood ",
  "robinhood,",
  "robinhood-testnet",
  "robinhood,robinhood-testnet",
  "robinhood-testnet,robinhood",
  "robinhood, robinhood-testnet",
  "robinhood,robinhood",
];
for (const raw of TODAY) {
  const next = selectChains(raw, chains, REGISTRY);
  assert.deepEqual(slugs(next.selected), slugs(previousSelection(raw)), `selection changed for INDEXER_CHAINS=${JSON.stringify(raw)}`);
  assert.deepEqual(next.notLive, [], `unexpected not-live warning for ${JSON.stringify(raw)}`);
  assert.deepEqual(next.unknown, [], `unexpected unknown warning for ${JSON.stringify(raw)}`);
}

// Unset means "every configured chain".
assert.deepEqual(slugs(selectChains(undefined, chains, REGISTRY).selected), slugs(chains));
assert.deepEqual(slugs(selectChains("robinhood", chains, REGISTRY).selected), ["robinhood"]);

// A registry chain that is not live is ignored and named, even when listed alongside a live one.
const comingSoon = REGISTRY.find((c) => c.status !== "live");
assert.ok(comingSoon, "the registry should hold at least one coming-soon chain for this test");
{
  const r = selectChains(`robinhood,${comingSoon.slug}`, chains, REGISTRY);
  assert.deepEqual(slugs(r.selected), ["robinhood"]);
  assert.deepEqual(r.notLive, [comingSoon.slug]);
  assert.deepEqual(r.unknown, []);
}

// Even a chain that has a full config is not indexed while the registry says it is not live.
{
  const fakeConfigured = [...chains, { slug: comingSoon.slug }];
  const r = selectChains(`robinhood,${comingSoon.slug}`, fakeConfigured, REGISTRY);
  assert.deepEqual(slugs(r.selected), ["robinhood"]);
  assert.deepEqual(r.notLive, [comingSoon.slug]);
  // Unset still means all configured chains: the config-vs-registry agreement is chains.ts's own startup check.
  assert.deepEqual(slugs(selectChains(undefined, fakeConfigured, REGISTRY).selected), slugs(fakeConfigured));
}

// A chain that has just gone live in the registry but has no config yet is reported, not silently skipped.
{
  const registry = REGISTRY.map((c) => (c.slug === comingSoon.slug ? { ...c, status: "live" } : c));
  const r = selectChains(`robinhood,${comingSoon.slug}`, chains, registry);
  assert.deepEqual(slugs(r.selected), ["robinhood"]);
  assert.deepEqual(r.unknown, [comingSoon.slug]);
}

// A slug nobody knows is reported as unknown.
{
  const r = selectChains("robinhood,nope", chains, REGISTRY);
  assert.deepEqual(slugs(r.selected), ["robinhood"]);
  assert.deepEqual(r.unknown, ["nope"]);
  assert.deepEqual(r.notLive, []);
}

// Nothing indexable throws, whether the slugs are typos or all not live.
assert.throws(() => selectChains("nope", chains, REGISTRY), /matched no live configured chain/);
assert.throws(() => selectChains(comingSoon.slug, chains, REGISTRY), /matched no live configured chain/);
assert.throws(() => selectChains(",", chains, REGISTRY), /matched no live configured chain/);

console.log("chainSelection.test.ts ok");
