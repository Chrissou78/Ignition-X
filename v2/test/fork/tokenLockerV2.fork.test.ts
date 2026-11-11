import { expect } from "chai";
import hre, { network } from "hardhat";

// Against real Robinhood Chain state: BRACKETS staking into its V1 pool through the V1 factory, a V2
// launch staking into its StakingPoolV2 clone, MSIMP (a creator-fee launch) held plain, and the newest
// real V3 and V4 positions locked, their fees collected and returned. Run with
//   RH_FORK_BLOCK=<a block from the last few minutes> npx hardhat test test/fork/tokenLockerV2.fork.test.ts --network rhfork
// Every transaction is mined by the local fork; nothing is ever sent to the chain. Without
// `--network rhfork` the suite is skipped (and never connects), so a plain `npx hardhat test` stays offline.
const ON_FORK = hre.globalOptions.network === "rhfork";
const conn: any = ON_FORK ? await network.connect() : undefined;
const ethers: any = conn?.ethers;
const { time, impersonateAccount, setBalance }: any = conn?.networkHelpers ?? {};

const SAFE = "0x72388d2b7ABaC743107a3251C6652B9d49C215C4";
const V1_FACTORY = "0x29cdeC8A83cD4017eC1Ec94e71CaC200eFE4d38a";
const V2_FACTORY = "0xd3D4ba9673Dea4c871361a305455EE128486Da7e";
const V2_STAKING_IMPL = "0xfdf045aeC907f04E181890042C671af5781314a0";
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
const V3_PM = "0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3";
const V4_PM = "0x58daec3116aae6D93017bAAea7749052E8a04fA7";
const BRACKETS = "0x5E453647539D4DD766D7C4c3D6CE589900D39415";
const BRACKETS_POOL = "0x9Ec54ecCDFb32e6e770D5A664cFf6825b0F4dE93";
const MSIMP = "0x98bAaf4Ae627782823612352d33c3f42257FF4a4";
const MSIMP_HOLDER = "0x760C17298202C701C0dAE9E520519EccD750c466";
const V2_TOKEN = "0x58756a412fDa97A5E099A636a4a27C658a28a88D";
const V2_POOL = "0x69699039F4Da501F60618391B4e5a62e0385fCb2";
const V2_HOLDER = "0x5Ef5a5300803C2e0b45d504b6Bd68c7dce26b62b";
// The V2 launch's original buyer sold everything back, so the whole supply now sits in the PoolManager;
// the holder below is funded from it (impersonated, fork only) to stand in for a staker.
const POOL_MANAGER = "0x8366a39CC670B4001A1121B8F6A443A643e40951";
const FEE = 10n ** 15n;
const ERC20 = ["function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)"];
const NFT = ["function ownerOf(uint256) view returns (address)", "function approve(address,uint256)", "function totalSupply() view returns (uint256)", "function tokenByIndex(uint256) view returns (uint256)"];

async function signerFor(addr: string) {
  await impersonateAccount(addr);
  await setBalance(addr, 10n ** 19n);
  return ethers.getSigner(addr);
}

