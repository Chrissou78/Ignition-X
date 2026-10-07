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
  getSqrtPrice,
  lt,
  poolId,
  swapParams,
  type PoolKey,
} from "./helpers/v4.js";

// Robinhood Chain puts many blocks in the same second, and the snipe window is keyed on
// block.timestamp, so the tests need blocks that share a timestamp too: a buy in the launch second
// lands in a later block than the launch itself.
const { ethers, networkHelpers } = await network.create({ override: { allowBlocksWithSameTimestamp: true } });
const { loadFixture, time } = networkHelpers;

const E18 = 10n ** 18n;
const BPS = 10_000n;
const Dest = { Stakers: 0, Creator: 1, Burn: 2 };
const Bucket = { BaseDest: 0, Tax: 1 };
const MODIFY_LIQUIDITY =
  "modifyLiquidity((address,address,uint24,int24,address),(int24,int24,int256,bytes32),bytes)";
const ORDERINGS = [false, true];
const side = (tokenIsCurrency0: boolean) => `token is currency${tokenIsCurrency0 ? 0 : 1}`;

// Brief §3.4's probe numbers for the four shapes run back to back on one fresh pool at 1%. They
// are only a cross-check here: every assertion that matters is against a hookless control pool.
const BRIEF = {
  buyExactInTokensApprox: 486_492_118_80n * 10n ** 16n, // 486,492,118.80 TKN (2 dp in the brief)
  buyExactOutFee: 40095022815035n,
  buyExactOutPaid: 4009502281503404n,
  sellExactInFee: 39694072586883n,
  sellExactInReceived: 3929713186101485n,
  sellExactOutFee: 1010101010101011n,
};

// The fee arithmetic, restated independently of IgnitionXFeeMath.
const feeOnGross = (x: bigint, bps: bigint) => (x * bps) / BPS;
const feeOnNet = (x: bigint, bps: bigint) => (x * bps + (BPS - bps) - 1n) / (BPS - bps);
function split(fee: bigint, taxBps: bigint) {
  const total = 100n + taxBps;
  const platform = (fee * 50n) / total;
  const baseDest = (fee * 50n) / total;
  return { platform, baseDest, tax: fee - platform - baseDest };
}

