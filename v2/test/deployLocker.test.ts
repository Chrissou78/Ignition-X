import { expect } from "chai";
import { network } from "hardhat";
import { checkLocker, checkLockerWithRetry, constructorArgs, lockerArgs, lockerRecordsForChain, writeLockerRecord } from "../scripts/lib/locker.js";
import { mkdtempSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const { ethers } = await network.create();

describe("deployLocker library", () => {
  it("has mainnet arguments with the Safe as fee recipient and owner", () => {
    const a = lockerArgs(4663);
    expect(a.feeRecipient).to.equal("0x72388d2b7ABaC743107a3251C6652B9d49C215C4");
    expect(a.ownerSafe).to.equal(a.feeRecipient);
    expect(() => lockerArgs(1)).to.throw("no TokenLockerV2 arguments");
  });

  it("checkLocker accepts a matching deployment and names each mismatch", async () => {
    const [deployer, safe] = await ethers.getSigners();
    const stand = await Promise.all([1, 2, 3, 4, 5, 6].map(() => ethers.deployContract("MockV1LockFactory")));
    const addrs = await Promise.all(stand.map((c) => c.getAddress()));
    const args = { feeRecipient: safe.address, v1Factory: addrs[0], v2Factory: addrs[1], v2StakingImpl: addrs[2], weth: addrs[3], v3PositionManager: addrs[4], v4PositionManager: addrs[5], ownerSafe: safe.address, lockFee: (10n ** 15n).toString() };
    const locker = await ethers.deployContract("TokenLockerV2", constructorArgs(deployer.address, args));
    await locker.transferOwnership(safe.address);
    const record = { chainId: 31337, address: await locker.getAddress(), deployer: deployer.address, ownerSafe: safe.address, args, block: 0, txHash: "0x", writtenAt: "", buildProfile: "default", status: "verified" as const };
    expect(await checkLocker(ethers, record)).to.deep.equal([]);
    const bad = { ...record, args: { ...args, weth: addrs[0] } };
    expect((await checkLocker(ethers, bad))[0]).to.match(/^weth is /);
  });

  it("checkLocker reports an owner that is neither the Safe nor pending the Safe", async () => {
    const [deployer, safe, other] = await ethers.getSigners();
    const stand = await Promise.all([1, 2, 3, 4, 5, 6].map(() => ethers.deployContract("MockV1LockFactory")));
    const addrs = await Promise.all(stand.map((c) => c.getAddress()));
    const args = { feeRecipient: safe.address, v1Factory: addrs[0], v2Factory: addrs[1], v2StakingImpl: addrs[2], weth: addrs[3], v3PositionManager: addrs[4], v4PositionManager: addrs[5], ownerSafe: safe.address, lockFee: (10n ** 15n).toString() };
    const locker = await ethers.deployContract("TokenLockerV2", constructorArgs(deployer.address, args));
    const record = { chainId: 31337, address: await locker.getAddress(), deployer: deployer.address, ownerSafe: safe.address, args, block: 0, txHash: "0x", writtenAt: "", buildProfile: "default", status: "verified" as const };
    // the deployer still owns it and nothing is offered: the handover was never made
    expect(await checkLocker(ethers, record)).to.deep.equal([`neither owner (${deployer.address}) nor pendingOwner (${ethers.ZeroAddress}) is the Safe ${safe.address}`]);
    // offered to someone else
    await locker.transferOwnership(other.address);
    const [problem] = await checkLocker(ethers, record);
    expect(problem).to.match(/^neither owner .* nor pendingOwner/);
    // once offered to the Safe it passes
    await locker.transferOwnership(safe.address);
    expect(await checkLocker(ethers, record)).to.deep.equal([]);
  });

  it("checkLockerWithRetry returns the problems after every attempt and [] as soon as one passes", async () => {
    const [deployer, safe] = await ethers.getSigners();
    const stand = await Promise.all([1, 2, 3, 4, 5, 6].map(() => ethers.deployContract("MockV1LockFactory")));
    const addrs = await Promise.all(stand.map((c) => c.getAddress()));
    const args = { feeRecipient: safe.address, v1Factory: addrs[0], v2Factory: addrs[1], v2StakingImpl: addrs[2], weth: addrs[3], v3PositionManager: addrs[4], v4PositionManager: addrs[5], ownerSafe: safe.address, lockFee: (10n ** 15n).toString() };
    const locker = await ethers.deployContract("TokenLockerV2", constructorArgs(deployer.address, args));
    const record = { chainId: 31337, address: await locker.getAddress(), deployer: deployer.address, ownerSafe: safe.address, args, block: 0, txHash: "0x", writtenAt: "", buildProfile: "default", status: "verified" as const };
    let calls = 0;
    const spy = { provider: ethers.provider, getContractAt: (...a: any[]) => { calls++; return (ethers as any).getContractAt(...a); } };
    expect(await checkLockerWithRetry(spy, record, 3, 1)).to.have.length(1); // no handover yet: fails each time
    expect(calls).to.equal(3);
    await locker.transferOwnership(safe.address);
    calls = 0;
    expect(await checkLockerWithRetry(spy, record, 3, 1)).to.deep.equal([]);
    expect(calls).to.equal(1);
  });

  it("writes records atomically and finds the records of a chain", () => {
    const root = mkdtempSync(path.join(tmpdir(), "locker-"));
    mkdirSync(path.join(root, "scripts"));
    expect(lockerRecordsForChain(root, 4663)).to.deep.equal([]);
    const rec = { chainId: 4663, address: "0x1", deployer: "0x2", ownerSafe: "0x3", args: lockerArgs(4663), block: 1, txHash: "0x4", writtenAt: "", buildProfile: "production", status: "deployed" as const };
    const file = path.join(root, "scripts", "deployed-locker.robinhood.json");
    writeLockerRecord(file, rec);
    writeLockerRecord(file, { ...rec, status: "ownership-offered", ownershipTxHash: "0x5" });
    expect(JSON.parse(readFileSync(file, "utf8")).status).to.equal("ownership-offered");
    expect(existsSync(`${file}.tmp`)).to.equal(false);
    expect(lockerRecordsForChain(root, 4663)).to.deep.equal(["deployed-locker.robinhood.json"]);
    expect(lockerRecordsForChain(root, 1)).to.deep.equal([]);
  });
});