if (ON_FORK) describe("TokenLockerV2 on a mainnet fork", function () {
  this.timeout(600_000);

  async function deploy() {
    const [deployer] = await ethers.getSigners();
    return ethers.deployContract("TokenLockerV2", [deployer.address, SAFE, V1_FACTORY, V2_FACTORY, V2_STAKING_IMPL, WETH, V3_PM, V4_PM, 10n ** 15n]);
  }

  it("stakes BRACKETS into its V1 pool via the factory and returns it", async () => {
    const locker = await deploy();
    const tester = (await ethers.getSigners())[1];
    // Fund the tester from the V1 pool's own balance (impersonated; fork only).
    const funded = new ethers.Contract(BRACKETS, [...ERC20, "function transfer(address,uint256) returns (bool)"], await signerFor(BRACKETS_POOL));
    await funded.transfer(tester.address, 10n ** 20n);
    await new ethers.Contract(BRACKETS, ERC20, tester).approve(await locker.getAddress(), 10n ** 20n);
    const unlockAt = (await time.latest()) + 3600;
    await expect(locker.connect(tester).lock(BRACKETS, 10n ** 20n, unlockAt, ethers.ZeroAddress, { value: FEE }))
      .to.emit(locker, "PoolSet").withArgs(BRACKETS, 1, BRACKETS_POOL);
    // The locker staked exactly what is locked for this token into the V1 pool, and holds nothing itself.
    const lockerAddr = await locker.getAddress();
    const v1Pool = new ethers.Contract(BRACKETS_POOL, ["function userInfo(address) view returns (uint256 staked, uint256 wethPerTokenPaid, uint256 tokenPerTokenPaid, uint256 pendingWeth, uint256 pendingToken)"], ethers.provider);
    const [, , totalLocked] = await locker.poolOf(BRACKETS);
    expect(totalLocked).to.equal(10n ** 20n);
    expect((await v1Pool.userInfo(lockerAddr)).staked).to.equal(totalLocked);
    expect(await new ethers.Contract(BRACKETS, ERC20, ethers.provider).balanceOf(lockerAddr)).to.equal(0n);
    const balanceBefore = await new ethers.Contract(BRACKETS, ERC20, tester).balanceOf(tester.address); // after the lock took the principal
    await time.increaseTo(unlockAt);
    const receipt = await (await locker.connect(tester).unlock(1)).wait();
    // The V1 pool also pays yield in BRACKETS itself, so the owner's balance is principal plus the net token-leg reward.
    const ev = receipt.logs.map((l: any) => { try { return locker.interface.parseLog(l); } catch { return null; } }).find((e: any) => e?.name === "Unlocked");
    expect(ev.args.principal).to.equal(10n ** 20n);
    let tokenReward = 0n;
    ev.args.currencies.forEach((c: string, i: number) => { if (c.toLowerCase() === BRACKETS.toLowerCase()) tokenReward += ev.args.rewards[i]; });
    expect(await new ethers.Contract(BRACKETS, ERC20, tester).balanceOf(tester.address)).to.equal(balanceBefore + 10n ** 20n + tokenReward);
    expect((await v1Pool.userInfo(lockerAddr)).staked).to.equal(0n);
  });

  it("holds MSIMP plain (creator-fee launch)", async () => {
    const locker = await deploy();
    const holder = await signerFor(MSIMP_HOLDER);
    await new ethers.Contract(MSIMP, ERC20, holder).approve(await locker.getAddress(), 10n ** 18n);
    await locker.connect(holder).lock(MSIMP, 10n ** 18n, (await time.latest()) + 60, ethers.ZeroAddress, { value: FEE });
    const [kind] = await locker.poolOf(MSIMP);
    expect(kind).to.equal(0n);
  });

  it("stakes a V2 launch token into its genuine StakingPoolV2", async () => {
    const locker = await deploy();
    const holder = await signerFor(V2_HOLDER);
    await new ethers.Contract(V2_TOKEN, [...ERC20, "function transfer(address,uint256) returns (bool)"], await signerFor(POOL_MANAGER)).transfer(V2_HOLDER, 10n ** 21n);
    const bal = await new ethers.Contract(V2_TOKEN, ERC20, holder).balanceOf(V2_HOLDER);
    expect(bal).to.be.gt(0n);
    await new ethers.Contract(V2_TOKEN, ERC20, holder).approve(await locker.getAddress(), bal);
    const unlockAt = (await time.latest()) + 60;
    await expect(locker.connect(holder).lock(V2_TOKEN, bal, unlockAt, V2_POOL, { value: FEE }))
      .to.emit(locker, "PoolSet").withArgs(V2_TOKEN, 2, V2_POOL);
    // The pool's stake for the locker equals everything locked for this token.
    const v2Pool = new ethers.Contract(V2_POOL, ["function balanceOf(address) view returns (uint256)"], ethers.provider);
    const [, , totalLocked] = await locker.poolOf(V2_TOKEN);
    expect(totalLocked).to.equal(bal);
    expect(await v2Pool.balanceOf(await locker.getAddress())).to.equal(totalLocked);
    await time.increaseTo(unlockAt);
    await locker.connect(holder).unlock(1);
    expect(await v2Pool.balanceOf(await locker.getAddress())).to.equal(0n);
    expect(await new ethers.Contract(V2_TOKEN, ERC20, holder).balanceOf(V2_HOLDER)).to.equal(bal);
  });

  for (const [label, pm] of [["V3", V3_PM], ["V4", V4_PM]] as const) {
    it(`locks the newest real ${label} position, collects its fees and returns it`, async () => {
      const locker = await deploy();
      const nft = new ethers.Contract(pm, NFT, ethers.provider);
      let id: bigint;
      if (label === "V3") {
        id = await nft.tokenByIndex((await nft.totalSupply()) - 1n);
      } else {
        const next = await new ethers.Contract(pm, ["function nextTokenId() view returns (uint256)"], ethers.provider).nextTokenId();
        id = next - 1n;
        while (id > 0n) {
          try { await nft.ownerOf(id); break; } catch { id -= 1n; }
        }
      }
      const owner = await signerFor(await nft.ownerOf(id));
      await new ethers.Contract(pm, NFT, owner).approve(await locker.getAddress(), id);
      const unlockAt = (await time.latest()) + 60;
      await locker.connect(owner).lockPosition(pm, id, unlockAt, { value: FEE });
      expect(await nft.ownerOf(id)).to.equal(await locker.getAddress());
      await locker.connect(owner).collectPositionFees(1, await owner.getAddress());
      await time.increaseTo(unlockAt);
      await locker.connect(owner).unlockPosition(1);
      expect(await nft.ownerOf(id)).to.equal(await owner.getAddress());
    });
  }
});
