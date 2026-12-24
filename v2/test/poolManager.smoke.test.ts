import { expect } from "chai";
import { network } from "hardhat";

const { ethers } = await network.create();

// sqrt(1.0001^0) * 2^96 — the price at tick 0, i.e. one token0 per token1.
const SQRT_PRICE_1_1 = 2n ** 96n;
// TickMath.MIN_SQRT_PRICE + 1: the lowest price limit a zeroForOne swap may use.
const MIN_SQRT_PRICE_PLUS_ONE = 4295128740n;
const TICK_SPACING = 60;

// The toolchain gate for all later V2 work: a real PoolManager (not a mock)
// compiles under 0.8.26 and runs a hookless pool end to end, so any later
// failure is ours and not the setup's.
describe("V4 PoolManager smoke", () => {
  it("deploys a real PoolManager and trades through a hookless pool", async () => {
    const [deployer] = await ethers.getSigners();

    const pm = await ethers.deployContract("PoolManager", [deployer.address]);
    const pmAddress = await pm.getAddress();
    expect((await ethers.provider.getCode(pmAddress)).length).to.be.greaterThan(2);

    const swapRouter = await ethers.deployContract("PoolSwapTest", [pmAddress]);
    const liqRouter = await ethers.deployContract("PoolModifyLiquidityTest", [pmAddress]);

    // PoolKey requires currency0 < currency1 by address, so sort the two mocks.
    const a = await ethers.deployContract("MockERC20", ["Token A", "TKA"]);
    const b = await ethers.deployContract("MockERC20", ["Token B", "TKB"]);
    const [t0, t1] =
      (await a.getAddress()).toLowerCase() < (await b.getAddress()).toLowerCase() ? [a, b] : [b, a];

    const amount = ethers.parseEther("1000000");
    for (const t of [t0, t1]) {
      await t.mint(deployer.address, amount);
      await t.approve(await liqRouter.getAddress(), ethers.MaxUint256);
      await t.approve(await swapRouter.getAddress(), ethers.MaxUint256);
    }

    const key = {
      currency0: await t0.getAddress(),
      currency1: await t1.getAddress(),
      fee: 0,
      tickSpacing: TICK_SPACING,
      hooks: ethers.ZeroAddress,
    };

    await pm.initialize(key, SQRT_PRICE_1_1);

    // modifyLiquidity is overloaded, so ethers needs the full signature.
    const addLiquidity = liqRouter.getFunction(
      "modifyLiquidity((address,address,uint24,int24,address),(int24,int24,int256,bytes32),bytes)",
    );
    const liquidity = ethers.parseEther("1000");
    const t0Before = await t0.balanceOf(deployer.address);
    const t1Before = await t1.balanceOf(deployer.address);
    await addLiquidity(
      key,
      { tickLower: -TICK_SPACING * 10, tickUpper: TICK_SPACING * 10, liquidityDelta: liquidity, salt: ethers.ZeroHash },
      "0x",
    );
    const t0AfterAdd = await t0.balanceOf(deployer.address);
    const t1AfterAdd = await t1.balanceOf(deployer.address);
    expect(t0AfterAdd).to.be.lessThan(t0Before);
    expect(t1AfterAdd).to.be.lessThan(t1Before);
    expect(await t0.balanceOf(pmAddress)).to.equal(t0Before - t0AfterAdd);
    expect(await t1.balanceOf(pmAddress)).to.equal(t1Before - t1AfterAdd);

    // Exact-in swap of token0 for token1: the trader pays token0, receives token1.
    const swapIn = ethers.parseEther("1");
    await swapRouter.swap(
      key,
      { zeroForOne: true, amountSpecified: -swapIn, sqrtPriceLimitX96: MIN_SQRT_PRICE_PLUS_ONE },
      { takeClaims: false, settleUsingBurn: false },
      "0x",
    );
    expect(t0AfterAdd - (await t0.balanceOf(deployer.address))).to.equal(swapIn);
    expect(await t1.balanceOf(deployer.address)).to.be.greaterThan(t1AfterAdd);
  });
});
