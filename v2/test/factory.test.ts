import { expect } from "chai";
import hre, { network } from "hardhat";
import { anyValue } from "@nomicfoundation/hardhat-ethers-chai-matchers/withArgs";
import {
  NATIVE,
  SETTLE_WITH_TOKENS,
  TOTAL_SUPPLY,
  WRAPPED_ERROR,
  buildKey,
  currencyId,
  deployHook,
  deployV4,
  getSqrtPrice,
  poolId,
  swapParams,
} from "./helpers/v4.js";

// LaunchFactoryV2 against a real v4-core PoolManager, the real IgnitionXHook and the real FeeEscrowV2:
// every launch is the one createToken transaction production will send.
const { ethers, networkHelpers } = await network.create({ override: { allowBlocksWithSameTimestamp: true } });
const { loadFixture, time } = networkHelpers;

const E18 = 10n ** 18n;
const E6 = 10n ** 6n;
const BPS = 10_000n;
const CREATION_FEE = E18 / 2000n; // 0.0005 ether, fixed
const Dest = { Stakers: 0, Creator: 1, Burn: 2 };
const Bucket = { BaseDest: 0, Tax: 1 };
const LaunchBuy = { None: 0n, Armed: 1n, Consumed: 2n };

// Brief §5: the ranges for the launched token as currency1, mirrored when it is currency0. ETH's are
// V1's; USDG's give the same start FDV for a 6-decimal $1 pair.
const ETH_RANGE = { tickLower: 46000, tickUpper: 206800 };
const USDG_RANGE = { tickLower: 243400, tickUpper: 404200 };

// Pair tokens are placed at fixed addresses (by copying a deployed mock's runtime code there), so the
// launched token's CREATE2 address always sorts after a LOW pair and before a HIGH one: both pool
// orientations are tested deterministically.
const PAIR_ADDRESSES = {
  low18: "0x00000000000000000000000000000000000a0018",
  high18: "0xfffffffffffffffffffffffffffffffffff00018",
  low6: "0x00000000000000000000000000000000000a0006",
  high6: "0xfffffffffffffffffffffffffffffffffff00006",
} as const;
type PairName = "native" | keyof typeof PAIR_ADDRESSES;

type Shape = {
  name: string;
  pair: PairName;
  decimals: number;
  tokenIsCurrency0: boolean;
  range: { tickLower: number; tickUpper: number };
  firstBuy: bigint;
  buy: bigint;
};

// 0.1 ETH is about $270 at the brief's $2,695, so the USDG launches buy about the same share.
const SHAPES: Shape[] = [
  { name: "native ETH", pair: "native", decimals: 18, tokenIsCurrency0: false, range: ETH_RANGE, firstBuy: E18 / 10n, buy: E18 / 100n },
  { name: "18-decimal pair, token is currency1", pair: "low18", decimals: 18, tokenIsCurrency0: false, range: ETH_RANGE, firstBuy: E18 / 10n, buy: E18 / 100n },
  { name: "18-decimal pair, token is currency0", pair: "high18", decimals: 18, tokenIsCurrency0: true, range: ETH_RANGE, firstBuy: E18 / 10n, buy: E18 / 100n },
  { name: "6-decimal pair, token is currency1", pair: "low6", decimals: 6, tokenIsCurrency0: false, range: USDG_RANGE, firstBuy: 270n * E6, buy: 27n * E6 },
  { name: "6-decimal pair, token is currency0", pair: "high6", decimals: 6, tokenIsCurrency0: true, range: USDG_RANGE, firstBuy: 270n * E6, buy: 27n * E6 },
];
const NATIVE_SHAPE = SHAPES[0];
const ERC20_SHAPE = SHAPES[2];

// The fee arithmetic, restated independently of IgnitionXFeeMath.
function split(fee: bigint, taxBps: bigint) {
  const total = 100n + taxBps;
  const platform = (fee * 50n) / total;
  const baseDest = (fee * 50n) / total;
  return { platform, baseDest, tax: fee - platform - baseDest };
}

/// The range a launch's position covers, for the token's side of the pool, and the tick the pool is
/// initialised at (the token's edge, so the position is the launched token only).
function oriented(range: { tickLower: number; tickUpper: number }, tokenIsCurrency0: boolean) {
  return tokenIsCurrency0
    ? { tickLower: -range.tickUpper, tickUpper: -range.tickLower, initTick: -range.tickUpper }
    : { tickLower: range.tickLower, tickUpper: range.tickUpper, initTick: range.tickUpper };
}

function pairCfg(decimals: number, range: { tickLower: number; tickUpper: number }, enabled = true) {
  return { enabled, decimals, tickSpacing: 200, tickLower: range.tickLower, tickUpper: range.tickUpper };
}

async function deployFixture() {
  const signers = await ethers.getSigners();
  const [deployer, alice, bob, carol, dave, feeWallet, outsider, ...rest] = signers;
  const creators = rest.slice(0, 8);
  const v4 = await deployV4(ethers, deployer.address);

  // Production order: hook (mined CREATE2) -> escrow -> factory (which deploys the reward
  // implementations itself) -> hook.initialize(factory, escrow).
  const hook = await deployHook(ethers, v4.pmAddress, deployer.address);
  const hookAddress = await hook.getAddress();
  const escrow = await ethers.deployContract("FeeEscrowV2", [v4.pmAddress, hookAddress, deployer.address, feeWallet.address]);
  const escrowAddress = await escrow.getAddress();
  const tokenDeployer = await ethers.deployContract("TokenDeployerV2");
  const tokenDeployerAddress = await tokenDeployer.getAddress();
  // The newest V1 factory, whose tickers (and its predecessors') V2 must not reuse.
  const v1 = await ethers.deployContract("MockV1Factory");
  const v1Address = await v1.getAddress();
  const factory = await ethers.deployContract("LaunchFactoryV2", [
    v4.pmAddress,
    hookAddress,
    escrowAddress,
    tokenDeployerAddress,
    v1Address,
    deployer.address,
  ]);
  const factoryAddress = await factory.getAddress();
  await tokenDeployer.setFactory(factoryAddress);
  await hook.initialize(factoryAddress, escrowAddress);

  // Pure tick and liquidity math only (its sqrtPriceAtTick / liquidityFor wrap TickMath and
  // LiquidityAmounts); it plays no role in any launch.
  const math = await ethers.deployContract("SeedHelper", [v4.pmAddress]);
  const routerOk = await ethers.deployContract("MockMsgSenderRouter", [v4.pmAddress]);
  const routerOkAddress = await routerOk.getAddress();
  await hook.setRouter(routerOkAddress, true);

  const pairs: Record<string, any> = {};
  for (const [name, decimals] of [
    ["low18", 18],
    ["high18", 18],
    ["low6", 6],
    ["high6", 6],
  ] as const) {
    const template = await ethers.deployContract("MockERC20Decimals", ["Pair", "PAIR", decimals]);
    const addr = ethers.getAddress(PAIR_ADDRESSES[name]);
    await networkHelpers.setCode(addr, await ethers.provider.getCode(await template.getAddress()));
    pairs[name] = await ethers.getContractAt("MockERC20Decimals", addr);
  }

  await factory.setPair(NATIVE, pairCfg(18, ETH_RANGE));
  await factory.setPair(pairs.low18.target, pairCfg(18, ETH_RANGE));
  await factory.setPair(pairs.high18.target, pairCfg(18, ETH_RANGE));
  await factory.setPair(pairs.low6.target, pairCfg(6, USDG_RANGE));
  await factory.setPair(pairs.high6.target, pairCfg(6, USDG_RANGE));

  const funded = [alice, bob, carol, dave, outsider, ...creators];
  const spenders = [factoryAddress, await v4.swapRouter.getAddress(), routerOkAddress];
  for (const s of funded) {
    for (const p of Object.values(pairs)) {
      await p.mint(s.address, 10n ** 27n);
      for (const sp of spenders) await p.connect(s).approve(sp, ethers.MaxUint256);
    }
  }

  return {
    ...v4,
    hook,
    hookAddress,
    escrow,
    escrowAddress,
    tokenDeployer,
    tokenDeployerAddress,
    v1,
    v1Address,
    factory,
    factoryAddress,
    math,
    routerOk,
    routerOkAddress,
    pairs,
    deployer,
    alice,
    bob,
    carol,
    dave,
    feeWallet,
    outsider,
    creators,
  };
}

