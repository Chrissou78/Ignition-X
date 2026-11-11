// isZeroAddress: the one check every V1 code path uses to skip a V2-only chain. Then passLogSources on such a chain:
// the zero V1 addresses never reach a getLogs source, the V2 addresses still do.
import assert from "node:assert/strict";
import { getAddress, zeroAddress, type Address } from "viem";
import { isZeroAddress } from "./v1Stack.js";
import { passLogSources } from "../passLogSources.js";
import { V2_CHAINS } from "../v2/config.js";

assert.equal(isZeroAddress(zeroAddress), true);
assert.equal(isZeroAddress("0x0000000000000000000000000000000000000000"), true);
assert.equal(isZeroAddress(undefined), true);
assert.equal(isZeroAddress(null), true);
assert.equal(isZeroAddress(""), true);
assert.equal(isZeroAddress("0x" + "0".repeat(39) + "1"), false);
assert.equal(isZeroAddress("0x29cdeC8A83cD4017eC1Ec94e71CaC200eFE4d38a"), false);

const v2 = Object.values(V2_CHAINS)[0];
assert.ok(v2, "a V2 deployment exists");
const emptyDb = {
  from() {
    const q: any = { select: () => q, not: () => q, in: () => q, order: () => q, range: () => q, eq: () => q,
      then: (ok: any, ko: any) => Promise.resolve({ data: [], error: null }).then(ok, ko) };
    return q;
  },
} as any;
const locker = getAddress("0x" + "ab".repeat(20)) as Address;
const cfg = {
  slug: "v2only", chainId: v2.chainId, factoryAddress: zeroAddress, platformFeeRouterV2Address: zeroAddress,
  liquidityFeeRouterAddress: zeroAddress, tokenLockerV2Address: locker,
} as any;

const sources = await passLogSources(cfg, 1, emptyDb, { toBlock: v2.startBlock + 10n, env: { V2_ENABLED: "true" } });
const all = sources.flatMap((s) => s.address.map((x) => x.toLowerCase()));
assert.ok(!all.includes(zeroAddress), "no zero address in any source");
assert.deepEqual(sources[0].address, [locker], "the required source holds only what exists on the chain");
assert.ok(all.includes(v2.factory.toLowerCase()) && all.includes(v2.hook.toLowerCase()), "the V2 contracts are still watched");

console.log("v1Stack: ok");
