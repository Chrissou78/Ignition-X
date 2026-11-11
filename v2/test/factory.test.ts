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

// The range arithmetic, restated independently of LaunchFactoryV2 (Task 8): every range is V1's ETH
// range for the launched token as currency1, shifted by the pair's price in ETH as a reference V3 pool
// reports it, its lower tick floored to the spacing; mirrored when the token is currency0.
const ETH_TICK_LOWER = 46000;
const ETH_TICK_UPPER = 206800;
const RANGE_WIDTH = 160800;
const SPACING = 200;
const TWAP_WINDOW = 1800n;
const LOG_TICK = Math.log(1.0001);

/// log_1.0001 of a price: the (unfloored) V3 tick at which a pool quotes it.
const ticksOf = (price: number) => Math.log(price) / LOG_TICK;
/// Floor toward negative infinity onto a multiple of `spacing`.
const floorTo = (tick: number, spacing: number) => Math.floor(tick / spacing) * spacing;
/// The tick a {pair, WETH} V3 pool reports when one raw pair unit is worth `weiPerPairRaw` wei: the pool
/// prices token1 in raw token0 units, and its ticks are floored.
const oracleTickFor = (weiPerPairRaw: number, pairIsToken0: boolean) =>
  Math.floor(ticksOf(pairIsToken0 ? weiPerPairRaw : 1 / weiPerPairRaw));
/// The range for the launched token as currency1, from the reference pool's mean tick.
function expectedRange(meanTick: number, pairIsToken0: boolean, spacing = SPACING) {
  const weiPerPairRawTicks = pairIsToken0 ? meanTick : -meanTick;
  const tickLower = floorTo(ETH_TICK_LOWER + weiPerPairRawTicks, spacing);
  return { tickLower, tickUpper: tickLower + RANGE_WIDTH };
}

// The fixture's reference prices, at ETH = $2,652. A 6-decimal $1 pair (USDG-like) is worth
// 1e18 / 2652 / 1e6 wei per raw unit, 197,489.4 ticks above one wei; an 8-decimal pair at $110,000
// (cbBTC-like) is worth 110000 / 2652 * 1e10 wei per raw unit. The 18-decimal pairs are worth exactly
// one ETH, so their range is the ETH range itself.
const ETH_USD = 2652;
const WEI_PER_RAW = {
  pair18: 1,
  pair6: 1e18 / ETH_USD / 1e6,
  pair8: (110_000 / ETH_USD) * 1e10,
};
const ETH_RANGE = { tickLower: ETH_TICK_LOWER, tickUpper: ETH_TICK_UPPER };

// Pair tokens are placed at fixed addresses (by copying a deployed mock's runtime code there), so the
// launched token's CREATE2 address always sorts after a LOW pair and before a HIGH one: both pool
// orientations are tested deterministically. The mock WETH is deployed normally, so its address falls
// between the two: a LOW pair is token0 of its reference pool and a HIGH pair is token1, and both
// reference-pool orientations are exercised too (the other two combinations are in "TWAP ranges").
const PAIR_ADDRESSES = {
  low18: "0x00000000000000000000000000000000000a0018",
  high18: "0xfffffffffffffffffffffffffffffffffff00018",
  low6: "0x00000000000000000000000000000000000a0006",
  high6: "0xfffffffffffffffffffffffffffffffffff00006",
  low8: "0x00000000000000000000000000000000000a0008",
  high8: "0xfffffffffffffffffffffffffffffffffff00008",
} as const;
type PairName = "native" | keyof typeof PAIR_ADDRESSES;
const PAIR_DECIMALS: Record<keyof typeof PAIR_ADDRESSES, number> = { low18: 18, high18: 18, low6: 6, high6: 6, low8: 8, high8: 8 };
const isLow = (name: string) => name.startsWith("low");
const weiPerRawOf = (name: keyof typeof PAIR_ADDRESSES) => WEI_PER_RAW[`pair${PAIR_DECIMALS[name]}` as keyof typeof WEI_PER_RAW];
/// The mean tick each fixture reference pool reports.
const MEAN_TICK = Object.fromEntries(
  Object.keys(PAIR_ADDRESSES).map((n) => [n, oracleTickFor(weiPerRawOf(n as any), isLow(n))]),
) as Record<keyof typeof PAIR_ADDRESSES, number>;
const RANGE_OF = (n: keyof typeof PAIR_ADDRESSES) => expectedRange(MEAN_TICK[n], isLow(n));
// The minimum in-range liquidity the fixture requires of every reference pool, and what each has.
const MIN_ORACLE_LIQUIDITY = 10n ** 18n;
const ORACLE_LIQUIDITY = 10n ** 20n;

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
  { name: "6-decimal pair, token is currency1", pair: "low6", decimals: 6, tokenIsCurrency0: false, range: RANGE_OF("low6"), firstBuy: 270n * E6, buy: 27n * E6 },
  { name: "6-decimal pair, token is currency0", pair: "high6", decimals: 6, tokenIsCurrency0: true, range: RANGE_OF("high6"), firstBuy: 270n * E6, buy: 27n * E6 },
  // 0.1 ETH is about 0.0024 of a $110k BTC, i.e. 240,000 of its 8-decimal units.
  { name: "8-decimal pair, token is currency1", pair: "low8", decimals: 8, tokenIsCurrency0: false, range: RANGE_OF("low8"), firstBuy: 240_000n, buy: 24_000n },
  { name: "8-decimal pair, token is currency0", pair: "high8", decimals: 8, tokenIsCurrency0: true, range: RANGE_OF("high8"), firstBuy: 240_000n, buy: 24_000n },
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

/// The PairConfig of a non-native pair priced by `oraclePool`.
function pairCfg(decimals: number, oraclePool: string, enabled = true, minOracleLiquidity = MIN_ORACLE_LIQUIDITY) {
  return { enabled, decimals, tickSpacing: SPACING, oraclePool, minOracleLiquidity };
}

/// Native ETH's PairConfig: no oracle, the constant ETH range.
function nativeCfg(enabled = true) {
  return { enabled, decimals: 18, tickSpacing: SPACING, oraclePool: ethers.ZeroAddress, minOracleLiquidity: 0n };
}

