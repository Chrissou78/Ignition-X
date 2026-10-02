import { expect } from "chai";
import { network } from "hardhat";
import { anyValue } from "@nomicfoundation/hardhat-ethers-chai-matchers/withArgs";
import {
  HOOK_FLAGS,
  ALL_HOOK_MASK,
  NATIVE,
  RANGE,
  SETTLE_WITH_TOKENS,
  TOTAL_SUPPLY,
  WRAPPED_ERROR,
  buildKey,
  currencyId,
  deployHook,
  deployV4,
  lt,
  poolId,
  swapParams,
  type PoolKey,
} from "./helpers/v4.js";

const { ethers, networkHelpers } = await network.create();
const { loadFixture, time } = networkHelpers;

const E18 = 10n ** 18n;
const BPS = 10_000n;
const Dest = { Stakers: 0, Creator: 1, Burn: 2 };
const Bucket = { BaseDest: 0, Tax: 1 };
const MODIFY_LIQUIDITY =
  "modifyLiquidity((address,address,uint24,int24,address),(int24,int24,int256,bytes32),bytes)";

// The first deploy in the brief's probe (§3.4) put 1e27 TKN in V1's ETH range; these are its
// numbers for the four shapes run back to back on one fresh pool, to the wei.
const BRIEF = {
  buyExactInTokensApprox: 486_492_118_80n * 10n ** 16n, // 486,492,118.80 TKN (2 dp in the brief)
  buyExactOutFee: 40095022815035n,
  buyExactOutPaid: 4009502281503404n,
  sellExactInFee: 39694072586883n,
  sellExactInReceived: 3929713186101485n,
  sellExactOutFee: 1010101010101011n,
};

async function deployFixture() {
  const [deployer, alice, bob, carol, outsider] = await ethers.getSigners();
  const v4 = await deployV4(ethers, deployer.address);
  const factory = await ethers.deployContract("SeedHelper", [v4.pmAddress]);
  const escrow = await ethers.deployContract("SeedHelper", [v4.pmAddress]);
  const hook = await deployHook(ethers, v4.pmAddress, deployer.address);
  await hook.initialize(await factory.getAddress(), await escrow.getAddress());

  const pair = await ethers.deployContract("MockERC20", ["Pair", "PAIR"]);
  const routerOk = await ethers.deployContract("MockMsgSenderRouter", [v4.pmAddress]);
  const routerBad = await ethers.deployContract("MockMsgSenderRouter", [v4.pmAddress]);
  await hook.setRouter(await routerOk.getAddress(), true);

  const spenders = [v4.swapRouter, v4.liqRouter, routerOk, routerBad];
  const traders = [deployer, alice, bob, carol, outsider];
  for (const s of traders) {
    await pair.mint(s.address, 10n ** 25n);
    for (const sp of spenders) await pair.connect(s).approve(await sp.getAddress(), ethers.MaxUint256);
  }
  await pair.mint(await factory.getAddress(), 10n ** 24n);
  await pair.mint(await escrow.getAddress(), 10n ** 24n);
  await deployer.sendTransaction({ to: await escrow.getAddress(), value: 100n * E18 });

  return {
    ...v4,
    hook,
    hookAddress: await hook.getAddress(),
    factory,
    factoryAddress: await factory.getAddress(),
    escrow,
    escrowAddress: await escrow.getAddress(),
    pair,
    pairAddress: await pair.getAddress(),
    routerOk,
    routerBad,
    spenders,
    traders,
    deployer,
    alice,
    bob,
    carol,
    outsider,
  };
}

type Ctx = Awaited<ReturnType<typeof deployFixture>>;

type LaunchOpts = {
  tokenIsCurrency0?: boolean;
  creatorTaxBps?: number;
  launchTs?: number;
  whitelist?: string[];
  native?: boolean;
  register?: boolean;
  initialize?: boolean;
  seed?: boolean;
};

async function deployTokenSorted(pairAddress: string, wantToken0: boolean) {
  for (;;) {
    const token = await ethers.deployContract("MockERC20", ["Launched", "TKN"]);
    if (lt(await token.getAddress(), pairAddress) === wantToken0) return token;
  }
}

function cfgFor(ctx: Ctx, tokenIsCurrency0: boolean, launchTs: number, creatorTaxBps = 0) {
  return {
    tokenIsCurrency0,
    launchTs,
    creatorTaxBps,
    baseDest: Dest.Stakers,
    taxDest: Dest.Creator,
    ctoDone: false,
    creator: ctx.alice.address,
    stakingPool: ctx.carol.address,
    creatorVault: ctx.outsider.address,
  };
}

async function register(ctx: Ctx, key: PoolKey, cfg: any, whitelist: string[] = []) {
  return ctx.factory.exec(ctx.hookAddress, ctx.hook.interface.encodeFunctionData("registerPool", [key, cfg, whitelist]));
}

/// Launch a fresh pool on the shared hook: register, initialise at the token's edge of V1's range and
/// seed the whole 1e27 supply as one single-sided position, all as the factory.
async function launch(ctx: Ctx, opts: LaunchOpts = {}) {
  const pairAddress = opts.native ? NATIVE : ctx.pairAddress;
  const token = await deployTokenSorted(pairAddress, opts.native ? false : (opts.tokenIsCurrency0 ?? false));
  const tokenAddress = await token.getAddress();
  const { key, tokenIsCurrency0 } = buildKey(tokenAddress, pairAddress, ctx.hookAddress);
  const id = poolId(ethers, key);
  const range = tokenIsCurrency0 ? RANGE.tokenIsCurrency0 : RANGE.tokenIsCurrency1;
  const launchTs = opts.launchTs ?? (await time.latest()) - 1000;
  const cfg = cfgFor(ctx, tokenIsCurrency0, launchTs, opts.creatorTaxBps ?? 0);
  const sqrtPrice = await ctx.factory.sqrtPriceAtTick(range.initTick);
  const L = await ctx.factory.liquidityFor(range.tickLower, range.tickUpper, tokenIsCurrency0, TOTAL_SUPPLY);

  if (opts.register !== false) await register(ctx, key, cfg, opts.whitelist ?? []);
  if (opts.register !== false && opts.initialize !== false) {
    await ctx.factory.exec(await ctx.pm.getAddress(), ctx.pm.interface.encodeFunctionData("initialize", [key, sqrtPrice]));
    if (opts.seed !== false) {
      await token.mint(ctx.factoryAddress, TOTAL_SUPPLY);
      await ctx.factory.modifyLiquidity(key, range.tickLower, range.tickUpper, L);
    }
  }
  for (const s of ctx.traders) {
    for (const sp of ctx.spenders) await token.connect(s).approve(await sp.getAddress(), ethers.MaxUint256);
  }
  return {
    token,
    tokenAddress,
    pairAddress,
    key,
    id,
    tokenIsCurrency0,
    // Buying means paying the pair token for the launched token.
    buyZeroForOne: !tokenIsCurrency0,
    range,
    sqrtPrice,
    L,
    cfg,
    launchTs,
  };
}

