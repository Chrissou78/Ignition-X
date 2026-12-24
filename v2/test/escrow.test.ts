import { expect } from "chai";
import { network } from "hardhat";
import { anyValue } from "@nomicfoundation/hardhat-ethers-chai-matchers/withArgs";
import {
  NATIVE,
  RANGE,
  SETTLE_WITH_TOKENS,
  TOTAL_SUPPLY,
  MIN_SQRT_PRICE,
  MAX_SQRT_PRICE,
  buildKey,
  currencyId,
  deployHook,
  deployV4,
  getSqrtPrice,
  lt,
  poolId,
  swapParams,
} from "./helpers/v4.js";

// FeeEscrowV2, StakingPoolV2 and CreatorVaultV2 against a real v4-core PoolManager and the real
// IgnitionXHook: fees are accrued by real swaps, and every payout goes through unlock -> burn -> take.
const { ethers, networkHelpers } = await network.create({ override: { allowBlocksWithSameTimestamp: true } });
const { loadFixture, time } = networkHelpers;

const E18 = 10n ** 18n;
const Q96 = 2n ** 96n;
const Dest = { Stakers: 0, Creator: 1, Burn: 2 };
const Bucket = { BaseDest: 0, Tax: 1 };

// The three pool shapes a launch can have: an ERC-20 pair on either side, and native ETH (always
// currency0, so the launched token is always currency1).
const SHAPES = [
  { name: "ERC-20 pair, token is currency1", native: false, tokenIsCurrency0: false },
  { name: "ERC-20 pair, token is currency0", native: false, tokenIsCurrency0: true },
  { name: "native ETH pair", native: true, tokenIsCurrency0: false },
];

async function deployFixture() {
  const [deployer, alice, bob, carol, dave, feeWallet, outsider] = await ethers.getSigners();
  const v4 = await deployV4(ethers, deployer.address);
  const hook = await deployHook(ethers, v4.pmAddress, deployer.address);
  const hookAddress = await hook.getAddress();
  const escrow = await ethers.deployContract("FeeEscrowV2", [v4.pmAddress, hookAddress, deployer.address, feeWallet.address]);
  const escrowAddress = await escrow.getAddress();
  const factory = await ethers.deployContract("SeedHelper", [v4.pmAddress]);
  const factoryAddress = await factory.getAddress();
  await factory.setWiring(hookAddress, escrowAddress);
  await hook.initialize(factoryAddress, escrowAddress);

  // The cloner plays the launch factory: the implementations only accept initialisation from it.
  const cloner = await ethers.deployContract("TestCloner");
  const clonerAddress = await cloner.getAddress();
  const stakingImpl = await ethers.deployContract("StakingPoolV2", [clonerAddress, escrowAddress]);
  const vaultImpl = await ethers.deployContract("CreatorVaultV2", [clonerAddress, escrowAddress]);

  const pair = await ethers.deployContract("MockERC20", ["Pair", "PAIR"]);
  const fpair = await ethers.deployContract("MockFreezableERC20", ["Frozen Pair", "FPAIR"]);
  // Contract accounts: one that acts from inside a PoolManager unlock of its own (as a router or a hook
  // callback would), one that runs several calls atomically (as an attacking bot would), and a probe
  // that makes a call with an exact gas allowance.
  const unlockCaller = await ethers.deployContract("UnlockCaller", [v4.pmAddress]);
  const multicall = await ethers.deployContract("TestMulticall");
  const probe = await ethers.deployContract("GasProbe");
  for (const c of [unlockCaller, multicall]) {
    for (const p of [pair, fpair]) await p.mint(await c.getAddress(), 10n ** 25n);
  }
  const traders = [deployer, alice, bob, carol, dave, outsider];
  for (const s of traders) {
    for (const p of [pair, fpair]) {
      await p.mint(s.address, 10n ** 25n);
      await p.connect(s).approve(await v4.swapRouter.getAddress(), ethers.MaxUint256);
    }
  }
  return {
    ...v4,
    hook,
    hookAddress,
    escrow,
    escrowAddress,
    factory,
    factoryAddress,
    stakingImpl,
    vaultImpl,
    cloner,
    clonerAddress,
    pair,
    pairAddress: await pair.getAddress(),
    fpair,
    unlockCaller,
    unlockCallerAddress: await unlockCaller.getAddress(),
    multicall,
    multicallAddress: await multicall.getAddress(),
    probe,
    traders,
    deployer,
    alice,
    bob,
    carol,
    dave,
    feeWallet,
    outsider,
  };
}

type Ctx = Awaited<ReturnType<typeof deployFixture>>;

/// Clone an implementation as the factory, optionally initialising it in the same call.
async function cloneOf(ctx: Ctx, impl: any, name: string, initData = "0x") {
  const r = await (await ctx.cloner.clone(await impl.getAddress(), initData)).wait();
  const ev = r.logs.map((l: any) => ctx.cloner.interface.parseLog(l)).find((e: any) => e?.name === "Cloned");
  return ethers.getContractAt(name, ev.args.clone);
}

type LaunchOpts = {
  native?: boolean;
  /// Use the freezable pair token instead of the plain one.
  freezable?: boolean;
  /// Tokens placed in the position (default: the whole supply); the rest goes to bob.
  seedAmount?: bigint;
  tokenIsCurrency0?: boolean;
  creatorTaxBps?: number;
  baseDest?: number;
  taxDest?: number;
  inWindow?: boolean;
};

async function nextTs() {
  const ts = (await time.latest()) + 1;
  await time.setNextBlockTimestamp(ts);
  return ts;
}

/// A launch as the factory will make it: the real LaunchToken (minted to the factory), a staking pool
/// and a creator vault cloned and initialised with the escrow, then register + initialise + seed in one
/// factory transaction.
async function launch(ctx: Ctx, o: LaunchOpts = {}) {
  const native = o.native ?? false;
  const pairToken: any = o.freezable ? ctx.fpair : ctx.pair;
  const pairAddress = native ? NATIVE : await pairToken.getAddress();
  const wantToken0 = native ? false : (o.tokenIsCurrency0 ?? false);
  let token: any;
  for (;;) {
    token = await ethers.deployContract("LaunchToken", [
      "Launched",
      "TKN",
      ctx.factoryAddress,
      [ctx.alice.address, "", "", ["", "", "", "", ""]],
    ]);
    if (lt(await token.getAddress(), pairAddress) === wantToken0) break;
  }
  const tokenAddress = await token.getAddress();
  const { key, tokenIsCurrency0 } = buildKey(tokenAddress, pairAddress, ctx.hookAddress);
  const id = poolId(ethers, key);
  const range = tokenIsCurrency0 ? RANGE.tokenIsCurrency0 : RANGE.tokenIsCurrency1;
  const sqrtPrice = await ctx.factory.sqrtPriceAtTick(range.initTick);
  const seedAmount = o.seedAmount ?? TOTAL_SUPPLY;
  const L = await ctx.factory.liquidityFor(range.tickLower, range.tickUpper, tokenIsCurrency0, seedAmount);
  if (seedAmount < TOTAL_SUPPLY) {
    const rest = TOTAL_SUPPLY - seedAmount;
    await ctx.factory.exec(tokenAddress, token.interface.encodeFunctionData("transfer", [ctx.bob.address, rest]));
  }

  const staking: any = await cloneOf(
    ctx,
    ctx.stakingImpl,
    "StakingPoolV2",
    ctx.stakingImpl.interface.encodeFunctionData("initialize", [tokenAddress, pairAddress, id]),
  );
  const vault: any = await cloneOf(
    ctx,
    ctx.vaultImpl,
    "CreatorVaultV2",
    ctx.vaultImpl.interface.encodeFunctionData("initialize", [ctx.alice.address, pairAddress]),
  );
  for (const s of ctx.traders) {
    await token.connect(s).approve(await ctx.swapRouter.getAddress(), ethers.MaxUint256);
    await token.connect(s).approve(await staking.getAddress(), ethers.MaxUint256);
  }

  const launchTs = await nextTs();
  const cfg = {
    tokenIsCurrency0,
    launchTs,
    creatorTaxBps: o.creatorTaxBps ?? 0,
    baseDest: o.baseDest ?? Dest.Stakers,
    taxDest: o.taxDest ?? Dest.Stakers,
    ctoDone: false,
    creator: ctx.alice.address,
    stakingPool: await staking.getAddress(),
    creatorVault: await vault.getAddress(),
  };
  await ctx.factory.batch(
    [ctx.hookAddress, ctx.pmAddress, ctx.factoryAddress],
    [
      ctx.hook.interface.encodeFunctionData("registerPool", [key, cfg, []]),
      ctx.pm.interface.encodeFunctionData("initialize", [key, sqrtPrice]),
      ctx.factory.interface.encodeFunctionData("modifyLiquidity", [key, range.tickLower, range.tickUpper, L]),
    ],
  );
  if (!o.inWindow) await time.increase(10);
  return {
    token,
    tokenAddress,
    pairAddress,
    pairToken,
    native,
    key,
    id,
    tokenIsCurrency0,
    buyZeroForOne: !tokenIsCurrency0,
    staking,
    stakingAddress: await staking.getAddress(),
    vault,
    vaultAddress: await vault.getAddress(),
    cfg,
    launchTs,
  };
}

type Launch = Awaited<ReturnType<typeof launch>>;

