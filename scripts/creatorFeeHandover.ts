// Hand the locker to an ALREADY-DEPLOYED factory. No deployment here — the
// recovery script deploys, and re-running it would spend gas on another
// factory rather than finishing the one that exists.
//
// Every read is retried. The last run of this fell over mid-verification on an
// `eth_call` that came back empty, and an earlier one read stale state
// straight after a confirmed write. Neither was a contract fault; this RPC is
// simply not reliable for single reads, and a script that treats one bad
// response as a verdict either aborts halfway or reports a failure that did
// not happen.
//
// Usage: NEW_FACTORY=0x... npx hardhat run scripts/creatorFeeHandover.ts --network robinhood
import { network } from "hardhat";

const HOLDER = process.env.HOLDER ?? "0xB742cDD9CB4b1d845233599c83366fCfC7d03145"; // owns it today
const NEW = process.env.NEW_FACTORY ?? "0x29cdeC8A83cD4017eC1Ec94e71CaC200eFE4d38a";
const ORIGINAL = "0xD5F6c6Ab9B74Ef7211B683904FE85BF1f69C3d9A";
const FEE_LOCKER = "0x38719AEe4C5F127ED8761790911a75d67049561E";

const { ethers } = await network.connect();
const [signer] = await ethers.getSigners();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retries a read until it returns the same answer twice in a row. Two matching
 *  responses is the cheapest defence against both a transient empty result and
 *  a lagging node, and neither has been rare here. */
async function stable<T>(label: string, fn: () => Promise<T>, tries = 8): Promise<T> {
  let last: T | undefined;
  for (let i = 0; i < tries; i++) {
    try {
      const v = await fn();
      if (last !== undefined && String(v) === String(last)) return v;
      last = v;
    } catch (err: any) {
      if (i === tries - 1) throw err;
      console.log(`    (${label} read failed, retrying)`);
    }
    await sleep(700);
  }
  if (last === undefined) throw new Error(`${label}: no successful read`);
  return last;
}

const holder = await ethers.getContractAt("LaunchFactory", HOLDER, signer);
const factory = await ethers.getContractAt("LaunchFactory", NEW, signer);
const original = await ethers.getContractAt("LaunchFactory", ORIGINAL, signer);
const locker = await ethers.getContractAt("FeeLocker", FEE_LOCKER, signer);

console.log("holder :", HOLDER);
console.log("new    :", NEW);
console.log("balance:", ethers.formatEther(await ethers.provider.getBalance(signer.address)), "ETH\n");

const ownerNow = await stable("locker.owner", () => locker.owner());
if (ownerNow.toLowerCase() !== HOLDER.toLowerCase()) {
  throw new Error(`locker is owned by ${ownerNow}, not ${HOLDER}`);
}

// The replacement must be configured identically before it is trusted with
// anything. A factory pointed at the wrong locker, or starting its ids too
// low, is exactly the failure this whole sequence has already hit once.
const startId = await stable("startId", () => original.nextPositionId());
console.log("checks on the replacement:");
console.log("  feeLocker      :", await stable("feeLocker", () => factory.feeLocker()));
console.log("  previousFactory:", await stable("prevFactory", () => factory.previousFactory()));
console.log("  nextPositionId :", (await stable("nextId", () => factory.nextPositionId())).toString(), `(want ${startId})`);
if ((await factory.feeLocker()).toLowerCase() !== FEE_LOCKER.toLowerCase()) throw new Error("wrong locker");
if ((await factory.nextPositionId()) !== startId) throw new Error("wrong start id");
if ((await factory.owner()).toLowerCase() !== signer.address.toLowerCase()) throw new Error("we do not own it");

console.log("\nlive launches through the replacement:");
let bad = 0;
for (let id = 0n; id < startId; id++) {
  const pos = await stable(`pos${id}`, () => locker.positions(id));
  if (!pos.exists) continue;
  const viaOld = await stable(`old${id}`, () => original.stakingPoolOf(pos.projectToken));
  const viaNew = await stable(`new${id}`, () => factory.stakingPoolOf(pos.projectToken));
  const good = viaNew.toLowerCase() === viaOld.toLowerCase() && viaNew !== ethers.ZeroAddress;
  if (!good) bad++;
  console.log(`  #${id} ${good ? "OK  " : "FAIL"} ${pos.projectToken} -> ${viaNew}`);
}
if (bad > 0) throw new Error(`${bad} launch(es) do not resolve — not handing the locker over`);

const fee = await ethers.provider.getFeeData();
const gasPrice = fee.maxFeePerGas ?? fee.gasPrice ?? 0n;
const needed = (await holder.transferFeeLockerOwnership.estimateGas(NEW) + 120_000n) * gasPrice * 2n;
const bal = await ethers.provider.getBalance(signer.address);
console.log("\nhandover needs", ethers.formatEther(needed), "ETH, have", ethers.formatEther(bal));
if (bal < needed) throw new Error("not enough headroom for both calls");

let tx = await holder.transferFeeLockerOwnership(NEW);
console.log("  offer: ", tx.hash);
await tx.wait();
tx = await factory.acceptFeeLockerOwnership();
console.log("  accept:", tx.hash);
await tx.wait();

const finalOwner = await stable("final owner", () => locker.owner());
console.log("\nlocker owner:", finalOwner);
console.log(finalOwner.toLowerCase() === NEW.toLowerCase() ? "\nDONE." : "\nINCOMPLETE — retry acceptFeeLockerOwnership");
if (finalOwner.toLowerCase() !== NEW.toLowerCase()) process.exitCode = 1;