async function deployFixture() {
  const [deployer, alice, bob, carol, outsider] = await ethers.getSigners();
  const v4 = await deployV4(ethers, deployer.address);
  const factory = await ethers.deployContract("SeedHelper", [v4.pmAddress]);
  const escrow = await ethers.deployContract("SeedHelper", [v4.pmAddress]);
  const hook = await deployHook(ethers, v4.pmAddress, deployer.address);
  // The hook only wires to a factory that names it as its hook, and the same escrow.
  await factory.setWiring(await hook.getAddress(), await escrow.getAddress());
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
  whitelist?: string[];
  native?: boolean;
  register?: boolean;
  initialize?: boolean;
  seed?: boolean;
  arm?: boolean;
  /// Leave the chain inside the snipe window (at the launch second). By default the clock is moved
  /// past it so fee tests see no snipe tax.
  inWindow?: boolean;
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

function registerCall(ctx: Ctx, key: PoolKey, cfg: any, whitelist: string[] = []) {
  return ctx.hook.interface.encodeFunctionData("registerPool", [key, cfg, whitelist]);
}

function register(ctx: Ctx, key: PoolKey, cfg: any, whitelist: string[] = []) {
  return ctx.factory.exec(ctx.hookAddress, registerCall(ctx, key, cfg, whitelist));
}

/// Pin the next block to `latest + 1` and return that timestamp, so a registration can carry the
/// launch transaction's own time as launchTs.
async function nextTs() {
  const ts = (await time.latest()) + 1;
  await time.setNextBlockTimestamp(ts);
  return ts;
}

/// Launch a fresh pool on the shared hook the way the factory will: register, initialise at the
/// token's edge of V1's range and seed the whole 1e27 supply as one single-sided position, all in one
/// factory transaction whose timestamp is launchTs.
async function launch(ctx: Ctx, opts: LaunchOpts = {}) {
  const pairAddress = opts.native ? NATIVE : ctx.pairAddress;
  const token = await deployTokenSorted(pairAddress, opts.native ? false : (opts.tokenIsCurrency0 ?? false));
  const tokenAddress = await token.getAddress();
  const { key, tokenIsCurrency0 } = buildKey(tokenAddress, pairAddress, ctx.hookAddress);
  const id = poolId(ethers, key);
  const range = tokenIsCurrency0 ? RANGE.tokenIsCurrency0 : RANGE.tokenIsCurrency1;
  const sqrtPrice = await ctx.factory.sqrtPriceAtTick(range.initTick);
  const L = await ctx.factory.liquidityFor(range.tickLower, range.tickUpper, tokenIsCurrency0, TOTAL_SUPPLY);
  for (const s of ctx.traders) {
    for (const sp of ctx.spenders) await token.connect(s).approve(await sp.getAddress(), ethers.MaxUint256);
  }
  const doRegister = opts.register !== false;
  const doInit = doRegister && opts.initialize !== false;
  const doSeed = doInit && opts.seed !== false;
  if (doSeed) await token.mint(ctx.factoryAddress, TOTAL_SUPPLY);

  let launchTs = 0;
  let cfg = cfgFor(ctx, tokenIsCurrency0, 0, opts.creatorTaxBps ?? 0);
  if (doRegister) {
    launchTs = await nextTs();
    cfg = cfgFor(ctx, tokenIsCurrency0, launchTs, opts.creatorTaxBps ?? 0);
    const targets: string[] = [ctx.hookAddress];
    const calls: string[] = [registerCall(ctx, key, cfg, opts.whitelist ?? [])];
    if (doInit) {
      targets.push(ctx.pmAddress);
      calls.push(ctx.pm.interface.encodeFunctionData("initialize", [key, sqrtPrice]));
    }
    if (doSeed) {
      targets.push(ctx.factoryAddress);
      calls.push(ctx.factory.interface.encodeFunctionData("modifyLiquidity", [key, range.tickLower, range.tickUpper, L]));
    }
    if (opts.arm) {
      targets.push(ctx.hookAddress);
      calls.push(ctx.hook.interface.encodeFunctionData("armLaunchBuy", [id]));
    }
    await ctx.factory.batch(targets, calls);
    if (!opts.inWindow) await time.increase(10);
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
/// itself moves, so fee assertions do not depend on transcribed numbers.
async function controlPool(ctx: Ctx, l: Launch) {
  const key = { ...l.key, hooks: ethers.ZeroAddress };
  await ctx.pm.initialize(key, l.sqrtPrice);
  await l.token.mint(ctx.deployer.address, TOTAL_SUPPLY);
  await ctx.liqRouter.getFunction(MODIFY_LIQUIDITY)(
    key,
    { tickLower: l.range.tickLower, tickUpper: l.range.tickUpper, liquidityDelta: l.L, salt: ethers.ZeroHash },
    "0x",
  );
  return { ...l, key };
}

/// Token output of one exact-in buy of `amountIn` on a fresh hookless pool of the given orientation.
/// Built before a snipe-window launch, because once the launch second has started no other block may
/// be mined before the swap under test.
async function referenceBuyOutput(ctx: Ctx, tokenIsCurrency0: boolean, amountIn: bigint) {
  const l = await launch(ctx, { tokenIsCurrency0, register: false });
  const c = await controlPool(ctx, l);
  const before = await l.token.balanceOf(ctx.deployer.address);
  await ctx.swapRouter.connect(ctx.deployer).swap(c.key, swapParams(c.buyZeroForOne, -amountIn), SETTLE_WITH_TOKENS, "0x");
  return (await l.token.balanceOf(ctx.deployer.address)) - before;
}

type SwapOpts = { router?: any; hookData?: string; value?: bigint; sqrtPriceLimitX96?: bigint };

/// One swap from `signer`. Buy/sell is from the trader's side: a buy pays the pair token.
async function swap(ctx: Ctx, signer: any, l: Launch, isBuy: boolean, exactIn: boolean, amount: bigint, o: SwapOpts = {}) {
  const zeroForOne = isBuy ? l.buyZeroForOne : !l.buyZeroForOne;
  const params = swapParams(zeroForOne, exactIn ? -amount : amount);
  if (o.sqrtPriceLimitX96 !== undefined) params.sqrtPriceLimitX96 = o.sqrtPriceLimitX96;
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

type State = Awaited<ReturnType<typeof state>>;

function diff(a: State, b: State) {
  const out: Record<string, bigint> = {};
  for (const k of Object.keys(a) as (keyof State)[]) out[k] = b[k] - a[k];
  return out as Record<keyof State, bigint>;
}

/// Run `fn` and return how `who`'s balances, the escrow's claims and `l`'s ledgers moved.
async function measure(ctx: Ctx, l: Launch, who: string, fn: () => Promise<any>) {
  const s0 = await state(ctx, l, who);
  await fn();
  return diff(s0, await state(ctx, l, who));
}

/// The PoolManager wraps every revert from a hook callback in CustomRevert.WrappedError; this asserts
/// the wrapped reason is the named hook error.
async function expectHookError(ctx: Ctx, p: Promise<any>, name: string) {
  const wrapper = new ethers.Contract(ctx.pmAddress, [WRAPPED_ERROR], ethers.provider);
  const selector = ctx.hook.interface.getError(name)!.selector;
  await expect(p).to.be.revertedWithCustomError(wrapper, "WrappedError").withArgs(ctx.hookAddress, anyValue, selector, anyValue);
}

/// Ledgers always add up to the escrow's ERC-6909 balance (single-pool tests only).
async function expectLedgersMatchClaims(ctx: Ctx, l: Launch) {
  const s = await state(ctx, l, ctx.alice.address);
  expect(s.platformPair + s.base + s.tax).to.equal(s.claimPair);
  expect(s.platformToken).to.equal(s.claimToken);
}

function expectSplit(d: Record<keyof State, bigint>, fee: bigint, taxBps: bigint) {
  const p = split(fee, taxBps);
  expect(d.claimPair).to.equal(fee);
  expect(d.platformPair).to.equal(p.platform);
  expect(d.base).to.equal(p.baseDest);
  expect(d.tax).to.equal(p.tax);
}

describe("IgnitionXHook", () => {
  describe("constants and address", () => {
    it("exposes the fixed economics as public constants", async () => {
      const { hook } = await loadFixture(deployFixture);
      expect(await hook.BASE_FEE_BPS()).to.equal(100n);
      expect(await hook.PLATFORM_SHARE_BPS()).to.equal(50n);
      expect(await hook.DEST_SHARE_BPS()).to.equal(50n);
      expect(await hook.MAX_CREATOR_TAX_BPS()).to.equal(300n);
      expect(await hook.MAX_WHITELIST()).to.equal(10n);
      expect(await hook.ROUTER_CALL_GAS()).to.equal(30_000n);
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
      // The fixture's factory helper names the fixture's hook, so this one is refused until it names
      // the fresh hook; an account with no hook() at all is refused too.
      await expect(fresh.initialize(ctx.factoryAddress, ctx.escrowAddress)).to.be.revertedWithCustomError(fresh, "BadWiring");
      await expect(fresh.initialize(ctx.alice.address, ctx.escrowAddress)).to.be.revertedWithCustomError(fresh, "BadWiring");
      // A factory that names this hook but another escrow is refused: its receivers would never be paid.
      await ctx.factory.setWiring(await fresh.getAddress(), ctx.alice.address);
      await expect(fresh.initialize(ctx.factoryAddress, ctx.escrowAddress)).to.be.revertedWithCustomError(fresh, "BadWiring");
      await ctx.factory.setWiring(await fresh.getAddress(), ctx.escrowAddress);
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
      await expect(ctx.hook.beforeSwap(ctx.alice.address, l.key, swapParams(true, -1n), "0x")).to.be.revertedWithCustomError(
        ctx.hook,
        "NotPoolManager",
      );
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
      const l = await launch(ctx, { seed: false });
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
      await expectHookError(ctx, ctx.escrow.modifyLiquidity(l.key, l.range.tickLower, l.range.tickUpper, 10n ** 18n), "NotFactory");
      expect(await ctx.hook.seeded(l.id)).to.equal(false);
    });

    it("the factory can seed a pool exactly once", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      expect(await ctx.hook.seeded(l.id)).to.equal(true);
      await l.token.mint(ctx.factoryAddress, 10n ** 24n);
      await expectHookError(
        ctx,
        ctx.factory.modifyLiquidity(l.key, l.range.tickLower, l.range.tickUpper, 10n ** 18n),
        "AlreadySeeded",
      );
      // A second position elsewhere in the pool is refused just the same.
      await expectHookError(ctx, ctx.factory.modifyLiquidity(l.key, -200, 200, 10n ** 18n), "AlreadySeeded");
    });

    it("removing liquidity always reverts, including for the factory", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      await expectHookError(ctx, ctx.factory.modifyLiquidity(l.key, l.range.tickLower, l.range.tickUpper, -1n), "LiquidityLocked");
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
      const any = cfgFor(ctx, l.tokenIsCurrency0, await time.latest());
      await expect(ctx.hook.connect(ctx.alice).registerPool(l.key, any, [])).to.be.revertedWithCustomError(ctx.hook, "NotFactory");
      await expect(register(ctx, l.key, cfgFor(ctx, l.tokenIsCurrency0, 0, 301))).to.be.revertedWithCustomError(
        ctx.hook,
        "CreatorTaxTooHigh",
      );
      const eleven = Array.from({ length: 11 }, (_, i) => ethers.toBeHex(i + 1, 20));
      await expect(register(ctx, l.key, any, eleven)).to.be.revertedWithCustomError(ctx.hook, "WhitelistTooLong");
      // A key that does not point at this hook, or with a non-zero LP fee, is not ours to register.
      await expect(register(ctx, { ...l.key, hooks: ctx.alice.address }, any)).to.be.revertedWithCustomError(ctx.hook, "BadPoolKey");
      await expect(register(ctx, { ...l.key, fee: 3000 }, any)).to.be.revertedWithCustomError(ctx.hook, "BadPoolKey");
      // At the limits it is accepted, and the second registration of the same pool is refused.
      const ts = await nextTs();
      await expect(register(ctx, l.key, cfgFor(ctx, l.tokenIsCurrency0, ts, 300), eleven.slice(0, 10)))
        .to.emit(ctx.hook, "PoolRegistered")
        .withArgs(l.id, l.tokenAddress, l.pairAddress, 300, Dest.Stakers, Dest.Creator)
        .and.to.emit(ctx.hook, "WhitelistSet")
        .withArgs(l.id, eleven.slice(0, 10).map((a: string) => ethers.getAddress(a)));
      const ts2 = await nextTs();
      await expect(register(ctx, l.key, cfgFor(ctx, l.tokenIsCurrency0, ts2), [])).to.be.revertedWithCustomError(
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

    it("registerPool: launchTs must be the registration's own block time", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { register: false });
      for (const offset of [-1, 1, -1000]) {
        const ts = await nextTs();
        await expect(register(ctx, l.key, cfgFor(ctx, l.tokenIsCurrency0, ts + offset))).to.be.revertedWithCustomError(
          ctx.hook,
          "BadLaunchTs",
        );
      }
      const ts = await nextTs();
      await register(ctx, l.key, cfgFor(ctx, l.tokenIsCurrency0, ts));
      expect((await ctx.hook.config(l.id)).launchTs).to.equal(BigInt(ts));
    });

    it("registerPool: native ETH can only be the pair", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { native: true, register: false });
      expect(l.key.currency0).to.equal(NATIVE);
      const ts = await nextTs();
      await expect(register(ctx, l.key, cfgFor(ctx, true, ts))).to.be.revertedWithCustomError(ctx.hook, "BadTokenSide");
    });

    it("registerPool: every launch has a staking pool; a Creator destination needs a vault (Burn needs none)", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { register: false });
      const base = (ts: number) => cfgFor(ctx, l.tokenIsCurrency0, ts);
      const Z = ethers.ZeroAddress;
      const bad = [
        // No staking pool is refused for every combination of destinations, since cto() can always
        // redirect both to stakers.
        (ts: number) => ({ ...base(ts), baseDest: Dest.Stakers, taxDest: Dest.Burn, stakingPool: Z }),
        (ts: number) => ({ ...base(ts), baseDest: Dest.Burn, taxDest: Dest.Stakers, stakingPool: Z }),
        (ts: number) => ({ ...base(ts), baseDest: Dest.Creator, taxDest: Dest.Creator, stakingPool: Z }),
        (ts: number) => ({ ...base(ts), baseDest: Dest.Burn, taxDest: Dest.Burn, stakingPool: Z, creatorVault: Z }),
        // A Creator destination without a vault.
        (ts: number) => ({ ...base(ts), baseDest: Dest.Creator, taxDest: Dest.Burn, creatorVault: Z }),
        (ts: number) => ({ ...base(ts), baseDest: Dest.Burn, taxDest: Dest.Creator, creatorVault: Z }),
      ];
      for (const mk of bad) {
        const ts = await nextTs();
        await expect(register(ctx, l.key, mk(ts))).to.be.revertedWithCustomError(ctx.hook, "MissingDestination");
      }
      const ts = await nextTs();
      await register(ctx, l.key, { ...base(ts), baseDest: Dest.Burn, taxDest: Dest.Burn, creatorVault: Z });
      const cfg = await ctx.hook.config(l.id);
      expect(cfg.baseDest).to.equal(BigInt(Dest.Burn));
      expect(cfg.stakingPool).to.equal(ctx.carol.address);
    });

    it("registerPool: whitelist entries must be wallets (no code, or an EIP-7702 delegation)", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { register: false });
      const delegate = await ctx.routerBad.getAddress();
      const designator = (target: string) => ethers.concat(["0xef0100", target]);
      // Contracts are refused: a router that is not allowlisted, a token, and any other code that is
      // not a 7702 designator, even at the designator's length. (Malformed 0xef01-prefixed code cannot
      // be tested: EIP-3541 forbids deploying it, and EDR refuses to hold it.)
      const notWallets: string[] = [await ctx.routerBad.getAddress(), ctx.pairAddress];
      for (const [i, code] of [
        ethers.concat(["0x600100", delegate]), // 23 bytes, not the designator prefix
        "0x00", // one stray byte
      ].entries()) {
        const addr = ethers.toBeHex(0xbad000 + i, 20);
        await networkHelpers.setCode(addr, code);
        notWallets.push(addr);
      }
      for (const w of notWallets) {
        const ts = await nextTs();
        await expect(register(ctx, l.key, cfgFor(ctx, l.tokenIsCurrency0, ts), [ctx.alice.address, w])).to.be.revertedWithCustomError(
          ctx.hook,
          "InvalidWhitelistEntry",
        );
      }
      // A plain EOA and a 7702-delegated EOA (code = 0xef0100 ++ delegate) are accepted.
      const delegated = ethers.Wallet.createRandom().address;
      await networkHelpers.setCode(delegated, designator(delegate));
      expect((await ethers.provider.getCode(delegated)).length).to.equal(2 + 23 * 2);
      const ts = await nextTs();
      await register(ctx, l.key, cfgFor(ctx, l.tokenIsCurrency0, ts), [ctx.alice.address, delegated]);
      expect(await ctx.hook.isWhitelisted(l.id, ctx.alice.address)).to.equal(true);
      expect(await ctx.hook.isWhitelisted(l.id, delegated)).to.equal(true);
    });

    it("registerPool: the whitelist cannot hold a blanket exemption", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { register: false });
      const forbidden = [
        ethers.ZeroAddress,
        ctx.factoryAddress,
        ctx.escrowAddress,
        ctx.hookAddress,
        ctx.pmAddress,
        await ctx.routerOk.getAddress(),
        "0x8876789976dEcBfCbBbe364623C63652db8C0904",
      ];
      for (const w of forbidden) {
        const ts = await nextTs();
        await expect(register(ctx, l.key, cfgFor(ctx, l.tokenIsCurrency0, ts), [ctx.alice.address, w])).to.be.revertedWithCustomError(
          ctx.hook,
          "InvalidWhitelistEntry",
        );
      }
      // A router that is not allowlisted is just an address like any other.
      const ts = await nextTs();
      await register(ctx, l.key, cfgFor(ctx, l.tokenIsCurrency0, ts), [ctx.alice.address]);
    });

    it("refuses a registration that claims CTO already happened", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { register: false });
      const ts = await nextTs();
      const cfg = { ...cfgFor(ctx, l.tokenIsCurrency0, ts), ctoDone: true };
      await expect(register(ctx, l.key, cfg)).to.be.revertedWithCustomError(ctx.hook, "InvalidConfig");
    });
  });

  for (const tokenIsCurrency0 of ORDERINGS) {
    for (const taxBps of [0, 300]) {
      describe(`fees on the four swap shapes (${side(tokenIsCurrency0)}, creator tax ${taxBps} bps)`, () => {
        it("charges exactly the fee rate on what the pool itself moves, shape by shape", async () => {
          const ctx = await loadFixture(deployFixture);
          const l = await launch(ctx, { tokenIsCurrency0, creatorTaxBps: taxBps });
          // The hookless twin replays each swap with the gross amount the hook pool's own swap moved,
          // so the two pools stay in the same state step by step.
          const c = await controlPool(ctx, l);
          const bps = 100n + BigInt(taxBps);
          const tax = BigInt(taxBps);
          const a = ctx.alice.address;
          const bob = ctx.bob;

          // 1. Buy, exact in, 1 PAIR: the fee comes off the input, the pool swaps the rest.
          const fee1 = feeOnGross(E18, bps);
          let d = await measure(ctx, l, a, () => swap(ctx, ctx.alice, l, true, true, E18));
          let cb = await measure(ctx, c, bob.address, () => swap(ctx, bob, c, true, true, E18 - fee1));
          expect(d.pair).to.equal(-E18);
          expect(d.token).to.equal(cb.token);
          expectSplit(d, fee1, tax);
          if (taxBps === 0) {
            expect(d.token - BRIEF.buyExactInTokensApprox).to.be.lessThan(10n ** 16n);
            expect(BRIEF.buyExactInTokensApprox - d.token).to.be.lessThan(10n ** 16n);
          }

          // 2. Buy, exact out, 1,000,000 TKN: the fee is the rate of the gross input, on top of the
          //    pool's input.
          d = await measure(ctx, l, a, () => swap(ctx, ctx.alice, l, true, false, 1_000_000n * E18));
          cb = await measure(ctx, c, bob.address, () => swap(ctx, bob, c, true, false, 1_000_000n * E18));
          const poolIn = -cb.pair;
          const fee2 = feeOnNet(poolIn, bps);
          expect(d.token).to.equal(1_000_000n * E18);
          expect(-d.pair).to.equal(poolIn + fee2);
          expectSplit(d, fee2, tax);
          if (taxBps === 0) {
            expect(fee2).to.equal(BRIEF.buyExactOutFee);
            expect(-d.pair).to.equal(BRIEF.buyExactOutPaid);
          }

          // 3. Sell, exact in, 1,000,000 TKN: the fee comes off the pool's output.
          d = await measure(ctx, l, a, () => swap(ctx, ctx.alice, l, false, true, 1_000_000n * E18));
          cb = await measure(ctx, c, bob.address, () => swap(ctx, bob, c, false, true, 1_000_000n * E18));
          const poolOut = cb.pair;
          const fee3 = feeOnGross(poolOut, bps);
          expect(d.token).to.equal(-1_000_000n * E18);
          expect(d.pair).to.equal(poolOut - fee3);
          expectSplit(d, fee3, tax);
          if (taxBps === 0) {
            expect(fee3).to.equal(BRIEF.sellExactInFee);
            expect(d.pair).to.equal(BRIEF.sellExactInReceived);
          }

          // 4. Sell, exact out, 0.1 PAIR: the pool pays out net + fee, the trader gets the net.
          const fee4 = feeOnNet(E18 / 10n, bps);
          d = await measure(ctx, l, a, () => swap(ctx, ctx.alice, l, false, false, E18 / 10n));
          cb = await measure(ctx, c, bob.address, () => swap(ctx, bob, c, false, false, E18 / 10n + fee4));
          expect(d.pair).to.equal(E18 / 10n);
          expect(d.token).to.equal(cb.token);
          expectSplit(d, fee4, tax);
          if (taxBps === 0) expect(fee4).to.equal(BRIEF.sellExactOutFee);

          // The pools really are twins, no snipe tax was taken, and the ledgers sum to the claims.
          expect(await getSqrtPrice(ethers, ctx.pm, l.id)).to.equal(await getSqrtPrice(ethers, ctx.pm, poolId(ethers, c.key)));
          expect((await state(ctx, l, a)).platformToken).to.equal(0n);
          await expectLedgersMatchClaims(ctx, l);
        });
      });
    }
  }

  // Uniswap's protocol fee is live on Robinhood Chain for hookless pools, and its controller could also
  // set one on ours (up to 0.1% per direction, taken by the PoolManager from the swap's input). The hook
  // must still charge exactly its own rate on what the pool moves, keep full-fill-or-revert, and keep its
  // ledgers equal to its claims. The hookless twin gets the same protocol fee, so it still says exactly
  // what the pool itself moves.
  for (const tokenIsCurrency0 of ORDERINGS) {
    describe(`with a Uniswap protocol fee on the pool (${side(tokenIsCurrency0)})`, () => {
      // The largest the PoolManager allows: 1000 pips (0.1%) in each direction.
      const PROTOCOL_FEE = 1000 | (1000 << 12);

      async function withProtocolFee(ctx: Ctx) {
        const l = await launch(ctx, { tokenIsCurrency0, creatorTaxBps: 300 });
        const c = await controlPool(ctx, l);
        await ctx.pm.setProtocolFeeController(ctx.deployer.address);
        for (const key of [l.key, c.key]) await ctx.pm.setProtocolFee(key, PROTOCOL_FEE);
        return { l, c };
      }

      it("charges exactly the fee rate on what the pool moves, on all four shapes, and the ledgers match the claims", async () => {
        const ctx = await loadFixture(deployFixture);
        const { l, c } = await withProtocolFee(ctx);
        const bps = 400n;
        const tax = 300n;
        const a = ctx.alice.address;
        const bob = ctx.bob;
        const protocol0 = await ctx.pm.protocolFeesAccrued(l.pairAddress);

        // 1. Buy, exact in: the hook's fee comes off the input, the pool (and its protocol fee) gets the rest.
        const fee1 = feeOnGross(E18, bps);
        let d = await measure(ctx, l, a, () => swap(ctx, ctx.alice, l, true, true, E18));
        let cb = await measure(ctx, c, bob.address, () => swap(ctx, bob, c, true, true, E18 - fee1));
        expect(d.pair).to.equal(-E18);
        expect(d.token).to.equal(cb.token);
        expectSplit(d, fee1, tax);
        // The protocol fee was really charged, on the pair the pool took in.
        expect(await ctx.pm.protocolFeesAccrued(l.pairAddress)).to.be.greaterThan(protocol0);

        // 2. Buy, exact out: the hook's fee is its rate of the gross, the pool's input including the
        //    protocol fee.
        d = await measure(ctx, l, a, () => swap(ctx, ctx.alice, l, true, false, 1_000_000n * E18));
        cb = await measure(ctx, c, bob.address, () => swap(ctx, bob, c, true, false, 1_000_000n * E18));
        const poolIn = -cb.pair;
        const fee2 = feeOnNet(poolIn, bps);
        expect(d.token).to.equal(1_000_000n * E18);
        expect(-d.pair).to.equal(poolIn + fee2);
        expectSplit(d, fee2, tax);

        // 3. Sell, exact in: the fee comes off the pool's output (the protocol fee was taken from the
        //    token going in).
        const token0 = await ctx.pm.protocolFeesAccrued(l.tokenAddress);
        d = await measure(ctx, l, a, () => swap(ctx, ctx.alice, l, false, true, 1_000_000n * E18));
        cb = await measure(ctx, c, bob.address, () => swap(ctx, bob, c, false, true, 1_000_000n * E18));
        const poolOut = cb.pair;
        const fee3 = feeOnGross(poolOut, bps);
        expect(d.token).to.equal(-1_000_000n * E18);
        expect(d.pair).to.equal(poolOut - fee3);
        expectSplit(d, fee3, tax);
        expect(await ctx.pm.protocolFeesAccrued(l.tokenAddress)).to.be.greaterThan(token0);

        // 4. Sell, exact out: the pool pays out net + fee, the trader gets the net.
        const fee4 = feeOnNet(E18 / 10n, bps);
        d = await measure(ctx, l, a, () => swap(ctx, ctx.alice, l, false, false, E18 / 10n));
        cb = await measure(ctx, c, bob.address, () => swap(ctx, bob, c, false, false, E18 / 10n + fee4));
        expect(d.pair).to.equal(E18 / 10n);
        expect(d.token).to.equal(cb.token);
        expectSplit(d, fee4, tax);

        expect(await getSqrtPrice(ethers, ctx.pm, l.id)).to.equal(await getSqrtPrice(ethers, ctx.pm, poolId(ethers, c.key)));
        expect((await state(ctx, l, a)).platformToken).to.equal(0n);
        await expectLedgersMatchClaims(ctx, l);
      });

      it("still fills in full or reverts", async () => {
        const ctx = await loadFixture(deployFixture);
        const { l } = await withProtocolFee(ctx);
        await expectHookError(ctx, swap(ctx, ctx.alice, l, true, true, 1_000_000n * E18), "PartialFillUnsupported");
        const p = await getSqrtPrice(ethers, ctx.pm, l.id);
        const buyLimit = l.buyZeroForOne ? p - p / 1000n : p + p / 1000n;
        await expectHookError(ctx, swap(ctx, ctx.alice, l, true, true, E18, { sqrtPriceLimitX96: buyLimit }), "PartialFillUnsupported");
        await swap(ctx, ctx.alice, l, true, true, E18);
        await expectHookError(ctx, swap(ctx, ctx.alice, l, false, false, 1000n * E18), "PartialFillUnsupported");
        await expectLedgersMatchClaims(ctx, l);
      });
    });
  }

  describe("ledgers", () => {
    it("emits FeeTaken with the three parts", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { creatorTaxBps: 300 });
      await expect(swap(ctx, ctx.alice, l, true, true, E18))
        .to.emit(ctx.hook, "FeeTaken")
        .withArgs(l.id, E18 / 200n, E18 / 200n, (3n * E18) / 100n);
    });

    it("credits the odd wei of a fee to the tax ledger even with no creator tax", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      // floor((1e18 + 100) * 1%) = 1e16 + 1, an odd fee: 0.5e16 + 0.5e16 + 1 wei.
      const d = await measure(ctx, l, ctx.alice.address, () => swap(ctx, ctx.alice, l, true, true, E18 + 100n));
      expect(d.claimPair).to.equal(E18 / 100n + 1n);
      expect(d.platformPair).to.equal(E18 / 200n);
      expect(d.base).to.equal(E18 / 200n);
      expect(d.tax).to.equal(1n);
      await expectLedgersMatchClaims(ctx, l);
    });

    it("aggregates the platform share across pools and keeps per-pool ledgers apart", async () => {
      const ctx = await loadFixture(deployFixture);
      const a = await launch(ctx);
      const b = await launch(ctx, { tokenIsCurrency0: true, creatorTaxBps: 300 });
      await swap(ctx, ctx.alice, a, true, true, E18);
      await swap(ctx, ctx.bob, b, true, true, 2n * E18);
      // Pool A: 1% of 1 = 0.01 → 0.005 / 0.005 / 0. Pool B: 4% of 2 = 0.08 → 0.01 / 0.01 / 0.06.
      expect(await ctx.hook.platformOwed(ctx.pairAddress)).to.equal(E18 / 200n + E18 / 100n);
      expect(await ctx.hook.owed(a.id, Bucket.BaseDest)).to.equal(E18 / 200n);
      expect(await ctx.hook.owed(a.id, Bucket.Tax)).to.equal(0n);
      expect(await ctx.hook.owed(b.id, Bucket.BaseDest)).to.equal(E18 / 100n);
      expect(await ctx.hook.owed(b.id, Bucket.Tax)).to.equal((6n * E18) / 100n);
      const total =
        (await ctx.hook.platformOwed(ctx.pairAddress)) +
        (await ctx.hook.owed(a.id, Bucket.BaseDest)) +
        (await ctx.hook.owed(a.id, Bucket.Tax)) +
        (await ctx.hook.owed(b.id, Bucket.BaseDest)) +
        (await ctx.hook.owed(b.id, Bucket.Tax));
      expect(await ctx.pm.balanceOf(ctx.escrowAddress, currencyId(ctx.pairAddress))).to.equal(total);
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
      expect((await ctx.pm.balanceOf(ctx.escrowAddress, 0n)) - before).to.equal(E18 / 100n + feeOnNet(E18 / 10n, 100n));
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
      expect(BigInt(await call("consume", [l.id, Bucket.Tax]))).to.equal((3n * E18) / 100n);
      expect(BigInt(await call("consume", [l.id, Bucket.BaseDest]))).to.equal(E18 / 200n);
      expect(BigInt(await call("consumePlatform", [l.pairAddress]))).to.equal(E18 / 200n);
      await ctx.escrow.exec(ctx.hookAddress, ctx.hook.interface.encodeFunctionData("consume", [l.id, Bucket.Tax]));
      await ctx.escrow.exec(ctx.hookAddress, ctx.hook.interface.encodeFunctionData("consumePlatform", [l.pairAddress]));
      expect(await ctx.hook.owed(l.id, Bucket.Tax)).to.equal(0n);
      expect(await ctx.hook.platformOwed(l.pairAddress)).to.equal(0n);
      expect(await ctx.hook.owed(l.id, Bucket.BaseDest)).to.equal(E18 / 200n);
    });
  });

  for (const tokenIsCurrency0 of ORDERINGS) {
    describe(`full fill or revert (${side(tokenIsCurrency0)})`, () => {
      it("an exact-out sell larger than the pool can pay reverts PartialFillUnsupported", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { tokenIsCurrency0 });
        await swap(ctx, ctx.alice, l, true, true, E18 / 10n);
        await expectHookError(ctx, swap(ctx, ctx.alice, l, false, false, 1000n * E18), "PartialFillUnsupported");
        // At launch, with no pair token in the pool at all, the same is true of a tiny one.
        const fresh = await launch(ctx, { tokenIsCurrency0 });
        await fresh.token.mint(ctx.alice.address, 10n ** 24n);
        await expectHookError(ctx, swap(ctx, ctx.alice, fresh, false, false, E18 / 100n), "PartialFillUnsupported");
      });

      it("an exact-in buy that would overrun the range reverts PartialFillUnsupported", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { tokenIsCurrency0 });
        await expectHookError(ctx, swap(ctx, ctx.alice, l, true, true, 1_000_000n * E18), "PartialFillUnsupported");
      });

      it("a swap stopped early by a tight price limit reverts PartialFillUnsupported", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { tokenIsCurrency0 });
        // A buy moves the price down when the token is currency1 (zeroForOne) and up otherwise; a
        // limit 0.1% away stops a 1 PAIR buy long before it fills.
        let p = await getSqrtPrice(ethers, ctx.pm, l.id);
        const buyLimit = l.buyZeroForOne ? p - p / 1000n : p + p / 1000n;
        await expectHookError(
          ctx,
          swap(ctx, ctx.alice, l, true, true, E18, { sqrtPriceLimitX96: buyLimit }),
          "PartialFillUnsupported",
        );
        // Same for an exact-out sell, once the pool holds some pair token.
        await swap(ctx, ctx.alice, l, true, true, E18);
        p = await getSqrtPrice(ethers, ctx.pm, l.id);
        const sellLimit = l.buyZeroForOne ? p + p / 1000n : p - p / 1000n;
        await expectHookError(
          ctx,
          swap(ctx, ctx.alice, l, false, false, E18 / 2n, { sqrtPriceLimitX96: sellLimit }),
          "PartialFillUnsupported",
        );
        // With the full range allowed, both go through.
        await swap(ctx, ctx.alice, l, true, true, E18);
        await swap(ctx, ctx.alice, l, false, false, E18 / 2n);
      });
    });
  }

  for (const tokenIsCurrency0 of ORDERINGS) {
    describe(`snipe tax (${side(tokenIsCurrency0)})`, () => {
      for (const [t, rate] of [
        [0, 9900n],
        [1, 6600n],
        [2, 3300n],
        [3, 0n],
      ] as const) {
        it(`takes ${Number(rate) / 100}% of the token output on an exact-in buy at t=${t}`, async () => {
          const ctx = await loadFixture(deployFixture);
          const reference = await referenceBuyOutput(ctx, tokenIsCurrency0, (99n * E18) / 100n);
          const l = await launch(ctx, { tokenIsCurrency0, inWindow: true });
          const s0 = await state(ctx, l, ctx.alice.address);
          await time.setNextBlockTimestamp(l.launchTs + t);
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

      it("never taxes sells, exact-in or exact-out, inside the window", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { tokenIsCurrency0, inWindow: true });
        await time.setNextBlockTimestamp(l.launchTs);
        await swap(ctx, ctx.alice, l, true, true, E18);
        const afterBuy = await state(ctx, l, ctx.alice.address);

        await time.setNextBlockTimestamp(l.launchTs + 1);
        await swap(ctx, ctx.alice, l, false, true, 1_000_000n * E18);
        let s = await state(ctx, l, ctx.alice.address);
        expect(s.platformToken).to.equal(afterBuy.platformToken);
        expect(s.claimPair).to.be.greaterThan(afterBuy.claimPair); // the pair fee still applies

        await time.setNextBlockTimestamp(l.launchTs + 2);
        await swap(ctx, ctx.alice, l, false, false, E18 / 100n);
        s = await state(ctx, l, ctx.alice.address);
        expect(s.platformToken).to.equal(afterBuy.platformToken);
        await expectLedgersMatchClaims(ctx, l);
      });

      it("exact-out buys revert inside the window and work from t=3", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { tokenIsCurrency0, inWindow: true });
        for (const t of [0, 1, 2]) {
          await time.setNextBlockTimestamp(l.launchTs + t);
          await expectHookError(ctx, swap(ctx, ctx.alice, l, true, false, 1_000_000n * E18), "ExactOutputDisabledDuringSnipe");
        }
        await time.setNextBlockTimestamp(l.launchTs + 3);
        const d = await measure(ctx, l, ctx.alice.address, () => swap(ctx, ctx.alice, l, true, false, 1_000_000n * E18));
        expect(d.token).to.equal(1_000_000n * E18);
        expect(d.platformToken).to.equal(0n);
      });
    });
  }

  for (const tokenIsCurrency0 of ORDERINGS) {
    describe(`exemptions (${side(tokenIsCurrency0)})`, () => {
      const buyParams = (l: Launch, amountIn: bigint) => swapParams(l.buyZeroForOne, -amountIn);

      it("the armed launch buy at launchTs escapes the snipe tax exactly once", async () => {
        const ctx = await loadFixture(deployFixture);
        const reference = await referenceBuyOutput(ctx, tokenIsCurrency0, (99n * E18) / 100n);
        const l = await launch(ctx, { tokenIsCurrency0, inWindow: true, arm: true });
        expect(await ctx.hook.launchBuyState(l.id)).to.equal(1n); // ARMED

        const s0 = await state(ctx, l, ctx.factoryAddress);
        await time.setNextBlockTimestamp(l.launchTs);
        // Two factory buys in the same transaction (so the same block and second): only the first is exempt.
        const receipt = await (await ctx.factory.swap(l.key, [buyParams(l, E18), buyParams(l, E18)])).wait();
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
        await expect(
          ctx.factory.exec(ctx.hookAddress, ctx.hook.interface.encodeFunctionData("armLaunchBuy", [l.id])),
        ).to.be.revertedWithCustomError(ctx.hook, "LaunchBuyAlreadyArmed");
        await expectLedgersMatchClaims(ctx, l);
      });

      it("an armed buy that does not land at launchTs is taxed", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { tokenIsCurrency0, inWindow: true, arm: true });
        await expect(
          ctx.factory.exec(ctx.hookAddress, ctx.hook.interface.encodeFunctionData("armLaunchBuy", [l.id])),
        ).to.be.revertedWithCustomError(ctx.hook, "LaunchBuyAlreadyArmed");
        await time.setNextBlockTimestamp(l.launchTs + 1);
        await ctx.factory.swap(l.key, [buyParams(l, E18)]);
        expect(await ctx.hook.platformOwed(l.tokenAddress)).to.be.greaterThan(0n);
        expect(await ctx.hook.launchBuyState(l.id)).to.equal(1n); // still ARMED, never consumed
      });

      it("an unarmed factory buy at launchTs is taxed", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { tokenIsCurrency0, inWindow: true });
        await time.setNextBlockTimestamp(l.launchTs);
        await ctx.factory.swap(l.key, [buyParams(l, E18)]);
        expect(await ctx.hook.platformOwed(l.tokenAddress)).to.be.greaterThan(0n);
      });

      it("whitelisted wallets are exempt only behind an allowlisted router", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { tokenIsCurrency0, inWindow: true, whitelist: [ctx.alice.address] });
        expect(await ctx.hook.isWhitelisted(l.id, ctx.alice.address)).to.equal(true);
        expect(await ctx.hook.isWhitelisted(l.id, ctx.bob.address)).to.equal(false);

        // t=0: whitelisted wallet behind the allowlisted router: not taxed, base fee still taken.
        let before = await ctx.hook.platformOwed(l.tokenAddress);
        await time.setNextBlockTimestamp(l.launchTs);
        await swap(ctx, ctx.alice, l, true, true, E18, { router: ctx.routerOk });
        expect(await ctx.hook.platformOwed(l.tokenAddress)).to.equal(before);
        expect(await ctx.pm.balanceOf(ctx.escrowAddress, currencyId(l.pairAddress))).to.equal(E18 / 100n);

        // t=1: the same wallet behind a router that is not allowlisted: taxed.
        before = await ctx.hook.platformOwed(l.tokenAddress);
        await time.setNextBlockTimestamp(l.launchTs + 1);
        await swap(ctx, ctx.alice, l, true, true, E18, { router: ctx.routerBad });
        expect(await ctx.hook.platformOwed(l.tokenAddress)).to.be.greaterThan(before);

        // t=2: a wallet that is not whitelisted behind the allowlisted router: taxed.
        before = await ctx.hook.platformOwed(l.tokenAddress);
        await time.setNextBlockTimestamp(l.launchTs + 2);
        await expect(swap(ctx, ctx.bob, l, true, true, E18, { router: ctx.routerOk }))
          .to.emit(ctx.hook, "SnipeTaxTaken")
          .withArgs(l.id, ctx.bob.address, anyValue);
        expect(await ctx.hook.platformOwed(l.tokenAddress)).to.be.greaterThan(before);
        await expectLedgersMatchClaims(ctx, l);
      });

      it("hookData naming a whitelisted wallet changes nothing", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { tokenIsCurrency0, inWindow: true, whitelist: [ctx.alice.address] });
        const claim = ethers.AbiCoder.defaultAbiCoder().encode(["address"], [ctx.alice.address]);
        await time.setNextBlockTimestamp(l.launchTs);
        // From bob through PoolSwapTest (no msgSender) and through the allowlisted router.
        await swap(ctx, ctx.bob, l, true, true, E18, { hookData: claim });
        const afterFirst = await ctx.hook.platformOwed(l.tokenAddress);
        expect(afterFirst).to.be.greaterThan(0n);
        await time.setNextBlockTimestamp(l.launchTs + 1);
        await swap(ctx, ctx.bob, l, true, true, E18, { router: ctx.routerOk, hookData: claim });
        expect(await ctx.hook.platformOwed(l.tokenAddress)).to.be.greaterThan(afterFirst);
      });

      it("an allowlisted address with no msgSender() is simply not exempt (no revert)", async () => {
        const ctx = await loadFixture(deployFixture);
        // PoolSwapTest has no msgSender(); allowlisting it must not break its swaps.
        await ctx.hook.setRouter(await ctx.swapRouter.getAddress(), true);
        const l = await launch(ctx, { tokenIsCurrency0, inWindow: true, whitelist: [ctx.alice.address] });
        await time.setNextBlockTimestamp(l.launchTs);
        await swap(ctx, ctx.alice, l, true, true, E18);
        expect(await ctx.hook.platformOwed(l.tokenAddress)).to.be.greaterThan(0n);
      });

      it("an allowlisted router whose msgSender() burns all gas costs at most the cap and is not exempt", async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, { tokenIsCurrency0, inWindow: true, whitelist: [ctx.alice.address] });
        // Warm the pool's storage, then take a baseline: a taxed buy through the same router answering
        // normally (bob is not whitelisted). Alice buys once through the other router first so that
        // neither measured swap pays a first-time token-balance write.
        await time.setNextBlockTimestamp(l.launchTs);
        await swap(ctx, ctx.bob, l, true, true, E18, { router: ctx.routerOk });
        await time.setNextBlockTimestamp(l.launchTs);
        await swap(ctx, ctx.alice, l, true, true, E18, { router: ctx.routerBad });
        await time.setNextBlockTimestamp(l.launchTs + 1);
        const normal = await (await swap(ctx, ctx.bob, l, true, true, E18, { router: ctx.routerOk })).wait();

        await ctx.routerOk.setBurnGas(true);
        const before = await ctx.hook.platformOwed(l.tokenAddress);
        await time.setNextBlockTimestamp(l.launchTs + 2);
        const burned = await (await swap(ctx, ctx.alice, l, true, true, E18, { router: ctx.routerOk })).wait();
        // Fails closed: the whitelisted wallet could not be identified, so it was taxed.
        expect(await ctx.hook.platformOwed(l.tokenAddress)).to.be.greaterThan(before);
        // The burn costs at most the 30k cap (plus the router's own storage read), not the whole swap.
        expect(burned.gasUsed - normal.gasUsed).to.be.lessThan(35_000n);
      });
    });
  }

  describe("router allowlist", () => {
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

    it("armLaunchBuy is factory-only and needs a registered pool", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx);
      await expect(ctx.hook.connect(ctx.alice).armLaunchBuy(l.id)).to.be.revertedWithCustomError(ctx.hook, "NotFactory");
      await expect(
        ctx.factory.exec(ctx.hookAddress, ctx.hook.interface.encodeFunctionData("armLaunchBuy", [ethers.ZeroHash])),
      ).to.be.revertedWithCustomError(ctx.hook, "NotRegistered");
    });
  });

  for (const tokenIsCurrency0 of ORDERINGS) {
    describe(`escrow swaps (${side(tokenIsCurrency0)})`, () => {
      it("a swap whose sender is the escrow pays no fee and no snipe tax", async () => {
        const ctx = await loadFixture(deployFixture);
        const reference = await referenceBuyOutput(ctx, tokenIsCurrency0, E18);
        const l = await launch(ctx, { tokenIsCurrency0, inWindow: true });
        const s0 = await state(ctx, l, ctx.escrowAddress);
        await time.setNextBlockTimestamp(l.launchTs);
        await ctx.escrow.swap(l.key, [swapParams(l.buyZeroForOne, -E18)]);
        let d = diff(s0, await state(ctx, l, ctx.escrowAddress));
        expect(d.pair).to.equal(-E18);
        expect(d.token).to.equal(reference); // the whole 1 PAIR was swapped, nothing withheld
        expect(d.claimPair).to.equal(0n);
        expect(d.claimToken).to.equal(0n);
        expect(d.platformPair + d.base + d.tax + d.platformToken).to.equal(0n);

        // An escrow sell and an in-window exact-out buy are fee-free too.
        const s1 = await state(ctx, l, ctx.escrowAddress);
        await time.setNextBlockTimestamp(l.launchTs + 1);
        await ctx.escrow.swap(l.key, [
          swapParams(!l.buyZeroForOne, -1_000_000n * E18),
          swapParams(l.buyZeroForOne, 1_000_000n * E18),
        ]);
        d = diff(s1, await state(ctx, l, ctx.escrowAddress));
        expect(d.claimPair).to.equal(0n);
        expect(d.claimToken).to.equal(0n);
        expect(d.platformPair + d.base + d.tax + d.platformToken).to.equal(0n);
      });
    });
  }

  describe("CTO", () => {
    it("is owner-only and one-way: both destinations go to stakers", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, { creatorTaxBps: 200 });
      await expect(ctx.hook.connect(ctx.alice).cto(l.id)).to.be.revertedWithCustomError(ctx.hook, "OwnableUnauthorizedAccount");
      await expect(ctx.hook.cto(ethers.ZeroHash)).to.be.revertedWithCustomError(ctx.hook, "NotRegistered");
      // The escrow is asked to flush the old ledgers before the flip (Task 4; here the escrow is the
      // test helper, which only records the call).
      await expect(ctx.hook.cto(l.id))
        .to.emit(ctx.hook, "Cto")
        .withArgs(l.id)
        .and.to.emit(ctx.escrow, "FlushedForCto")
        .withArgs(l.id);
      const cfg = await ctx.hook.config(l.id);
      expect(cfg.baseDest).to.equal(BigInt(Dest.Stakers));
      expect(cfg.taxDest).to.equal(BigInt(Dest.Stakers));
      expect(cfg.ctoDone).to.equal(true);
      await expect(ctx.hook.cto(l.id)).to.be.revertedWithCustomError(ctx.hook, "CtoAlreadyDone");
      // Swaps keep working afterwards, with the same fee.
      const d = await measure(ctx, l, ctx.alice.address, () => swap(ctx, ctx.alice, l, true, true, E18));
      expect(d.claimPair).to.equal((3n * E18) / 100n);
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
      const control = await controlPool(ctx, l);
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
      const s = await launch(ctx, { inWindow: true, whitelist: [ctx.carol.address] });
      await time.setNextBlockTimestamp(s.launchTs);
      const sniped = await (await swap(ctx, ctx.alice, s, true, true, E18, { router: ctx.routerOk })).wait();
      rows.push(`buy exact-in 1 PAIR at t=0 via allowlisted router (taxed): ${sniped.gasUsed}`);
      // The launch transaction itself: register + initialise + seed in one factory call.
      const t = await launch(ctx, { register: false });
      await t.token.mint(ctx.factoryAddress, TOTAL_SUPPLY);
      const ts = await nextTs();
      const launchTx = await (
        await ctx.factory.batch(
          [ctx.hookAddress, ctx.pmAddress, ctx.factoryAddress],
          [
            registerCall(ctx, t.key, cfgFor(ctx, t.tokenIsCurrency0, ts), [ctx.carol.address]),
            ctx.pm.interface.encodeFunctionData("initialize", [t.key, t.sqrtPrice]),
            ctx.factory.interface.encodeFunctionData("modifyLiquidity", [t.key, t.range.tickLower, t.range.tickUpper, t.L]),
          ],
        )
      ).wait();
      rows.push(`launch tx (register + initialize + seed, test helper): ${launchTx.gasUsed}`);
      console.log("      " + rows.join("\n      "));
    });
  });
});
