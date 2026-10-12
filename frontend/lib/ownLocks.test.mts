// Run: npx tsx lib/ownLocks.test.mts
// No frontend test framework in this repo, so this is a standalone script. The receipts are fixtures built with
// the real locker ABIs (V1 config/abis.ts, V2 config/v2.generated.ts), so the decoding is the page's own.
import { encodeEventTopics, encodeAbiParameters, getAddress, type Abi, type Log } from "viem";
import { tokenLockerAbi } from "../config/abis.js";
import { v2Abis } from "../config/v2.generated.js";
import { locksFromReceipt, mergeOwnLocks, lockKey } from "./ownLocks.js";
import type { TokenLockRow } from "./tokenLockerApi.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}

const V1 = getAddress("0x1111111111111111111111111111111111111111");
const V2 = getAddress("0x2222222222222222222222222222222222222222");
const TOKEN = getAddress("0x3333333333333333333333333333333333333333");
const POOL = getAddress("0x4444444444444444444444444444444444444444");
const ME = getAddress("0x5555555555555555555555555555555555555555");
const OTHER = getAddress("0x6666666666666666666666666666666666666666");
const TX = "0xabababababababababababababababababababababababababababababababab" as const;

function eventLog(abi: Abi, address: string, eventName: string, args: Record<string, unknown>, logIndex: number): Log {
  const ev = (abi as any[]).find((x) => x.type === "event" && x.name === eventName);
  const topics = encodeEventTopics({ abi: [ev], eventName, args } as any);
  const nonIndexed = ev.inputs.filter((i: any) => !i.indexed);
  const data = encodeAbiParameters(nonIndexed, nonIndexed.map((i: any) => args[i.name]));
  return { address: address as `0x${string}`, topics: topics as any, data, logIndex, blockNumber: 900n, transactionHash: TX, transactionIndex: 0, blockHash: "0x" + "00".repeat(32), removed: false } as unknown as Log;
}
// An ERC-20 Transfer from the token, which must be ignored (wrong address and no matching event).
const transferLog = {
  address: TOKEN, logIndex: 0, blockNumber: 900n, transactionHash: TX, transactionIndex: 0, removed: false,
  topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", "0x" + "00".repeat(12) + ME.slice(2), "0x" + "00".repeat(12) + V2.slice(2)],
  data: "0x" + "00".repeat(31) + "64",
} as unknown as Log;

console.log("\nV1 single lock");
{
  const r = { transactionHash: TX, blockNumber: 900n, logs: [transferLog, eventLog(tokenLockerAbi as unknown as Abi, V1, "Locked", { lockId: 7n, token: TOKEN, owner: ME, amount: 1000n, unlockTime: 1_900_000_000n, stakingPool: POOL }, 1)] };
  const rows = locksFromReceipt(r, { locker: V1, abi: tokenLockerAbi as unknown as Abi, chainDbId: 3 });
  check("synthetic rows carry the chain's database id", rows.every((x) => x.chain_id === 3));
  check("one row", rows.length === 1, JSON.stringify(rows));
  const x = rows[0];
  check("locker, lock_id, owner, token", x.locker === V1 && x.lock_id === "7" && x.owner === ME && x.token_address === TOKEN);
  check("amount, unlock_time", x.amount === "1000" && x.unlock_time === new Date(1_900_000_000_000).toISOString());
  check("staking pool kept", x.staking_pool_address === POOL);
  check("tx hash and block", x.lock_tx_hash === TX && x.lock_block_number === 900);
  check("not a schedule, not withdrawn", x.schedule_id === null && x.schedule_index === null && x.withdrawn === false);
  check("negative id (never a database id)", x.id < 0);
}

console.log("\nV2 vesting lock: tranches tagged in order");
{
  const abi = v2Abis.tokenLockerV2 as unknown as Abi;
  const logs = [
    transferLog,
    eventLog(abi, V2, "Locked", { lockId: 11n, token: TOKEN, owner: ME, amount: 333n, unlockTime: 1_900_000_000n, stakingPool: "0x0000000000000000000000000000000000000000" }, 3),
    eventLog(abi, V2, "Locked", { lockId: 12n, token: TOKEN, owner: ME, amount: 333n, unlockTime: 1_900_086_400n, stakingPool: "0x0000000000000000000000000000000000000000" }, 4),
    eventLog(abi, V2, "Locked", { lockId: 13n, token: TOKEN, owner: ME, amount: 334n, unlockTime: 1_900_172_800n, stakingPool: "0x0000000000000000000000000000000000000000" }, 5),
    eventLog(abi, V2, "VestingScheduleCreated", { scheduleId: 4n, token: TOKEN, owner: ME, totalAmount: 1000n, tranches: 3n, firstUnlockTime: 1_900_000_000n, interval: 86_400n }, 6),
  ];
  const rows = locksFromReceipt({ transactionHash: TX, blockNumber: 900n, logs }, { locker: V2, abi });
  check("three rows", rows.length === 3);
  check("all schedule 4", rows.every((r) => r.schedule_id === "4"));
  check("indexes 0,1,2 follow the Locked order", rows.map((r) => `${r.lock_id}:${r.schedule_index}`).join(",") === "11:0,12:1,13:2");
  check("zero staking pool becomes null", rows.every((r) => r.staking_pool_address === null));
  check("the last tranche keeps the remainder", rows[2].amount === "334");
  check("ids unique", new Set(rows.map((r) => r.id)).size === 3);

  console.log("\nA V1 log in a V2 receipt is not read with the V2 locker");
  const mixed = locksFromReceipt({ transactionHash: TX, blockNumber: 900n, logs: [...logs, eventLog(tokenLockerAbi as unknown as Abi, V1, "Locked", { lockId: 99n, token: TOKEN, owner: ME, amount: 1n, unlockTime: 1n, stakingPool: POOL }, 7)] }, { locker: V2, abi });
  check("still three rows", mixed.length === 3);
}

console.log("\nmergeOwnLocks");
{
  const own = locksFromReceipt(
    { transactionHash: TX, blockNumber: 900n, logs: [eventLog(tokenLockerAbi as unknown as Abi, V1, "Locked", { lockId: 7n, token: TOKEN, owner: ME, amount: 1000n, unlockTime: 1_900_000_000n, stakingPool: POOL }, 1)] },
    { locker: V1, abi: tokenLockerAbi as unknown as Abi },
  );
  const indexedOld: TokenLockRow = { ...own[0], id: 50, lock_id: "6", lock_block_number: 800, lock_tx_hash: "0x01" };
  check("before indexing: own lock listed first", mergeOwnLocks([indexedOld], own, ME).map((r) => r.lock_id).join(",") === "7,6");
  check("not for another wallet", mergeOwnLocks([indexedOld], own, OTHER).length === 1);
  check("not without a wallet", mergeOwnLocks([indexedOld], own, undefined).length === 1);
  check("owner match ignores case", mergeOwnLocks([], own, ME.toLowerCase()).length === 1);

  // The indexer writes the same lock: checksummed or lower-cased locker, either way it is the same lock.
  const indexedNew: TokenLockRow = { ...own[0], id: 51, locker: V1.toLowerCase() };
  const merged = mergeOwnLocks([indexedNew, indexedOld], own, ME);
  check("after indexing: no duplicate", merged.length === 2, merged.map(lockKey).join(","));
  check("the indexed row wins", merged[0].id === 51);
  check("same lock_id on the OTHER locker is a different lock", mergeOwnLocks([{ ...indexedNew, locker: V2 }], own, ME).length === 2);
  check("the same receipt added twice is listed once", mergeOwnLocks([], [...own, ...own], ME).length === 1);
}

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
