import assert from "node:assert/strict";
import { getAddress } from "viem";
import { isApplied, lockedRow, mergeRewards, subtractRewards } from "./lockerRows.js";

const meta = { txHash: "0xabc", blockNumber: 10n, timestamp: 1_700_000_000n };
const row = lockedRow(2, "0x00000000000000000000000000000000000000aa", {
  lockId: 7n,
  token: "0x00000000000000000000000000000000000000bb",
  owner: "0x00000000000000000000000000000000000000cc",
  amount: 5n * 10n ** 18n,
  unlockTime: 1_800_000_000n,
  stakingPool: "0x0000000000000000000000000000000000000000",
}, meta);
assert.equal(row.locker.toLowerCase(), "0x00000000000000000000000000000000000000aa");
// The (chain_id, locker, lock_id) key is case-sensitive, so the locker is always written checksummed.
assert.equal(row.locker, getAddress("0x00000000000000000000000000000000000000aa"));
assert.equal(lockedRow(2, "0x6c4365dBBAdc7dd4148603Df027d1C1EdC0fE2EF".toLowerCase(), {
  lockId: 1n, token: row.token_address, owner: row.owner, amount: 1n, unlockTime: 1n, stakingPool: "0x0000000000000000000000000000000000000000",
}, meta).locker, "0x6c4365dBBAdc7dd4148603Df027d1C1EdC0fE2EF");
assert.equal(row.lock_id, "7");
assert.equal(row.amount, "5000000000000000000");
assert.equal(row.staking_pool_address, null);
assert.equal(row.unlock_time, new Date(1_800_000_000_000).toISOString());
assert.equal(row.lock_timestamp, new Date(1_700_000_000_000).toISOString());

assert.deepEqual(mergeRewards({}, ["0x0000000000000000000000000000000000000000", "0xToken"], [3n, 0n]), { "0x0000000000000000000000000000000000000000": "3" });
assert.deepEqual(mergeRewards({ "0x0000000000000000000000000000000000000000": "3" }, ["0x0000000000000000000000000000000000000000"], [4n]), { "0x0000000000000000000000000000000000000000": "7" });
assert.deepEqual(mergeRewards({ __last: "5:3" }, ["0xToken"], [2n]), { __last: "5:3", "0xtoken": "2" });
assert.equal(isApplied(undefined, 5n, 0), false);
assert.equal(isApplied("5:3", 5n, 3), true);
assert.equal(isApplied("5:3", 5n, 4), false);
assert.equal(isApplied("5:3", 4n, 9), true);

// A reward leg that failed to transfer (RewardOwed) is subtracted from what the owner "received", and added
// back when it is withdrawn (OwedPaid). RewardOwed is emitted BEFORE Unlocked in the same transaction, so the
// balance can be negative in between: it is kept as a signed decimal string, never clamped.
const T = "0x00000000000000000000000000000000000000dd";
let s = subtractRewards({ __last: "5:3" }, T, 5n);
assert.deepEqual(s, { __last: "5:3", [T]: "-5" });
s = mergeRewards(s, [T], [5n]); // Unlocked then reports the full 5
assert.deepEqual(s, { __last: "5:3" }, "owed in full nets to zero and the entry is dropped");
s = mergeRewards(subtractRewards({}, "0xToken", 2n), ["0xToken"], [7n]);
assert.deepEqual(s, { "0xtoken": "5" });
s = mergeRewards(s, ["0xToken"], [2n]); // OwedPaid
assert.deepEqual(s, { "0xtoken": "7" });
assert.deepEqual(subtractRewards({ "0xtoken": "-3" }, "0xToken", 4n), { "0xtoken": "-7" });
assert.deepEqual(subtractRewards({ "0xtoken": "3" }, "0xToken", 0n), { "0xtoken": "3" });
assert.deepEqual(mergeRewards({ "0xtoken": "-3" }, ["0xToken"], [10n]), { "0xtoken": "7" });
const prev = { "0xtoken": "1" };
subtractRewards(prev, "0xToken", 1n);
assert.deepEqual(prev, { "0xtoken": "1" }, "inputs are not mutated");
console.log("lockerRows: ok");
