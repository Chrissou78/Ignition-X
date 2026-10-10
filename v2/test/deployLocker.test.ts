import { expect } from "chai";
import { network } from "hardhat";
import { checkLocker, constructorArgs, lockerArgs } from "../scripts/lib/locker.js";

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
    const args = { feeRecipient: safe.address, v1Factory: addrs[0], v2Factory: addrs[1], v2StakingImpl: addrs[2], weth: addrs[3], v3PositionManager: addrs[4], v4PositionManager: addrs[5], ownerSafe: safe.address };
    const locker = await ethers.deployContract("TokenLockerV2", constructorArgs(deployer.address, args));
    await locker.transferOwnership(safe.address);
    const record = { chainId: 31337, address: await locker.getAddress(), deployer: deployer.address, ownerSafe: safe.address, args, block: 0, txHash: "0x", writtenAt: "", buildProfile: "default" };
    expect(await checkLocker(ethers, record)).to.deep.equal([]);
    const bad = { ...record, args: { ...args, weth: addrs[0] } };
    expect((await checkLocker(ethers, bad))[0]).to.match(/^weth is /);
  });
});