function buy(ctx: Ctx, l: Launch, signer: any, amountIn: bigint) {
  return ctx.swapRouter
    .connect(signer)
    .swap(l.key, swapParams(l.buyZeroForOne, -amountIn), SETTLE_WITH_TOKENS, "0x", { value: l.native ? amountIn : 0n });
}

function sell(ctx: Ctx, l: Launch, signer: any, tokensIn: bigint) {
  return ctx.swapRouter.connect(signer).swap(l.key, swapParams(!l.buyZeroForOne, -tokensIn), SETTLE_WITH_TOKENS, "0x");
}

async function pairBalance(ctx: Ctx, l: Launch, who: string): Promise<bigint> {
  return l.native ? ethers.provider.getBalance(who) : l.pairToken.balanceOf(who);
}

async function claims(ctx: Ctx, currency: string): Promise<bigint> {
  return ctx.pm.balanceOf(ctx.escrowAddress, currencyId(currency));
}

/// The hook's two per-launch ledgers.
async function hookOwed(ctx: Ctx, l: Launch) {
  return (await ctx.hook.owed(l.id, Bucket.BaseDest)) + (await ctx.hook.owed(l.id, Bucket.Tax));
}

/// Everything still owed for one launch, wherever it sits: the hook's ledgers (not yet booked) plus
/// the escrow's per-destination ledgers (booked, not yet paid).
async function totalOwed(ctx: Ctx, l: Launch) {
  let sum = await hookOwed(ctx, l);
  for (const d of [Dest.Stakers, Dest.Creator, Dest.Burn]) sum += await ctx.escrow.pending(l.id, d);
  return sum;
}

/// The escrow's ERC-6909 claims are exactly what all ledgers say is owed (single-launch tests only).
async function expectClaimsMatchLedgers(ctx: Ctx, l: Launch) {
  expect(await claims(ctx, l.pairAddress)).to.equal((await ctx.hook.platformOwed(l.pairAddress)) + (await totalOwed(ctx, l)));
  expect(await claims(ctx, l.tokenAddress)).to.equal(await ctx.hook.platformOwed(l.tokenAddress));
}

/// Liquidity and price straight from PoolManager storage (StateLibrary layout).
async function poolLiquidity(ctx: Ctx, id: string): Promise<bigint> {
  const stateSlot = BigInt(ethers.keccak256(ethers.concat([id, ethers.toBeHex(6, 32)])));
  const word = await ctx.pm.getFunction("extsload(bytes32)")(ethers.toBeHex(stateSlot + 3n, 32));
  return BigInt(word) & ((1n << 128n) - 1n);
}

/// The cap, restated: 0.25% of the pool's pair-token reserve at the current price (the virtual
/// reserve of the in-range liquidity, since V4 keeps no per-pool balances).
async function expectedCap(ctx: Ctx, l: Launch) {
  const L = await poolLiquidity(ctx, l.id);
  const sqrtP = await getSqrtPrice(ethers, ctx.pm, l.id);
  const reserve = l.tokenIsCurrency0 ? (L * sqrtP) / Q96 : (L * Q96) / sqrtP;
  return (reserve * 25n) / 10_000n;
}

/// Price of the launched token in the pair token moved by at most 0.5% (in the buy direction).
function expectWithinHalfPercent(l: Launch, before: bigint, after: bigint) {
  if (l.tokenIsCurrency0) {
    // Pair is currency1: buying raises sqrtPrice.
    expect(after).to.be.greaterThanOrEqual(before);
    expect(after * after * 1000n).to.be.lessThanOrEqual(before * before * 1005n);
  } else {
    // Pair is currency0: buying lowers sqrtPrice.
    expect(after).to.be.lessThanOrEqual(before);
    expect(before * before * 1000n).to.be.lessThanOrEqual(after * after * 1005n);
  }
}

async function gasCost(tx: any): Promise<bigint> {
  const r = await (await tx).wait();
  return r.gasUsed * r.gasPrice;
}