type Ctx = Awaited<ReturnType<typeof deployFixture>>;

function pairAddressOf(ctx: Ctx, pair: PairName): string {
  return pair === "native" ? NATIVE : ethers.getAddress(PAIR_ADDRESSES[pair]);
}

let symbolCounter = 0;
function nextSymbol() {
  symbolCounter += 1;
  return `TKN${symbolCounter}`;
}

type LaunchOpts = {
  creator?: any;
  name?: string;
  symbol?: string;
  firstBuy?: bigint;
  minOut?: bigint;
  creatorTaxBps?: number;
  baseDest?: number;
  taxDest?: number;
  whitelist?: string[];
  deployerField?: string;
  stealthMinutes?: number;
};

function launchParams(pairAddress: string, o: LaunchOpts & { firstBuy: bigint }) {
  return {
    name: o.name ?? "Launched",
    symbol: o.symbol ?? nextSymbol(),
    pair: pairAddress,
    baseDest: o.baseDest ?? Dest.Stakers,
    creatorTaxBps: o.creatorTaxBps ?? 0,
    taxDest: o.taxDest ?? Dest.Stakers,
    stealthMinutes: o.stealthMinutes ?? 0,
    whitelist: o.whitelist ?? [],
    firstBuyAmount: o.firstBuy,
    minTokensOut: o.minOut ?? 0n,
    info: {
      deployer: o.deployerField ?? ethers.ZeroAddress,
      logo: "ipfs://logo",
      description: "An Ignition X launch",
      socials: { telegram: "t.me/launch", twitter: "@launch", discord: "", website: "https://launch.example", farcaster: "" },
    },
  };
}

/// The exact msg.value a launch must carry: the creation fee, plus the first buy for a native pair.
async function valueFor(ctx: Ctx, shape: Shape, firstBuy: bigint) {
  return (await ctx.factory.creationFee()) + (shape.pair === "native" ? firstBuy : 0n);
}

/// One createToken transaction, parsed.
async function launch(ctx: Ctx, shape: Shape, o: LaunchOpts = {}) {
  const creator = o.creator ?? ctx.creators[0];
  const pairAddress = pairAddressOf(ctx, shape.pair);
  const firstBuy = o.firstBuy ?? shape.firstBuy;
  const params = launchParams(pairAddress, { ...o, firstBuy });
  const tx = await ctx.factory.connect(creator).createToken(params, { value: await valueFor(ctx, shape, firstBuy) });
  const receipt = await tx.wait();
  const ev = receipt.logs
    .filter((log: any) => log.address === ctx.factoryAddress)
    .map((log: any) => ctx.factory.interface.parseLog(log))
    .find((e: any) => e?.name === "TokenLaunchedV2");
  const block = await ethers.provider.getBlock(receipt.blockNumber);
  const tokenAddress: string = ev.args.token;
  const { key, tokenIsCurrency0 } = buildKey(tokenAddress, pairAddress, ctx.hookAddress);
  const token = await ethers.getContractAt("LaunchToken", tokenAddress);
  // The approvals are mined after the launch block. Unpinned, they take wall-clock timestamps, so a
  // second boundary crossed here would leave the chain ahead of launchTs and the tests' later
  // `setNextBlockTimestamp(launchTs + n)` would be refused as "lower than the previous block's". Pin
  // every one to the launch block's own timestamp (same-timestamp blocks are allowed on this network).
  for (const s of [ctx.alice, ctx.bob, ctx.carol, ctx.dave, ctx.outsider]) {
    await time.setNextBlockTimestamp(block!.timestamp);
    await token.connect(s).approve(await ctx.swapRouter.getAddress(), ethers.MaxUint256);
  }
  return {
    shape,
    params,
    creator,
    receipt,
    ev,
    id: ev.args.id as string,
    token,
    tokenAddress,
    pairAddress,
    native: shape.pair === "native",
    key,
    tokenIsCurrency0,
    buyZeroForOne: !tokenIsCurrency0,
    range: oriented(shape.range, tokenIsCurrency0),
    stakingPool: ev.args.stakingPool as string,
    creatorVault: ev.args.creatorVault as string,
    launchTs: block!.timestamp,
    firstBuy,
  };
}

type Launch = Awaited<ReturnType<typeof launch>>;

function buy(ctx: Ctx, l: Launch, signer: any, amountIn: bigint) {
  return ctx.swapRouter
    .connect(signer)
    .swap(l.key, swapParams(l.buyZeroForOne, -amountIn), SETTLE_WITH_TOKENS, "0x", { value: l.native ? amountIn : 0n });
}

function routerBuy(ctx: Ctx, l: Launch, signer: any, amountIn: bigint) {
  return ctx.routerOk.connect(signer).swap(l.key, swapParams(l.buyZeroForOne, -amountIn), "0x", { value: l.native ? amountIn : 0n });
}

async function pairBalance(ctx: Ctx, pairAddress: string, who: string): Promise<bigint> {
  if (pairAddress === NATIVE) return ethers.provider.getBalance(who);
  return (await ethers.getContractAt("MockERC20Decimals", pairAddress)).balanceOf(who);
}

/// A position's liquidity straight from PoolManager storage (StateLibrary layout: pools at slot 6,
/// positions at offset 6 of the pool's state, keyed by keccak(owner, tickLower, tickUpper, salt)).
async function positionLiquidity(ctx: Ctx, id: string, owner: string, tickLower: number, tickUpper: number) {
  const stateSlot = BigInt(ethers.keccak256(ethers.concat([id, ethers.toBeHex(6, 32)])));
  const positionKey = ethers.solidityPackedKeccak256(["address", "int24", "int24", "bytes32"], [owner, tickLower, tickUpper, ethers.ZeroHash]);
  const slot = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["bytes32", "uint256"], [positionKey, stateSlot + 6n]));
  const word = await ctx.pm.getFunction("extsload(bytes32)")(slot);
  return BigInt(word) & ((1n << 128n) - 1n);
}

/// The PoolManager wraps every revert from a hook callback in CustomRevert.WrappedError; this asserts
/// the wrapped reason is the named hook error.
async function expectHookError(ctx: Ctx, p: Promise<any>, name: string) {
  const wrapper = new ethers.Contract(ctx.pmAddress, [WRAPPED_ERROR], ethers.provider);
  const selector = ctx.hook.interface.getError(name)!.selector;
  await expect(p).to.be.revertedWithCustomError(wrapper, "WrappedError").withArgs(ctx.hookAddress, anyValue, selector, anyValue);
}