type Launch = Awaited<ReturnType<typeof launch>>;

/// A hookless pool with the same tokens, range and starting price: the reference for what the pool
/// itself pays out, so fee assertions do not depend on transcribed numbers.
async function controlPool(ctx: Ctx, l: Launch) {
  const key = { ...l.key, hooks: ethers.ZeroAddress };
  await ctx.pm.initialize(key, l.sqrtPrice);
  await l.token.mint(ctx.deployer.address, TOTAL_SUPPLY);
  await ctx.liqRouter.getFunction(MODIFY_LIQUIDITY)(
    key,
    { tickLower: l.range.tickLower, tickUpper: l.range.tickUpper, liquidityDelta: l.L, salt: ethers.ZeroHash },
    "0x",
  );
  return key;
}

/// Token output of a single exact-in buy of `amountIn` on a fresh control pool.
async function controlBuyOutput(ctx: Ctx, l: Launch, amountIn: bigint) {
  const key = await controlPool(ctx, l);
  const before = await l.token.balanceOf(ctx.deployer.address);
  await ctx.swapRouter.connect(ctx.deployer).swap(key, swapParams(l.buyZeroForOne, -amountIn), SETTLE_WITH_TOKENS, "0x");
  return (await l.token.balanceOf(ctx.deployer.address)) - before;
}

type SwapOpts = { router?: any; hookData?: string; value?: bigint };

/// One swap from `signer`. Buy/sell is from the trader's side: a buy pays the pair token.
async function swap(ctx: Ctx, signer: any, l: Launch, isBuy: boolean, exactIn: boolean, amount: bigint, o: SwapOpts = {}) {
  const zeroForOne = isBuy ? l.buyZeroForOne : !l.buyZeroForOne;
  const params = swapParams(zeroForOne, exactIn ? -amount : amount);
  const hookData = o.hookData ?? "0x";
  if (o.router) return o.router.connect(signer).swap(l.key, params, hookData, { value: o.value ?? 0n });
  return ctx.swapRouter.connect(signer).swap(l.key, params, SETTLE_WITH_TOKENS, hookData, { value: o.value ?? 0n });
}

async function state(ctx: Ctx, l: Launch, who: string) {
  return {
    pair: await ctx.pair.balanceOf(who),
    token: await l.token.balanceOf(who),
    claimPair: await ctx.pm.balanceOf(ctx.escrowAddress, currencyId(l.pairAddress)),
    claimToken: await ctx.pm.balanceOf(ctx.escrowAddress, currencyId(l.tokenAddress)),
    platformPair: await ctx.hook.platformOwed(l.pairAddress),
    platformToken: await ctx.hook.platformOwed(l.tokenAddress),
    base: await ctx.hook.owed(l.id, Bucket.BaseDest),
    tax: await ctx.hook.owed(l.id, Bucket.Tax),
  };
}

function diff(a: Awaited<ReturnType<typeof state>>, b: Awaited<ReturnType<typeof state>>) {
  const out: Record<string, bigint> = {};
  for (const k of Object.keys(a) as (keyof typeof a)[]) out[k] = b[k] - a[k];
  return out as Record<keyof typeof a, bigint>;
}

/// The PoolManager wraps every revert from a hook callback in CustomRevert.WrappedError; this asserts
/// the wrapped reason is the named hook error.
async function expectHookError(ctx: Ctx, p: Promise<any>, name: string) {
  const wrapper = new ethers.Contract(await ctx.pm.getAddress(), [WRAPPED_ERROR], ethers.provider);
  const selector = ctx.hook.interface.getError(name)!.selector;
  await expect(p).to.be.revertedWithCustomError(wrapper, "WrappedError").withArgs(ctx.hookAddress, anyValue, selector, anyValue);
}

/// Ledgers always add up to the escrow's ERC-6909 balance (single-pool tests only).
async function expectLedgersMatchClaims(ctx: Ctx, l: Launch) {
  const s = await state(ctx, l, ctx.alice.address);
  expect(s.platformPair + s.base + s.tax).to.equal(s.claimPair);
  expect(s.platformToken).to.equal(s.claimToken);
}