describe("FeeEscrowV2", () => {
  describe("wiring and owner", () => {
    it("exposes its wiring and the buy-back limits", async () => {
      const ctx = await loadFixture(deployFixture);
      expect(await ctx.escrow.poolManager()).to.equal(ctx.pmAddress);
      expect(await ctx.escrow.hook()).to.equal(ctx.hookAddress);
      expect(await ctx.escrow.owner()).to.equal(ctx.deployer.address);
      expect(await ctx.escrow.feeWallet()).to.equal(ctx.feeWallet.address);
      expect(await ctx.escrow.MAX_BUYBACK_BPS()).to.equal(25n);
      expect(await ctx.escrow.MAX_PRICE_IMPACT_BPS()).to.equal(50n);
      expect(await ctx.escrow.SNIPE_WINDOW()).to.equal(3n);
    });

    it("refuses zero addresses at construction", async () => {
      const ctx = await loadFixture(deployFixture);
      const F = await ethers.getContractFactory("FeeEscrowV2");
      const a = ctx.feeWallet.address;
      await expect(F.deploy(ethers.ZeroAddress, ctx.hookAddress, a, a)).to.be.revertedWithCustomError(ctx.escrow, "ZeroAddress");
      await expect(F.deploy(ctx.pmAddress, ethers.ZeroAddress, a, a)).to.be.revertedWithCustomError(ctx.escrow, "ZeroAddress");
      await expect(F.deploy(ctx.pmAddress, ctx.hookAddress, a, ethers.ZeroAddress)).to.be.revertedWithCustomError(
        ctx.escrow,
        "ZeroAddress",
      );
    });

    it("setFeeWallet is owner-only and refuses zero; ownership is two-step and cannot be renounced", async () => {
      const ctx = await loadFixture(deployFixture);
      await expect(ctx.escrow.connect(ctx.alice).setFeeWallet(ctx.alice.address)).to.be.revertedWithCustomError(
        ctx.escrow,
        "OwnableUnauthorizedAccount",
      );
      await expect(ctx.escrow.setFeeWallet(ethers.ZeroAddress)).to.be.revertedWithCustomError(ctx.escrow, "ZeroAddress");
      await expect(ctx.escrow.setFeeWallet(ctx.dave.address)).to.emit(ctx.escrow, "FeeWalletSet").withArgs(ctx.dave.address);
      expect(await ctx.escrow.feeWallet()).to.equal(ctx.dave.address);
      await expect(ctx.escrow.renounceOwnership()).to.be.revertedWithCustomError(ctx.escrow, "RenounceDisabled");
      await ctx.escrow.transferOwnership(ctx.bob.address);
      expect(await ctx.escrow.owner()).to.equal(ctx.deployer.address);
      await ctx.escrow.connect(ctx.bob).acceptOwnership();
      expect(await ctx.escrow.owner()).to.equal(ctx.bob.address);
    });

    it("has no mutator beyond the listed ones", async () => {
      const { escrow } = await loadFixture(deployFixture);
      const mutators = escrow.interface.fragments
        .filter((f: any) => f.type === "function" && f.stateMutability !== "view" && f.stateMutability !== "pure")
        .map((f: any) => f.name)
        .sort();
      expect(mutators).to.deep.equal(
        [
          "distribute",
          "distributeStakers",
          "sweepPlatform",
          "flushForCto",
          "setFeeWallet",
          "unlockCallback",
          "transferOwnership",
          "acceptOwnership",
        ].sort(),
      );
    });
  });

  describe("access control", () => {
    it("only the escrow can consume the hook's ledgers", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      await buy(ctx, l, ctx.bob, E18);
      await expect(ctx.hook.connect(ctx.outsider).consume(l.id, Bucket.BaseDest)).to.be.revertedWithCustomError(ctx.hook, "NotEscrow");
      await expect(ctx.hook.connect(ctx.outsider).consumePlatform(l.pairAddress)).to.be.revertedWithCustomError(
        ctx.hook,
        "NotEscrow",
      );
    });

    it("only the hook can flush for CTO", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      await expect(ctx.escrow.connect(ctx.deployer).flushForCto(l.key)).to.be.revertedWithCustomError(ctx.escrow, "NotHook");
      await expect(ctx.escrow.connect(ctx.outsider).flushForCto(l.key)).to.be.revertedWithCustomError(ctx.escrow, "NotHook");
    });

    it("only the PoolManager can call unlockCallback", async () => {
      const ctx = await loadFixture(deployFixture);
      await expect(ctx.escrow.connect(ctx.outsider).unlockCallback("0x")).to.be.revertedWithCustomError(ctx.escrow, "NotPoolManager");
    });

    it("only the escrow can notify rewards to a staking pool or a vault", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      await expect(l.staking.connect(ctx.outsider).notifyReward(1n)).to.be.revertedWithCustomError(l.staking, "NotEscrow");
      await expect(l.vault.connect(ctx.outsider).notifyReward(1n)).to.be.revertedWithCustomError(l.vault, "NotEscrow");
      await expect(l.vault.connect(ctx.alice).notifyReward(1n)).to.be.revertedWithCustomError(l.vault, "NotEscrow");
    });

    it("clones read the factory and escrow from the implementation and expose them", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      for (const c of [l.staking, l.vault]) {
        expect(await c.factory()).to.equal(ctx.clonerAddress);
        expect(await c.escrow()).to.equal(ctx.escrowAddress);
        expect(await c.rewardCurrency()).to.equal(l.pairAddress);
      }
      expect(await l.staking.stakingToken()).to.equal(l.tokenAddress);
      expect(await l.staking.poolId()).to.equal(l.id);
      expect(await l.vault.creator()).to.equal(ctx.alice.address);
      for (const name of ["StakingPoolV2", "CreatorVaultV2"]) {
        const F = await ethers.getContractFactory(name);
        await expect(F.deploy(ethers.ZeroAddress, ctx.escrowAddress)).to.be.revertedWithCustomError(l.staking, "ZeroAddress");
        await expect(F.deploy(ctx.clonerAddress, ethers.ZeroAddress)).to.be.revertedWithCustomError(l.staking, "ZeroAddress");
      }
    });

    it("only the factory initialises a clone, once; the implementations cannot be initialised at all", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      const sInit = (...a: any[]) => ctx.stakingImpl.interface.encodeFunctionData("initialize", a);
      const vInit = (...a: any[]) => ctx.vaultImpl.interface.encodeFunctionData("initialize", a);

      // A clone made but not yet initialised: nobody but the factory may initialise it.
      const fresh: any = await cloneOf(ctx, ctx.stakingImpl, "StakingPoolV2");
      await expect(fresh.connect(ctx.outsider).initialize(l.tokenAddress, l.pairAddress, l.id)).to.be.revertedWithCustomError(
        fresh,
        "NotFactory",
      );
      await expect(ctx.cloner.exec(await fresh.getAddress(), sInit(ethers.ZeroAddress, l.pairAddress, l.id))).to.be.revertedWithCustomError(
        fresh,
        "ZeroAddress",
      );
      const freshVault: any = await cloneOf(ctx, ctx.vaultImpl, "CreatorVaultV2");
      await expect(freshVault.connect(ctx.outsider).initialize(ctx.alice.address, l.pairAddress)).to.be.revertedWithCustomError(
        freshVault,
        "NotFactory",
      );
      await expect(ctx.cloner.exec(await freshVault.getAddress(), vInit(ethers.ZeroAddress, l.pairAddress))).to.be.revertedWithCustomError(
        freshVault,
        "ZeroAddress",
      );

      // Initialised clones, even by the factory again.
      await expect(ctx.cloner.exec(l.stakingAddress, sInit(l.tokenAddress, l.pairAddress, l.id))).to.be.revertedWithCustomError(
        l.staking,
        "AlreadyInitialized",
      );
      await expect(ctx.cloner.exec(l.vaultAddress, vInit(ctx.outsider.address, l.pairAddress))).to.be.revertedWithCustomError(
        l.vault,
        "AlreadyInitialized",
      );
      // The implementations are locked from construction.
      await expect(
        ctx.cloner.exec(await ctx.stakingImpl.getAddress(), sInit(l.tokenAddress, l.pairAddress, l.id)),
      ).to.be.revertedWithCustomError(ctx.stakingImpl, "AlreadyInitialized");
      await expect(
        ctx.cloner.exec(await ctx.vaultImpl.getAddress(), vInit(ctx.alice.address, l.pairAddress)),
      ).to.be.revertedWithCustomError(ctx.vaultImpl, "AlreadyInitialized");
    });

    it("distribute refuses a pool that is not registered with the hook", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      const fake = { ...l.key, tickSpacing: 60 };
      await expect(ctx.escrow.distribute(fake)).to.be.revertedWithCustomError(ctx.escrow, "NotRegistered");
      const otherHook = { ...l.key, hooks: ctx.outsider.address };
      await expect(ctx.escrow.distribute(otherHook)).to.be.revertedWithCustomError(ctx.escrow, "NotRegistered");
    });
  });

  for (const shape of SHAPES) {
    describe(`sweepPlatform (${shape.name})`, () => {
      it("pays the fee wallet exactly the platform ledger of the pair token and zeroes it", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { ...shape, creatorTaxBps: 200 });
        await buy(ctx, l, ctx.bob, E18);
        await sell(ctx, l, ctx.bob, (await l.token.balanceOf(ctx.bob.address)) / 2n);
        const owed = await ctx.hook.platformOwed(l.pairAddress);
        expect(owed).to.be.greaterThan(0n);
        const claims0 = await claims(ctx, l.pairAddress);
        const before = await pairBalance(ctx, l, ctx.feeWallet.address);
        await expect(ctx.escrow.connect(ctx.outsider).sweepPlatform(l.pairAddress))
          .to.emit(ctx.escrow, "PlatformSwept")
          .withArgs(l.pairAddress, owed);
        expect((await pairBalance(ctx, l, ctx.feeWallet.address)) - before).to.equal(owed);
        expect(await ctx.hook.platformOwed(l.pairAddress)).to.equal(0n);
        expect(claims0 - (await claims(ctx, l.pairAddress))).to.equal(owed);
        // The per-launch ledgers are untouched.
        await expectClaimsMatchLedgers(ctx, l);
        // Nothing left: a second sweep is a no-op, not a revert.
        await expect(ctx.escrow.sweepPlatform(l.pairAddress)).not.to.emit(ctx.escrow, "PlatformSwept");
        expect((await pairBalance(ctx, l, ctx.feeWallet.address)) - before).to.equal(owed);
      });

      it("pays the snipe-tax tokens to the fee wallet", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { ...shape, inWindow: true });
        await time.setNextBlockTimestamp(l.launchTs + 1);
        await buy(ctx, l, ctx.bob, E18 / 10n);
        const owed = await ctx.hook.platformOwed(l.tokenAddress);
        expect(owed).to.be.greaterThan(0n);
        await expect(ctx.escrow.sweepPlatform(l.tokenAddress))
          .to.emit(ctx.escrow, "PlatformSwept")
          .withArgs(l.tokenAddress, owed);
        expect(await l.token.balanceOf(ctx.feeWallet.address)).to.equal(owed);
        expect(await ctx.hook.platformOwed(l.tokenAddress)).to.equal(0n);
        expect(await claims(ctx, l.tokenAddress)).to.equal(0n);
      });
    });

    describe(`stakers (${shape.name})`, () => {
      it("pays the staking pool, and two stakers at 1:3 earn 25% / 75% of the reward", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { ...shape, creatorTaxBps: 100 });
        await buy(ctx, l, ctx.bob, E18 / 10n);
        await buy(ctx, l, ctx.carol, E18 / 10n);
        const S = 10n ** 24n;
        await l.staking.connect(ctx.bob).stake(S);
        await l.staking.connect(ctx.carol).stake(3n * S);
        expect(await l.staking.totalStaked()).to.equal(4n * S);
        await buy(ctx, l, ctx.dave, E18);
        const R = await hookOwed(ctx, l);
        expect(R).to.be.greaterThan(0n);
        const poolBefore = await pairBalance(ctx, l, l.stakingAddress);
        await expect(ctx.escrow.connect(ctx.outsider).distribute(l.key))
          .to.emit(ctx.escrow, "Distributed")
          .withArgs(l.id, Dest.Stakers, R)
          .and.to.emit(l.staking, "RewardNotified")
          .withArgs(R);
        expect((await pairBalance(ctx, l, l.stakingAddress)) - poolBefore).to.equal(R);
        expect(await hookOwed(ctx, l)).to.equal(0n);
        expect(await ctx.escrow.pending(l.id, Dest.Stakers)).to.equal(0n);
        expect(await l.staking.earned(ctx.bob.address)).to.equal(R / 4n);
        expect(await l.staking.earned(ctx.carol.address)).to.equal((3n * R) / 4n);
        await expectClaimsMatchLedgers(ctx, l);

        // Claims pay exactly what was earned, once.
        const b0 = await pairBalance(ctx, l, ctx.bob.address);
        const cost = await gasCost(l.staking.connect(ctx.bob)["claim()"]());
        expect((await pairBalance(ctx, l, ctx.bob.address)) - b0 + (l.native ? cost : 0n)).to.equal(R / 4n);
        expect(await l.staking.earned(ctx.bob.address)).to.equal(0n);
        const b1 = await pairBalance(ctx, l, ctx.bob.address);
        const cost2 = await gasCost(l.staking.connect(ctx.bob)["claim()"]());
        expect((await pairBalance(ctx, l, ctx.bob.address)) - b1 + (l.native ? cost2 : 0n)).to.equal(0n);

        // claim(to) pays someone else, from the caller's own earnings, and refuses zero.
        const o0 = await pairBalance(ctx, l, ctx.outsider.address);
        await expect(l.staking.connect(ctx.carol)["claim(address)"](ethers.ZeroAddress)).to.be.revertedWithCustomError(
          l.staking,
          "ZeroAddress",
        );
        await expect(l.staking.connect(ctx.carol)["claim(address)"](ctx.outsider.address))
          .to.emit(l.staking, "Claimed")
          .withArgs(ctx.carol.address, ctx.outsider.address, (3n * R) / 4n);
        expect((await pairBalance(ctx, l, ctx.outsider.address)) - o0).to.equal((3n * R) / 4n);
        expect(await l.staking.earned(ctx.carol.address)).to.equal(0n);

        // A staker who joins later earns nothing from rewards notified before they joined.
        await buy(ctx, l, ctx.dave, E18 / 10n);
        await l.staking.connect(ctx.dave).stake(S);
        expect(await l.staking.earned(ctx.dave.address)).to.equal(0n);

        // Unstaking returns the tokens and keeps what was earned claimable.
        await buy(ctx, l, ctx.outsider, E18);
        await ctx.escrow.distribute(l.key);
        const carolEarned = await l.staking.earned(ctx.carol.address);
        expect(carolEarned).to.be.greaterThan(0n);
        const t0 = await l.token.balanceOf(ctx.carol.address);
        await l.staking.connect(ctx.carol).unstake(3n * S);
        expect((await l.token.balanceOf(ctx.carol.address)) - t0).to.equal(3n * S);
        expect(await l.staking.earned(ctx.carol.address)).to.equal(carolEarned);
        expect(await l.staking.totalStaked()).to.equal(2n * S);
        await expect(l.staking.connect(ctx.carol).unstake(1n)).to.be.revertedWithCustomError(l.staking, "InsufficientStake");
        await expect(l.staking.connect(ctx.carol).stake(0n)).to.be.revertedWithCustomError(l.staking, "ZeroAmount");
      });

      it("with zero total stake the reward goes to the platform fee wallet, as in V1", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { ...shape });
        await buy(ctx, l, ctx.bob, E18);
        const R = await hookOwed(ctx, l);
        expect(R).to.be.greaterThan(0n);
        const wallet0 = await pairBalance(ctx, l, ctx.feeWallet.address);
        await expect(ctx.escrow.distribute(l.key))
          .to.emit(ctx.escrow, "Distributed")
          .withArgs(l.id, Dest.Stakers, R)
          .and.to.emit(l.staking, "RewardSentToPlatform")
          .withArgs(ctx.feeWallet.address, R);
        expect((await pairBalance(ctx, l, ctx.feeWallet.address)) - wallet0).to.equal(R);
        expect(await pairBalance(ctx, l, l.stakingAddress)).to.equal(0n);
        expect(await l.staking.rewardPerShare()).to.equal(0n);
        expect(await totalOwed(ctx, l)).to.equal(0n);
        await expectClaimsMatchLedgers(ctx, l);

        // Nothing was stockpiled: the first staker afterwards earns only what accrues from then on.
        await l.staking.connect(ctx.bob).stake(10n ** 24n);
        expect(await l.staking.earned(ctx.bob.address)).to.equal(0n);
        await buy(ctx, l, ctx.dave, E18);
        const R2 = await hookOwed(ctx, l);
        await expect(ctx.escrow.distribute(l.key)).to.emit(l.staking, "RewardNotified").withArgs(R2);
        expect(await l.staking.earned(ctx.bob.address)).to.equal(R2);
        expect((await pairBalance(ctx, l, ctx.feeWallet.address)) - wallet0).to.equal(R);
      });
    });

    describe(`creator vault (${shape.name})`, () => {
      it("pays the vault; only the creator can claim; setCreator hands over", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { ...shape, creatorTaxBps: 300, baseDest: Dest.Creator, taxDest: Dest.Creator });
        await buy(ctx, l, ctx.bob, E18);
        const R = await hookOwed(ctx, l);
        await expect(ctx.escrow.distribute(l.key))
          .to.emit(ctx.escrow, "Distributed")
          .withArgs(l.id, Dest.Creator, R)
          .and.to.emit(l.vault, "RewardNotified")
          .withArgs(R);
        expect(await pairBalance(ctx, l, l.vaultAddress)).to.equal(R);
        expect(await l.vault.claimable()).to.equal(R);
        await expectClaimsMatchLedgers(ctx, l);

        await expect(l.vault.connect(ctx.bob).claim()).to.be.revertedWithCustomError(l.vault, "NotCreator");
        const a0 = await pairBalance(ctx, l, ctx.alice.address);
        const cost = await gasCost(l.vault.connect(ctx.alice).claim());
        expect((await pairBalance(ctx, l, ctx.alice.address)) - a0 + (l.native ? cost : 0n)).to.equal(R);
        expect(await l.vault.claimable()).to.equal(0n);

        // Hand-over: creator only, never to zero; the old creator loses the claim.
        await expect(l.vault.connect(ctx.bob).setCreator(ctx.bob.address)).to.be.revertedWithCustomError(l.vault, "NotCreator");
        await expect(l.vault.connect(ctx.alice).setCreator(ethers.ZeroAddress)).to.be.revertedWithCustomError(l.vault, "ZeroAddress");
        await expect(l.vault.connect(ctx.alice).setCreator(ctx.carol.address))
          .to.emit(l.vault, "CreatorSet")
          .withArgs(ctx.carol.address);
        expect(await l.vault.creator()).to.equal(ctx.carol.address);
        await buy(ctx, l, ctx.bob, E18);
        const R2 = await hookOwed(ctx, l);
        await ctx.escrow.distribute(l.key);
        await expect(l.vault.connect(ctx.alice).claim()).to.be.revertedWithCustomError(l.vault, "NotCreator");
        const c0 = await pairBalance(ctx, l, ctx.carol.address);
        const cost2 = await gasCost(l.vault.connect(ctx.carol).claim());
        expect((await pairBalance(ctx, l, ctx.carol.address)) - c0 + (l.native ? cost2 : 0n)).to.equal(R2);
      });

      it("splits a launch whose two buckets go to different destinations", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { ...shape, creatorTaxBps: 200, baseDest: Dest.Stakers, taxDest: Dest.Creator });
        await buy(ctx, l, ctx.bob, E18 / 10n);
        // Bob's stake harvests first: it books both buckets, pays the stakers' share (to the fee wallet,
        // nothing being staked yet) and leaves the creator's share booked for `distribute`.
        const taxBefore = await ctx.hook.owed(l.id, Bucket.Tax);
        await l.staking.connect(ctx.bob).stake(10n ** 24n);
        expect(await ctx.escrow.pending(l.id, Dest.Creator)).to.equal(taxBefore);
        expect(await ctx.escrow.pending(l.id, Dest.Stakers)).to.equal(0n);
        await buy(ctx, l, ctx.dave, E18);
        const base = await ctx.hook.owed(l.id, Bucket.BaseDest);
        const tax = taxBefore + (await ctx.hook.owed(l.id, Bucket.Tax));
        await expect(ctx.escrow.distribute(l.key))
          .to.emit(ctx.escrow, "Distributed")
          .withArgs(l.id, Dest.Stakers, base)
          .and.to.emit(ctx.escrow, "Distributed")
          .withArgs(l.id, Dest.Creator, tax);
        expect(await l.staking.earned(ctx.bob.address)).to.equal(base);
        expect(await l.vault.claimable()).to.equal(tax);
      });
    });

    describe(`buy-back and burn (${shape.name})`, () => {
      it("buys within the per-call cap and the 2% price limit, burns, emits, and leaves the rest owed", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { ...shape, creatorTaxBps: 300, baseDest: Dest.Burn, taxDest: Dest.Burn });
        await buy(ctx, l, ctx.bob, E18);
        const booked = await hookOwed(ctx, l);
        const cap = await ctx.escrow.maxBuybackPerCall(l.id);
        expect(cap).to.equal(await expectedCap(ctx, l));
        expect(booked).to.be.greaterThan(cap);
        const platformPair = await ctx.hook.platformOwed(l.pairAddress);
        const supply0 = await l.token.totalSupply();
        const price0 = await getSqrtPrice(ethers, ctx.pm, l.id);

        const tx = await ctx.escrow.connect(ctx.outsider).distribute(l.key);
        const rc = await tx.wait();
        const ev = rc.logs
          .map((x: any) => {
            try {
              return ctx.escrow.interface.parseLog(x);
            } catch {
              return null;
            }
          })
          .find((e: any) => e?.name === "BoughtBackAndBurned");
        expect(ev, "BoughtBackAndBurned").to.not.equal(undefined);
        const pairIn: bigint = ev.args.pairIn;
        const burned: bigint = ev.args.tokensBurned;
        expect(ev.args.id).to.equal(l.id);
        await expect(tx).to.emit(ctx.escrow, "Distributed").withArgs(l.id, Dest.Burn, pairIn);
        expect(pairIn).to.be.greaterThan(0n);
        expect(pairIn).to.be.lessThanOrEqual(cap);
        expect(burned).to.be.greaterThan(0n);
        expect(supply0 - (await l.token.totalSupply())).to.equal(burned);
        expect(await l.token.balanceOf(ctx.escrowAddress)).to.equal(0n);
        const price1 = await getSqrtPrice(ethers, ctx.pm, l.id);
        expectWithinHalfPercent(l, price0, price1);
        // In one position, 0.25% of the reserve would move the price by about 0.5006%, so here it is
        // the 0.5% limit that stops the swap: it spends a little under the cap and moves the price
        // almost exactly 0.5%.
        expect(pairIn).to.be.lessThan(cap);
        const [hi, lo] = l.tokenIsCurrency0 ? [price1, price0] : [price0, price1];
        expect(hi * hi * 100_000n).to.be.greaterThanOrEqual(lo * lo * 100_499n);
        // The rest stays owed to the burn.
        expect(await ctx.escrow.pending(l.id, Dest.Burn)).to.equal(booked - pairIn);
        expect(await hookOwed(ctx, l)).to.equal(0n);
        // The escrow's own swap paid no hook fees.
        expect(await ctx.hook.platformOwed(l.pairAddress)).to.equal(platformPair);
        expect(await ctx.hook.platformOwed(l.tokenAddress)).to.equal(0n);
        await expectClaimsMatchLedgers(ctx, l);

        // At most one buy-back per pool per second: a second call in the same second buys nothing.
        const ts = await time.latest();
        await time.setNextBlockTimestamp(ts);
        await expect(ctx.escrow.distribute(l.key)).not.to.emit(ctx.escrow, "BoughtBackAndBurned");
        expect(await ctx.escrow.pending(l.id, Dest.Burn)).to.equal(booked - pairIn);
        // The next second it continues.
        await time.increase(1);
        await expect(ctx.escrow.distribute(l.key)).to.emit(ctx.escrow, "BoughtBackAndBurned");
        expect(await ctx.escrow.pending(l.id, Dest.Burn)).to.be.lessThan(booked - pairIn);
        await expectClaimsMatchLedgers(ctx, l);
      });

      it("drains the whole burn ledger over enough calls", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { ...shape, creatorTaxBps: 0, baseDest: Dest.Burn, taxDest: Dest.Burn });
        await buy(ctx, l, ctx.bob, E18 / 10n);
        for (let i = 0; i < 20 && (await totalOwed(ctx, l)) > 0n; i++) {
          await ctx.escrow.distribute(l.key);
          await time.increase(1);
        }
        expect(await totalOwed(ctx, l)).to.equal(0n);
        await expectClaimsMatchLedgers(ctx, l);
      });

      it("refuses to buy back inside the snipe window, and buys from launchTs + 3", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { ...shape, creatorTaxBps: 300, baseDest: Dest.Burn, taxDest: Dest.Burn, inWindow: true });
        await time.setNextBlockTimestamp(l.launchTs + 1);
        await buy(ctx, l, ctx.bob, E18 / 10n);
        const booked = await hookOwed(ctx, l);
        expect(booked).to.be.greaterThan(0n);
        await time.setNextBlockTimestamp(l.launchTs + 2);
        await expect(ctx.escrow.distribute(l.key)).not.to.emit(ctx.escrow, "BoughtBackAndBurned");
        expect(await ctx.escrow.pending(l.id, Dest.Burn)).to.equal(booked);
        await time.setNextBlockTimestamp(l.launchTs + 3);
        await expect(ctx.escrow.distribute(l.key)).to.emit(ctx.escrow, "BoughtBackAndBurned");
      });

      it("skips the buy-back, without reverting, when the pool has no in-range liquidity", async () => {
        const ctx = await loadFixture(deployFixture);
        // Seed half the supply so bob holds enough tokens to sell the price out of the range.
        const l = await launch(ctx, {
          ...shape,
          creatorTaxBps: 300,
          baseDest: Dest.Burn,
          taxDest: Dest.Burn,
          seedAmount: TOTAL_SUPPLY / 2n,
        });
        await buy(ctx, l, ctx.bob, E18);
        // An exact-in sell bigger than the pool can absorb runs the price to the limit, past the
        // position's edge (a partial fill is allowed on this shape: its fee is on what traded).
        await sell(ctx, l, ctx.bob, TOTAL_SUPPLY / 2n);
        expect(await poolLiquidity(ctx, l.id)).to.equal(0n);
        expect(await ctx.escrow.maxBuybackPerCall(l.id)).to.equal(0n);
        const owed = await totalOwed(ctx, l);
        expect(owed).to.be.greaterThan(0n);
        const tx = ctx.escrow.distribute(l.key);
        await expect(tx).not.to.emit(ctx.escrow, "BoughtBackAndBurned");
        await expect(tx).not.to.emit(ctx.escrow, "PayoutDeferred");
        expect(await ctx.escrow.pending(l.id, Dest.Burn)).to.equal(owed);
        await expectClaimsMatchLedgers(ctx, l);
      });
    });
  }

  describe("per-destination payouts (issuer-frozen pair token)", () => {
    it("a frozen creator vault defers only the creator's share; stakers are paid, then the vault once unfrozen", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { freezable: true, creatorTaxBps: 200, baseDest: Dest.Stakers, taxDest: Dest.Creator });
      await buy(ctx, l, ctx.bob, E18 / 10n);
      await l.staking.connect(ctx.bob).stake(10n ** 24n);
      await buy(ctx, l, ctx.dave, E18);
      const base = await ctx.hook.owed(l.id, Bucket.BaseDest);
      // Bob's stake booked the creator's share of his own buy; dave's is still in the hook's ledger.
      const tax = (await ctx.escrow.pending(l.id, Dest.Creator)) + (await ctx.hook.owed(l.id, Bucket.Tax));
      await ctx.fpair.setFrozen(l.vaultAddress, true);
      await expect(ctx.escrow.distribute(l.key))
        .to.emit(ctx.escrow, "Distributed")
        .withArgs(l.id, Dest.Stakers, base)
        .and.to.emit(ctx.escrow, "PayoutDeferred")
        .withArgs(l.id, Dest.Creator);
      expect(await l.staking.earned(ctx.bob.address)).to.equal(base);
      expect(await ctx.escrow.pending(l.id, Dest.Creator)).to.equal(tax);
      expect(await l.vault.claimable()).to.equal(0n);
      await expectClaimsMatchLedgers(ctx, l);

      await ctx.fpair.setFrozen(l.vaultAddress, false);
      await expect(ctx.escrow.distribute(l.key)).to.emit(ctx.escrow, "Distributed").withArgs(l.id, Dest.Creator, tax);
      expect(await l.vault.claimable()).to.equal(tax);
      expect(await totalOwed(ctx, l)).to.equal(0n);
    });

    it("a frozen staking pool defers only the stakers' share; the creator is paid", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { freezable: true, creatorTaxBps: 200, baseDest: Dest.Stakers, taxDest: Dest.Creator });
      await buy(ctx, l, ctx.bob, E18);
      const base = await ctx.hook.owed(l.id, Bucket.BaseDest);
      const tax = await ctx.hook.owed(l.id, Bucket.Tax);
      await ctx.fpair.setFrozen(l.stakingAddress, true);
      await expect(ctx.escrow.distribute(l.key))
        .to.emit(ctx.escrow, "PayoutDeferred")
        .withArgs(l.id, Dest.Stakers)
        .and.to.emit(ctx.escrow, "Distributed")
        .withArgs(l.id, Dest.Creator, tax);
      expect(await ctx.escrow.pending(l.id, Dest.Stakers)).to.equal(base);
      expect(await l.vault.claimable()).to.equal(tax);
      await expectClaimsMatchLedgers(ctx, l);
    });

    it("a frozen creator vault does not block the buy-back", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { freezable: true, creatorTaxBps: 300, baseDest: Dest.Burn, taxDest: Dest.Creator });
      await buy(ctx, l, ctx.bob, E18);
      await ctx.fpair.setFrozen(l.vaultAddress, true);
      const supply0 = await l.token.totalSupply();
      await expect(ctx.escrow.distribute(l.key))
        .to.emit(ctx.escrow, "BoughtBackAndBurned")
        .and.to.emit(ctx.escrow, "PayoutDeferred")
        .withArgs(l.id, Dest.Creator);
      expect(await l.token.totalSupply()).to.be.lessThan(supply0);
      await expectClaimsMatchLedgers(ctx, l);
    });
  });

  describe("reentrancy", () => {
    it("a fee wallet that re-enters on receiving ETH is refused, and is paid exactly once", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { native: true });
      const evil = await ethers.deployContract("ReentrantReceiver");
      const evilAddress = await evil.getAddress();
      await ctx.escrow.setFeeWallet(evilAddress);
      await buy(ctx, l, ctx.bob, E18);
      const owed = await ctx.hook.platformOwed(NATIVE);

      // Bubbling the failure makes the whole sweep revert: nothing moves, the ledger stays.
      await evil.arm(ctx.escrowAddress, ctx.escrow.interface.encodeFunctionData("sweepPlatform", [NATIVE]), true);
      await expect(ctx.escrow.sweepPlatform(NATIVE)).to.revert(ethers);
      expect(await ctx.hook.platformOwed(NATIVE)).to.equal(owed);
      expect(await ethers.provider.getBalance(evilAddress)).to.equal(0n);

      // Swallowing it: the re-entry fails with the guard's error and the wallet is paid once.
      await evil.arm(ctx.escrowAddress, ctx.escrow.interface.encodeFunctionData("distribute", [l.key]), false);
      await ctx.escrow.sweepPlatform(NATIVE);
      expect(await evil.reentered()).to.equal(false);
      expect(await evil.attempts()).to.equal(1n);
      expect((await evil.lastError()).slice(0, 10)).to.equal(
        ctx.escrow.interface.getError("ReentrancyGuardReentrantCall")!.selector,
      );
      expect(await ethers.provider.getBalance(evilAddress)).to.equal(owed);
      expect(await ctx.hook.platformOwed(NATIVE)).to.equal(0n);
      await expectClaimsMatchLedgers(ctx, l);
    });

    it("a staker that re-enters claim on receiving ETH is refused, and is paid exactly once", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { native: true });
      const evil = await ethers.deployContract("ReentrantReceiver");
      const evilAddress = await evil.getAddress();
      await buy(ctx, l, ctx.bob, E18 / 10n);
      const S = 10n ** 24n;
      await l.token.connect(ctx.bob).transfer(evilAddress, S);
      await evil.exec(l.tokenAddress, l.token.interface.encodeFunctionData("approve", [l.stakingAddress, S]));
      await evil.exec(l.stakingAddress, l.staking.interface.encodeFunctionData("stake", [S]));
      await buy(ctx, l, ctx.dave, E18);
      await ctx.escrow.distribute(l.key);
      const earned = await l.staking.earned(evilAddress);
      expect(earned).to.be.greaterThan(0n);

      await evil.arm(l.stakingAddress, l.staking.interface.encodeFunctionData("claim()"), false);
      await evil.exec(l.stakingAddress, l.staking.interface.encodeFunctionData("claim()"));
      expect(await evil.reentered()).to.equal(false);
      expect((await evil.lastError()).slice(0, 10)).to.equal(
        l.staking.interface.getError("ReentrancyGuardReentrantCall")!.selector,
      );
      expect(await ethers.provider.getBalance(evilAddress)).to.equal(earned);
      expect(await l.staking.earned(evilAddress)).to.equal(0n);
    });

    it("a contract staker that rejects ETH cannot claim to itself, but can redirect with claim(to)", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { native: true });
      const staker = await ethers.deployContract("ReentrantReceiver");
      const stakerAddress = await staker.getAddress();
      await staker.setRejectEth(true);
      await buy(ctx, l, ctx.bob, E18 / 10n);
      const S = 10n ** 24n;
      await l.token.connect(ctx.bob).transfer(stakerAddress, S);
      await staker.exec(l.tokenAddress, l.token.interface.encodeFunctionData("approve", [l.stakingAddress, S]));
      await staker.exec(l.stakingAddress, l.staking.interface.encodeFunctionData("stake", [S]));
      await buy(ctx, l, ctx.dave, E18);
      await ctx.escrow.distribute(l.key);
      const earned = await l.staking.earned(stakerAddress);
      expect(earned).to.be.greaterThan(0n);
      await expect(
        staker.exec(l.stakingAddress, l.staking.interface.encodeFunctionData("claim()")),
      ).to.be.revertedWithCustomError(l.staking, "TransferFailed");
      const o0 = await ethers.provider.getBalance(ctx.outsider.address);
      await staker.exec(l.stakingAddress, l.staking.interface.encodeFunctionData("claim(address)", [ctx.outsider.address]));
      expect((await ethers.provider.getBalance(ctx.outsider.address)) - o0).to.equal(earned);
      expect(await l.staking.earned(stakerAddress)).to.equal(0n);
    });

    it("rejects stray ETH: only the PoolManager may pay the escrow, and the clones take ETH only with a reward", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { native: true });
      await expect(ctx.outsider.sendTransaction({ to: ctx.escrowAddress, value: 1n })).to.be.revertedWithCustomError(
        ctx.escrow,
        "NotPoolManager",
      );
      await expect(ctx.outsider.sendTransaction({ to: l.stakingAddress, value: 1n })).to.revert(ethers);
      await expect(ctx.outsider.sendTransaction({ to: l.vaultAddress, value: 1n })).to.revert(ethers);
    });
  });

  describe("CTO flush", () => {
    it("fees accrued before CTO go to the creator vault, fees after go to stakers", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { creatorTaxBps: 200, baseDest: Dest.Creator, taxDest: Dest.Creator });
      await buy(ctx, l, ctx.carol, E18 / 10n);
      // Carol's stake harvests, which books the creator's share of her buy to the vault's destination.
      await l.staking.connect(ctx.carol).stake(10n ** 24n);
      const booked = await ctx.escrow.pending(l.id, Dest.Creator);
      expect(booked).to.be.greaterThan(0n);
      await buy(ctx, l, ctx.bob, E18);
      const fromHook = await hookOwed(ctx, l);
      expect(fromHook).to.be.greaterThan(0n);
      const before = booked + fromHook;

      await expect(ctx.hook.connect(ctx.outsider).cto(l.id)).to.be.revertedWithCustomError(ctx.hook, "OwnableUnauthorizedAccount");
      const base = await ctx.hook.owed(l.id, Bucket.BaseDest);
      const tax = await ctx.hook.owed(l.id, Bucket.Tax);
      await expect(ctx.hook.cto(l.id))
        .to.emit(ctx.escrow, "FlushedForCto")
        .withArgs(l.id, base, tax)
        .and.to.emit(ctx.hook, "Cto")
        .withArgs(l.id);
      expect(base + tax).to.equal(fromHook);
      // Booked to the destination in force before the flip.
      expect(await ctx.escrow.pending(l.id, Dest.Creator)).to.equal(before);
      expect(await hookOwed(ctx, l)).to.equal(0n);
      const cfg = await ctx.hook.config(l.id);
      expect(cfg.baseDest).to.equal(BigInt(Dest.Stakers));
      expect(cfg.taxDest).to.equal(BigInt(Dest.Stakers));
      await expectClaimsMatchLedgers(ctx, l);

      await buy(ctx, l, ctx.dave, E18);
      const after = await hookOwed(ctx, l);
      expect(after).to.be.greaterThan(0n);
      await expect(ctx.escrow.distribute(l.key))
        .to.emit(ctx.escrow, "Distributed")
        .withArgs(l.id, Dest.Creator, before)
        .and.to.emit(ctx.escrow, "Distributed")
        .withArgs(l.id, Dest.Stakers, after);
      expect(await l.vault.claimable()).to.equal(before);
      expect(await l.staking.earned(ctx.carol.address)).to.equal(after);
      expect(await totalOwed(ctx, l)).to.equal(0n);
      await expectClaimsMatchLedgers(ctx, l);
    });

    it("a burn ledger booked before CTO is still bought back and burned after it", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { creatorTaxBps: 300, baseDest: Dest.Burn, taxDest: Dest.Burn });
      await buy(ctx, l, ctx.bob, E18);
      const before = await hookOwed(ctx, l);
      await ctx.hook.cto(l.id);
      expect(await ctx.escrow.pending(l.id, Dest.Burn)).to.equal(before);
      await buy(ctx, l, ctx.bob, E18 / 10n);
      const after = await hookOwed(ctx, l);
      // No stakers yet: the post-CTO stakers' share goes to the fee wallet; the old burn proceeds.
      const supply0 = await l.token.totalSupply();
      const wallet0 = await pairBalance(ctx, l, ctx.feeWallet.address);
      await expect(ctx.escrow.distribute(l.key)).to.emit(ctx.escrow, "BoughtBackAndBurned");
      expect(await l.token.totalSupply()).to.be.lessThan(supply0);
      expect(await ctx.escrow.pending(l.id, Dest.Stakers)).to.equal(0n);
      expect((await pairBalance(ctx, l, ctx.feeWallet.address)) - wallet0).to.equal(after);
      expect(await ctx.escrow.pending(l.id, Dest.Burn)).to.be.lessThan(before);
      await expectClaimsMatchLedgers(ctx, l);
    });

    it("with Stakers already the destination, CTO books the stakers' share; the next payout sends it where it belongs", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { creatorTaxBps: 100 });
      await buy(ctx, l, ctx.bob, E18);
      const before = await hookOwed(ctx, l);
      await ctx.hook.cto(l.id);
      expect(await ctx.escrow.pending(l.id, Dest.Stakers)).to.equal(before);
      // It accrued while nothing was staked, so the first stake's harvest pays it to the fee wallet
      // rather than letting the first staker take it.
      await expect(l.staking.connect(ctx.bob).stake(10n ** 24n))
        .to.emit(l.staking, "RewardSentToPlatform")
        .withArgs(ctx.feeWallet.address, before);
      expect(await ctx.escrow.pending(l.id, Dest.Stakers)).to.equal(0n);
      expect(await l.staking.earned(ctx.bob.address)).to.equal(0n);
      await buy(ctx, l, ctx.dave, E18);
      const after = await hookOwed(ctx, l);
      await ctx.escrow.distribute(l.key);
      expect(await l.staking.earned(ctx.bob.address)).to.equal(after);
    });
  });

  describe("harvest before every change of stake (V1 parity)", () => {
    /// The calls of the attack the harvest closes, as one atomic batch from a bot contract: buy a little
    /// of the token, stake it, have the backlog paid in, claim, unstake.
    async function attack(ctx: Ctx, l: Launch, amountIn: bigint, stakeAmount: bigint) {
      const router = await ctx.swapRouter.getAddress();
      const calls: [string, string, bigint][] = [];
      if (!l.native) calls.push([l.pairAddress, l.pairToken.interface.encodeFunctionData("approve", [router, ethers.MaxUint256]), 0n]);
      calls.push([
        router,
        ctx.swapRouter.interface.encodeFunctionData("swap", [l.key, swapParams(l.buyZeroForOne, -amountIn), SETTLE_WITH_TOKENS, "0x"]),
        l.native ? amountIn : 0n,
      ]);
      calls.push([l.tokenAddress, l.token.interface.encodeFunctionData("approve", [l.stakingAddress, ethers.MaxUint256]), 0n]);
      calls.push([l.stakingAddress, l.staking.interface.encodeFunctionData("stake", [stakeAmount]), 0n]);
      calls.push([ctx.escrowAddress, ctx.escrow.interface.encodeFunctionData("distribute", [l.key]), 0n]);
      calls.push([l.stakingAddress, l.staking.interface.encodeFunctionData("claim()"), 0n]);
      calls.push([l.stakingAddress, l.staking.interface.encodeFunctionData("unstake", [stakeAmount]), 0n]);
      return ctx.multicall.run(
        calls.map((c) => c[0]),
        calls.map((c) => c[1]),
        calls.map((c) => c[2]),
        { value: l.native ? amountIn : 0n },
      );
    }

    /// The part of an exact-in buy's fee that is owed to the launch (base share plus creator tax), i.e.
    /// everything but the platform's share, as the hook splits it.
    function launchShareOfBuyFee(amountIn: bigint, taxBps: bigint) {
      const total = 100n + taxBps;
      const fee = (amountIn * total) / 10_000n;
      return fee - (fee * 50n) / total;
    }

    for (const shape of SHAPES) {
      it(`zero stake (${shape.name}): the atomic buy-stake-distribute-claim-unstake gets nothing; the backlog goes to the fee wallet`, async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { ...shape, creatorTaxBps: 100 });
        await buy(ctx, l, ctx.dave, E18);
        const backlog = await hookOwed(ctx, l);
        expect(backlog).to.be.greaterThan(0n);
        const amountIn = E18 / 1000n;
        const wallet0 = await pairBalance(ctx, l, ctx.feeWallet.address);
        const bot0 = await pairBalance(ctx, l, ctx.multicallAddress);

        const tx = attack(ctx, l, amountIn, 1n);
        // Everything accrued before the stake, the bot's own buy included, goes to the platform.
        const toPlatform = backlog + launchShareOfBuyFee(amountIn, 100n);
        await expect(tx).to.emit(l.staking, "RewardSentToPlatform").withArgs(ctx.feeWallet.address, toPlatform);
        await expect(tx).not.to.emit(l.staking, "Claimed");
        await expect(tx).not.to.emit(l.staking, "RewardNotified");
        expect((await pairBalance(ctx, l, ctx.feeWallet.address)) - wallet0).to.equal(toPlatform);
        // The bot paid for its buy and got no reward at all (its ETH arrived with the call and left
        // with the buy).
        expect(bot0 - (await pairBalance(ctx, l, ctx.multicallAddress))).to.equal(l.native ? 0n : amountIn);
        expect(await l.staking.earned(ctx.multicallAddress)).to.equal(0n);
        expect(await l.staking.totalStaked()).to.equal(0n);
        expect(await l.staking.rewardPerShare()).to.equal(0n);
        expect(await pairBalance(ctx, l, l.stakingAddress)).to.equal(0n);
        expect(await totalOwed(ctx, l)).to.equal(0n);
        await expectClaimsMatchLedgers(ctx, l);
      });

      it(`low stake (${shape.name}): the same attack gets nothing; the backlog goes to the existing staker`, async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { ...shape, creatorTaxBps: 100 });
        await buy(ctx, l, ctx.carol, E18 / 10n);
        const S = E18; // a tiny stake: 1e-9 of the supply
        await l.staking.connect(ctx.carol).stake(S);
        await buy(ctx, l, ctx.dave, E18);
        const backlog = await hookOwed(ctx, l);
        expect(backlog).to.be.greaterThan(0n);
        const amountIn = E18 / 10n;
        // A million times carol's stake: without the harvest it would have taken 99.9999% of the backlog.
        const X = 10n ** 24n;
        const bot0 = await pairBalance(ctx, l, ctx.multicallAddress);

        const tx = attack(ctx, l, amountIn, X);
        const toCarol = backlog + launchShareOfBuyFee(amountIn, 100n);
        await expect(tx).to.emit(l.staking, "RewardNotified").withArgs(toCarol);
        await expect(tx).not.to.emit(l.staking, "Claimed");
        expect(await l.staking.earned(ctx.carol.address)).to.equal(toCarol);
        expect(await l.staking.earned(ctx.multicallAddress)).to.equal(0n);
        expect(bot0 - (await pairBalance(ctx, l, ctx.multicallAddress))).to.equal(l.native ? 0n : amountIn);
        expect(await l.staking.totalStaked()).to.equal(S);
        expect(await totalOwed(ctx, l)).to.equal(0n);
        await expectClaimsMatchLedgers(ctx, l);
      });
    }

    it("an unstaker receives their share of fees that accrued while they were staked, with no distribute in between", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { creatorTaxBps: 100 });
      await buy(ctx, l, ctx.bob, E18 / 10n);
      await buy(ctx, l, ctx.carol, E18 / 10n);
      const S = 10n ** 24n;
      await l.staking.connect(ctx.bob).stake(S);
      await l.staking.connect(ctx.carol).stake(3n * S);
      await buy(ctx, l, ctx.dave, E18);
      const R = await hookOwed(ctx, l);
      expect(R).to.be.greaterThan(0n);
      // Nobody calls distribute: carol's unstake pays it in first, so she keeps three quarters of it.
      await expect(l.staking.connect(ctx.carol).unstake(3n * S))
        .to.emit(ctx.escrow, "Distributed")
        .withArgs(l.id, Dest.Stakers, R)
        .and.to.emit(l.staking, "RewardNotified")
        .withArgs(R);
      expect(await l.staking.earned(ctx.carol.address)).to.equal((3n * R) / 4n);
      expect(await l.staking.earned(ctx.bob.address)).to.equal(R / 4n);
      const c0 = await pairBalance(ctx, l, ctx.carol.address);
      await l.staking.connect(ctx.carol)["claim()"]();
      expect((await pairBalance(ctx, l, ctx.carol.address)) - c0).to.equal((3n * R) / 4n);
      // A claim harvests too: fees accrued since are paid to the stake in place (now bob's alone).
      await buy(ctx, l, ctx.dave, E18);
      const R2 = await hookOwed(ctx, l);
      const b0 = await pairBalance(ctx, l, ctx.bob.address);
      await l.staking.connect(ctx.bob)["claim()"]();
      expect((await pairBalance(ctx, l, ctx.bob.address)) - b0).to.equal(R / 4n + R2);
      expect(await totalOwed(ctx, l)).to.equal(0n);
      await expectClaimsMatchLedgers(ctx, l);
    });

    it("a stake from inside another PoolManager unlock reverts while anything is owed to the stakers", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { native: true });
      const uc = ctx.unlockCaller;
      await buy(ctx, l, ctx.bob, E18 / 10n);
      const S = 10n ** 24n;
      await l.token.connect(ctx.bob).transfer(ctx.unlockCallerAddress, 3n * S);
      await uc.exec(l.tokenAddress, l.token.interface.encodeFunctionData("approve", [l.stakingAddress, ethers.MaxUint256]));
      const stakeData = l.staking.interface.encodeFunctionData("stake", [S]);

      // Bob's buy left a backlog. Inside an unlock the escrow cannot pay it (unlocks do not nest), so
      // staking there would join ahead of it: refused, and nothing moves.
      const backlog = await hookOwed(ctx, l);
      expect(backlog).to.be.greaterThan(0n);
      await expect(uc.execInUnlock(l.stakingAddress, stakeData)).to.be.revertedWithCustomError(l.staking, "StakersPayoutPending");
      expect(await hookOwed(ctx, l)).to.equal(backlog);
      expect(await l.staking.totalStaked()).to.equal(0n);

      // A backlog already deferred into the escrow's own ledger (by a distribute from inside an unlock)
      // blocks it the same way.
      await uc.execInUnlock(ctx.escrowAddress, ctx.escrow.interface.encodeFunctionData("distribute", [l.key]));
      expect(await ctx.escrow.pending(l.id, Dest.Stakers)).to.equal(backlog);
      await expect(uc.execInUnlock(l.stakingAddress, stakeData)).to.be.revertedWithCustomError(l.staking, "StakersPayoutPending");

      // Outside an unlock the same stake pays the backlog out first (to the fee wallet: nothing was
      // staked) and goes through.
      await expect(uc.exec(l.stakingAddress, stakeData))
        .to.emit(l.staking, "RewardSentToPlatform")
        .withArgs(ctx.feeWallet.address, backlog);
      expect(await l.staking.balanceOf(ctx.unlockCallerAddress)).to.equal(S);
      // With nothing owed, a stake from inside an unlock is fine.
      await uc.execInUnlock(l.stakingAddress, stakeData);
      expect(await l.staking.balanceOf(ctx.unlockCallerAddress)).to.equal(2n * S);
      expect(await l.staking.earned(ctx.unlockCallerAddress)).to.equal(0n);
      await expectClaimsMatchLedgers(ctx, l);
    });

    it("an unstake (and a claim) from inside another unlock still goes through; the deferred fees stay with the stakers", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { native: true });
      const uc = ctx.unlockCaller;
      await buy(ctx, l, ctx.bob, E18 / 10n);
      const S = 10n ** 24n;
      await l.staking.connect(ctx.bob).stake(S);
      await l.token.connect(ctx.bob).transfer(ctx.unlockCallerAddress, S);
      await uc.exec(l.tokenAddress, l.token.interface.encodeFunctionData("approve", [l.stakingAddress, ethers.MaxUint256]));
      await uc.exec(l.stakingAddress, l.staking.interface.encodeFunctionData("stake", [S]));
      await buy(ctx, l, ctx.dave, E18);
      const R = await hookOwed(ctx, l);
      expect(R).to.be.greaterThan(0n);

      // The harvest cannot pay inside the unlock: it is deferred, and the unstake carries on.
      const t0 = await l.token.balanceOf(ctx.unlockCallerAddress);
      await expect(uc.execInUnlock(l.stakingAddress, l.staking.interface.encodeFunctionData("unstake", [S])))
        .to.emit(ctx.escrow, "PayoutDeferred")
        .withArgs(l.id, Dest.Stakers)
        .and.to.emit(l.staking, "Unstaked")
        .withArgs(ctx.unlockCallerAddress, S);
      expect((await l.token.balanceOf(ctx.unlockCallerAddress)) - t0).to.equal(S);
      expect(await l.staking.balanceOf(ctx.unlockCallerAddress)).to.equal(0n);
      expect(await ctx.escrow.pending(l.id, Dest.Stakers)).to.equal(R);
      // A claim from inside an unlock goes through the same way (here there is nothing to collect).
      await uc.execInUnlock(l.stakingAddress, l.staking.interface.encodeFunctionData("claim()"));

      // Leaving from inside an unlock forgoes the share that was still unpaid. Nothing is lost: the
      // next payout gives it to the stake that remains.
      await ctx.escrow.distribute(l.key);
      expect(await l.staking.earned(ctx.unlockCallerAddress)).to.equal(0n);
      expect(await l.staking.earned(ctx.bob.address)).to.equal(R);
      expect(await totalOwed(ctx, l)).to.equal(0n);
      await expectClaimsMatchLedgers(ctx, l);
    });

    it("distributeStakers pays only the stakers, books the rest, and refuses an unregistered pool", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { creatorTaxBps: 300, baseDest: Dest.Stakers, taxDest: Dest.Creator });
      await buy(ctx, l, ctx.bob, E18 / 10n);
      await l.staking.connect(ctx.bob).stake(10n ** 24n);
      const taxBooked = await ctx.escrow.pending(l.id, Dest.Creator);
      await buy(ctx, l, ctx.dave, E18);
      const base = await ctx.hook.owed(l.id, Bucket.BaseDest);
      const tax = await ctx.hook.owed(l.id, Bucket.Tax);
      await expect(ctx.escrow.connect(ctx.outsider).distributeStakers(l.id))
        .to.emit(ctx.escrow, "Distributed")
        .withArgs(l.id, Dest.Stakers, base);
      expect(await l.staking.earned(ctx.bob.address)).to.equal(base);
      expect(await ctx.escrow.pending(l.id, Dest.Creator)).to.equal(taxBooked + tax);
      expect(await l.vault.claimable()).to.equal(0n);
      await expectClaimsMatchLedgers(ctx, l);
      await expect(ctx.escrow.distributeStakers(ethers.ZeroHash)).to.be.revertedWithCustomError(ctx.escrow, "NotRegistered");
    });
  });

  describe("payouts inside another unlock, and gas", () => {
    it("distribute from inside another PoolManager unlock defers every payout and loses nothing", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { native: true, creatorTaxBps: 200, baseDest: Dest.Stakers, taxDest: Dest.Creator });
      await buy(ctx, l, ctx.bob, E18 / 10n);
      await l.staking.connect(ctx.bob).stake(10n ** 24n);
      await buy(ctx, l, ctx.dave, E18);
      const base = await ctx.hook.owed(l.id, Bucket.BaseDest);
      const tax = (await ctx.escrow.pending(l.id, Dest.Creator)) + (await ctx.hook.owed(l.id, Bucket.Tax));
      const claims0 = await claims(ctx, NATIVE);

      const tx = ctx.unlockCaller.execInUnlock(ctx.escrowAddress, ctx.escrow.interface.encodeFunctionData("distribute", [l.key]));
      await expect(tx)
        .to.emit(ctx.escrow, "PayoutDeferred")
        .withArgs(l.id, Dest.Stakers)
        .and.to.emit(ctx.escrow, "PayoutDeferred")
        .withArgs(l.id, Dest.Creator);
      await expect(tx).not.to.emit(ctx.escrow, "Distributed");
      // Booked, not paid: the hook's ledgers are empty, the escrow's hold it all, no claim was redeemed.
      expect(await hookOwed(ctx, l)).to.equal(0n);
      expect(await ctx.escrow.pending(l.id, Dest.Stakers)).to.equal(base);
      expect(await ctx.escrow.pending(l.id, Dest.Creator)).to.equal(tax);
      expect(await claims(ctx, NATIVE)).to.equal(claims0);
      expect(await l.staking.earned(ctx.bob.address)).to.equal(0n);
      await expectClaimsMatchLedgers(ctx, l);

      // The next distribute outside an unlock pays both in full.
      await ctx.escrow.distribute(l.key);
      expect(await l.staking.earned(ctx.bob.address)).to.equal(base);
      expect(await l.vault.claimable()).to.equal(tax);
      expect(await totalOwed(ctx, l)).to.equal(0n);
      await expectClaimsMatchLedgers(ctx, l);
    });

    it("a buy-back from inside another unlock is deferred the same way, and runs later", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { creatorTaxBps: 300, baseDest: Dest.Burn, taxDest: Dest.Burn });
      await buy(ctx, l, ctx.bob, E18);
      const owed = await hookOwed(ctx, l);
      const supply0 = await l.token.totalSupply();
      const tx = ctx.unlockCaller.execInUnlock(ctx.escrowAddress, ctx.escrow.interface.encodeFunctionData("distribute", [l.key]));
      await expect(tx).to.emit(ctx.escrow, "PayoutDeferred").withArgs(l.id, Dest.Burn);
      await expect(tx).not.to.emit(ctx.escrow, "BoughtBackAndBurned");
      expect(await ctx.escrow.pending(l.id, Dest.Burn)).to.equal(owed);
      expect(await l.token.totalSupply()).to.equal(supply0);
      expect(await ctx.escrow.lastBuybackAt(l.id)).to.equal(0n);
      await expectClaimsMatchLedgers(ctx, l);
      await expect(ctx.escrow.distribute(l.key)).to.emit(ctx.escrow, "BoughtBackAndBurned");
      expect(await l.token.totalSupply()).to.be.lessThan(supply0);
      await expectClaimsMatchLedgers(ctx, l);
    });

    for (const [label, native, staked] of [
      ["native ETH, paid to stakers", true, true],
      ["native ETH, nothing staked: forwarded to the fee wallet", true, false],
      ["ERC-20, nothing staked: forwarded to the fee wallet", false, false],
    ] as const) it(`no gas limit makes a payout look deferred (${label}): starved of gas, the whole call reverts instead`, async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { native, creatorTaxBps: 100 });
      if (staked) {
        await buy(ctx, l, ctx.bob, E18 / 10n);
        await l.staking.connect(ctx.bob).stake(10n ** 24n);
      }
      await buy(ctx, l, ctx.dave, E18);
      expect(await hookOwed(ctx, l)).to.be.greaterThan(0n);

      // Every gas allowance from far too little to plenty, for both entry points. Each attempt runs in
      // an eth_call and reverts with its outcome, so nothing changes between attempts. An attempt that
      // succeeds must have paid the stakers (nothing left pending); one that could not pay must revert.
      const probe = ctx.probe;
      async function outcome(data: string, gas: number) {
        try {
          await probe.attempt.staticCall(ctx.escrowAddress, data, gas, ctx.escrowAddress, l.id, Dest.Stakers);
        } catch (e: any) {
          const parsed = probe.interface.parseError(e.data);
          if (parsed?.name === "Outcome") return { ok: parsed.args[0] as boolean, pending: parsed.args[1] as bigint };
          throw e;
        }
        throw new Error("the probe always reverts");
      }
      for (const data of [
        ctx.escrow.interface.encodeFunctionData("distribute", [l.key]),
        ctx.escrow.interface.encodeFunctionData("distributeStakers", [l.id]),
      ]) {
        let succeeded = 0;
        let failed = 0;
        for (let gas = 20_000; gas <= 400_000; gas += 1_000) {
          const o = await outcome(data, gas);
          if (o.ok) {
            expect(o.pending, `gas ${gas}: succeeded with the stakers' payout deferred`).to.equal(0n);
            succeeded++;
          } else {
            failed++;
          }
        }
        expect(succeeded).to.be.greaterThan(0);
        expect(failed).to.be.greaterThan(0);
      }
    });
  });

  describe("gas", () => {
    it("reports gas for distribute, sweep, stake and claim", async () => {
      const ctx = await loadFixture(deployFixture);
      const rows: string[] = [];
      const g = async (name: string, p: Promise<any>) => {
        const r = await (await p).wait();
        rows.push(`${name}: ${r.gasUsed}`);
        return r.gasUsed as bigint;
      };
      for (const native of [false, true]) {
        const tag = native ? "ETH" : "ERC-20";
        const l = await launch(ctx, { native, creatorTaxBps: 200, baseDest: Dest.Stakers, taxDest: Dest.Creator });
        await buy(ctx, l, ctx.bob, E18 / 10n);
        await g(`[${tag}] stake (first)`, l.staking.connect(ctx.bob).stake(10n ** 24n));
        await buy(ctx, l, ctx.dave, E18);
        await g(`[${tag}] distribute (stakers + creator)`, ctx.escrow.distribute(l.key));
        await buy(ctx, l, ctx.dave, E18);
        await g(`[${tag}] distribute again (stakers + creator, warm)`, ctx.escrow.distribute(l.key));
        await g(`[${tag}] sweepPlatform(pair)`, ctx.escrow.sweepPlatform(l.pairAddress));
        await g(`[${tag}] staking claim`, l.staking.connect(ctx.bob)["claim()"]());
        await g(`[${tag}] vault claim`, l.vault.connect(ctx.alice).claim());

        const b = await launch(ctx, { native, creatorTaxBps: 300, baseDest: Dest.Burn, taxDest: Dest.Burn });
        await buy(ctx, b, ctx.bob, E18);
        const used = await g(`[${tag}] distribute (buy-back and burn)`, ctx.escrow.distribute(b.key));
        expect(used).to.be.lessThan(400_000n);
        await g(`[${tag}] distribute (nothing to do)`, ctx.escrow.distribute(b.key));
        await g(`[${tag}] hook.cto (flush + flip)`, ctx.hook.cto(b.id));
      }
      console.log("      " + rows.join("\n      "));
    });
  });
});
