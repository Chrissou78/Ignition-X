import { expect } from "chai";
import { network } from "hardhat";

describe("LaunchFactory stress test", function () {
  const emptyInfo = {
    deployer: "0x0000000000000000000000000000000000000000",
    logo: "",
    description: "",
    socials: { telegram: "", twitter: "", discord: "", website: "", farcaster: "" },
  };

  async function deployFixture() {
    const { ethers, networkHelpers } = await network.connect();
    const [admin, platformRecipient, launcher] = await ethers.getSigners();

    const weth = await (await ethers.getContractFactory("MockWETH9")).deploy();
    const uniswapFactory = await (await ethers.getContractFactory("MockUniswapV3Factory")).deploy();
    const positionManager = await (await ethers.getContractFactory("MockPositionManager")).deploy();
    const swapRouter = await (await ethers.getContractFactory("MockSwapRouter02")).deploy();
    const stakingPoolFactory = await (await ethers.getContractFactory("StakingPoolFactory")).deploy();

    const launchFactory = await (await ethers.getContractFactory("LaunchFactory")).deploy(
      await uniswapFactory.getAddress(),
      await positionManager.getAddress(),
      await weth.getAddress(),
      admin.address,
      platformRecipient.address,
      await swapRouter.getAddress(),
      await stakingPoolFactory.getAddress(),
      ethers.ZeroAddress, // no existing FeeLocker to adopt: deploy a fresh one
      ethers.ZeroAddress, // no superseded factory to fall back to
      0                   // fresh locker, so ids may start at zero
    );

    await launchFactory.connect(admin).setLaunchCooldown(0);
    await launchFactory.connect(admin).setMinWalletBalance(0);

    return { ethers, networkHelpers, admin, launcher, launchFactory };
  }

  it("handles 150 sequential launches with correct sequencing and bounded gas", async function () {
    this.timeout(0);

    const { ethers, launcher, launchFactory } = await deployFixture();

    const LAUNCH_COUNT = 150;
    const seenTokens = new Set<string>();
    const gasUsed: bigint[] = [];

    for (let i = 0; i < LAUNCH_COUNT; i++) {
      const tx = await launchFactory.connect(launcher).createToken(
        `Token ${i}`,
        `TK${i}`,
        0,
        0,
        emptyInfo,
        false, // staking-pool mode, the original behaviour
        { value: 0 }
      );
      const receipt = await tx.wait();
      gasUsed.push(receipt!.gasUsed);

      const parsed = receipt!.logs
        .map((log) => {
          try {
            return launchFactory.interface.parseLog(log);
          } catch {
            return null;
          }
        })
        .find((p) => p?.name === "TokenLaunched");

      expect(parsed, `TokenLaunched event missing on launch ${i}`).to.not.be.undefined;
      const { positionId, token, stakingPool } = parsed!.args;

      expect(positionId).to.equal(i);

      expect(seenTokens.has(token)).to.equal(false, `duplicate token address at launch ${i}`);
      seenTokens.add(token);

      expect(await launchFactory.stakingPoolOf(token)).to.equal(stakingPool);
      expect(stakingPool).to.not.equal(ethers.ZeroAddress);
    }

    const avg = (arr: bigint[]) => arr.reduce((a, b) => a + b, 0n) / BigInt(arr.length);
    const firstAvg = avg(gasUsed.slice(0, 10));
    const lastAvg = avg(gasUsed.slice(-10));

    expect(lastAvg).to.be.lessThan(
      (firstAvg * 150n) / 100n,
      `gas grew more than 50% from early to late launches: first10 avg=${firstAvg}, last10 avg=${lastAvg}`
    );
  });

  it("rejects a duplicate ticker even after many unrelated launches in between", async function () {
    const { launcher, launchFactory } = await deployFixture();

    await launchFactory.connect(launcher).createToken("Token 0", "DUPTEST", 0, 0, emptyInfo, false, { value: 0 });

    for (let i = 0; i < 20; i++) {
      await launchFactory.connect(launcher).createToken(`Filler ${i}`, `FIL${i}`, 0, 0, emptyInfo, false, { value: 0 });
    }

    await expect(
      launchFactory.connect(launcher).createToken("Token 0 again", "DUPTEST", 0, 0, emptyInfo, false, { value: 0 })
    ).to.be.revertedWithCustomError(launchFactory, "TickerTaken");
  });

  it("treats ticker collisions as case-insensitive", async function () {
    const { launcher, launchFactory } = await deployFixture();

    await launchFactory.connect(launcher).createToken("Token A", "CaseTest", 0, 0, emptyInfo, false, { value: 0 });

    await expect(
      launchFactory.connect(launcher).createToken("Token B", "CASETEST", 0, 0, emptyInfo, false, { value: 0 })
    ).to.be.revertedWithCustomError(launchFactory, "TickerTaken");
  });
});