/// A mock V3 pool of {a, b}, registered with the mock V3 factory under its fee tier, as every genuine
/// reference pool is.
async function newOracle(v3: any, a: string, b: string, liquidity: bigint = ORACLE_LIQUIDITY) {
  const oracle = await ethers.deployContract("MockV3OraclePool", [a, b, liquidity]);
  await v3.setPool(a, b, await oracle.fee(), await oracle.getAddress());
  return oracle;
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
  // The chain's wrapped native token, which every non-native pair is priced against, and the V3 factory
  // whose pools alone may price a pair.
  const weth = await ethers.deployContract("MockERC20Decimals", ["Wrapped Ether", "WETH", 18]);
  const wethAddress = await weth.getAddress();
  const v3 = await ethers.deployContract("MockV3Factory");
  const v3Address = await v3.getAddress();
  const factory = await ethers.deployContract("LaunchFactoryV2", [
    v4.pmAddress,
    hookAddress,
    escrowAddress,
    tokenDeployerAddress,
    wethAddress,
    v3Address,
    v1Address,
    deployer.address,
    CREATION_FEE,
    46_000,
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

  // Each non-native pair at its fixed address, with its own reference pool against WETH reporting the
  // pair's fixture price as its 30-minute mean tick.
  const pairs: Record<string, any> = {};
  const oracles: Record<string, any> = {};
  await factory.setPair(NATIVE, nativeCfg());
  for (const name of Object.keys(PAIR_ADDRESSES) as (keyof typeof PAIR_ADDRESSES)[]) {
    const template = await ethers.deployContract("MockERC20Decimals", ["Pair", "PAIR", PAIR_DECIMALS[name]]);
    const addr = ethers.getAddress(PAIR_ADDRESSES[name]);
    await networkHelpers.setCode(addr, await ethers.provider.getCode(await template.getAddress()));
    pairs[name] = await ethers.getContractAt("MockERC20Decimals", addr);
    const oracle = await newOracle(v3, addr, wethAddress);
    expect(await oracle.token0()).to.equal(isLow(name) ? addr : wethAddress);
    await oracle.setMeanTick(MEAN_TICK[name]);
    oracles[name] = oracle;
    await factory.setPair(addr, pairCfg(PAIR_DECIMALS[name], await oracle.getAddress()));
  }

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
    weth,
    wethAddress,
    v3,
    v3Address,
    factory,
    factoryAddress,
    math,
    routerOk,
    routerOkAddress,
    pairs,
    oracles,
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
      expect(await ctx.factory.weth()).to.equal(ctx.wethAddress);
      expect(await ctx.factory.v3Factory()).to.equal(ctx.v3Address);
      // The range arithmetic is constants only.
      expect(await ctx.factory.ETH_TICK_LOWER()).to.equal(BigInt(ETH_TICK_LOWER));
      expect(await ctx.factory.ETH_TICK_UPPER()).to.equal(BigInt(ETH_TICK_UPPER));
      expect(await ctx.factory.RANGE_WIDTH()).to.equal(BigInt(RANGE_WIDTH));
      expect(await ctx.factory.TWAP_WINDOW()).to.equal(TWAP_WINDOW);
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
      await expect(staking.initialize(ctx.alice.address, NATIVE, ethers.ZeroHash)).to.be.revertedWithCustomError(staking, "NotFactory");
    });

    it("refuses an escrow wired to another hook or PoolManager", async () => {
      const ctx = await loadFixture(deployFixture);
      const otherHook = await deployHook(ethers, ctx.pmAddress, ctx.deployer.address);
      const F = await ethers.getContractFactory("LaunchFactoryV2");
      await expect(
        F.deploy(ctx.pmAddress, await otherHook.getAddress(), ctx.escrowAddress, ctx.tokenDeployerAddress, ctx.wethAddress, ctx.v3Address, ctx.v1Address, ctx.deployer.address, CREATION_FEE, 46_000),
      ).to.be.revertedWithCustomError(F, "BadWiring");
      const otherPm = await ethers.deployContract("PoolManager", [ctx.deployer.address]);
      await expect(
        F.deploy(await otherPm.getAddress(), ctx.hookAddress, ctx.escrowAddress, ctx.tokenDeployerAddress, ctx.wethAddress, ctx.v3Address, ctx.v1Address, ctx.deployer.address, CREATION_FEE, 46_000),
      ).to.be.revertedWithCustomError(F, "BadWiring");
      await expect(
        F.deploy(ctx.pmAddress, ctx.hookAddress, ctx.escrowAddress, ethers.ZeroAddress, ctx.wethAddress, ctx.v3Address, ctx.v1Address, ctx.deployer.address, CREATION_FEE, 46_000),
      ).to.be.revertedWithCustomError(F, "ZeroAddress");
      // Every non-native pair is priced against WETH, through a pool of the V3 factory, so neither can be
      // left out.
      await expect(
        F.deploy(ctx.pmAddress, ctx.hookAddress, ctx.escrowAddress, ctx.tokenDeployerAddress, ctx.wethAddress, ethers.ZeroAddress, ctx.v1Address, ctx.deployer.address, CREATION_FEE, 46_000),
      ).to.be.revertedWithCustomError(F, "ZeroAddress");
      await expect(
        F.deploy(ctx.pmAddress, ctx.hookAddress, ctx.escrowAddress, ctx.tokenDeployerAddress, ethers.ZeroAddress, ctx.v3Address, ctx.v1Address, ctx.deployer.address, CREATION_FEE, 46_000),
      ).to.be.revertedWithCustomError(F, "ZeroAddress");
      // A chain without V1 passes no V1 factory.
      const noV1 = await F.deploy(ctx.pmAddress, ctx.hookAddress, ctx.escrowAddress, ctx.tokenDeployerAddress, ctx.wethAddress, ctx.v3Address, ethers.ZeroAddress, ctx.deployer.address, CREATION_FEE, 46_000);
      expect(await noV1.v1Factory()).to.equal(ethers.ZeroAddress);
    });

    it("takes its native settings from the constructor, and refuses ones a launch could not use", async () => {
      const ctx = await loadFixture(deployFixture);
      // Robinhood Chain's settings reproduce the former constants exactly.
      expect(await ctx.factory.CREATION_FEE()).to.equal(E18 / 2000n);
      expect(await ctx.factory.creationFee()).to.equal(E18 / 2000n);
      expect(await ctx.factory.ETH_TICK_LOWER()).to.equal(46_000n);
      expect(await ctx.factory.ETH_TICK_UPPER()).to.equal(206_800n);
      const F = await ethers.getContractFactory("LaunchFactoryV2");
      const args = (fee: bigint, lower: number) =>
        [ctx.pmAddress, ctx.hookAddress, ctx.escrowAddress, ctx.tokenDeployerAddress, ctx.wethAddress, ctx.v3Address, ethers.ZeroAddress, ctx.deployer.address, fee, lower] as const;
      // A chain whose native is worth less than ETH (HYPE at ~0.0344 ETH: log_1.0001 of it is about -33,700
      // ticks) starts its range lower, so a launch starts at the same money.
      const hype = await F.deploy(...args(15n * 10n ** 15n, 12_200));
      expect(await hype.CREATION_FEE()).to.equal(15n * 10n ** 15n);
      expect(await hype.ETH_TICK_LOWER()).to.equal(12_200n);
      expect(await hype.ETH_TICK_UPPER()).to.equal(12_200n + 160_800n);
      await hype.setPair(NATIVE, nativeCfg());
      const [lower, upper, mean] = await hype.previewRange(NATIVE);
      expect([lower, upper, mean]).to.deep.equal([12_200n, 173_000n, 0n]);
      // A free launch, a lower tick off the native spacing, or a range outside the PoolManager's ticks.
      await expect(F.deploy(...args(0n, 46_000))).to.be.revertedWithCustomError(F, "InvalidNativeSettings");
      await expect(F.deploy(...args(CREATION_FEE, 46_100))).to.be.revertedWithCustomError(F, "InvalidNativeSettings");
      // MAX_TICK is 887,272: an upper tick of 887,400 is past it, 887,200 is not; MIN_TICK likewise for the lower.
      await expect(F.deploy(...args(CREATION_FEE, 887_400 - 160_800))).to.be.revertedWithCustomError(F, "InvalidNativeSettings");
      await F.deploy(...args(CREATION_FEE, 887_200 - 160_800));
      await expect(F.deploy(...args(CREATION_FEE, -887_400))).to.be.revertedWithCustomError(F, "InvalidNativeSettings");
      await F.deploy(...args(CREATION_FEE, -887_200));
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
        ctx.wethAddress,
        ctx.v3Address,
        ethers.ZeroAddress,
        ctx.deployer.address,
        CREATION_FEE,
        46_000,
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
        // A few thousand wei at ETH's ticks, and under 2e9 wei whenever the token is currency1
        // (getLiquidityForAmount1 rounds finely at any price): within 1e-15 of the supply. Only with the
        // token as currency0 against a non-ETH pair does getLiquidityForAmount0's rounding grow: ~3e10
        // wei at a 6-decimal pair's mirrored ticks (very small sqrt prices) and ~1e15 wei at an 8-decimal
        // $110k pair's (its intermediate sqrtA * sqrtB / 2^96 is only ~6e11), ~1e-12 of the supply,
        // burned. Only those shapes get the looser bound.
        const dustBound = l.tokenIsCurrency0 && !l.native ? TOTAL_SUPPLY / 10n ** 11n : TOTAL_SUPPLY / 10n ** 15n;
        expect(dust).to.be.lessThan(dustBound);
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
        // It also carries the position's range as the PoolManager stores it (mirrored for a currency0
        // token) and the reference pool's mean tick (0 for native ETH).
        expect([Number(l.ev.args.tickLower), Number(l.ev.args.tickUpper)]).to.deep.equal([l.range.tickLower, l.range.tickUpper]);
        expect(Number(l.ev.args.meanTick)).to.equal(shape.pair === "native" ? 0 : MEAN_TICK[shape.pair]);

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

    for (const shape of [NATIVE_SHAPE, SHAPES[2], SHAPES[3], SHAPES[6]]) {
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
          // An 18-decimal pair worth exactly one ETH: the ETH range, mirrored for a currency0 token.
          -ETH_TICK_UPPER,
          -ETH_TICK_LOWER,
          0,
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
        // The pool knows its launch's pool id, which it names to the escrow when it harvests.
        expect(await staking.poolId()).to.equal(l.id);
        await expect(staking.initialize(l.tokenAddress, l.pairAddress, l.id)).to.be.revertedWithCustomError(staking, "NotFactory");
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
      // The creator stakes. Staking first harvests: the first buy's base-destination share accrued
      // while nothing was staked, so it goes on to the fee wallet, not to the new stake.
      const staking = await ethers.getContractAt("StakingPoolV2", l.stakingPool);
      await l.token.connect(l.creator).approve(l.stakingPool, ethers.MaxUint256);
      const firstBuyBase = await ctx.hook.owed(l.id, Bucket.BaseDest);
      expect(firstBuyBase).to.be.greaterThan(0n);
      await expect(staking.connect(l.creator).stake(10n ** 18n))
        .to.emit(staking, "RewardSentToPlatform")
        .withArgs(ctx.feeWallet.address, firstBuyBase + (await ctx.hook.owed(l.id, Bucket.Tax)));
      expect(await ctx.hook.owed(l.id, Bucket.BaseDest)).to.equal(0n);
      // Fees accrued while staked are paid to the pool.
      await buy(ctx, l, ctx.bob, E18 / 100n);
      const owedBase = await ctx.hook.owed(l.id, Bucket.BaseDest);
      expect(owedBase).to.be.greaterThan(0n);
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
      await expect(ctx.factory.setPair(NATIVE, nativeCfg(false)))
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

    it("a V1 lookup that runs out of gas is not read as \"not taken\": V1LookupOutOfGas", async () => {
      const ctx = await loadFixture(deployFixture);
      // Its empty revert looks like a missing function, but it used up the gas it was given, so it may
      // just as well have been a lookup that would have said "taken".
      const burner = await ethers.deployContract("MockV1FactoryGasBurner");
      await ctx.v1.setPreviousFactory(await burner.getAddress());
      await expect(
        ctx.factory.connect(ctx.creators[0]).createToken(launchParams(NATIVE, { firstBuy: 0n, symbol: "BURN" }), {
          value: CREATION_FEE,
          gasLimit: 5_000_000n,
        }),
      ).to.be.revertedWithCustomError(ctx.factory, "V1LookupOutOfGas");
      await expect(ctx.factory.isTickerTaken("BURN", { gasLimit: 5_000_000n })).to.be.revertedWithCustomError(
        ctx.factory,
        "V1LookupOutOfGas",
      );
      // Nothing was launched or reserved, and with the generation gone from the walk the ticker is free.
      await ctx.v1.setPreviousFactory(ethers.ZeroAddress);
      expect(await ctx.factory.tickerOwner(ethers.keccak256(ethers.toUtf8Bytes("burn")))).to.equal(ethers.ZeroAddress);
      expect(await ctx.factory.isTickerTaken("BURN")).to.equal(false);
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

    it("setPair is owner-only and only accepts a usable spacing, the real decimals and a {pair, WETH} reference pool", async () => {
      const ctx = await loadFixture(deployFixture);
      const low6 = pairAddressOf(ctx, "low6");
      const oracle6 = await ctx.oracles.low6.getAddress();
      await expect(ctx.factory.connect(ctx.alice).setPair(low6, pairCfg(6, oracle6))).to.be.revertedWithCustomError(
        ctx.factory,
        "OwnableUnauthorizedAccount",
      );
      // Reference pools that are not exactly {pair, WETH}: the pair against another token, WETH against
      // another token, another pair's pool, the pair against itself, and WETH against itself.
      const other = await ethers.deployContract("MockERC20Decimals", ["Other", "OTH", 18]);
      const otherAddress = await other.getAddress();
      // Each is a genuine pool of the V3 factory, so only its tokens are wrong.
      const notPair = async (a: string, b: string) => (await newOracle(ctx.v3, a, b)).getAddress();
      const wrongPools = [
        await notPair(low6, otherAddress),
        await notPair(ctx.wethAddress, otherAddress),
        await ctx.oracles.high6.getAddress(),
        await notPair(low6, low6),
        await notPair(ctx.wethAddress, ctx.wethAddress),
      ];
      const bad = [
        { ...pairCfg(6, oracle6), tickSpacing: 0 },
        { ...pairCfg(6, oracle6), tickSpacing: 32768 },
        { ...pairCfg(6, oracle6), tickSpacing: 7 }, // does not divide V1's 160,800-tick width
        pairCfg(18, oracle6), // wrong decimals for this token
        pairCfg(6, ethers.ZeroAddress), // a non-native pair without a reference pool
        pairCfg(6, ctx.alice.address), // a reference "pool" with no code
        pairCfg(6, oracle6, true, 0n), // no minimum liquidity: a drained pool would still be trusted
        ...wrongPools.map((p) => pairCfg(6, p)),
      ];
      for (const cfg of bad) {
        await expect(ctx.factory.setPair(low6, cfg)).to.be.revertedWithCustomError(ctx.factory, "InvalidPairConfig");
      }
      // Native ETH: no oracle and no minimum (it uses the constant ETH range), 18 decimals, and a spacing
      // that also divides ETH_TICK_LOWER. 3 divides the width but not 46,000.
      for (const cfg of [
        { ...nativeCfg(), oraclePool: oracle6 },
        { ...nativeCfg(), minOracleLiquidity: 1n },
        { ...nativeCfg(), decimals: 6 },
        { ...nativeCfg(), tickSpacing: 3 },
        { ...nativeCfg(), tickSpacing: 7 },
      ]) {
        await expect(ctx.factory.setPair(NATIVE, cfg)).to.be.revertedWithCustomError(ctx.factory, "InvalidPairConfig");
      }
      // A pool whose tokens are listed in the reverse order is the same {pair, WETH} pool.
      const reversed = await newOracle(ctx.v3, low6, ctx.wethAddress);
      await reversed.setTokens(ctx.wethAddress, low6);
      await ctx.factory.setPair(low6, pairCfg(6, await reversed.getAddress()));
      // A disabled entry is stored as given; nothing in it is used.
      await ctx.factory.setPair(low6, { ...pairCfg(6, ethers.ZeroAddress, false, 0n), tickSpacing: 0 });
      expect((await ctx.factory.pairConfig(low6)).enabled).to.equal(false);
      await expect(ctx.factory.previewRange(low6)).to.be.revertedWithCustomError(ctx.factory, "PairNotEnabled");
    });

    it("setPair refuses a look-alike reference pool: only the V3 factory's own pool for {pair, WETH} and its fee tier", async () => {
      const ctx = await loadFixture(deployFixture);
      const low6 = pairAddressOf(ctx, "low6");
      // A contract that answers token0/token1 with exactly the pair and WETH, and whatever prices its
      // author likes, but that the V3 factory never deployed.
      const fake = await ethers.deployContract("MockV3OraclePool", [low6, ctx.wethAddress, ORACLE_LIQUIDITY]);
      await fake.setMeanTick(0);
      expect([await fake.token0(), await fake.token1()].sort()).to.deep.equal([low6, ctx.wethAddress].sort());
      await expect(ctx.factory.setPair(low6, pairCfg(6, await fake.getAddress()))).to.be.revertedWithCustomError(
        ctx.factory,
        "InvalidPairConfig",
      );
      // Registered by the factory, but under another fee tier than the one it reports: the factory's pool
      // for its reported tier is not this contract.
      const wrongTier = await newOracle(ctx.v3, low6, ctx.wethAddress);
      await wrongTier.setFee(500);
      await expect(ctx.factory.setPair(low6, pairCfg(6, await wrongTier.getAddress()))).to.be.revertedWithCustomError(
        ctx.factory,
        "InvalidPairConfig",
      );
      // A pool the factory once listed for the pair and WETH, now superseded at that tier by another.
      const superseded = await newOracle(ctx.v3, low6, ctx.wethAddress);
      await newOracle(ctx.v3, low6, ctx.wethAddress);
      await expect(ctx.factory.setPair(low6, pairCfg(6, await superseded.getAddress()))).to.be.revertedWithCustomError(
        ctx.factory,
        "InvalidPairConfig",
      );
      // The factory's own pool at another tier is accepted, and the pair's config is unchanged by the refusals.
      expect((await ctx.factory.pairConfig(low6)).oraclePool).to.equal(await ctx.oracles.low6.getAddress());
      const tier500 = await ethers.deployContract("MockV3OraclePool", [low6, ctx.wethAddress, ORACLE_LIQUIDITY]);
      await tier500.setFee(500);
      await ctx.v3.setPool(low6, ctx.wethAddress, 500, await tier500.getAddress());
      await ctx.factory.setPair(low6, pairCfg(6, await tier500.getAddress()));
      expect((await ctx.factory.pairConfig(low6)).oraclePool).to.equal(await tier500.getAddress());
    });

    it("pointing a pair at another reference pool, or its price moving, only affects launches made afterwards", async () => {
      const ctx = await loadFixture(deployFixture);
      const low6 = pairAddressOf(ctx, "low6");
      const first = await launch(ctx, SHAPES[3], { creator: ctx.creators[0], firstBuy: 0n });
      expect(first.range).to.deep.equal(oriented(RANGE_OF("low6"), false));

      // ETH falls from $2,652 to $2,000: USDG is worth more ETH, so the next launch's range sits higher.
      const moved = oracleTickFor(1e18 / 2000 / 1e6, true);
      await ctx.oracles.low6.setMeanTick(moved);
      const second = await launch(ctx, { ...SHAPES[3], range: expectedRange(moved, true) }, { creator: ctx.creators[1], firstBuy: 0n });
      expect(second.range.tickUpper).to.be.greaterThan(first.range.tickUpper);
      expect(await getSqrtPrice(ethers, ctx.pm, second.id)).to.equal(await ctx.math.sqrtPriceAtTick(second.range.initTick));
      expect(await positionLiquidity(ctx, second.id, ctx.factoryAddress, second.range.tickLower, second.range.tickUpper)).to.be.greaterThan(0n);

      // The owner re-points the pair to another pool, here one listing WETH first, at a third price.
      const replacement = await newOracle(ctx.v3, low6, ctx.wethAddress);
      await replacement.setTokens(ctx.wethAddress, low6);
      const third = oracleTickFor(1e18 / 3500 / 1e6, false);
      await replacement.setMeanTick(third);
      await ctx.factory.setPair(low6, pairCfg(6, await replacement.getAddress()));
      expect((await ctx.factory.pairConfig(low6)).oraclePool).to.equal(await replacement.getAddress());
      const l3 = await launch(ctx, { ...SHAPES[3], range: expectedRange(third, false) }, { creator: ctx.creators[2], firstBuy: 0n });
      expect(Number(l3.ev.args.meanTick)).to.equal(third);
      expect(await positionLiquidity(ctx, l3.id, ctx.factoryAddress, l3.range.tickLower, l3.range.tickUpper)).to.be.greaterThan(0n);

      // The earlier pools are untouched.
      expect(await getSqrtPrice(ethers, ctx.pm, first.id)).to.equal(await ctx.math.sqrtPriceAtTick(first.range.initTick));
      expect(await positionLiquidity(ctx, first.id, ctx.factoryAddress, first.range.tickLower, first.range.tickUpper)).to.be.greaterThan(0n);
      expect(await getSqrtPrice(ethers, ctx.pm, second.id)).to.equal(await ctx.math.sqrtPriceAtTick(second.range.initTick));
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
      const f2 = await F.deploy(ctx.pmAddress, ctx.hookAddress, ctx.escrowAddress, await unwired.getAddress(), ctx.wethAddress, ctx.v3Address, ethers.ZeroAddress, ctx.deployer.address, CREATION_FEE, 46_000);
      await f2.setPair(NATIVE, nativeCfg());
      await expect(
        f2.connect(ctx.creators[0]).createToken(launchParams(NATIVE, { firstBuy: 0n }), { value: CREATION_FEE }),
      ).to.be.revertedWithCustomError(unwired, "NotFactory");
    });
  });

  describe("TWAP ranges", () => {
    /// Every storage word an ETH launch writes to its pool in the PoolManager: slot0, both fee growths
    /// and the liquidity; both ticks' three words; the two tick-bitmap words; and the factory's position
    /// (StateLibrary layout: pools at slot 6; in a pool, ticks at offset 4, the bitmap at 5, positions
    /// at 6).
    async function ethPoolWords(ctx: Ctx, id: string): Promise<string[]> {
      const coder = ethers.AbiCoder.defaultAbiCoder();
      const stateSlot = BigInt(ethers.keccak256(ethers.concat([id, ethers.toBeHex(6, 32)])));
      const read = async (slot: bigint | string) => ctx.pm.getFunction("extsload(bytes32)")(ethers.toBeHex(BigInt(slot), 32));
      const words: string[] = [];
      for (let k = 0n; k < 4n; k++) words.push(await read(stateSlot + k));
      for (const t of [ETH_TICK_LOWER, ETH_TICK_UPPER]) {
        const base = BigInt(ethers.keccak256(coder.encode(["int24", "uint256"], [t, stateSlot + 4n])));
        for (let k = 0n; k < 3n; k++) words.push(await read(base + k));
      }
      for (const t of [ETH_TICK_LOWER, ETH_TICK_UPPER]) {
        words.push(await read(ethers.keccak256(coder.encode(["int16", "uint256"], [(t / SPACING) >> 8, stateSlot + 5n]))));
      }
      const positionKey = ethers.solidityPackedKeccak256(
        ["address", "int24", "int24", "bytes32"],
        [ctx.factoryAddress, ETH_TICK_LOWER, ETH_TICK_UPPER, ethers.ZeroHash],
      );
      const base = BigInt(ethers.keccak256(coder.encode(["bytes32", "uint256"], [positionKey, stateSlot + 6n])));
      for (let k = 0n; k < 3n; k++) words.push(await read(base + k));
      return words;
    }

    // Captured from the factory as it was before Task 8 (stored ETH range [46000, 206800], spacing 200),
    // launching on native ETH without and with a 0.1 ETH first buy (no creator tax).
    const Z = "0x" + "0".repeat(64);
    const GOLDEN_TICKS = [
      "0x00000000000006d93bed1f923af4a8d200000000000006d93bed1f923af4a8d2", Z, Z, // tick 46000
      "0xfffffffffffff926c412e06dc50b572e00000000000006d93bed1f923af4a8d2", Z, Z, // tick 206800
      "0x0000004000000000000000000000000000000000000000000000000000000000", // bitmap word of 46000
      "0x0000000000000000000000000000000000000000000000000000000000000400", // bitmap word of 206800
      "0x0000000000000000000000000000000000000000000006d93bed1f923af4a8d2", Z, Z, // the position
    ];
    const GOLDEN = {
      noBuy: ["0x0000000000000000000327d000000000000078d20941296ba4b9ce11b9ddcee8", Z, Z, Z, ...GOLDEN_TICKS],
      firstBuy: [
        "0x0000000000000000000320be0000000000006e5ee0d035b7acf47d7d07e999da", Z, Z,
        "0x0000000000000000000000000000000000000000000006d93bed1f923af4a8d2",
        ...GOLDEN_TICKS,
      ],
      firstBuyOut: 86518515941019725007009016n,
      supply: 999999999999999999999994558n,
    };

    it("an ETH launch is unchanged: the same pool state, word for word, as before ranges came from an oracle", async () => {
      const ctx = await loadFixture(deployFixture);
      const none = await launch(ctx, NATIVE_SHAPE, { creator: ctx.creators[0], firstBuy: 0n });
      expect(await ethPoolWords(ctx, none.id)).to.deep.equal(GOLDEN.noBuy);
      expect(await none.token.totalSupply()).to.equal(GOLDEN.supply);
      const bought = await launch(ctx, NATIVE_SHAPE, { creator: ctx.creators[1], firstBuy: E18 / 10n });
      expect(await ethPoolWords(ctx, bought.id)).to.deep.equal(GOLDEN.firstBuy);
      expect(bought.ev.args.firstBuyTokensOut).to.equal(GOLDEN.firstBuyOut);
      expect(await bought.token.totalSupply()).to.equal(GOLDEN.supply);
      expect([bought.ev.args.tickLower, bought.ev.args.tickUpper, bought.ev.args.meanTick]).to.deep.equal([46000n, 206800n, 0n]);
      expect(await ctx.factory.previewRange(NATIVE)).to.deep.equal([46000n, 206800n, 0n]);
    });

    /// The price at which a launch starts, in wei per raw unit of the launched token, from the pool's own
    /// slot0 and the reference pool's price of the pair (wei per raw pair unit, as the oracle tick says).
    async function startWeiPerToken(ctx: Ctx, l: Launch, weiPerPairRaw: number) {
      const sqrt = Number(await getSqrtPrice(ethers, ctx.pm, l.id)) / 2 ** 96;
      const price = sqrt * sqrt; // currency1 per currency0, raw
      // Token as currency1: price is tokens per pair unit. Token as currency0: pair units per token.
      return l.tokenIsCurrency0 ? price * weiPerPairRaw : weiPerPairRaw / price;
    }

    // Brief Step 5: a USDG-like (6-decimal) and a cbBTC-like (8-decimal) pair, the launched token on each
    // side of the pool, and the pair on each side of its reference pool.
    for (const [label, pairName] of [
      ["6-decimal (USDG-like), token is currency1", "low6"],
      ["6-decimal (USDG-like), token is currency0", "high6"],
      ["8-decimal (cbBTC-like), token is currency1", "low8"],
      ["8-decimal (cbBTC-like), token is currency0", "high8"],
    ] as const) {
      for (const pairIsToken0 of [true, false]) {
        it(`${label}, pair is token${pairIsToken0 ? 0 : 1} of its reference pool: the expected ticks, and the ETH launch's start price`, async () => {
          const ctx = await loadFixture(deployFixture);
          const pairAddress = pairAddressOf(ctx, pairName);
          const weiPerPairRaw = weiPerRawOf(pairName);
          // The fixture's pools list the pair the way a real V3 pool would (by address); the other order
          // is set explicitly, since the factory must follow token0() rather than assume an order.
          const oracle = ctx.oracles[pairName];
          if ((await oracle.token0() === pairAddress) !== pairIsToken0) await oracle.setTokens(await oracle.token1(), await oracle.token0());
          const meanTick = oracleTickFor(weiPerPairRaw, pairIsToken0);
          await oracle.setMeanTick(meanTick);

          const want = expectedRange(meanTick, pairIsToken0);
          expect(await ctx.factory.previewRange(pairAddress)).to.deep.equal([BigInt(want.tickLower), BigInt(want.tickUpper), BigInt(meanTick)]);
          const shape = SHAPES.find((s) => s.pair === pairName)!;
          const l = await launch(ctx, { ...shape, range: want }, { creator: ctx.creators[0], firstBuy: 0n });
          const placed = oriented(want, l.tokenIsCurrency0);
          expect([Number(l.ev.args.tickLower), Number(l.ev.args.tickUpper), Number(l.ev.args.meanTick)]).to.deep.equal([
            placed.tickLower,
            placed.tickUpper,
            meanTick,
          ]);
          expect(await positionLiquidity(ctx, l.id, ctx.factoryAddress, placed.tickLower, placed.tickUpper)).to.be.greaterThan(0n);
          expect(await getSqrtPrice(ethers, ctx.pm, l.id)).to.equal(await ctx.math.sqrtPriceAtTick(placed.initTick));

          // In ETH, the launch starts where an ETH launch starts, within one tick spacing: the lower tick is
          // floored, so never cheaper, and at most 1.0001^200 (2%) dearer.
          const eth = await launch(ctx, NATIVE_SHAPE, { creator: ctx.creators[1], firstBuy: 0n });
          const ethStart = await startWeiPerToken(ctx, eth, 1);
          const ratio = (await startWeiPerToken(ctx, l, 1.0001 ** (pairIsToken0 ? meanTick : -meanTick))) / ethStart;
          expect(ratio).to.be.greaterThanOrEqual(1 - 1e-9);
          expect(ratio).to.be.lessThan(1.0001 ** SPACING);
          // And against the pair's real price (before the oracle floored it to a tick), within a spacing
          // and a tick.
          const real = (await startWeiPerToken(ctx, l, weiPerPairRaw)) / ethStart;
          expect(Math.abs(ticksOf(real))).to.be.lessThan(SPACING + 1);
        });
      }
    }

    it("the mean tick rounds toward negative infinity, as Uniswap's OracleLibrary does", async () => {
      const ctx = await loadFixture(deployFixture);
      const pair = pairAddressOf(ctx, "low18");
      const oracle = ctx.oracles.low18; // the pair is token0: the shift is the mean tick itself
      const W = TWAP_WINDOW;
      const cases: [bigint, bigint, number][] = [
        // older, newer, expected mean tick
        [0n, 197_851n * W, 197_851], // exact, positive
        [0n, 197_851n * W + W - 1n, 197_851], // positive remainder: truncated down
        [0n, -197_851n * W, -197_851], // exact, negative
        [0n, -197_851n * W - 1n, -197_852], // negative remainder: one lower, not toward zero
        [0n, -1n, -1], // the smallest negative remainder
        [123_456_789n, 123_456_789n - 50_303n * W - 7n, -50_304], // non-zero history, negative delta
        [-987_654_321n, -987_654_321n + 3n * W + 1n, 3],
      ];
      for (const [older, newer, mean] of cases) {
        await oracle.setCumulatives(older, newer);
        const want = expectedRange(mean, true);
        expect(await ctx.factory.previewRange(pair), `${older} -> ${newer}`).to.deep.equal([BigInt(want.tickLower), BigInt(want.tickUpper), BigInt(mean)]);
      }
      // A negative, non-divisible lower tick floors away from zero too: an 18-decimal pair worth about
      // $17 at ETH $2,652 (mean -50,304) puts the lower tick at 46,000 - 50,304 = -4,304, floored to -4,400.
      await oracle.setMeanTick(-50_304);
      expect(await ctx.factory.previewRange(pair)).to.deep.equal([-4400n, -4400n + BigInt(RANGE_WIDTH), -50304n]);
      const l = await launch(ctx, { ...SHAPES[1], range: { tickLower: -4400, tickUpper: -4400 + RANGE_WIDTH } }, { creator: ctx.creators[0] });
      expect([Number(l.ev.args.tickLower), Number(l.ev.args.tickUpper)]).to.deep.equal([-4400, 156400]);
    });

    it("a reference pool that cannot answer for the whole window refuses the launch with OracleUnavailable, whatever the revert", async () => {
      const ctx = await loadFixture(deployFixture);
      const Failure = { None: 0, RevertOld: 1, RevertEmpty: 2, RevertPanic: 3, ShortArrays: 4 };
      for (const pairName of ["low6", "high8"] as const) {
        const pair = pairAddressOf(ctx, pairName);
        const shape = SHAPES.find((s) => s.pair === pairName)!;
        for (const f of [Failure.RevertOld, Failure.RevertEmpty, Failure.RevertPanic, Failure.ShortArrays]) {
          await ctx.oracles[pairName].setFailure(f);
          await expect(ctx.factory.previewRange(pair)).to.be.revertedWithCustomError(ctx.factory, "OracleUnavailable");
          // Nothing is pulled or deployed: a first buy's approval is not even touched.
          await expect(
            ctx.factory.connect(ctx.creators[0]).createToken(launchParams(pair, { firstBuy: shape.firstBuy }), { value: CREATION_FEE }),
          ).to.be.revertedWithCustomError(ctx.factory, "OracleUnavailable");
        }
        await ctx.oracles[pairName].setFailure(Failure.None);
      }
      // A mean outside the tick range (no real pool can report one) is refused rather than wrapped.
      await ctx.oracles.low18.setCumulatives(0n, 887_273n * TWAP_WINDOW);
      await expect(ctx.factory.previewRange(pairAddressOf(ctx, "low18"))).to.be.revertedWithCustomError(ctx.factory, "OracleUnavailable");
      // Native ETH never asks an oracle; other pairs are unaffected.
      await launch(ctx, NATIVE_SHAPE, { creator: ctx.creators[1] });
      await launch(ctx, SHAPES[3], { creator: ctx.creators[2] });
    });

    it("a reference pool thinner than the pair's minimum refuses the launch with OracleTooThin", async () => {
      const ctx = await loadFixture(deployFixture);
      const pair = pairAddressOf(ctx, "high6");
      await ctx.oracles.high6.setLiquidity(MIN_ORACLE_LIQUIDITY - 1n);
      await expect(ctx.factory.previewRange(pair)).to.be.revertedWithCustomError(ctx.factory, "OracleTooThin");
      await expect(
        ctx.factory.connect(ctx.creators[0]).createToken(launchParams(pair, { firstBuy: 0n }), { value: CREATION_FEE }),
      ).to.be.revertedWithCustomError(ctx.factory, "OracleTooThin");
      // Exactly the minimum is enough.
      await ctx.oracles.high6.setLiquidity(MIN_ORACLE_LIQUIDITY);
      await launch(ctx, SHAPES[4], { creator: ctx.creators[0], firstBuy: 0n });
    });

    it("a price that would put the range outside the PoolManager's ticks refuses the launch with PriceOutOfRange", async () => {
      const ctx = await loadFixture(deployFixture);
      const pair = pairAddressOf(ctx, "low18");
      // upper = floor(46,000 + 680,400) + 160,800 = 887,200: the last start inside MAX_TICK (887,272).
      await ctx.oracles.low18.setMeanTick(680_400);
      expect(await ctx.factory.previewRange(pair)).to.deep.equal([726_400n, 887_200n, 680_400n]);
      // One spacing more and the start would be past MAX_TICK.
      await ctx.oracles.low18.setMeanTick(680_600);
      await expect(ctx.factory.previewRange(pair)).to.be.revertedWithCustomError(ctx.factory, "PriceOutOfRange");
      await expect(
        ctx.factory.connect(ctx.creators[0]).createToken(launchParams(pair, { firstBuy: 0n }), { value: CREATION_FEE }),
      ).to.be.revertedWithCustomError(ctx.factory, "PriceOutOfRange");
      // At the last valid edge, a token that sorts after the pair launches, starting at tick 887,200.
      await ctx.oracles.low18.setMeanTick(680_400);
      const l = await launch(ctx, { ...SHAPES[1], range: { tickLower: 726_400, tickUpper: 887_200 } }, { creator: ctx.creators[1], firstBuy: 0n });
      expect(await getSqrtPrice(ethers, ctx.pm, l.id)).to.equal(await ctx.math.sqrtPriceAtTick(887_200));
      // A token that sorts first gets the mirrored range [-887,200, -726,400], where
      // getLiquidityForAmount0's intermediate sqrtA * sqrtB / 2^96 rounds to zero: no liquidity can hold
      // the supply, and the launch says so instead of failing inside the hook as a "removal".
      await ctx.oracles.high18.setMeanTick(-680_400); // the pair is token1: the same price
      expect(await ctx.factory.previewRange(pairAddressOf(ctx, "high18"))).to.deep.equal([726_400n, 887_200n, -680_400n]);
      await expect(
        ctx.factory.connect(ctx.creators[2]).createToken(launchParams(pairAddressOf(ctx, "high18"), { firstBuy: 0n }), { value: CREATION_FEE }),
      ).to.be.revertedWithCustomError(ctx.factory, "PriceOutOfRange");
    });

    it("previewRange is what a launch made in the same block gets", async () => {
      const ctx = await loadFixture(deployFixture);
      for (const shape of SHAPES) {
        const pair = pairAddressOf(ctx, shape.pair);
        const [lower, upper, mean] = await ctx.factory.previewRange(pair);
        const l = await launch(ctx, shape, { creator: ctx.creators[SHAPES.indexOf(shape)], firstBuy: 0n });
        expect([l.ev.args.tickLower, l.ev.args.tickUpper]).to.deep.equal(l.tokenIsCurrency0 ? [-upper, -lower] : [lower, upper]);
        expect(l.ev.args.meanTick).to.equal(mean);
        // And the fixture's independently computed range is what both say.
        expect([Number(lower), Number(upper)]).to.deep.equal([shape.range.tickLower, shape.range.tickUpper]);
      }
    });
  });

  describe("Uniswap protocol fee", () => {
    // The PoolManager's protocol fee (up to 0.1% per direction, taken from a swap's input) is set per
    // pool by its controller, and only on a pool that already exists. A launch creates its pool and makes
    // the creator's first buy in one transaction, so that buy always runs at protocol fee 0; every later
    // swap may not. These run a launch with a first buy while protocol fees are on elsewhere, then turn
    // the maximum fee on for the launch's own pool and run the four swap shapes on it.
    const PROTOCOL_FEE = 1000 | (1000 << 12);

    async function slot0ProtocolFee(ctx: Ctx, id: string) {
      const slot = ethers.keccak256(ethers.concat([id, ethers.toBeHex(6, 32)]));
      const word = BigInt(await ctx.pm.getFunction("extsload(bytes32)")(slot));
      return (word >> 184n) & 0xffffffn;
    }

    async function snap(ctx: Ctx, l: Launch, who: string) {
      return {
        pair: await pairBalance(ctx, l.pairAddress, who),
        token: await l.token.balanceOf(who),
        claims: await ctx.pm.balanceOf(ctx.escrowAddress, currencyId(l.pairAddress)),
        platform: await ctx.hook.platformOwed(l.pairAddress),
        base: await ctx.hook.owed(l.id, Bucket.BaseDest),
        tax: await ctx.hook.owed(l.id, Bucket.Tax),
      };
    }

    async function delta(ctx: Ctx, l: Launch, who: string, fn: () => Promise<any>) {
      const a = await snap(ctx, l, who);
      await (await fn()).wait();
      const b = await snap(ctx, l, who);
      return Object.fromEntries(Object.keys(a).map((k) => [k, (b as any)[k] - (a as any)[k]])) as typeof a;
    }

    /// The hook took `fee` and split it exactly, and the escrow's claims grew by exactly that.
    function expectFee(d: Awaited<ReturnType<typeof snap>>, fee: bigint, taxBps: bigint) {
      const s = split(fee, taxBps);
      expect(fee).to.be.greaterThan(0n);
      expect(d.claims).to.equal(fee);
      expect([d.platform, d.base, d.tax]).to.deep.equal([s.platform, s.baseDest, s.tax]);
    }

    it("a launch's first buy, then all four swap shapes at the maximum protocol fee: exact fees, full fill, exact ledgers", async () => {
      const ctx = await loadFixture(deployFixture);
      const TAX = 100n;
      const bps = 100n + TAX;
      // A protocol fee is on for an earlier launch's pool before the launches under test.
      const earlier = await launch(ctx, NATIVE_SHAPE, { creator: ctx.creators[0], firstBuy: 0n });
      await ctx.pm.setProtocolFeeController(ctx.deployer.address);
      await ctx.pm.setProtocolFee(earlier.key, PROTOCOL_FEE);
      expect(await slot0ProtocolFee(ctx, earlier.id)).to.equal(BigInt(PROTOCOL_FEE));
      // A pool that does not exist yet cannot be given one, which is why a first buy never pays it.
      const unborn = { ...earlier.key, tickSpacing: 60 };
      await expect(ctx.pm.setProtocolFee(unborn, PROTOCOL_FEE)).to.be.revertedWithCustomError(ctx.pm, "PoolNotInitialized");

      for (const [i, shape] of [SHAPES[1], SHAPES[2]].entries()) {
        const l = await launch(ctx, shape, { creator: ctx.creators[1 + i], creatorTaxBps: Number(TAX) });
        await time.increase(10);
        // The first buy: exact fee on the whole amount, ledgers equal to the claims.
        const s0 = split((l.firstBuy * bps) / BPS, TAX);
        expect(await ctx.hook.platformOwed(l.pairAddress)).to.equal(s0.platform);
        expect(await ctx.hook.owed(l.id, Bucket.BaseDest)).to.equal(s0.baseDest);
        expect(await ctx.hook.owed(l.id, Bucket.Tax)).to.equal(s0.tax);
        expect(await ctx.pm.balanceOf(ctx.escrowAddress, currencyId(l.pairAddress))).to.equal(s0.platform + s0.baseDest + s0.tax);
        expect(await slot0ProtocolFee(ctx, l.id)).to.equal(0n);

        await ctx.pm.setProtocolFee(l.key, PROTOCOL_FEE);
        expect(await slot0ProtocolFee(ctx, l.id)).to.equal(BigInt(PROTOCOL_FEE));
        const protocolPair0 = await ctx.pm.protocolFeesAccrued(l.pairAddress);
        const protocolToken0 = await ctx.pm.protocolFeesAccrued(l.tokenAddress);
        const bob = ctx.bob;
        const swapAs = (zeroForOne: boolean, amount: bigint) =>
          ctx.swapRouter.connect(bob).swap(l.key, swapParams(zeroForOne, amount), SETTLE_WITH_TOKENS, "0x");

        // 1. Buy, exact in: the fee is the rate of the whole input.
        const A = (shape.buy * 10n);
        let d = await delta(ctx, l, bob.address, () => swapAs(l.buyZeroForOne, -A));
        expect(d.pair).to.equal(-A);
        expectFee(d, (A * bps) / BPS, TAX);
        // 2. Buy, exact out: the fee is the rate of the gross the trader paid.
        const N = 1_000_000n * E18;
        d = await delta(ctx, l, bob.address, () => swapAs(l.buyZeroForOne, N));
        expect(d.token).to.equal(N);
        const paid = -d.pair;
        expect(d.claims).to.equal(((paid - d.claims) * bps + (BPS - bps) - 1n) / (BPS - bps));
        expectFee(d, d.claims, TAX);
        // 3. Sell, exact in: the fee is the rate of what the pool paid out.
        d = await delta(ctx, l, bob.address, () => swapAs(!l.buyZeroForOne, -N));
        expect(d.token).to.equal(-N);
        expect(d.claims).to.equal(((d.pair + d.claims) * bps) / BPS);
        expectFee(d, d.claims, TAX);
        // 4. Sell, exact out: the trader gets exactly what was asked, the fee is on top.
        const M = shape.buy;
        d = await delta(ctx, l, bob.address, () => swapAs(!l.buyZeroForOne, M));
        expect(d.pair).to.equal(M);
        expectFee(d, (M * bps + (BPS - bps) - 1n) / (BPS - bps), TAX);

        // The PoolManager did charge its fee, in both currencies.
        expect(await ctx.pm.protocolFeesAccrued(l.pairAddress)).to.be.greaterThan(protocolPair0);
        expect(await ctx.pm.protocolFeesAccrued(l.tokenAddress)).to.be.greaterThan(protocolToken0);
        // Full fill or revert still holds.
        const p = await getSqrtPrice(ethers, ctx.pm, l.id);
        const limit = l.buyZeroForOne ? p - p / 1000n : p + p / 1000n;
        await expectHookError(
          ctx,
          ctx.swapRouter.connect(bob).swap(l.key, { ...swapParams(l.buyZeroForOne, -100n * A), sqrtPriceLimitX96: limit }, SETTLE_WITH_TOKENS, "0x"),
          "PartialFillUnsupported",
        );
        // Ledgers equal claims for this pair (each pair has this one launch only).
        const owedTotal = (await ctx.hook.platformOwed(l.pairAddress)) + (await ctx.hook.owed(l.id, Bucket.BaseDest)) + (await ctx.hook.owed(l.id, Bucket.Tax));
        expect(await ctx.pm.balanceOf(ctx.escrowAddress, currencyId(l.pairAddress))).to.equal(owedTotal);
        expect(await ctx.hook.platformOwed(l.tokenAddress)).to.equal(0n);
      }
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
