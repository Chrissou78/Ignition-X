// passLogSources: the V2 addresses are in their own OPTIONAL source, so a V2-only prefetch failure can never fail
// the pass (and so stop V1). Then, through a real log cache: a node refusing every request that names a V2 address
// still lets the prefetch resolve, V1 reads are served from memory, and V2 reads go to the node (where, in the
// indexer, they run inside guardV2Pass).
import assert from "node:assert/strict";
import { getAddress, type Address } from "viem";
import { createLogCache } from "./lib/logCache.js";
import { passLogSources } from "./passLogSources.js";
import { V2_CHAINS } from "./v2/config.js";

const a = (n: number) => getAddress("0x" + n.toString(16).padStart(40, "0")) as Address;
const v2 = Object.values(V2_CHAINS)[0];
assert.ok(v2, "a V2 deployment exists");

// V1: factory, router, a pool, its token and its staking pool. V2: one launch with a staking pool, a vault and a token.
const V1 = { factory: a(0x101), router: a(0x102), pool: a(0x103), token: a(0x104), staking: a(0x105) };
const V2L = { staking: a(0x201), vault: a(0x202), token: a(0x203), poolId: "0x" + "ab".repeat(32) };

const tables: Record<string, any[]> = {
  launches: [{ id: 1, pool_address: V1.pool, token_address: V1.token }],
  fee_locker_positions: [{ staking_pool_address: V1.staking }],
  launchesV2: [
    {
      id: 2, pool_id: V2L.poolId, token_address: V2L.token, pair_currency: null, pair_decimals: 18, token_is_currency0: false,
      creator_tax_bps: 0, staking_pool_address: V2L.staking, creator_vault_address: V2L.vault,
    },
  ],
};
// A chainable stand-in for the supabase-js query builder: every filter returns the builder, awaiting it gives the rows.
const fakeSupabase = {
  from(table: string) {
    let v2Query = false;
    const q: any = {
      select: () => q, not: () => q, in: () => q, order: () => q, range: () => q,
      eq: (col: string, val: unknown) => ((v2Query ||= col === "version" && val === 2), q),
      then: (ok: any, ko: any) => Promise.resolve({ data: v2Query ? tables.launchesV2 : (tables[table] ?? []), error: null }).then(ok, ko),
    };
    return q;
  },
} as any;

const cfg = {
  slug: "test", chainId: v2.chainId, factoryAddress: V1.factory, platformFeeRouterV2Address: V1.router,
} as any;

const sources = await passLogSources(cfg, 1, fakeSupabase, { toBlock: v2.startBlock + 10n, env: { V2_ENABLED: "true" } });
const lower = (xs: readonly string[]) => xs.map((x) => x.toLowerCase());
const v2Set = lower([v2.factory, v2.hook, v2.escrow, V2L.staking, V2L.vault, V2L.token]);

assert.equal(sources.length, 3, "V1 watched, V2 contracts, V2 PoolManager swaps");
const [v1Source, v2Source, swaps] = sources;
assert.ok(!v1Source.optional, "the V1 source is required");
assert.deepEqual(new Set(lower(v1Source.address)), new Set(lower(Object.values(V1))));
assert.ok(v1Source.address.every((x) => !v2Set.includes(x.toLowerCase())), "no V2 address in the required source");
assert.equal(v2Source.optional, true, "the V2 contracts source is optional");
assert.deepEqual(new Set(lower(v2Source.address)), new Set(v2Set));
assert.equal(swaps.optional, true);
assert.deepEqual(lower(swaps.address), [v2.poolManager.toLowerCase()]);

// V2 off: only the V1 source.
const off = await passLogSources(cfg, 1, fakeSupabase, { toBlock: v2.startBlock + 10n, env: {} });
assert.equal(off.length, 1);

// Through the cache: a node refusing anything that names a V2 address.
const requests: any[] = [];
const isV2 = (addrs: unknown) => lower([addrs].flat() as string[]).some((x) => v2Set.includes(x) || x === v2.poolManager.toLowerCase());
const client = {
  async request({ params }: any) {
    requests.push(params[0]);
    if (isV2(params[0].address)) throw new Error("node refused the V2 request");
    return [];
  },
  async getLogs(params: any) {
    requests.push(params);
    if (isV2(params.address)) throw new Error("node refused the V2 request");
    return [];
  },
};
const warnings: string[] = [];
const cache = createLogCache(client, { log: (m) => warnings.push(m) });
await cache.prefetch(100n, 200n, sources); // must not reject: the V1 source succeeded
assert.equal(cache.stats.droppedSources, 2, "both V2 sources dropped");
assert.equal(warnings.length, 2);
// V1 reads are served from memory.
requests.length = 0;
assert.deepEqual(await cache.getLogs({ address: [V1.pool, V1.token], fromBlock: 100n, toBlock: 200n }), []);
assert.equal(requests.length, 0);
// V2 reads go to the node, so their failure surfaces inside the V2 pass (guardV2Pass), not in the prefetch.
await assert.rejects(cache.getLogs({ address: [V2L.token], fromBlock: 100n, toBlock: 200n }), /V2 request/);
assert.equal(requests.length, 1);

console.log("passLogSources: ok");