describe("HoodXHook", () => {
  describe("constants and address", () => {
    it("exposes the fixed economics as public constants", async () => {
      const { hook } = await loadFixture(deployFixture);
      expect(await hook.BASE_FEE_BPS()).to.equal(100n);
      expect(await hook.PLATFORM_SHARE_BPS()).to.equal(50n);
      expect(await hook.DEST_SHARE_BPS()).to.equal(50n);
      expect(await hook.MAX_CREATOR_TAX_BPS()).to.equal(300n);
      expect(await hook.MAX_WHITELIST()).to.equal(10n);
    });

    it("lives at an address whose low 14 bits are 0x2ACC", async () => {
      const { hookAddress } = await loadFixture(deployFixture);
      expect(BigInt(hookAddress) & ALL_HOOK_MASK).to.equal(HOOK_FLAGS);
    });

    it("allowlists both Universal Routers on Robinhood Chain by default", async () => {
      const { hook } = await loadFixture(deployFixture);
      expect(await hook.routerAllowed("0x8876789976dEcBfCbBbe364623C63652db8C0904")).to.equal(true);
      expect(await hook.routerAllowed("0x204FAca1764B154221e35c0d20aBb3c525710498")).to.equal(true);
    });
  });

  describe("gating", () => {
    it("initialize is one-shot and deployer-only", async () => {
      const ctx = await loadFixture(deployFixture);
      const fresh = await deployHook(ethers, ctx.pmAddress, ctx.deployer.address);
      await expect(fresh.connect(ctx.alice).initialize(ctx.factoryAddress, ctx.escrowAddress)).to.be.revertedWithCustomError(
        fresh,
        "NotDeployer",
      );
      await expect(fresh.initialize(ethers.ZeroAddress, ctx.escrowAddress)).to.be.revertedWithCustomError(fresh, "ZeroAddress");
      await expect(fresh.initialize(ctx.factoryAddress, ctx.factoryAddress)).to.be.revertedWithCustomError(fresh, "BadWiring");
      await expect(fresh.initialize(ctx.factoryAddress, ctx.escrowAddress))
        .to.emit(fresh, "Wired")
        .withArgs(ctx.factoryAddress, ctx.escrowAddress);
      expect(await fresh.factory()).to.equal(ctx.factoryAddress);
      expect(await fresh.escrow()).to.equal(ctx.escrowAddress);
      await expect(fresh.initialize(ctx.factoryAddress, ctx.escrowAddress)).to.be.revertedWithCustomError(fresh, "AlreadyWired");
    });

    it("callbacks revert NotWired before wiring", async () => {
      const ctx = await loadFixture(deployFixture);
      const fresh = await deployHook(ethers, ctx.pmAddress, ctx.deployer.address);
      const token = await ethers.deployContract("MockERC20", ["Launched", "TKN"]);
      const { key } = buildKey(await token.getAddress(), ctx.pairAddress, await fresh.getAddress());
      const wrapper = new ethers.Contract(ctx.pmAddress, [WRAPPED_ERROR], ethers.provider);
      await expect(ctx.pm.initialize(key, await ctx.factory.sqrtPriceAtTick(0)))
        .to.be.revertedWithCustomError(wrapper, "WrappedError")
        .withArgs(await fresh.getAddress(), anyValue, fresh.interface.getError("NotWired")!.selector, anyValue);
    });

    it("hook callbacks can only be called by the PoolManager", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      await expect(
        ctx.hook.beforeSwap(ctx.alice.address, l.key, swapParams(true, -1n), "0x"),
      ).to.be.revertedWithCustomError(ctx.hook, "NotPoolManager");
    });

    it("only the factory can initialise a pool with this hook, and only a registered one", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { initialize: false });
      await expectHookError(ctx, ctx.pm.connect(ctx.alice).initialize(l.key, l.sqrtPrice), "NotFactory");
      // Unregistered: the same key shape on another token, initialised by the factory itself.
      const u = await launch(ctx, { register: false });
      await expectHookError(
        ctx,
        ctx.factory.exec(ctx.pmAddress, ctx.pm.interface.encodeFunctionData("initialize", [u.key, u.sqrtPrice])),
        "NotRegistered",
      );
      // The factory can initialise the registered one.
      await ctx.factory.exec(ctx.pmAddress, ctx.pm.interface.encodeFunctionData("initialize", [l.key, l.sqrtPrice]));
    });

    it("only the factory can add liquidity", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      await l.token.mint(ctx.alice.address, 10n ** 24n);
      await expectHookError(
        ctx,
        ctx.liqRouter.connect(ctx.alice).getFunction(MODIFY_LIQUIDITY)(
          l.key,
          { tickLower: l.range.tickLower, tickUpper: l.range.tickUpper, liquidityDelta: 10n ** 18n, salt: ethers.ZeroHash },
          "0x",
        ),
        "NotFactory",
      );
      // A contract that is not the factory (here the escrow) is refused too.
      await expectHookError(
        ctx,
        ctx.escrow.modifyLiquidity(l.key, l.range.tickLower, l.range.tickUpper, 10n ** 18n),
        "NotFactory",
      );
    });

    it("removing liquidity always reverts, including for the factory", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      await expectHookError(
        ctx,
        ctx.factory.modifyLiquidity(l.key, l.range.tickLower, l.range.tickUpper, -1n),
        "LiquidityLocked",
      );
      await expectHookError(
        ctx,
        ctx.factory.modifyLiquidity(l.key, l.range.tickLower, l.range.tickUpper, -BigInt(l.L)),
        "LiquidityLocked",
      );
      // A zero-delta "poke" is routed to beforeRemoveLiquidity by the PoolManager, so it is refused too.
      await expectHookError(ctx, ctx.factory.modifyLiquidity(l.key, l.range.tickLower, l.range.tickUpper, 0n), "LiquidityLocked");
      await expectHookError(
        ctx,
        ctx.liqRouter.connect(ctx.alice).getFunction(MODIFY_LIQUIDITY)(
          l.key,
          { tickLower: l.range.tickLower, tickUpper: l.range.tickUpper, liquidityDelta: -1n, salt: ethers.ZeroHash },
          "0x",
        ),
        "LiquidityLocked",
      );
    });

    it("registerPool: factory only, once per pool, bounded tax and whitelist", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { register: false });
      const ts = await time.latest();
      await expect(ctx.hook.connect(ctx.alice).registerPool(l.key, cfgFor(ctx, l.tokenIsCurrency0, ts), [])).to.be.revertedWithCustomError(
        ctx.hook,
        "NotFactory",
      );
      await expect(register(ctx, l.key, cfgFor(ctx, l.tokenIsCurrency0, ts, 301))).to.be.revertedWithCustomError(
        ctx.hook,
        "CreatorTaxTooHigh",
      );
      const eleven = Array.from({ length: 11 }, (_, i) => ethers.toBeHex(i + 1, 20));
      await expect(register(ctx, l.key, cfgFor(ctx, l.tokenIsCurrency0, ts), eleven)).to.be.revertedWithCustomError(
        ctx.hook,
        "WhitelistTooLong",
      );
      // A key that does not point at this hook, or with a non-zero LP fee, is not ours to register.
      await expect(register(ctx, { ...l.key, hooks: ctx.alice.address }, cfgFor(ctx, l.tokenIsCurrency0, ts))).to.be.revertedWithCustomError(
        ctx.hook,
        "BadPoolKey",
      );
      await expect(register(ctx, { ...l.key, fee: 3000 }, cfgFor(ctx, l.tokenIsCurrency0, ts))).to.be.revertedWithCustomError(
        ctx.hook,
        "BadPoolKey",
      );
      // At the limits it is accepted, and the second registration of the same pool is refused.
      await expect(register(ctx, l.key, cfgFor(ctx, l.tokenIsCurrency0, ts, 300), eleven.slice(0, 10)))
        .to.emit(ctx.hook, "PoolRegistered")
        .withArgs(l.id, l.tokenAddress, l.pairAddress, 300, Dest.Stakers, Dest.Creator);
      await expect(register(ctx, l.key, cfgFor(ctx, l.tokenIsCurrency0, ts), [])).to.be.revertedWithCustomError(
        ctx.hook,
        "AlreadyRegistered",
      );
      expect(await ctx.hook.isWhitelisted(l.id, eleven[9])).to.equal(true);
      expect(await ctx.hook.isWhitelisted(l.id, eleven[10])).to.equal(false);
      const stored = await ctx.hook.poolKey(l.id);
      expect(stored.currency0).to.equal(l.key.currency0);
      expect(stored.currency1).to.equal(l.key.currency1);
      expect(stored.hooks).to.equal(ctx.hookAddress);
      const cfg = await ctx.hook.config(l.id);
      expect(cfg.creatorTaxBps).to.equal(300n);
      expect(cfg.launchTs).to.equal(BigInt(ts));
    });

    it("refuses a registration that claims CTO already happened", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { register: false });
      const cfg = { ...cfgFor(ctx, l.tokenIsCurrency0, await time.latest()), ctoDone: true };
      await expect(register(ctx, l.key, cfg)).to.be.revertedWithCustomError(ctx.hook, "InvalidConfig");
    });
  });

  for (const tokenIsCurrency0 of [false, true]) {
    describe(`fees on the four swap shapes (token is currency${tokenIsCurrency0 ? 0 : 1})`, () => {
      it("matches brief §3.4 to the wei and splits each fee 0.5/0.5/0", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { tokenIsCurrency0 });
        const reference = await controlBuyOutput(ctx, l, (99n * E18) / 100n);
        const a = ctx.alice.address;

        // 1. Buy, exact in, 1 PAIR: 1% taken from the input in beforeSwap, the pool swaps 0.99.
        let s0 = await state(ctx, l, a);
        await swap(ctx, ctx.alice, l, true, true, E18);
        let d = diff(s0, await state(ctx, l, a));
        expect(d.pair).to.equal(-E18);
        expect(d.token).to.equal(reference);
        expect(d.token - BRIEF.buyExactInTokensApprox).to.be.lessThan(10n ** 16n);
        expect(BRIEF.buyExactInTokensApprox - d.token).to.be.lessThan(10n ** 16n);
        expect(d.claimPair).to.equal(E18 / 100n);
        expect(d.platformPair).to.equal(E18 / 200n);
        expect(d.base).to.equal(E18 / 200n);
        expect(d.tax).to.equal(0n);
        expect(d.claimToken).to.equal(0n);

        // 2. Buy, exact out, 1,000,000 TKN: fee on the pool's pair input, taken in afterSwap.
        s0 = await state(ctx, l, a);
        await swap(ctx, ctx.alice, l, true, false, 1_000_000n * E18);
        d = diff(s0, await state(ctx, l, a));
        expect(d.token).to.equal(1_000_000n * E18);
        expect(d.claimPair).to.equal(BRIEF.buyExactOutFee);
        expect(-d.pair).to.equal(BRIEF.buyExactOutPaid);
        expect(d.platformPair + d.base + d.tax).to.equal(d.claimPair);
        expect(d.platformPair).to.equal(BRIEF.buyExactOutFee / 2n);
        expect(d.base).to.equal(BRIEF.buyExactOutFee / 2n);
        expect(d.tax).to.equal(BRIEF.buyExactOutFee % 2n);

        // 3. Sell, exact in, 1,000,000 TKN: 1% of the pool's pair output, taken in afterSwap.
        s0 = await state(ctx, l, a);
        await swap(ctx, ctx.alice, l, false, true, 1_000_000n * E18);
        d = diff(s0, await state(ctx, l, a));
        expect(d.token).to.equal(-1_000_000n * E18);
        const poolOut = d.pair + d.claimPair;
        expect(d.claimPair).to.equal((poolOut * 100n) / BPS);
        expect(d.claimPair).to.equal(BRIEF.sellExactInFee);
        expect(d.pair).to.equal(BRIEF.sellExactInReceived);
        expect(d.platformPair + d.base + d.tax).to.equal(d.claimPair);

        // 4. Sell, exact out, 0.1 PAIR: fee added on top of the output in beforeSwap.
        s0 = await state(ctx, l, a);
        await swap(ctx, ctx.alice, l, false, false, E18 / 10n);
        d = diff(s0, await state(ctx, l, a));
        expect(d.pair).to.equal(E18 / 10n);
        expect(d.claimPair).to.equal(BRIEF.sellExactOutFee);
        expect(d.platformPair).to.equal(BRIEF.sellExactOutFee / 2n);
        expect(d.base).to.equal(BRIEF.sellExactOutFee / 2n);
        expect(d.tax).to.equal(BRIEF.sellExactOutFee % 2n);
        expect(-d.token / E18).to.equal(26_828_002n);

        // No snipe tax was ever taken (the launch is long past) and the ledgers sum to the claims.
        expect((await state(ctx, l, a)).platformToken).to.equal(0n);
        await expectLedgersMatchClaims(ctx, l);
      });

      it("with a 3% creator tax takes 4% and splits it 0.5/0.5/3", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { tokenIsCurrency0, creatorTaxBps: 300 });
        const reference = await controlBuyOutput(ctx, l, (96n * E18) / 100n);
        const s0 = await state(ctx, l, ctx.alice.address);
        await expect(swap(ctx, ctx.alice, l, true, true, E18))
          .to.emit(ctx.hook, "FeeTaken")
          .withArgs(l.id, E18 / 200n, E18 / 200n, (3n * E18) / 100n);
        const d = diff(s0, await state(ctx, l, ctx.alice.address));
        expect(d.token).to.equal(reference);
        expect(d.claimPair).to.equal((4n * E18) / 100n);
        expect(d.platformPair).to.equal(E18 / 200n);
        expect(d.base).to.equal(E18 / 200n);
        expect(d.tax).to.equal((3n * E18) / 100n);
        await expectLedgersMatchClaims(ctx, l);
      });
    });
  }

  describe("ledgers", () => {
    it("credits the odd wei of a fee to the tax ledger even with no creator tax", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      // floor((1e18 + 100) * 1%) = 1e16 + 1, an odd fee: 0.5e16 + 0.5e16 + 1 wei.
      const s0 = await state(ctx, l, ctx.alice.address);
      await swap(ctx, ctx.alice, l, true, true, E18 + 100n);
      const d = diff(s0, await state(ctx, l, ctx.alice.address));
      expect(d.claimPair).to.equal(E18 / 100n + 1n);
      expect(d.platformPair).to.equal(E18 / 200n);
      expect(d.base).to.equal(E18 / 200n);
      expect(d.tax).to.equal(1n);
      await expectLedgersMatchClaims(ctx, l);
    });

    it("works with native ETH as the pair (currency id 0)", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { native: true });
      expect(l.tokenIsCurrency0).to.equal(false);
      const before = await ctx.pm.balanceOf(ctx.escrowAddress, 0n);
      await swap(ctx, ctx.alice, l, true, true, E18, { value: E18 });
      expect((await ctx.pm.balanceOf(ctx.escrowAddress, 0n)) - before).to.equal(E18 / 100n);
      expect(await ctx.hook.platformOwed(NATIVE)).to.equal(E18 / 200n);
      expect(await ctx.hook.owed(l.id, Bucket.BaseDest)).to.equal(E18 / 200n);
      // Sell some back exact-out for 0.1 ETH: fee in ETH again.
      await swap(ctx, ctx.alice, l, false, false, E18 / 10n);
      expect((await ctx.pm.balanceOf(ctx.escrowAddress, 0n)) - before).to.equal(E18 / 100n + BRIEF.sellExactOutFee);
    });

    it("consume and consumePlatform are escrow-only, return the ledger and zero it", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { creatorTaxBps: 300 });
      await swap(ctx, ctx.alice, l, true, true, E18);
      await expect(ctx.hook.connect(ctx.alice).consume(l.id, Bucket.BaseDest)).to.be.revertedWithCustomError(ctx.hook, "NotEscrow");
      await expect(ctx.hook.connect(ctx.alice).consumePlatform(l.pairAddress)).to.be.revertedWithCustomError(ctx.hook, "NotEscrow");
      await expect(
        ctx.factory.exec(ctx.hookAddress, ctx.hook.interface.encodeFunctionData("consume", [l.id, Bucket.Tax])),
      ).to.be.revertedWithCustomError(ctx.hook, "NotEscrow");

      const call = (fn: string, args: any[]) =>
        ctx.escrow.exec.staticCall(ctx.hookAddress, ctx.hook.interface.encodeFunctionData(fn, args));
      const decode = (raw: string) => BigInt(raw);
      expect(decode(await call("consume", [l.id, Bucket.Tax]))).to.equal((3n * E18) / 100n);
      expect(decode(await call("consume", [l.id, Bucket.BaseDest]))).to.equal(E18 / 200n);
      expect(decode(await call("consumePlatform", [l.pairAddress]))).to.equal(E18 / 200n);
      await ctx.escrow.exec(ctx.hookAddress, ctx.hook.interface.encodeFunctionData("consume", [l.id, Bucket.Tax]));
      await ctx.escrow.exec(ctx.hookAddress, ctx.hook.interface.encodeFunctionData("consumePlatform", [l.pairAddress]));
      expect(await ctx.hook.owed(l.id, Bucket.Tax)).to.equal(0n);
      expect(await ctx.hook.platformOwed(l.pairAddress)).to.equal(0n);
      expect(await ctx.hook.owed(l.id, Bucket.BaseDest)).to.equal(E18 / 200n);
    });
  });

  describe("full fill or revert", () => {
    it("an exact-out sell larger than the pool can pay reverts PartialFillUnsupported", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      await swap(ctx, ctx.alice, l, true, true, E18 / 10n);
      await expectHookError(ctx, swap(ctx, ctx.alice, l, false, false, 1000n * E18), "PartialFillUnsupported");
      // At launch, with no pair token in the pool at all, the same is true of a tiny one.
      const fresh = await launch(ctx);
      await fresh.token.mint(ctx.alice.address, 10n ** 24n);
      await expectHookError(ctx, swap(ctx, ctx.alice, fresh, false, false, E18 / 100n), "PartialFillUnsupported");
    });

    it("an exact-in buy that would overrun the range reverts PartialFillUnsupported", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      await expectHookError(ctx, swap(ctx, ctx.alice, l, true, true, 1_000_000n * E18), "PartialFillUnsupported");
    });
  });

  describe("snipe tax", () => {
    for (const [t, rate] of [
      [0, 9900n],
      [1, 6600n],
      [2, 3300n],
      [3, 0n],
    ] as const) {
      it(`takes ${Number(rate) / 100}% of the token output on an exact-in buy at t=${t}`, async () => {
        const ctx = await loadFixture(deployFixture);
        const launchTs = (await time.latest()) + 200;
        const l = await launch(ctx, { launchTs });
        const reference = await controlBuyOutput(ctx, l, (99n * E18) / 100n);
        const s0 = await state(ctx, l, ctx.alice.address);
        await time.setNextBlockTimestamp(launchTs + t);
        const tx = swap(ctx, ctx.alice, l, true, true, E18);
        const tax = (reference * rate) / BPS;
        // PoolSwapTest has no msgSender(), so the buyer the hook sees is the router itself.
        const buyer = await ctx.swapRouter.getAddress();
        if (rate > 0n) await expect(tx).to.emit(ctx.hook, "SnipeTaxTaken").withArgs(l.id, buyer, tax);
        else await expect(tx).not.to.emit(ctx.hook, "SnipeTaxTaken");
        const d = diff(s0, await state(ctx, l, ctx.alice.address));
        expect(d.token).to.equal(reference - tax);
        expect(d.platformToken).to.equal(tax);
        expect(d.claimToken).to.equal(tax);
        // The pair fee is unaffected by the snipe tax.
        expect(d.claimPair).to.equal(E18 / 100n);
        await expectLedgersMatchClaims(ctx, l);
      });
    }

    it("treats a swap before launchTs as the launch second (99%)", async () => {
      const ctx = await loadFixture(deployFixture);
      const launchTs = (await time.latest()) + 200;
      const l = await launch(ctx, { launchTs });
      const reference = await controlBuyOutput(ctx, l, (99n * E18) / 100n);
      const s0 = await state(ctx, l, ctx.alice.address);
      await swap(ctx, ctx.alice, l, true, true, E18);
      const d = diff(s0, await state(ctx, l, ctx.alice.address));
      expect(d.platformToken).to.equal((reference * 9900n) / BPS);
    });

    it("never taxes sells, exact-in or exact-out, inside the window", async () => {
      const ctx = await loadFixture(deployFixture);
      const launchTs = (await time.latest()) + 200;
      const l = await launch(ctx, { launchTs });
      await l.token.mint(ctx.alice.address, 10n ** 24n);
      await time.setNextBlockTimestamp(launchTs);
      await swap(ctx, ctx.alice, l, true, true, E18);
      const afterBuy = await state(ctx, l, ctx.alice.address);

      await time.setNextBlockTimestamp(launchTs + 1);
      await swap(ctx, ctx.alice, l, false, true, 1_000_000n * E18);
      let s = await state(ctx, l, ctx.alice.address);
      expect(s.platformToken).to.equal(afterBuy.platformToken);
      expect(s.claimPair).to.be.greaterThan(afterBuy.claimPair); // the pair fee still applies

      await time.setNextBlockTimestamp(launchTs + 2);
      await swap(ctx, ctx.alice, l, false, false, E18 / 100n);
      s = await state(ctx, l, ctx.alice.address);
      expect(s.platformToken).to.equal(afterBuy.platformToken);
      await expectLedgersMatchClaims(ctx, l);
    });

    it("exact-out buys revert inside the window and work from t=3", async () => {
      const ctx = await loadFixture(deployFixture);
      const launchTs = (await time.latest()) + 200;
      const l = await launch(ctx, { launchTs });
      for (const t of [0, 1, 2]) {
        await time.setNextBlockTimestamp(launchTs + t);
        await expectHookError(ctx, swap(ctx, ctx.alice, l, true, false, 1_000_000n * E18), "ExactOutputDisabledDuringSnipe");
      }
      await time.setNextBlockTimestamp(launchTs + 3);
      const s0 = await state(ctx, l, ctx.alice.address);
      await swap(ctx, ctx.alice, l, true, false, 1_000_000n * E18);
      const d = diff(s0, await state(ctx, l, ctx.alice.address));
      expect(d.token).to.equal(1_000_000n * E18);
      expect(d.platformToken).to.equal(0n);
    });
  });

  describe("exemptions", () => {
    async function armedLaunch(ctx: Ctx, launchTs: number) {
      const l = await launch(ctx, { launchTs });
      await ctx.factory.exec(ctx.hookAddress, ctx.hook.interface.encodeFunctionData("armLaunchBuy", [l.id]));
      return l;
    }
    const buyParams = (l: Launch, amountIn: bigint) => swapParams(l.buyZeroForOne, -amountIn);

    it("the armed launch buy at launchTs escapes the snipe tax exactly once", async () => {
      const ctx = await loadFixture(deployFixture);
      const launchTs = (await time.latest()) + 200;
      const l = await armedLaunch(ctx, launchTs);
      const reference = await controlBuyOutput(ctx, l, (99n * E18) / 100n);
      expect(await ctx.hook.launchBuyState(l.id)).to.equal(1n); // ARMED
      await expect(
        ctx.factory.exec(ctx.hookAddress, ctx.hook.interface.encodeFunctionData("armLaunchBuy", [l.id])),
      ).to.be.revertedWithCustomError(ctx.hook, "LaunchBuyAlreadyArmed");

      const s0 = await state(ctx, l, ctx.factoryAddress);
      await time.setNextBlockTimestamp(launchTs);
      // Two factory buys in the same transaction (so the same block and second): only the first is exempt.
      const tx = await ctx.factory.swap(l.key, [buyParams(l, E18), buyParams(l, E18)]);
      const receipt = await tx.wait();
      const swapped = receipt.logs
        .map((log: any) => {
          try {
            return ctx.factory.interface.parseLog(log);
          } catch {
            return null;
          }
        })
        .filter((x: any) => x && x.name === "Swapped");
      expect(swapped.length).to.equal(2);
      const tokenOut = (ev: any) => (l.tokenIsCurrency0 ? ev.args.amount0 : ev.args.amount1);
      expect(tokenOut(swapped[0])).to.equal(reference); // untaxed: the base fee only
      const d = diff(s0, await state(ctx, l, ctx.factoryAddress));
      expect(d.claimPair).to.equal(E18 / 50n); // the base fee on both buys
      expect(d.platformToken).to.be.greaterThan(0n); // the second buy was taxed
      const secondGross = tokenOut(swapped[1]) + d.platformToken;
      expect(d.platformToken).to.equal((secondGross * 9900n) / BPS);
      expect(await ctx.hook.launchBuyState(l.id)).to.equal(2n); // CONSUMED
      await expectLedgersMatchClaims(ctx, l);
    });

    it("an armed buy that does not land at launchTs is taxed", async () => {
      const ctx = await loadFixture(deployFixture);
      const launchTs = (await time.latest()) + 200;
      const l = await armedLaunch(ctx, launchTs);
      await time.setNextBlockTimestamp(launchTs + 1);
      await ctx.factory.swap(l.key, [buyParams(l, E18)]);
      expect(await ctx.hook.platformOwed(l.tokenAddress)).to.be.greaterThan(0n);
      expect(await ctx.hook.launchBuyState(l.id)).to.equal(1n); // still ARMED, never consumed
    });

    it("an unarmed factory buy at launchTs is taxed", async () => {
      const ctx = await loadFixture(deployFixture);
      const launchTs = (await time.latest()) + 200;
      const l = await launch(ctx, { launchTs });
      await time.setNextBlockTimestamp(launchTs);
      await ctx.factory.swap(l.key, [buyParams(l, E18)]);
      expect(await ctx.hook.platformOwed(l.tokenAddress)).to.be.greaterThan(0n);
    });

    it("armLaunchBuy is factory-only and needs a registered pool", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      await expect(ctx.hook.connect(ctx.alice).armLaunchBuy(l.id)).to.be.revertedWithCustomError(ctx.hook, "NotFactory");
      await expect(
        ctx.factory.exec(ctx.hookAddress, ctx.hook.interface.encodeFunctionData("armLaunchBuy", [ethers.ZeroHash])),
      ).to.be.revertedWithCustomError(ctx.hook, "NotRegistered");
    });

    it("whitelisted wallets are exempt only behind an allowlisted router", async () => {
      const ctx = await loadFixture(deployFixture);
      const launchTs = (await time.latest()) + 200;
      const l = await launch(ctx, { launchTs, whitelist: [ctx.alice.address] });
      expect(await ctx.hook.isWhitelisted(l.id, ctx.alice.address)).to.equal(true);
      expect(await ctx.hook.isWhitelisted(l.id, ctx.bob.address)).to.equal(false);

      // t=0: whitelisted wallet behind the allowlisted router: not taxed.
      let before = await ctx.hook.platformOwed(l.tokenAddress);
      await time.setNextBlockTimestamp(launchTs);
      await swap(ctx, ctx.alice, l, true, true, E18, { router: ctx.routerOk });
      expect(await ctx.hook.platformOwed(l.tokenAddress)).to.equal(before);
      expect(await ctx.pm.balanceOf(ctx.escrowAddress, currencyId(l.pairAddress))).to.equal(E18 / 100n); // base fee still taken

      // t=1: the same wallet behind a router that is not allowlisted: taxed.
      before = await ctx.hook.platformOwed(l.tokenAddress);
      await time.setNextBlockTimestamp(launchTs + 1);
      await swap(ctx, ctx.alice, l, true, true, E18, { router: ctx.routerBad });
      expect(await ctx.hook.platformOwed(l.tokenAddress)).to.be.greaterThan(before);

      // t=2: a wallet that is not whitelisted behind the allowlisted router: taxed.
      before = await ctx.hook.platformOwed(l.tokenAddress);
      await time.setNextBlockTimestamp(launchTs + 2);
      await expect(swap(ctx, ctx.bob, l, true, true, E18, { router: ctx.routerOk }))
        .to.emit(ctx.hook, "SnipeTaxTaken")
        .withArgs(l.id, ctx.bob.address, anyValue);
      expect(await ctx.hook.platformOwed(l.tokenAddress)).to.be.greaterThan(before);
      await expectLedgersMatchClaims(ctx, l);
    });

    it("hookData naming a whitelisted wallet changes nothing", async () => {
      const ctx = await loadFixture(deployFixture);
      const launchTs = (await time.latest()) + 200;
      const l = await launch(ctx, { launchTs, whitelist: [ctx.alice.address] });
      const claim = ethers.AbiCoder.defaultAbiCoder().encode(["address"], [ctx.alice.address]);
      await time.setNextBlockTimestamp(launchTs);
      // From bob through PoolSwapTest (no msgSender) and through the allowlisted router.
      await swap(ctx, ctx.bob, l, true, true, E18, { hookData: claim });
      const afterFirst = await ctx.hook.platformOwed(l.tokenAddress);
      expect(afterFirst).to.be.greaterThan(0n);
      await time.setNextBlockTimestamp(launchTs + 1);
      await swap(ctx, ctx.bob, l, true, true, E18, { router: ctx.routerOk, hookData: claim });
      expect(await ctx.hook.platformOwed(l.tokenAddress)).to.be.greaterThan(afterFirst);
    });

    it("setRouter is owner-only and can disable a router", async () => {
      const ctx = await loadFixture(deployFixture);
      const r = await ctx.routerOk.getAddress();
      await expect(ctx.hook.connect(ctx.alice).setRouter(r, false)).to.be.revertedWithCustomError(
        ctx.hook,
        "OwnableUnauthorizedAccount",
      );
      await expect(ctx.hook.setRouter(r, false)).to.emit(ctx.hook, "RouterSet").withArgs(r, false);
      expect(await ctx.hook.routerAllowed(r)).to.equal(false);
    });

    it("an allowlisted address with no msgSender() is simply not exempt (no revert)", async () => {
      const ctx = await loadFixture(deployFixture);
      // PoolSwapTest has no msgSender(); allowlisting it must not break its swaps.
      await ctx.hook.setRouter(await ctx.swapRouter.getAddress(), true);
      const launchTs = (await time.latest()) + 200;
      const l = await launch(ctx, { launchTs, whitelist: [ctx.alice.address] });
      await time.setNextBlockTimestamp(launchTs);
      await swap(ctx, ctx.alice, l, true, true, E18);
      expect(await ctx.hook.platformOwed(l.tokenAddress)).to.be.greaterThan(0n);
    });
  });

  describe("escrow swaps", () => {
    it("a swap whose sender is the escrow pays no fee and no snipe tax", async () => {
      const ctx = await loadFixture(deployFixture);
      const launchTs = (await time.latest()) + 200;
      const l = await launch(ctx, { launchTs });
      const reference = await controlBuyOutput(ctx, l, E18);
      const s0 = await state(ctx, l, ctx.escrowAddress);
      await time.setNextBlockTimestamp(launchTs);
      await ctx.escrow.swap(l.key, [swapParams(l.buyZeroForOne, -E18)]);
      let d = diff(s0, await state(ctx, l, ctx.escrowAddress));
      expect(d.pair).to.equal(-E18);
      expect(d.token).to.equal(reference); // the whole 1 PAIR was swapped, nothing withheld
      expect(d.claimPair).to.equal(0n);
      expect(d.claimToken).to.equal(0n);
      expect(d.platformPair + d.base + d.tax + d.platformToken).to.equal(0n);

      // An escrow sell and an in-window exact-out buy are fee-free too.
      const s1 = await state(ctx, l, ctx.escrowAddress);
      await ctx.escrow.swap(l.key, [
        swapParams(!l.buyZeroForOne, -1_000_000n * E18),
        swapParams(l.buyZeroForOne, 1_000_000n * E18),
      ]);
      d = diff(s1, await state(ctx, l, ctx.escrowAddress));
      expect(d.claimPair).to.equal(0n);
      expect(d.claimToken).to.equal(0n);
    });
  });

  describe("CTO", () => {
    it("is owner-only and one-way: both destinations go to stakers", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { creatorTaxBps: 200 });
      await expect(ctx.hook.connect(ctx.alice).cto(l.id)).to.be.revertedWithCustomError(ctx.hook, "OwnableUnauthorizedAccount");
      await expect(ctx.hook.cto(ethers.ZeroHash)).to.be.revertedWithCustomError(ctx.hook, "NotRegistered");
      await expect(ctx.hook.cto(l.id)).to.emit(ctx.hook, "Cto").withArgs(l.id);
      const cfg = await ctx.hook.config(l.id);
      expect(cfg.baseDest).to.equal(BigInt(Dest.Stakers));
      expect(cfg.taxDest).to.equal(BigInt(Dest.Stakers));
      expect(cfg.ctoDone).to.equal(true);
      await expect(ctx.hook.cto(l.id)).to.be.revertedWithCustomError(ctx.hook, "CtoAlreadyDone");
      // Swaps keep working afterwards, with the same fee.
      const s0 = await state(ctx, l, ctx.alice.address);
      await swap(ctx, ctx.alice, l, true, true, E18);
      expect(diff(s0, await state(ctx, l, ctx.alice.address)).claimPair).to.equal((3n * E18) / 100n);
    });

    it("has no mutator beyond the listed ones (so nothing can undo a CTO)", async () => {
      const { hook } = await loadFixture(deployFixture);
      const mutators = hook.interface.fragments
        .filter((f: any) => f.type === "function" && f.stateMutability !== "view" && f.stateMutability !== "pure")
        .map((f: any) => f.name)
        .sort();
      expect(mutators).to.deep.equal(
        [
          // Ours.
          "initialize",
          "registerPool",
          "armLaunchBuy",
          "consume",
          "consumePlatform",
          "setRouter",
          "cto",
          // Ownable2Step (renounceOwnership is disabled and pure).
          "transferOwnership",
          "acceptOwnership",
          // IHooks callbacks, all onlyPoolManager.
          "beforeInitialize",
          "afterInitialize",
          "beforeAddLiquidity",
          "afterAddLiquidity",
          "beforeRemoveLiquidity",
          "afterRemoveLiquidity",
          "beforeSwap",
          "afterSwap",
          "beforeDonate",
          "afterDonate",
        ].sort(),
      );
    });

    it("ownership cannot be renounced and transfers in two steps", async () => {
      const ctx = await loadFixture(deployFixture);
      await expect(ctx.hook.renounceOwnership()).to.be.revertedWithCustomError(ctx.hook, "RenounceDisabled");
      await ctx.hook.transferOwnership(ctx.bob.address);
      expect(await ctx.hook.owner()).to.equal(ctx.deployer.address);
      await ctx.hook.connect(ctx.bob).acceptOwnership();
      expect(await ctx.hook.owner()).to.equal(ctx.bob.address);
    });
  });

  describe("totality", () => {
    it("dust and edge-sized swaps on every shape never panic", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      // Buys of 1 and 99 wei take no fee at all (floor), so nothing is checked or minted.
      await swap(ctx, ctx.alice, l, true, true, 1n);
      await swap(ctx, ctx.alice, l, true, true, 99n);
      await swap(ctx, ctx.alice, l, true, true, 100n);
      // Give the pool some pair-side liquidity, then sell dust both ways.
      await swap(ctx, ctx.alice, l, true, true, E18);
      await swap(ctx, ctx.alice, l, false, true, 1n);
      await swap(ctx, ctx.alice, l, false, false, 1n);
      await swap(ctx, ctx.alice, l, true, false, 1n);
      await expectLedgersMatchClaims(ctx, l);
    });

    it("a zero-amount swap is refused by the PoolManager itself, not by a hook panic", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      await expect(swap(ctx, ctx.alice, l, true, true, 0n)).to.be.revertedWithCustomError(ctx.pm, "SwapAmountCannotBeZero");
    });
  });

  describe("gas", () => {
    it("reports gas per swap shape against a hookless control pool", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      const controlKey = await controlPool(ctx, l);
      const control = { ...l, key: controlKey };
      const shapes: [string, boolean, boolean, bigint][] = [
        ["buy exact-in 1 PAIR", true, true, E18],
        ["buy exact-out 1M TKN", true, false, 1_000_000n * E18],
        ["sell exact-in 1M TKN", false, true, 1_000_000n * E18],
        ["sell exact-out 0.1 PAIR", false, false, E18 / 10n],
      ];
      const rows: string[] = [];
      // Round 1 pays the one-off zero-to-non-zero storage writes (ledgers, the escrow's ERC-6909
      // balance); round 2 is the steady state every later swap sees.
      for (const round of [1, 2]) {
        for (const [name, isBuy, exactIn, amount] of shapes) {
          const hooked = await (await swap(ctx, ctx.alice, l, isBuy, exactIn, amount)).wait();
          const plain = await (await swap(ctx, ctx.bob, control, isBuy, exactIn, amount)).wait();
          rows.push(
            `round ${round} ${name}: hook ${hooked.gasUsed} / hookless ${plain.gasUsed} (+${hooked.gasUsed - plain.gasUsed})`,
          );
          if (round === 2) expect(hooked.gasUsed - plain.gasUsed).to.be.lessThan(60_000n);
        }
      }
      // Snipe-window buy through the allowlisted router (one msgSender staticcall, one extra mint).
      const launchTs = (await time.latest()) + 200;
      const s = await launch(ctx, { launchTs, whitelist: [ctx.carol.address] });
      await time.setNextBlockTimestamp(launchTs);
      const sniped = await (await swap(ctx, ctx.alice, s, true, true, E18, { router: ctx.routerOk })).wait();
      rows.push(`buy exact-in 1 PAIR at t=0 via allowlisted router (taxed): ${sniped.gasUsed}`);
      console.log("      " + rows.join("\n      "));
    });
  });
});