const dustRows: string[] = [];

describe("LaunchFactoryV2", () => {
  after(() => console.log("      seed dust burned per launch:\n        " + dustRows.join("\n        ")));

  describe("deployment and wiring", () => {
    it("wires the hook, escrow, PoolManager and token deployer, and deploys the reward implementations itself", async () => {
      const ctx = await loadFixture(deployFixture);
      expect(await ctx.factory.hook()).to.equal(ctx.hookAddress);
      expect(await ctx.factory.escrow()).to.equal(ctx.escrowAddress);
      expect(await ctx.factory.poolManager()).to.equal(ctx.pmAddress);
      expect(await ctx.factory.tokenDeployer()).to.equal(ctx.tokenDeployerAddress);
      expect(await ctx.factory.owner()).to.equal(ctx.deployer.address);
      expect(await ctx.factory.v1Factory()).to.equal(ctx.v1Address);
      expect(await ctx.tokenDeployer.factory()).to.equal(ctx.factoryAddress);
      // The creation fee is a constant; creationFee() is the same value, for the site.
      expect(await ctx.factory.CREATION_FEE()).to.equal(CREATION_FEE);
      expect(await ctx.factory.creationFee()).to.equal(CREATION_FEE);
      expect(await ctx.hook.factory()).to.equal(ctx.factoryAddress);
      const staking = await ethers.getContractAt("StakingPoolV2", await ctx.factory.stakingPoolImplementation());
      const vault = await ethers.getContractAt("CreatorVaultV2", await ctx.factory.creatorVaultImplementation());
      for (const impl of [staking, vault]) {
        expect(await impl.factory()).to.equal(ctx.factoryAddress);
        expect(await impl.escrow()).to.equal(ctx.escrowAddress);
      }
      // The implementations are locked: not even the factory can initialise them.
      await expect(staking.initialize(ctx.alice.address, NATIVE)).to.be.revertedWithCustomError(staking, "NotFactory");
    });

    it("refuses an escrow wired to another hook or PoolManager", async () => {
      const ctx = await loadFixture(deployFixture);
      const otherHook = await deployHook(ethers, ctx.pmAddress, ctx.deployer.address);
      const F = await ethers.getContractFactory("LaunchFactoryV2");
      await expect(
        F.deploy(ctx.pmAddress, await otherHook.getAddress(), ctx.escrowAddress, ctx.tokenDeployerAddress, ctx.v1Address, ctx.deployer.address),
      ).to.be.revertedWithCustomError(F, "BadWiring");
      const otherPm = await ethers.deployContract("PoolManager", [ctx.deployer.address]);
      await expect(
        F.deploy(await otherPm.getAddress(), ctx.hookAddress, ctx.escrowAddress, ctx.tokenDeployerAddress, ctx.v1Address, ctx.deployer.address),
      ).to.be.revertedWithCustomError(F, "BadWiring");
      await expect(
        F.deploy(ctx.pmAddress, ctx.hookAddress, ctx.escrowAddress, ethers.ZeroAddress, ctx.v1Address, ctx.deployer.address),
      ).to.be.revertedWithCustomError(F, "ZeroAddress");
      // A chain without V1 passes no V1 factory.
      const noV1 = await F.deploy(ctx.pmAddress, ctx.hookAddress, ctx.escrowAddress, ctx.tokenDeployerAddress, ethers.ZeroAddress, ctx.deployer.address);
      expect(await noV1.v1Factory()).to.equal(ethers.ZeroAddress);
    });

    it("the hook can only be wired to a factory that names it as its hook", async () => {
      const ctx = await loadFixture(deployFixture);
      const fresh = await deployHook(ethers, ctx.pmAddress, ctx.deployer.address);
      // The real factory's hook() is the fixture's hook, not this one.
      await expect(fresh.initialize(ctx.factoryAddress, ctx.escrowAddress)).to.be.revertedWithCustomError(fresh, "BadWiring");
      // An account with no hook() at all.
      await expect(fresh.initialize(ctx.alice.address, ctx.escrowAddress)).to.be.revertedWithCustomError(fresh, "BadWiring");
    });

    it("the hook refuses an escrow other than the factory's, which would strand every fee", async () => {
      const ctx = await loadFixture(deployFixture);
      const fresh = await deployHook(ethers, ctx.pmAddress, ctx.deployer.address);
      const freshAddress = await fresh.getAddress();
      const escrowA = await ethers.deployContract("FeeEscrowV2", [ctx.pmAddress, freshAddress, ctx.deployer.address, ctx.feeWallet.address]);
      const escrowB = await ethers.deployContract("FeeEscrowV2", [ctx.pmAddress, freshAddress, ctx.deployer.address, ctx.feeWallet.address]);
      const deployer2 = await ethers.deployContract("TokenDeployerV2");
      const factory2 = await ethers.deployContract("LaunchFactoryV2", [
        ctx.pmAddress,
        freshAddress,
        await escrowA.getAddress(),
        await deployer2.getAddress(),
        ethers.ZeroAddress,
        ctx.deployer.address,
      ]);
      await expect(fresh.initialize(await factory2.getAddress(), await escrowB.getAddress())).to.be.revertedWithCustomError(
        fresh,
        "BadWiring",
      );
      await fresh.initialize(await factory2.getAddress(), await escrowA.getAddress());
      expect(await fresh.escrow()).to.equal(await escrowA.getAddress());
    });

    it("the unlock callback is PoolManager-only", async () => {
      const ctx = await loadFixture(deployFixture);
      await expect(ctx.factory.unlockCallback("0x")).to.be.revertedWithCustomError(ctx.factory, "NotPoolManager");
    });
  });

  describe("one-transaction launch", () => {
    for (const shape of SHAPES) {
      it(`${shape.name}: locked single-sided pool, fee to the fee wallet, exempt first buy, taxed snipers, honoured whitelist`, async () => {
        const ctx = await loadFixture(deployFixture);
        const creator = ctx.creators[0];
        const pairAddress = pairAddressOf(ctx, shape.pair);
        const feeWalletBefore = await ethers.provider.getBalance(ctx.feeWallet.address);
        const creatorPairBefore = await pairBalance(ctx, pairAddress, creator.address);

        const l = await launch(ctx, shape, { creator, whitelist: [ctx.carol.address], minOut: 1n });

        // The creation fee went straight to the escrow's fee wallet, in ETH, whatever the pair.
        expect((await ethers.provider.getBalance(ctx.feeWallet.address)) - feeWalletBefore).to.equal(CREATION_FEE);
        // An ERC-20 first buy was pulled from the creator, exactly.
        if (!l.native) {
          expect(creatorPairBefore - (await pairBalance(ctx, pairAddress, creator.address))).to.equal(shape.firstBuy);
        }
        // Nothing is left in the factory.
        expect(await ethers.provider.getBalance(ctx.factoryAddress)).to.equal(0n);
        if (!l.native) expect(await pairBalance(ctx, pairAddress, ctx.factoryAddress)).to.equal(0n);
        expect(await l.token.balanceOf(ctx.factoryAddress)).to.equal(0n);

        // The pool exists with the hook, on the expected side, registered with this launch's config.
        expect(l.tokenIsCurrency0).to.equal(shape.tokenIsCurrency0);
        expect(l.id).to.equal(poolId(ethers, l.key));
        expect(await getSqrtPrice(ethers, ctx.pm, l.id)).to.not.equal(0n);
        const key = await ctx.hook.poolKey(l.id);
        expect(key.hooks).to.equal(ctx.hookAddress);
        expect(key.fee).to.equal(0n);
        expect(key.tickSpacing).to.equal(200n);
        const cfg = await ctx.hook.config(l.id);
        expect(cfg.tokenIsCurrency0).to.equal(l.tokenIsCurrency0);
        expect(cfg.launchTs).to.equal(BigInt(l.launchTs));
        expect(cfg.creator).to.equal(creator.address);
        expect(cfg.stakingPool).to.equal(l.stakingPool);
        expect(cfg.creatorVault).to.equal(ethers.ZeroAddress);
        expect(await ctx.hook.seeded(l.id)).to.equal(true);

        // One position, owned by the factory, over the pair's range for this orientation, holding the
        // whole supply; the few wei LiquidityAmounts could not place were burned.
        const L = await ctx.math.liquidityFor(l.range.tickLower, l.range.tickUpper, l.tokenIsCurrency0, TOTAL_SUPPLY);
        expect(L).to.be.greaterThan(0n);
        expect(await positionLiquidity(ctx, l.id, ctx.factoryAddress, l.range.tickLower, l.range.tickUpper)).to.equal(L);
        const supply = await l.token.totalSupply();
        const dust = TOTAL_SUPPLY - supply;
        // A few thousand wei at ETH's ticks; at USDG's mirrored ticks (very small sqrt prices) the
        // getLiquidityForAmount0 rounding leaves ~3e10 wei, still under 1e-15 of the supply.
        expect(dust).to.be.lessThan(TOTAL_SUPPLY / 10n ** 15n);
        dustRows.push(`${shape.name}: ${dust} wei`);
        const creatorTokens = await l.token.balanceOf(creator.address);
        expect(creatorTokens).to.be.greaterThanOrEqual(1n);
        expect(await l.token.balanceOf(ctx.pmAddress)).to.equal(supply - creatorTokens);

        // The first buy paid the 1% base fee in the pair token into the ledgers, and no snipe tax.
        const fee = (shape.firstBuy * 100n) / BPS;
        const s = split(fee, 0n);
        expect(await ctx.hook.platformOwed(pairAddress)).to.equal(s.platform);
        expect(await ctx.hook.owed(l.id, Bucket.BaseDest)).to.equal(s.baseDest);
        expect(await ctx.hook.owed(l.id, Bucket.Tax)).to.equal(s.tax);
        expect(await ctx.pm.balanceOf(ctx.escrowAddress, currencyId(pairAddress))).to.equal(fee);
        expect(await ctx.hook.platformOwed(l.tokenAddress)).to.equal(0n);
        expect(await ctx.pm.balanceOf(ctx.escrowAddress, currencyId(l.tokenAddress))).to.equal(0n);
        expect(await ctx.hook.launchBuyState(l.id)).to.equal(LaunchBuy.Consumed);
        await expect(l.receipt).to.not.emit(ctx.hook, "SnipeTaxTaken");

        // The launch event carries the exemptions: the whitelist and the first buy, in and out; the
        // hook's WhitelistSet is the canonical record of the whitelist.
        expect(l.ev.args.whitelist).to.deep.equal([ctx.carol.address]);
        expect(l.ev.args.firstBuyAmount).to.equal(shape.firstBuy);
        expect(l.ev.args.firstBuyTokensOut).to.equal(creatorTokens);
        await expect(l.receipt).to.emit(ctx.hook, "WhitelistSet").withArgs(l.id, [ctx.carol.address]);

        // The whitelist was recorded.
        expect(await ctx.hook.isWhitelisted(l.id, ctx.carol.address)).to.equal(true);
        expect(await ctx.hook.isWhitelisted(l.id, ctx.bob.address)).to.equal(false);

        // t = launchTs + 1: a third-party buy pays 66% of its output.
        await time.setNextBlockTimestamp(l.launchTs + 1);
        let snipe = await ctx.hook.platformOwed(l.tokenAddress);
        let before = await l.token.balanceOf(ctx.bob.address);
        await buy(ctx, l, ctx.bob, shape.buy);
        const tax = (await ctx.hook.platformOwed(l.tokenAddress)) - snipe;
        const net = (await l.token.balanceOf(ctx.bob.address)) - before;
        expect(tax).to.be.greaterThan(0n);
        expect(tax).to.equal(((net + tax) * 6600n) / BPS);

        // Same second, through the allowlisted router: the whitelisted wallet pays no snipe tax, a
        // wallet that is not whitelisted does.
        await time.setNextBlockTimestamp(l.launchTs + 1);
        snipe = await ctx.hook.platformOwed(l.tokenAddress);
        before = await l.token.balanceOf(ctx.carol.address);
        await routerBuy(ctx, l, ctx.carol, shape.buy);
        expect(await ctx.hook.platformOwed(l.tokenAddress)).to.equal(snipe);
        expect((await l.token.balanceOf(ctx.carol.address)) - before).to.be.greaterThan(net);
        await time.setNextBlockTimestamp(l.launchTs + 1);
        await routerBuy(ctx, l, ctx.dave, shape.buy);
        expect(await ctx.hook.platformOwed(l.tokenAddress)).to.be.greaterThan(snipe);
      });
    }

    for (const shape of [NATIVE_SHAPE, SHAPES[2], SHAPES[3]]) {
      it(`${shape.name}: without a first buy the pool sits at the token's edge of the range, unbought`, async () => {
        const ctx = await loadFixture(deployFixture);
        const l = await launch(ctx, shape, { firstBuy: 0n });
        expect(await getSqrtPrice(ethers, ctx.pm, l.id)).to.equal(await ctx.math.sqrtPriceAtTick(l.range.initTick));
        expect(await ctx.hook.launchBuyState(l.id)).to.equal(LaunchBuy.None);
        expect(await l.token.balanceOf(l.creator.address)).to.equal(0n);
        expect(await l.token.balanceOf(ctx.pmAddress)).to.equal(await l.token.totalSupply());
        expect(await ctx.pm.balanceOf(ctx.escrowAddress, currencyId(l.pairAddress))).to.equal(0n);
        // No pair tokens are in the pool: the position is single-sided.
        expect(await pairBalance(ctx, l.pairAddress, ctx.pmAddress)).to.equal(0n);
        expect(l.ev.args.firstBuyAmount).to.equal(0n);
        expect(l.ev.args.firstBuyTokensOut).to.equal(0n);
        await expect(l.receipt).to.emit(ctx.hook, "WhitelistSet").withArgs(l.id, []);
      });
    }

    it("liquidity can be neither removed nor added after the launch, by anyone", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, NATIVE_SHAPE);
      const p = (delta: bigint) => ({ tickLower: l.range.tickLower, tickUpper: l.range.tickUpper, liquidityDelta: delta, salt: ethers.ZeroHash });
      await expectHookError(ctx, ctx.liqRouter.connect(ctx.alice).modifyLiquidity(l.key, p(-1n), "0x"), "LiquidityLocked");
      await expectHookError(ctx, ctx.liqRouter.connect(ctx.alice).modifyLiquidity(l.key, p(10n ** 18n), "0x", { value: E18 }), "NotFactory");
      // The factory itself has no function that could move liquidity (see the mutator list below).
    });

    it("emits TokenLaunchedV2 and stores the token's metadata with the creator as its deployer", async () => {
      const ctx = await loadFixture(deployFixture);
      const creator = ctx.creators[1];
      const l = await launch(ctx, ERC20_SHAPE, {
        creator,
        name: "Hood Token",
        symbol: "HOOD",
        creatorTaxBps: 250,
        baseDest: Dest.Creator,
        taxDest: Dest.Burn,
        deployerField: ctx.outsider.address,
      });
      await expect(l.receipt)
        .to.emit(ctx.factory, "TokenLaunchedV2")
        .withArgs(
          l.id,
          l.tokenAddress,
          creator.address,
          l.pairAddress,
          250,
          Dest.Creator,
          Dest.Burn,
          0,
          l.stakingPool,
          l.creatorVault,
          [],
          ERC20_SHAPE.firstBuy,
          await l.token.balanceOf(creator.address),
        );
      expect(await l.token.name()).to.equal("Hood Token");
      expect(await l.token.symbol()).to.equal("HOOD");
      expect(await l.token.deployer()).to.equal(creator.address);
      expect(await l.token.logo()).to.equal("ipfs://logo");
      expect((await l.token.socials()).website).to.equal("https://launch.example");
      const cfg = await ctx.hook.config(l.id);
      expect(cfg.creatorTaxBps).to.equal(250n);
      expect(cfg.baseDest).to.equal(BigInt(Dest.Creator));
      expect(cfg.taxDest).to.equal(BigInt(Dest.Burn));
      // With a 2.5% creator tax the first buy paid 3.5%, split three ways.
      const fee = (ERC20_SHAPE.firstBuy * 350n) / BPS;
      const s = split(fee, 250n);
      expect(await ctx.hook.owed(l.id, Bucket.BaseDest)).to.equal(s.baseDest);
      expect(await ctx.hook.owed(l.id, Bucket.Tax)).to.equal(s.tax);
      expect(await ctx.hook.platformOwed(l.pairAddress)).to.equal(s.platform);
    });

    it("clones and initialises a staking pool always, and a creator vault only for a Creator destination", async () => {
      const ctx = await loadFixture(deployFixture);
      const cases: [number, number, boolean][] = [
        [Dest.Stakers, Dest.Stakers, false],
        [Dest.Burn, Dest.Burn, false],
        [Dest.Creator, Dest.Stakers, true],
        [Dest.Stakers, Dest.Creator, true],
      ];
      for (const [i, [baseDest, taxDest, wantVault]] of cases.entries()) {
        const creator = ctx.creators[i];
        const l = await launch(ctx, i % 2 === 0 ? NATIVE_SHAPE : ERC20_SHAPE, { creator, baseDest, taxDest, creatorTaxBps: 100 });
        const staking = await ethers.getContractAt("StakingPoolV2", l.stakingPool);
        expect(await staking.stakingToken()).to.equal(l.tokenAddress);
        expect(await staking.rewardCurrency()).to.equal(l.pairAddress);
        expect(await staking.factory()).to.equal(ctx.factoryAddress);
        expect(await staking.escrow()).to.equal(ctx.escrowAddress);
        await expect(staking.initialize(l.tokenAddress, l.pairAddress)).to.be.revertedWithCustomError(staking, "NotFactory");
        expect((await ctx.hook.config(l.id)).stakingPool).to.equal(l.stakingPool);
        if (wantVault) {
          const vault = await ethers.getContractAt("CreatorVaultV2", l.creatorVault);
          expect(await vault.creator()).to.equal(creator.address);
          expect(await vault.rewardCurrency()).to.equal(l.pairAddress);
          expect(await vault.escrow()).to.equal(ctx.escrowAddress);
          expect((await ctx.hook.config(l.id)).creatorVault).to.equal(l.creatorVault);
        } else {
          expect(l.creatorVault).to.equal(ethers.ZeroAddress);
        }
      }
    });

    it("fees from a launch reach its staking pool and the fee wallet through the escrow", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, NATIVE_SHAPE, { creator: ctx.creators[0] });
      await time.increase(10);
      // Someone stakes, then the first buy's base-destination share is paid to the pool.
      const staking = await ethers.getContractAt("StakingPoolV2", l.stakingPool);
      await l.token.connect(l.creator).approve(l.stakingPool, ethers.MaxUint256);
      await staking.connect(l.creator).stake(10n ** 18n);
      const owedBase = await ctx.hook.owed(l.id, Bucket.BaseDest);
      await ctx.escrow.distribute(l.key);
      expect(await ethers.provider.getBalance(l.stakingPool)).to.be.greaterThanOrEqual(owedBase);
      const platform = await ctx.hook.platformOwed(NATIVE);
      const before = await ethers.provider.getBalance(ctx.feeWallet.address);
      await ctx.escrow.connect(ctx.outsider).sweepPlatform(NATIVE);
      expect((await ethers.provider.getBalance(ctx.feeWallet.address)) - before).to.equal(platform);
    });
  });

  describe("first buy", () => {
    it("delivers at least minTokensOut, and reverts below it", async () => {
      const ctx = await loadFixture(deployFixture);
      const creator = ctx.creators[0];
      const l = await launch(ctx, NATIVE_SHAPE, { creator, symbol: "EXACT" });
      const out = await l.token.balanceOf(creator.address);
      expect(out).to.be.greaterThan(0n);

      // Same state, same launch: the output is deterministic, so minTokensOut = out passes and
      // out + 1 reverts.
      const again = await loadFixture(deployFixture);
      const params = launchParams(NATIVE, { firstBuy: NATIVE_SHAPE.firstBuy, symbol: "EXACT", minOut: out + 1n });
      const value = await valueFor(again, NATIVE_SHAPE, NATIVE_SHAPE.firstBuy);
      await expect(again.factory.connect(creator).createToken(params, { value }))
        .to.be.revertedWithCustomError(again.factory, "InsufficientOutput")
        .withArgs(out, out + 1n);
      const l2 = await launch(again, NATIVE_SHAPE, { creator, symbol: "EXACT", minOut: out });
      expect(await l2.token.balanceOf(creator.address)).to.equal(out);
    });

    it("a minimum output without a first buy is refused", async () => {
      const ctx = await loadFixture(deployFixture);
      await expect(
        ctx.factory.connect(ctx.creators[0]).createToken(launchParams(NATIVE, { firstBuy: 0n, minOut: 1n }), { value: CREATION_FEE }),
      ).to.be.revertedWithCustomError(ctx.factory, "MinOutWithoutFirstBuy");
    });

    it("an ERC-20 first buy needs the creator's approval", async () => {
      const ctx = await loadFixture(deployFixture);
      const creator = ctx.creators[0];
      const pair = ctx.pairs.high18;
      await pair.connect(creator).approve(ctx.factoryAddress, 0n);
      const params = launchParams(await pair.getAddress(), { firstBuy: E18 });
      await expect(ctx.factory.connect(creator).createToken(params, { value: CREATION_FEE })).to.be.revertedWithCustomError(
        pair,
        "ERC20InsufficientAllowance",
      );
      // Without a first buy no approval is needed.
      await ctx.factory.connect(creator).createToken(launchParams(await pair.getAddress(), { firstBuy: 0n }), { value: CREATION_FEE });
    });

    it("a first buy larger than the whole range reverts instead of partly filling", async () => {
      const ctx = await loadFixture(deployFixture);
      const params = launchParams(NATIVE, { firstBuy: 5_000n * E18 });
      await expectHookError(
        ctx,
        ctx.factory.connect(ctx.creators[0]).createToken(params, { value: CREATION_FEE + 5_000n * E18 }),
        "PartialFillUnsupported",
      );
    });

    it("the exemption is the factory's alone: a buy by the creator in the launch second is taxed", async () => {
      const ctx = await loadFixture(deployFixture);
      const l = await launch(ctx, NATIVE_SHAPE, { creator: ctx.creators[0] });
      await time.setNextBlockTimestamp(l.launchTs);
      const before = await ctx.hook.platformOwed(l.tokenAddress);
      await buy(ctx, l, ctx.alice, E18 / 100n);
      const tax = (await ctx.hook.platformOwed(l.tokenAddress)) - before;
      expect(tax).to.be.greaterThan(0n);
    });
  });

  describe("validation", () => {
    it("msg.value must be exactly the creation fee plus a native first buy", async () => {
      const ctx = await loadFixture(deployFixture);
      const c = ctx.creators[0];
      const fb = E18 / 10n;
      const nativeParams = () => launchParams(NATIVE, { firstBuy: fb });
      for (const value of [CREATION_FEE + fb - 1n, CREATION_FEE + fb + 1n, CREATION_FEE, fb]) {
        await expect(ctx.factory.connect(c).createToken(nativeParams(), { value })).to.be.revertedWithCustomError(ctx.factory, "WrongValue");
      }
      const erc20 = () => launchParams(pairAddressOf(ctx, "high18"), { firstBuy: fb });
      for (const value of [CREATION_FEE + fb, CREATION_FEE - 1n, CREATION_FEE + 1n, 0n]) {
        await expect(ctx.factory.connect(c).createToken(erc20(), { value })).to.be.revertedWithCustomError(ctx.factory, "WrongValue");
      }
      await ctx.factory.connect(c).createToken(erc20(), { value: CREATION_FEE });
    });

    it("an unknown or disabled pair reverts; disabling only affects new launches", async () => {
      const ctx = await loadFixture(deployFixture);
      const unknown = await ethers.deployContract("MockERC20Decimals", ["X", "X", 18]);
      await expect(
        ctx.factory.connect(ctx.creators[0]).createToken(launchParams(await unknown.getAddress(), { firstBuy: 0n }), { value: CREATION_FEE }),
      ).to.be.revertedWithCustomError(ctx.factory, "PairNotEnabled");

      const l = await launch(ctx, NATIVE_SHAPE, { creator: ctx.creators[1] });
      await expect(ctx.factory.setPair(NATIVE, pairCfg(18, ETH_RANGE, false)))
        .to.emit(ctx.factory, "PairSet")
        .withArgs(NATIVE, anyValue);
      expect((await ctx.factory.pairConfig(NATIVE)).enabled).to.equal(false);
      await expect(
        ctx.factory.connect(ctx.creators[2]).createToken(launchParams(NATIVE, { firstBuy: 0n }), { value: CREATION_FEE }),
      ).to.be.revertedWithCustomError(ctx.factory, "PairNotEnabled");
      // The existing pool keeps trading.
      await time.increase(10);
      await buy(ctx, l, ctx.bob, E18 / 100n);
    });

    it("creator tax is capped at 300 bps", async () => {
      const ctx = await loadFixture(deployFixture);
      await expect(
        ctx.factory
          .connect(ctx.creators[0])
          .createToken(launchParams(NATIVE, { firstBuy: 0n, creatorTaxBps: 301 }), { value: CREATION_FEE }),
      ).to.be.revertedWithCustomError(ctx.factory, "CreatorTaxTooHigh");
      const l = await launch(ctx, NATIVE_SHAPE, { creator: ctx.creators[0], creatorTaxBps: 300 });
      expect((await ctx.hook.config(l.id)).creatorTaxBps).to.equal(300n);
    });

    it("the whitelist holds at most 10 distinct plain wallets (or EIP-7702 delegations)", async () => {
      const ctx = await loadFixture(deployFixture);
      const c = ctx.creators[0];
      const wallets = Array.from({ length: 11 }, () => ethers.Wallet.createRandom().address);
      const go = (whitelist: string[]) =>
        ctx.factory.connect(c).createToken(launchParams(NATIVE, { firstBuy: 0n, whitelist }), { value: CREATION_FEE });
      await expect(go(wallets)).to.be.revertedWithCustomError(ctx.factory, "WhitelistTooLong");
      await expect(go([wallets[0], wallets[1], wallets[0]]))
        .to.be.revertedWithCustomError(ctx.factory, "DuplicateWhitelistEntry")
        .withArgs(wallets[0]);
      await expect(go([wallets[0], ethers.ZeroAddress]))
        .to.be.revertedWithCustomError(ctx.factory, "InvalidWhitelistEntry")
        .withArgs(ethers.ZeroAddress);
      // Contracts are refused (a router, a token, the factory itself), and so are the allowlisted
      // routers even where they have no code (the default Universal Router addresses on this chain).
      for (const bad of [ctx.routerOkAddress, pairAddressOf(ctx, "high18"), ctx.factoryAddress, "0x8876789976dEcBfCbBbe364623C63652db8C0904"]) {
        await expect(go([wallets[0], bad]))
          .to.be.revertedWithCustomError(ctx.factory, "InvalidWhitelistEntry")
          .withArgs(ethers.getAddress(bad));
      }
      // Ten wallets, one of them an EIP-7702 delegated EOA, are accepted.
      const delegated = wallets[9];
      await networkHelpers.setCode(delegated, ethers.concat(["0xef0100", ctx.routerOkAddress]));
      const list = wallets.slice(0, 10);
      const l = await launch(ctx, NATIVE_SHAPE, { creator: c, firstBuy: 0n, whitelist: list });
      for (const w of list) expect(await ctx.hook.isWhitelisted(l.id, w)).to.equal(true);
    });

    it("a creator can launch once per hour", async () => {
      const ctx = await loadFixture(deployFixture);
      const c = ctx.creators[0];
      const l = await launch(ctx, NATIVE_SHAPE, { creator: c });
      expect(await ctx.factory.lastLaunchAt(c.address)).to.equal(BigInt(l.launchTs));
      await expect(ctx.factory.connect(c).createToken(launchParams(NATIVE, { firstBuy: 0n }), { value: CREATION_FEE }))
        .to.be.revertedWithCustomError(ctx.factory, "CooldownActive")
        .withArgs(l.launchTs + 3600);
      // Another creator is not affected.
      await launch(ctx, NATIVE_SHAPE, { creator: ctx.creators[1], firstBuy: 0n });
      await time.increaseTo(l.launchTs + 3600);
      await launch(ctx, NATIVE_SHAPE, { creator: c, firstBuy: 0n });
    });

    it("tickers are 1-12 ASCII letters or digits, unique regardless of case", async () => {
      const ctx = await loadFixture(deployFixture);
      await launch(ctx, NATIVE_SHAPE, { creator: ctx.creators[0], symbol: "Hood1" });
      expect(await ctx.factory.isTickerTaken("HOOD1")).to.equal(true);
      expect(await ctx.factory.isTickerTaken("HOOD2")).to.equal(false);
      const go = (creator: any, symbol: string) =>
        ctx.factory.connect(creator).createToken(launchParams(NATIVE, { firstBuy: 0n, symbol }), { value: CREATION_FEE });
      await expect(go(ctx.creators[1], "hood1")).to.be.revertedWithCustomError(ctx.factory, "TickerTaken");
      await expect(go(ctx.creators[1], "HOOD1")).to.be.revertedWithCustomError(ctx.factory, "TickerTaken");
      for (const bad of ["", "ABCDEFGHIJKLM", "AB-C", "AB C", "HÖÖD", "A​B"]) {
        await expect(go(ctx.creators[1], bad)).to.be.revertedWithCustomError(ctx.factory, "InvalidTicker");
      }
      await go(ctx.creators[1], "ABCDEFGHIJKL");
    });

    it("tickers taken on V1 are reserved, case-insensitively, using V1's exact hash", async () => {
      const ctx = await loadFixture(deployFixture);
      // V1 records keccak256(bytes(_toLower(symbol))), lower-casing A-Z only.
      const v1Hash = (t: string) => ethers.keccak256(ethers.toUtf8Bytes(t.toLowerCase()));
      await ctx.v1.setTaken(v1Hash("Pepe"), true);
      expect(await ctx.factory.isTickerTaken("PEPE")).to.equal(true);
      const go = (creator: any, symbol: string) =>
        ctx.factory.connect(creator).createToken(launchParams(NATIVE, { firstBuy: 0n, symbol }), { value: CREATION_FEE });
      for (const [i, t] of ["pepe", "PEPE", "Pepe", "pEpE"].entries()) {
        await expect(go(ctx.creators[i], t)).to.be.revertedWithCustomError(ctx.factory, "TickerTaken");
      }
      await go(ctx.creators[4], "PEPE2");
    });

    it("V1 generations are followed through previousFactory; a missing getter ends the walk, a real revert does not", async () => {
      const ctx = await loadFixture(deployFixture);
      const v1Hash = (t: string) => ethers.keccak256(ethers.toUtf8Bytes(t.toLowerCase()));
      const go = (creator: any, symbol: string) =>
        ctx.factory.connect(creator).createToken(launchParams(NATIVE, { firstBuy: 0n, symbol }), { value: CREATION_FEE });
      // newest (fixture) -> middle -> legacy (no previousFactory getter at all).
      const middle = await ethers.deployContract("MockV1Factory");
      const legacy = await ethers.deployContract("MockV1FactoryLegacy");
      await ctx.v1.setPreviousFactory(await middle.getAddress());
      await middle.setPreviousFactory(await legacy.getAddress());
      await middle.setTaken(v1Hash("MID"), true);
      await legacy.setTaken(v1Hash("OLD"), true);
      await expect(go(ctx.creators[0], "mid")).to.be.revertedWithCustomError(ctx.factory, "TickerTaken");
      await expect(go(ctx.creators[0], "Old")).to.be.revertedWithCustomError(ctx.factory, "TickerTaken");
      // The legacy generation has no previousFactory: the walk stops there and a free ticker launches.
      await go(ctx.creators[0], "FRESH");
      // A previousFactory that is an account with no code also ends the walk.
      await legacy.setTaken(v1Hash("OLD"), false);
      await middle.setPreviousFactory(ctx.alice.address);
      await go(ctx.creators[1], "FRESH2");
      // A cycle is cut by the hop cap.
      await middle.setPreviousFactory(ctx.v1Address);
      await go(ctx.creators[2], "FRESH3");
      // A generation whose lookup exists and reverts is not read as "not taken": the launch reverts.
      const broken = await ethers.deployContract("MockV1FactoryReverting");
      await middle.setPreviousFactory(await broken.getAddress());
      await expect(go(ctx.creators[3], "FRESH4")).to.be.revertedWithCustomError(broken, "Broken");
    });

    it("stealth mode: 0 to 60 minutes is accepted and emitted for the indexer, 61 reverts", async () => {
      const ctx = await loadFixture(deployFixture);
      expect(await ctx.factory.MAX_STEALTH_MINUTES()).to.equal(60n);
      for (const [i, minutes] of [0, 60].entries()) {
        const l = await launch(ctx, NATIVE_SHAPE, { creator: ctx.creators[i], stealthMinutes: minutes, firstBuy: 0n });
        expect(l.ev.args.stealthMinutes).to.equal(BigInt(minutes));
      }
      await expect(
        ctx.factory
          .connect(ctx.creators[2])
          .createToken(launchParams(NATIVE, { firstBuy: 0n, stealthMinutes: 61 }), { value: CREATION_FEE }),
      ).to.be.revertedWithCustomError(ctx.factory, "StealthTooLong");
    });

    it("a fee wallet that cannot receive ETH makes the launch revert", async () => {
      const ctx = await loadFixture(deployFixture);
      await ctx.escrow.setFeeWallet(ctx.hookAddress);
      await expect(
        ctx.factory.connect(ctx.creators[0]).createToken(launchParams(NATIVE, { firstBuy: 0n }), { value: CREATION_FEE }),
      ).to.be.revertedWithCustomError(ctx.factory, "FeeTransferFailed");
    });
  });

  describe("owner", () => {
    it("the creation fee is fixed at 0.0005 ether, with no setter", async () => {
      const ctx = await loadFixture(deployFixture);
      expect(ctx.factory.interface.getFunction("setCreationFee")).to.equal(null);
      const before = await ethers.provider.getBalance(ctx.feeWallet.address);
      await launch(ctx, NATIVE_SHAPE, { creator: ctx.creators[0] });
      await launch(ctx, ERC20_SHAPE, { creator: ctx.creators[1] });
      expect((await ethers.provider.getBalance(ctx.feeWallet.address)) - before).to.equal(2n * CREATION_FEE);
    });

    it("setPair is owner-only and only accepts a sane range for the pair's decimals", async () => {
      const ctx = await loadFixture(deployFixture);
      const low6 = pairAddressOf(ctx, "low6");
      await expect(ctx.factory.connect(ctx.alice).setPair(low6, pairCfg(6, USDG_RANGE))).to.be.revertedWithCustomError(
        ctx.factory,
        "OwnableUnauthorizedAccount",
      );
      const bad = [
        { ...pairCfg(6, USDG_RANGE), tickSpacing: 0 },
        { ...pairCfg(6, USDG_RANGE), tickSpacing: 32768 },
        { ...pairCfg(6, USDG_RANGE), tickLower: 243401, tickUpper: 404201 }, // not multiples of the spacing
        { ...pairCfg(6, USDG_RANGE), tickLower: 404200, tickUpper: 243400 }, // inverted
        { ...pairCfg(6, USDG_RANGE), tickUpper: 404400 }, // not V1's 160,800-tick width
        { ...pairCfg(6, { tickLower: 727000, tickUpper: 887800 }) }, // past MAX_TICK
        { ...pairCfg(6, { tickLower: -887800, tickUpper: -727000 }) }, // past MIN_TICK
        pairCfg(18, USDG_RANGE), // wrong decimals for this token
      ];
      for (const cfg of bad) {
        await expect(ctx.factory.setPair(low6, cfg)).to.be.revertedWithCustomError(ctx.factory, "InvalidPairConfig");
      }
      await expect(ctx.factory.setPair(NATIVE, pairCfg(6, ETH_RANGE))).to.be.revertedWithCustomError(ctx.factory, "InvalidPairConfig");
      // A disabled entry is stored as given; its range is never used.
      await ctx.factory.setPair(low6, { ...pairCfg(6, USDG_RANGE, false), tickSpacing: 0 });
      expect((await ctx.factory.pairConfig(low6)).enabled).to.equal(false);
    });

    it("re-pegging a pair's range only affects launches made afterwards", async () => {
      const ctx = await loadFixture(deployFixture);
      const first = await launch(ctx, NATIVE_SHAPE, { creator: ctx.creators[0], firstBuy: 0n });
      // Brief §5's tokenized-stock range, for the same $2.8k start FDV against a $250 18-decimal token.
      const STOCK = { tickLower: 22400, tickUpper: 183200 };
      await ctx.factory.setPair(NATIVE, pairCfg(18, STOCK));
      const cfg = await ctx.factory.pairConfig(NATIVE);
      expect([cfg.enabled, cfg.decimals, cfg.tickSpacing, cfg.tickLower, cfg.tickUpper]).to.deep.equal([true, 18n, 200n, 22400n, 183200n]);
      const second = await launch(ctx, { ...NATIVE_SHAPE, range: STOCK }, { creator: ctx.creators[1], firstBuy: 0n });
      expect(await getSqrtPrice(ethers, ctx.pm, second.id)).to.equal(await ctx.math.sqrtPriceAtTick(183200));
      expect(await positionLiquidity(ctx, second.id, ctx.factoryAddress, 22400, 183200)).to.be.greaterThan(0n);
      // The first launch is untouched.
      expect(await getSqrtPrice(ethers, ctx.pm, first.id)).to.equal(await ctx.math.sqrtPriceAtTick(206800));
      expect(await positionLiquidity(ctx, first.id, ctx.factoryAddress, 46000, 206800)).to.be.greaterThan(0n);
    });

    it("ownership cannot be renounced and transfers in two steps", async () => {
      const ctx = await loadFixture(deployFixture);
      await expect(ctx.factory.renounceOwnership()).to.be.revertedWithCustomError(ctx.factory, "RenounceDisabled");
      await ctx.factory.transferOwnership(ctx.bob.address);
      expect(await ctx.factory.owner()).to.equal(ctx.deployer.address);
      await ctx.factory.connect(ctx.bob).acceptOwnership();
      expect(await ctx.factory.owner()).to.equal(ctx.bob.address);
    });

    it("has no mutator beyond launching, setPair and Ownable2Step", async () => {
      const { factory } = await loadFixture(deployFixture);
      const mutators = factory.interface.fragments
        .filter((f: any) => f.type === "function" && f.stateMutability !== "view" && f.stateMutability !== "pure")
        .map((f: any) => f.name)
        .sort();
      expect(mutators).to.deep.equal(
        ["createToken", "unlockCallback", "setPair", "transferOwnership", "acceptOwnership"].sort(),
      );
    });
  });

  describe("TokenDeployerV2", () => {
    it("deploys only for the factory, which its deployer sets once", async () => {
      const ctx = await loadFixture(deployFixture);
      const info = launchParams(NATIVE, { firstBuy: 0n }).info;
      await expect(ctx.tokenDeployer.connect(ctx.outsider).deployToken("Copy", "COPY", info, ethers.id("salt"))).to.be.revertedWithCustomError(
        ctx.tokenDeployer,
        "NotFactory",
      );
      await expect(ctx.tokenDeployer.setFactory(ctx.alice.address)).to.be.revertedWithCustomError(ctx.tokenDeployer, "AlreadySet");
      const fresh = await ethers.deployContract("TokenDeployerV2");
      expect(await fresh.deployer()).to.equal(ctx.deployer.address);
      // Nothing can be deployed before the factory is set.
      await expect(fresh.deployToken("Copy", "COPY", info, ethers.ZeroHash)).to.be.revertedWithCustomError(fresh, "NotFactory");
      await expect(fresh.connect(ctx.outsider).setFactory(ctx.alice.address)).to.be.revertedWithCustomError(fresh, "NotDeployer");
      await expect(fresh.setFactory(ethers.ZeroAddress)).to.be.revertedWithCustomError(fresh, "ZeroAddress");
      await expect(fresh.setFactory(ctx.alice.address)).to.emit(fresh, "FactorySet").withArgs(ctx.alice.address);
      // The factory gets the whole supply.
      const token = await fresh.connect(ctx.alice).deployToken.staticCall("Copy", "COPY", info, ethers.ZeroHash);
      await fresh.connect(ctx.alice).deployToken("Copy", "COPY", info, ethers.ZeroHash);
      expect(await (await ethers.getContractAt("LaunchToken", token)).balanceOf(ctx.alice.address)).to.equal(TOTAL_SUPPLY);
    });

    it("a factory whose token deployer is not wired to it cannot launch", async () => {
      const ctx = await loadFixture(deployFixture);
      const unwired = await ethers.deployContract("TokenDeployerV2");
      const F = await ethers.getContractFactory("LaunchFactoryV2");
      const f2 = await F.deploy(ctx.pmAddress, ctx.hookAddress, ctx.escrowAddress, await unwired.getAddress(), ethers.ZeroAddress, ctx.deployer.address);
      await f2.setPair(NATIVE, pairCfg(18, ETH_RANGE));
      await expect(
        f2.connect(ctx.creators[0]).createToken(launchParams(NATIVE, { firstBuy: 0n }), { value: CREATION_FEE }),
      ).to.be.revertedWithCustomError(unwired, "NotFactory");
    });
  });

  describe("size and gas", () => {
    it("every contract fits, and the factory's initcode (with both implementations) fits", async () => {
      const rows: string[] = [];
      for (const name of ["LaunchFactoryV2", "TokenDeployerV2", "IgnitionXHook", "FeeEscrowV2", "StakingPoolV2", "CreatorVaultV2"]) {
        const a = await hre.artifacts.readArtifact(name);
        const runtime = (a.deployedBytecode.length - 2) / 2;
        const init = (a.bytecode.length - 2) / 2;
        rows.push(`${name}: runtime ${runtime} bytes, initcode ${init} bytes`);
        expect(runtime).to.be.lessThan(24_576);
        expect(init).to.be.lessThanOrEqual(49_152);
      }
      console.log("      " + rows.join("\n      "));
    });

    it("reports full-launch gas", async () => {
      const ctx = await loadFixture(deployFixture);
      const rows: string[] = [];
      const cases: [string, Shape, LaunchOpts][] = [
        ["native ETH, no first buy, stakers only", NATIVE_SHAPE, { firstBuy: 0n }],
        ["native ETH, first buy, stakers only", NATIVE_SHAPE, {}],
        ["native ETH, first buy, creator vault, 3% tax, 10 whitelisted", NATIVE_SHAPE, {
          baseDest: Dest.Creator, taxDest: Dest.Creator, creatorTaxBps: 300,
          whitelist: Array.from({ length: 10 }, () => ethers.Wallet.createRandom().address),
        }],
        ["18-decimal ERC-20, first buy, stakers only", ERC20_SHAPE, {}],
        ["6-decimal ERC-20, first buy, creator vault", SHAPES[4], { baseDest: Dest.Creator }],
      ];
      for (const [i, [name, shape, o]] of cases.entries()) {
        const l = await launch(ctx, shape, { ...o, creator: ctx.creators[i] });
        rows.push(`createToken, ${name}: ${l.receipt.gasUsed}`);
        expect(l.receipt.gasUsed).to.be.lessThan(4_000_000n);
      }
      console.log("      " + rows.join("\n      "));
    });
  });
});
