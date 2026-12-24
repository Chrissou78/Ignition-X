import { expect } from "chai";
import hre, { network } from "hardhat";
import { NATIVE, TOTAL_SUPPLY, buildKey, currencyId, getSqrtPrice, poolId } from "../helpers/v4.js";
// The production deploy code itself (scripts/), not a test copy of it: the stack, the chain config and
// pair ranges the deploy registers, and the Universal Router encoding the site and bots copy.
import { ARACHNID_CREATE2, deployStack, type Stack } from "../../scripts/lib/stack.js";
import { acceptsPlainEth, registerPairs } from "../../scripts/lib/deploy.js";
import { CHAINS } from "../../scripts/chains.js";
import { CMD_V4_SWAP, PERMIT2_ABI, QUOTER_ABI, UR_ABI, v4SwapExactInSingle } from "../../scripts/lib/universalRouter.js";
import { ETH_TICK_LOWER, ETH_TICK_UPPER, TICK_SPACING, type PairEntry } from "../../scripts/pairs.js";
import { V3_ORACLE_ABI, oracleRange, supplyValueEth, type OracleRange } from "../../scripts/lib/oracle.js";

// The V2 stack against the real Robinhood Chain: deployed on a local fork of mainnet (hardhat.config.js,
// network `rhfork`, pinned block) and exercised through the contracts users will actually trade through,
// the live PoolManager, Universal Router and V4Quoter, with real USDG, and every non-ETH launch priced
// from the live Uniswap V3 reference pools' 30-minute TWAP against WETH. The offline suites prove the
// logic against a PoolManager we compiled ourselves; this one proves that the deployed periphery, and
// the chain's own configuration (protocol fee, router behaviour, the V1 factories), agree with it.
//
// Run from v2/: npx hardhat test test/fork/rhMainnet.fork.test.ts --network rhfork
// Every transaction is mined by the local fork; nothing is ever sent to the chain. Without
// `--network rhfork` the suite is skipped (and never connects), so a plain `npx hardhat test` stays offline.

const ON_FORK = hre.globalOptions.network === "rhfork";

// Live Robinhood Chain (4663) addresses, all read on-chain in brief §2, taken from the deploy config so
// this suite also checks the config against the chain.
const RH = CHAINS[4663];
const pairEntry = (symbol: string) => RH.pairs.find((p) => p.symbol === symbol)!;
const POOL_MANAGER = RH.poolManager;
const [UNIVERSAL_ROUTER, UNIVERSAL_ROUTER_2_1_2] = RH.universalRouters;
const V4_QUOTER = RH.v4Quoter;
const PERMIT2 = RH.permit2;
const USDG = pairEntry("USDG").address;
const CBBTC = pairEntry("cbBTC").address;
const WETH = RH.weth;
const V3_FACTORY = RH.v3Factory;
// The newest V1 LaunchFactory; V2 must not reuse its tickers or those of the generations before it.
const V1_FACTORY = RH.v1Factory;

const E18 = 10n ** 18n;
const E6 = 10n ** 6n;
const BPS = 10_000n;
const CREATION_FEE = E18 / 2000n;
const Dest = { Stakers: 0, Creator: 1, Burn: 2 };
const Bucket = { BaseDest: 0, Tax: 1 };
const LaunchBuy = { Consumed: 2n };

// V1's ETH range, for the launched token as currency1: what every ETH launch gets, and what every other
// pair's range is shifted from.
const ETH_RANGE = { tickLower: ETH_TICK_LOWER, tickUpper: ETH_TICK_UPPER };

const ERC20_ABI = [
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function approve(address spender, uint256 amount) returns (bool)",
];

// The fee arithmetic, restated independently of IgnitionXFeeMath.
function split(fee: bigint, taxBps: bigint) {
  const total = 100n + taxBps;
  const platform = (fee * 50n) / total;
  const baseDest = (fee * 50n) / total;
  return { platform, baseDest, tax: fee - platform - baseDest };
}

const conn = ON_FORK ? await network.create({ override: { allowBlocksWithSameTimestamp: true } }) : undefined;
const ethers: any = conn?.ethers;
const networkHelpers: any = conn?.networkHelpers;

// Offline the suite is not registered at all, rather than registered as skipped: Hardhat's run summary
// counts mocha's pending tests as passing, which would misreport the offline total.
if (ON_FORK) describe("fork: Robinhood Chain mainnet (real PoolManager, Universal Router, V4Quoter, USDG)", function () {
  // Every cold storage slot is fetched from the public RPC on first touch.
  this.timeout(600_000);

  let s: Stack;
  let pm: any, ur: any, quoter: any, permit2: any, usdg: any;
  let deployer: any, creatorEth: any, creatorUsdg: any, bob: any, carol: any, dave: any, feeWallet: any;
  let forkBlock: number;
  // The ETH launch's start, in ETH for the whole supply: every other pair's launch must start there too.
  let ethStartValue: number;

  async function latestTs(): Promise<number> {
    return (await ethers.provider.getBlock("latest")).timestamp;
  }

  /// One createToken transaction mined at `ts`, parsed. Pinning the launch block is what makes the
  /// snipe-window steps below exact: launchTs is known before the transaction is sent.
  async function launch(creator: any, pair: string, o: { symbol: string; firstBuy: bigint; creatorTaxBps?: number; baseDest?: number; taxDest?: number; whitelist?: string[] }, ts: number) {
    const params = {
      name: "Ignition X fork " + o.symbol,
      symbol: o.symbol,
      pair,
      baseDest: o.baseDest ?? Dest.Stakers,
      creatorTaxBps: o.creatorTaxBps ?? 0,
      taxDest: o.taxDest ?? Dest.Stakers,
      stealthMinutes: 0,
      whitelist: o.whitelist ?? [],
      firstBuyAmount: o.firstBuy,
      // A minimum without a first buy is refused (MinOutWithoutFirstBuy).
      minTokensOut: o.firstBuy > 0n ? 1n : 0n,
      info: {
        deployer: ethers.ZeroAddress,
        logo: "ipfs://logo",
        description: "An Ignition X fork launch",
        socials: { telegram: "", twitter: "", discord: "", website: "", farcaster: "" },
      },
    };
    const value = CREATION_FEE + (pair === NATIVE ? o.firstBuy : 0n);
    await networkHelpers.time.setNextBlockTimestamp(ts);
    const receipt = await (await s.factory.connect(creator).createToken(params, { value })).wait();
    const ev = receipt.logs
      .filter((log: any) => log.address === s.factoryAddress)
      .map((log: any) => s.factory.interface.parseLog(log))
      .find((e: any) => e?.name === "TokenLaunchedV2");
    const block = await ethers.provider.getBlock(receipt.blockNumber);
    expect(block.timestamp).to.equal(ts);
    const tokenAddress: string = ev.args.token;
    const { key, tokenIsCurrency0 } = buildKey(tokenAddress, pair, s.hookAddress);
    // The live PoolManager's own record of the pool: its key and the tick it was initialised at.
    const init = receipt.logs
      .filter((log: any) => log.address === POOL_MANAGER)
      .map((log: any) => pm.interface.parseLog(log))
      .find((e: any) => e?.name === "Initialize");
    expect(init.args.id).to.equal(ev.args.id);
    expect([init.args.currency0, init.args.currency1, init.args.hooks]).to.deep.equal([key.currency0, key.currency1, s.hookAddress]);
    expect([init.args.fee, init.args.tickSpacing]).to.deep.equal([0n, 200n]);
    return {
      initTick: Number(init.args.tick),
      receipt,
      ev,
      id: ev.args.id as string,
      key,
      tokenIsCurrency0,
      // Buying the launched token means paying in the pair, which is currency0 when the token is currency1.
      buyZeroForOne: !tokenIsCurrency0,
      token: await ethers.getContractAt("LaunchToken", tokenAddress),
      tokenAddress,
      pair,
      launchTs: ts,
      stakingPool: ev.args.stakingPool as string,
      creatorVault: ev.args.creatorVault as string,
    };
  }
  type Launch = Awaited<ReturnType<typeof launch>>;

  /// Checks a non-ETH launch against its reference pool, read straight from the V3 pool in the launch
  /// block rather than from the factory: the range and mean tick in the event, the PoolManager's start
  /// tick, and that the start, converted to ETH through the pool's mean price, is the ETH launch's start
  /// within one tick spacing (never cheaper, at most 2% dearer, since the lower tick is floored).
  async function expectOracleRange(l: Launch, entry: PairEntry): Promise<OracleRange> {
    const want = await oracleRange(ethers, entry, l.receipt.blockNumber);
    const placed = l.tokenIsCurrency0 ? [-want.tickUpper, -want.tickLower] : [want.tickLower, want.tickUpper];
    expect([Number(l.ev.args.tickLower), Number(l.ev.args.tickUpper), Number(l.ev.args.meanTick)]).to.deep.equal([...placed, want.meanTick]);
    expect(l.initTick).to.equal(l.tokenIsCurrency0 ? -want.tickUpper : want.tickUpper);
    const start = supplyValueEth(want.tickUpper, want);
    expect(start / ethStartValue).to.be.greaterThanOrEqual(1 - 1e-9);
    expect(start / ethStartValue).to.be.lessThan(1.0001 ** TICK_SPACING);
    console.log(
      `      ${entry.symbol} launch: mean tick ${want.meanTick} (pair is token${want.pairIsToken0 ? 0 : 1} of its pool), range [${want.tickLower}, ${want.tickUpper}] as currency1; ` +
        `token is currency${l.tokenIsCurrency0 ? 0 : 1}, initialised at tick ${l.initTick}; start ${start.toFixed(5)} ETH vs ETH launch ${ethStartValue.toFixed(5)} ETH`,
    );
    return want;
  }

  async function quote(l: Launch, zeroForOne: boolean, amountIn: bigint): Promise<bigint> {
    const [out] = await quoter.quoteExactInputSingle.staticCall({ poolKey: l.key, zeroForOne, exactAmount: amountIn, hookData: "0x" });
    return out;
  }

  /// An exact-in swap through the real Universal Router, sent by `signer`, with the quote as its
  /// minimum output so the router itself enforces that the trade filled at the quoted amount.
  async function urSwap(l: Launch, signer: any, zeroForOne: boolean, amountIn: bigint, minOut: bigint, ts?: number, router: any = ur) {
    const inputIsNative = (zeroForOne ? l.key.currency0 : l.key.currency1) === NATIVE;
    if (ts !== undefined) await networkHelpers.time.setNextBlockTimestamp(ts);
    const deadline = (ts ?? (await latestTs())) + 3600;
    const tx = await router
      .connect(signer)
      .execute(ethers.toBeHex(CMD_V4_SWAP, 1), [v4SwapExactInSingle(ethers, l.key, zeroForOne, amountIn, minOut)], deadline, {
        value: inputIsNative ? amountIn : 0n,
      });
    return tx.wait();
  }

  function hookEvents(receipt: any, name: string) {
    return receipt.logs
      .filter((log: any) => log.address === s.hookAddress)
      .map((log: any) => s.hook.interface.parseLog(log))
      .filter((e: any) => e?.name === name);
  }

  /// Every ledger a swap in launch `l` can move, plus the escrow's ERC-6909 claims backing them.
  async function ledgers(l: Launch) {
    return {
      platformPair: await s.hook.platformOwed(l.pair),
      base: await s.hook.owed(l.id, Bucket.BaseDest),
      tax: await s.hook.owed(l.id, Bucket.Tax),
      claimsPair: await pm.balanceOf(s.escrowAddress, currencyId(l.pair)),
      platformToken: await s.hook.platformOwed(l.tokenAddress),
      claimsToken: await pm.balanceOf(s.escrowAddress, currencyId(l.tokenAddress)),
    };
  }

  /// Asserts that exactly `fee` (split for `taxBps`) moved into the pair-token ledgers between two
  /// snapshots, fully backed by new escrow claims, and that no launched-token ledger moved.
  function expectPairFee(before: any, after: any, fee: bigint, taxBps: bigint) {
    const want = split(fee, taxBps);
    expect(after.platformPair - before.platformPair).to.equal(want.platform);
    expect(after.base - before.base).to.equal(want.baseDest);
    expect(after.tax - before.tax).to.equal(want.tax);
    expect(after.claimsPair - before.claimsPair).to.equal(fee);
    expect(after.platformToken).to.equal(before.platformToken);
    expect(after.claimsToken).to.equal(before.claimsToken);
  }

  /// slot0's protocol and LP fees for a pool (StateLibrary layout: sqrtPrice 160 bits, tick 24,
  /// protocolFee 24, lpFee 24).
  async function slot0Fees(id: string) {
    const slot = ethers.keccak256(ethers.concat([id, ethers.toBeHex(6, 32)]));
    const word = BigInt(await pm.getFunction("extsload(bytes32)")(slot));
    return { protocolFee: (word >> 184n) & 0xffffffn, lpFee: (word >> 208n) & 0xffffffn };
  }

  before(async () => {
    forkBlock = await ethers.provider.getBlockNumber();
    // Pin the first local block to one second after the fork block, so the whole run sits within a few
    // minutes of real history. Unpinned, local blocks take wall-clock time, and a run replayed from the
    // EDR cache long after its pin would read the reference pools' TWAP far past their last real
    // observation (extrapolated, and from storage slots the cache may not hold). Pinned, every launch's
    // 30-minute window ends within minutes of the fork block and is covered by the pools' own recorded
    // observations (cardinality 10,809 and 1,350, written over the hours before the fork).
    await networkHelpers.time.setNextBlockTimestamp((await ethers.provider.getBlock(forkBlock)).timestamp + 1);
    [deployer, creatorEth, creatorUsdg, bob, carol, dave, feeWallet] = await ethers.getSigners();
    expect((await ethers.provider.getNetwork()).chainId).to.equal(4663n);

    pm = await ethers.getContractAt("PoolManager", POOL_MANAGER);
    ur = new ethers.Contract(UNIVERSAL_ROUTER, UR_ABI, ethers.provider);
    quoter = new ethers.Contract(V4_QUOTER, QUOTER_ABI, ethers.provider);
    permit2 = new ethers.Contract(PERMIT2, PERMIT2_ABI, ethers.provider);
    usdg = new ethers.Contract(USDG, ERC20_ABI, ethers.provider);

    s = await deployStack(ethers, deployer, { poolManager: POOL_MANAGER, v1Factory: V1_FACTORY, weth: WETH, v3Factory: V3_FACTORY, feeWallet: feeWallet.address });
    // Every pair the deploy registers (ETH, USDG, cbBTC), through the deploy's own code.
    await registerPairs(s.factory, RH.pairs, []);
  });

  describe("deployment on the real chain", () => {
    it("the hook is mined through the Arachnid deployer and wired to the live PoolManager", async () => {
      expect((await ethers.provider.getCode(ARACHNID_CREATE2)).length).to.be.greaterThan(2);
      expect(BigInt(s.hookAddress) & 0x3fffn).to.equal(0x2accn);
      expect(ethers.getCreate2Address(ARACHNID_CREATE2, s.hookSalt, ethers.keccak256(
        (await (await ethers.getContractFactory("IgnitionXHook")).getDeployTransaction(POOL_MANAGER, deployer.address)).data,
      ))).to.equal(s.hookAddress);
      expect(await s.hook.poolManager()).to.equal(POOL_MANAGER);
      expect(await s.hook.factory()).to.equal(s.factoryAddress);
      expect(await s.hook.escrow()).to.equal(s.escrowAddress);
      expect(await s.tokenDeployer.factory()).to.equal(s.factoryAddress);
      expect(await s.factory.v1Factory()).to.equal(V1_FACTORY);
      expect(await s.factory.creationFee()).to.equal(CREATION_FEE);
      // Both live Universal Routers are allowlisted from the constructor, and they run on this
      // PoolManager.
      expect(await s.hook.routerAllowed(UNIVERSAL_ROUTER)).to.equal(true);
      expect(await s.hook.routerAllowed(UNIVERSAL_ROUTER_2_1_2)).to.equal(true);
      expect(await ur.poolManager()).to.equal(POOL_MANAGER);
      expect(await usdg.decimals()).to.equal(6n);
      // The configured fee wallet (a Safe) accepts a plain ETH transfer, which every launch's creation
      // fee needs; the deploy's preflight asks the same question.
      expect(await acceptsPlainEth(ethers, deployer.address, RH.feeWallet)).to.equal(true);
    });

    it("prices USDG and cbBTC from their live V3 pools against WETH: tokens, depth and history as the config assumes", async () => {
      expect(await s.factory.weth()).to.equal(WETH);
      expect(await s.factory.v3Factory()).to.equal(V3_FACTORY);
      const v3 = new ethers.Contract(V3_FACTORY, ["function getPool(address, address, uint24) view returns (address)"], ethers.provider);
      for (const symbol of ["USDG", "cbBTC"]) {
        const entry = pairEntry(symbol);
        const pool = new ethers.Contract(
          entry.oraclePool,
          [...V3_ORACLE_ABI, "function fee() view returns (uint24)", "function factory() view returns (address)"],
          ethers.provider,
        );
        // Exactly {pair, WETH}; on this chain WETH sorts first in both pools.
        expect([await pool.token0(), await pool.token1()], symbol).to.deep.equal([WETH, entry.address]);
        // A genuine pool of the configured V3 factory, which is what setPair now requires.
        expect(await pool.factory(), symbol).to.equal(V3_FACTORY);
        expect(await v3.getPool(WETH, entry.address, await pool.fee()), symbol).to.equal(entry.oraclePool);
        expect(await v3.getPool(entry.address, WETH, await pool.fee()), symbol).to.equal(entry.oraclePool);
        const liquidity: bigint = await pool.liquidity();
        const slot0 = await pool.slot0();
        expect(liquidity, `${symbol} reference pool liquidity`).to.be.greaterThanOrEqual(entry.minOracleLiquidity);
        // The factory's view agrees with the pool read independently, in the same block.
        const latest = await ethers.provider.getBlockNumber();
        const want = await oracleRange(ethers, entry, latest);
        expect((await s.factory.previewRange(entry.address, { blockTag: latest })).map(Number)).to.deep.equal([want.tickLower, want.tickUpper, want.meanTick]);
        console.log(
          `      ${symbol} reference pool ${entry.oraclePool}: token0 WETH, liquidity ${liquidity} (${(Number(liquidity) / Number(entry.minOracleLiquidity)).toFixed(1)}x the minimum), ` +
            `cardinality ${slot0.observationCardinality}, spot tick ${slot0.tick}, 30-minute mean tick ${want.meanTick}`,
        );
      }
    });

    it("reserves the live V1 tickers, across V1 factory generations, and nothing else", async () => {
      // MSIMP is on the newest V1 factory; DOGE and ToePix only on its predecessors, so these also
      // prove the walk through previousFactory against the real contracts. Case does not matter.
      for (const t of ["doge", "MSIMP", "ToePix"]) expect(await s.factory.isTickerTaken(t), t).to.equal(true);
      expect(await s.factory.isTickerTaken("IGXFORKETH")).to.equal(false);
      expect(await s.factory.isTickerTaken("IGXFORKUSDG")).to.equal(false);
    });
  });

  describe("native ETH launch, traded through the real Universal Router", () => {
    let l: Launch;
    let bobBought: bigint;

    it("launches with an exempt first buy: 1% base fee in ETH to the ledgers, no snipe tax, no protocol fee", async () => {
      const feeWalletBefore = await ethers.provider.getBalance(feeWallet.address);
      const firstBuy = E18 / 10n;
      l = await launch(creatorEth, NATIVE, { symbol: "IGXFORKETH", firstBuy, whitelist: [carol.address] }, (await latestTs()) + 1);

      expect(l.tokenIsCurrency0).to.equal(false);
      expect(l.initTick).to.equal(ETH_RANGE.tickUpper);
      // Unchanged by the oracle: native ETH takes the constant range and reports no mean tick.
      expect([l.ev.args.tickLower, l.ev.args.tickUpper, l.ev.args.meanTick]).to.deep.equal([46000n, 206800n, 0n]);
      ethStartValue = supplyValueEth(l.initTick, { tickLower: 0, tickUpper: 0, meanTick: 0, pairIsToken0: false });
      // About 1.045 ETH fully diluted, as V1.
      expect(Math.abs(ethStartValue - 1.045) < 0.001, `${ethStartValue} ETH`).to.equal(true);
      expect((await ethers.provider.getBalance(feeWallet.address)) - feeWalletBefore).to.equal(CREATION_FEE);
      expect(l.id).to.equal(poolId(ethers, l.key));
      expect(await getSqrtPrice(ethers, pm, l.id)).to.not.equal(0n);
      expect(await s.hook.launchBuyState(l.id)).to.equal(LaunchBuy.Consumed);
      expect(hookEvents(l.receipt, "SnipeTaxTaken")).to.have.length(0);

      const fee = (firstBuy * 100n) / BPS;
      const want = split(fee, 0n);
      expect(await s.hook.platformOwed(NATIVE)).to.equal(want.platform);
      expect(await s.hook.owed(l.id, Bucket.BaseDest)).to.equal(want.baseDest);
      expect(await s.hook.owed(l.id, Bucket.Tax)).to.equal(want.tax);
      expect(await pm.balanceOf(s.escrowAddress, currencyId(NATIVE))).to.equal(fee);

      const out = await l.token.balanceOf(creatorEth.address);
      expect(out).to.equal(l.ev.args.firstBuyTokensOut);
      expect(out).to.be.greaterThan(0n);
      expect(await l.token.balanceOf(POOL_MANAGER)).to.equal((await l.token.totalSupply()) - out);
      expect(TOTAL_SUPPLY - (await l.token.totalSupply())).to.be.lessThan(TOTAL_SUPPLY / 10n ** 15n);

      // The live protocol-fee controller sets about 25% of the LP fee; with an LP fee of 0 our pools
      // must start with no protocol fee at all.
      const fees = await slot0Fees(l.id);
      expect(fees.lpFee).to.equal(0n);
      expect(fees.protocolFee).to.equal(0n);
    });

    it("inside the snipe window, a whitelisted wallet buying through the Universal Router is exempt; a wallet that is not is taxed", async () => {
      const amountIn = E18 / 100n;
      const t1 = l.launchTs + 1;

      // Carol is on the launch's whitelist. The hook sees the router as the sender and asks it who
      // called execute.
      let before = await ledgers(l);
      const carolBefore = await l.token.balanceOf(carol.address);
      const rc = await urSwap(l, carol, l.buyZeroForOne, amountIn, 1n, t1);
      expect((await ethers.provider.getBlock(rc.blockNumber)).timestamp).to.equal(t1);
      expect(hookEvents(rc, "SnipeTaxTaken")).to.have.length(0);
      // Base fee still applies to an exempt buy; no launched-token ledger moved.
      expectPairFee(before, await ledgers(l), (amountIn * 100n) / BPS, 0n);
      expect((await l.token.balanceOf(carol.address)) - carolBefore).to.be.greaterThan(0n);

      // Dave is not, in the same second: 66% of his output goes to the platform, and the hook names
      // him (not the router) as the buyer.
      before = await ledgers(l);
      const daveBefore = await l.token.balanceOf(dave.address);
      const rd = await urSwap(l, dave, l.buyZeroForOne, amountIn, 1n, t1);
      expect((await ethers.provider.getBlock(rd.blockNumber)).timestamp).to.equal(t1);
      const snipes = hookEvents(rd, "SnipeTaxTaken");
      expect(snipes).to.have.length(1);
      expect(snipes[0].args.id).to.equal(l.id);
      expect(snipes[0].args.buyer).to.equal(dave.address);
      const tax: bigint = snipes[0].args.tokens;
      const net = (await l.token.balanceOf(dave.address)) - daveBefore;
      expect(tax).to.equal(((net + tax) * 6600n) / BPS);
      const after = await ledgers(l);
      expect(after.platformToken - before.platformToken).to.equal(tax);
      expect(after.claimsToken - before.claimsToken).to.equal(tax);
      const fee = (amountIn * 100n) / BPS;
      const want = split(fee, 0n);
      expect(after.platformPair - before.platformPair).to.equal(want.platform);
      expect(after.base - before.base).to.equal(want.baseDest);
      expect(after.claimsPair - before.claimsPair).to.equal(fee);
    });

    it("after the window: a buy through the Universal Router fills exactly at the V4Quoter's quote, and its fee lands in the ledgers", async () => {
      // Mine one block past the window first, so the quote's eth_call and the swap see the same rate.
      await networkHelpers.time.setNextBlockTimestamp(l.launchTs + 3);
      await networkHelpers.mine();
      const amountIn = E18 / 20n;
      const q = await quote(l, l.buyZeroForOne, amountIn);
      expect(q).to.be.greaterThan(0n);

      const before = await ledgers(l);
      const bobBefore = await l.token.balanceOf(bob.address);
      const rc = await urSwap(l, bob, l.buyZeroForOne, amountIn, q);
      bobBought = (await l.token.balanceOf(bob.address)) - bobBefore;
      expect(bobBought).to.equal(q);
      expect(hookEvents(rc, "SnipeTaxTaken")).to.have.length(0);
      expectPairFee(before, await ledgers(l), (amountIn * 100n) / BPS, 0n);
      const ev = hookEvents(rc, "FeeTaken");
      expect(ev).to.have.length(1);
    });

    it("a sell through the Universal Router (Permit2) pays out exactly the quote; the fee is 1% of the pool's gross output", async () => {
      const amountIn = bobBought / 2n;
      await (await l.token.connect(bob).approve(PERMIT2, ethers.MaxUint256)).wait();
      await (await permit2.connect(bob).approve(l.tokenAddress, UNIVERSAL_ROUTER, (1n << 160n) - 1n, (1n << 48n) - 1n)).wait();

      const q = await quote(l, !l.buyZeroForOne, amountIn);
      expect(q).to.be.greaterThan(0n);
      const before = await ledgers(l);
      const ethBefore = await ethers.provider.getBalance(bob.address);
      const tokensBefore = await l.token.balanceOf(bob.address);
      const rc = await urSwap(l, bob, !l.buyZeroForOne, amountIn, q);
      const received = (await ethers.provider.getBalance(bob.address)) - ethBefore + rc.fee;
      expect(received).to.equal(q);
      expect(tokensBefore - (await l.token.balanceOf(bob.address))).to.equal(amountIn);

      const ev = hookEvents(rc, "FeeTaken");
      expect(ev).to.have.length(1);
      const fee: bigint = ev[0].args.platform + ev[0].args.baseDest + ev[0].args.tax;
      // Exact-in sell: the fee is floored on the pool's gross ETH output, the seller gets the rest.
      expect(fee).to.equal(((received + fee) * 100n) / BPS);
      expectPairFee(before, await ledgers(l), fee, 0n);
    });

    it("sweepPlatform pays the platform's ETH and the snipe tax to the fee wallet, backed exactly by the escrow's claims", async () => {
      const owedEth = await s.hook.platformOwed(NATIVE);
      const owedTokens = await s.hook.platformOwed(l.tokenAddress);
      expect(owedEth).to.be.greaterThan(0n);
      expect(owedTokens).to.be.greaterThan(0n);
      const claimsEth = await pm.balanceOf(s.escrowAddress, currencyId(NATIVE));
      const ethBefore = await ethers.provider.getBalance(feeWallet.address);

      await expect(s.escrow.connect(dave).sweepPlatform(NATIVE)).to.emit(s.escrow, "PlatformSwept").withArgs(NATIVE, owedEth);
      await expect(s.escrow.connect(dave).sweepPlatform(l.tokenAddress)).to.emit(s.escrow, "PlatformSwept").withArgs(l.tokenAddress, owedTokens);

      expect((await ethers.provider.getBalance(feeWallet.address)) - ethBefore).to.equal(owedEth);
      expect(await l.token.balanceOf(feeWallet.address)).to.equal(owedTokens);
      expect(await s.hook.platformOwed(NATIVE)).to.equal(0n);
      expect(await s.hook.platformOwed(l.tokenAddress)).to.equal(0n);
      expect(await pm.balanceOf(s.escrowAddress, currencyId(NATIVE))).to.equal(claimsEth - owedEth);
      expect(await pm.balanceOf(s.escrowAddress, currencyId(l.tokenAddress))).to.equal(0n);
    });
  });

  describe("USDG launch (6 decimals), funded from a real holder", () => {
    let l: Launch;
    const TAX_BPS = 200n;
    const firstBuy = 270n * E6;

    before(async () => {
      // A real USDG holder, found the way an operator would: the recipients of USDG transfers in the
      // last 2,000 blocks before the fork, keeping wallets only (impersonating a contract would
      // depend on its code), richest first. The fork is pinned, so the choice is deterministic.
      const logs = await ethers.provider.getLogs({
        address: USDG,
        topics: [ethers.id("Transfer(address,address,uint256)")],
        fromBlock: forkBlock - 2000,
        toBlock: forkBlock,
      });
      const recipients = [...new Set(logs.map((log: any) => ethers.getAddress("0x" + log.topics[2].slice(26))))] as string[];
      let holder = "";
      let best = 0n;
      for (const a of recipients.slice(0, 60)) {
        if ((await ethers.provider.getCode(a)) !== "0x") continue;
        const bal = await usdg.balanceOf(a);
        if (bal > best) [holder, best] = [a, bal];
      }
      const need = 10_000n * E6;
      expect(best, "no USDG holder with 10,000 USDG in the window").to.be.greaterThanOrEqual(need);
      console.log(`      USDG holder impersonated: ${holder} (${ethers.formatUnits(best, 6)} USDG)`);

      await networkHelpers.impersonateAccount(holder);
      await networkHelpers.setBalance(holder, E18);
      const whale = await ethers.getSigner(holder);
      for (const to of [creatorUsdg, bob]) await (await usdg.connect(whale).transfer(to.address, 5_000n * E6)).wait();
      await networkHelpers.stopImpersonatingAccount(holder);

      await (await usdg.connect(creatorUsdg).approve(s.factoryAddress, firstBuy)).wait();
      await (await usdg.connect(bob).approve(PERMIT2, ethers.MaxUint256)).wait();
      await (await permit2.connect(bob).approve(USDG, UNIVERSAL_ROUTER, (1n << 160n) - 1n, (1n << 48n) - 1n)).wait();
    });

    it("launches with a USDG first buy, fees in USDG, on the range for its sort order", async () => {
      const creatorBefore = await usdg.balanceOf(creatorUsdg.address);
      l = await launch(
        creatorUsdg,
        USDG,
        { symbol: "IGXFORKUSDG", firstBuy, creatorTaxBps: Number(TAX_BPS), baseDest: Dest.Stakers, taxDest: Dest.Creator },
        (await latestTs()) + 1,
      );
      expect(creatorBefore - (await usdg.balanceOf(creatorUsdg.address))).to.equal(firstBuy);
      expect(await usdg.balanceOf(s.factoryAddress)).to.equal(0n);

      // The live PoolManager initialised the pool at the token's edge of the range the live USDG/WETH
      // pool's 30-minute TWAP gives, whichever side of USDG the token sorted to, and the launch starts at
      // the ETH launch's value.
      await expectOracleRange(l, pairEntry("USDG"));
      expect((await s.hook.poolKey(l.id)).hooks).to.equal(s.hookAddress);
      expect((await s.hook.config(l.id)).tokenIsCurrency0).to.equal(l.tokenIsCurrency0);

      const fee = (firstBuy * (100n + TAX_BPS)) / BPS;
      const want = split(fee, TAX_BPS);
      expect(await s.hook.platformOwed(USDG)).to.equal(want.platform);
      expect(await s.hook.owed(l.id, Bucket.BaseDest)).to.equal(want.baseDest);
      expect(await s.hook.owed(l.id, Bucket.Tax)).to.equal(want.tax);
      expect(await pm.balanceOf(s.escrowAddress, currencyId(USDG))).to.equal(fee);
      expect(hookEvents(l.receipt, "SnipeTaxTaken")).to.have.length(0);
      expect(await l.token.balanceOf(creatorUsdg.address)).to.equal(l.ev.args.firstBuyTokensOut);
      const fees = await slot0Fees(l.id);
      expect(fees.lpFee).to.equal(0n);
      expect(fees.protocolFee).to.equal(0n);
    });

    it("buys and sells through the Universal Router at exactly the V4Quoter's quotes", async () => {
      await networkHelpers.time.setNextBlockTimestamp(l.launchTs + 3);
      await networkHelpers.mine();

      // Buy with 100 USDG, pulled from bob through Permit2.
      const amountIn = 100n * E6;
      let q = await quote(l, l.buyZeroForOne, amountIn);
      let before = await ledgers(l);
      const usdgBefore = await usdg.balanceOf(bob.address);
      const tokensBefore = await l.token.balanceOf(bob.address);
      await urSwap(l, bob, l.buyZeroForOne, amountIn, q);
      const bought = (await l.token.balanceOf(bob.address)) - tokensBefore;
      expect(bought).to.equal(q);
      expect(usdgBefore - (await usdg.balanceOf(bob.address))).to.equal(amountIn);
      expectPairFee(before, await ledgers(l), (amountIn * (100n + TAX_BPS)) / BPS, TAX_BPS);

      // Sell half back.
      await (await l.token.connect(bob).approve(PERMIT2, ethers.MaxUint256)).wait();
      await (await permit2.connect(bob).approve(l.tokenAddress, UNIVERSAL_ROUTER, (1n << 160n) - 1n, (1n << 48n) - 1n)).wait();
      const sellIn = bought / 2n;
      q = await quote(l, !l.buyZeroForOne, sellIn);
      before = await ledgers(l);
      const usdgBeforeSell = await usdg.balanceOf(bob.address);
      const rc = await urSwap(l, bob, !l.buyZeroForOne, sellIn, q);
      const received = (await usdg.balanceOf(bob.address)) - usdgBeforeSell;
      expect(received).to.equal(q);
      const ev = hookEvents(rc, "FeeTaken");
      expect(ev).to.have.length(1);
      const fee: bigint = ev[0].args.platform + ev[0].args.baseDest + ev[0].args.tax;
      expect(fee).to.equal(((received + fee) * (100n + TAX_BPS)) / BPS);
      expectPairFee(before, await ledgers(l), fee, TAX_BPS);
    });

    it("the second allowlisted router, Universal Router 2.1.2, takes the same encoding and also fills at the quote", async () => {
      const ur212 = new ethers.Contract(UNIVERSAL_ROUTER_2_1_2, UR_ABI, ethers.provider);
      expect(await ur212.poolManager()).to.equal(POOL_MANAGER);
      await (await permit2.connect(bob).approve(USDG, UNIVERSAL_ROUTER_2_1_2, (1n << 160n) - 1n, (1n << 48n) - 1n)).wait();
      const amountIn = 50n * E6;
      const q = await quote(l, l.buyZeroForOne, amountIn);
      const before = await ledgers(l);
      const tokensBefore = await l.token.balanceOf(bob.address);
      await urSwap(l, bob, l.buyZeroForOne, amountIn, q, undefined, ur212);
      expect((await l.token.balanceOf(bob.address)) - tokensBefore).to.equal(q);
      expectPairFee(before, await ledgers(l), (amountIn * (100n + TAX_BPS)) / BPS, TAX_BPS);
    });

    it("distribute pays the stakers and the creator in USDG, and sweepPlatform pays the fee wallet in USDG", async () => {
      // Bob stakes, so the stakers' share of later fees stays in the staking pool for him. His stake
      // first harvests what accrued while nobody was staked: that goes on to the fee wallet, in USDG.
      const staking = await ethers.getContractAt("StakingPoolV2", l.stakingPool);
      const vault = await ethers.getContractAt("CreatorVaultV2", l.creatorVault);
      expect(await staking.rewardCurrency()).to.equal(USDG);
      expect(await staking.poolId()).to.equal(l.id);
      const stake = (await l.token.balanceOf(bob.address)) / 2n;
      await (await l.token.connect(bob).approve(l.stakingPool, stake)).wait();
      const backlog = await s.hook.owed(l.id, Bucket.BaseDest);
      const taxBooked = await s.hook.owed(l.id, Bucket.Tax);
      expect(backlog).to.be.greaterThan(0n);
      const walletUsdg0 = await usdg.balanceOf(feeWallet.address);
      const stakeTx = await staking.connect(bob).stake(stake);
      await expect(stakeTx).to.emit(staking, "RewardSentToPlatform").withArgs(feeWallet.address, backlog);
      expect((await usdg.balanceOf(feeWallet.address)) - walletUsdg0).to.equal(backlog);
      expect(await staking.earned(bob.address)).to.equal(0n);
      // The creator's share was booked, not paid: distribute pays it below.
      expect(await s.escrow.pending(l.id, Dest.Creator)).to.equal(taxBooked);

      // Fees that accrue while bob is staked: another buy through the Universal Router.
      const q = await quote(l, l.buyZeroForOne, 100n * E6);
      await urSwap(l, bob, l.buyZeroForOne, 100n * E6, q);

      const base = await s.hook.owed(l.id, Bucket.BaseDest);
      const tax = taxBooked + (await s.hook.owed(l.id, Bucket.Tax));
      expect(base).to.be.greaterThan(0n);
      expect(tax).to.be.greaterThan(0n);
      const stakingBefore = await usdg.balanceOf(l.stakingPool);
      const vaultBefore = await usdg.balanceOf(l.creatorVault);

      const tx = await s.escrow.connect(dave).distribute(l.key);
      await expect(tx).to.emit(s.escrow, "Distributed").withArgs(l.id, Dest.Stakers, base);
      await expect(tx).to.emit(s.escrow, "Distributed").withArgs(l.id, Dest.Creator, tax);
      await expect(tx).not.to.emit(s.escrow, "PayoutDeferred");
      expect((await usdg.balanceOf(l.stakingPool)) - stakingBefore).to.equal(base);
      expect((await usdg.balanceOf(l.creatorVault)) - vaultBefore).to.equal(tax);
      expect(await s.hook.owed(l.id, Bucket.BaseDest)).to.equal(0n);
      expect(await s.hook.owed(l.id, Bucket.Tax)).to.equal(0n);

      // The two receivers pay out in USDG.
      const earned = await staking.earned(bob.address);
      expect(earned).to.be.lessThanOrEqual(base);
      expect(base - earned).to.be.lessThanOrEqual(1n); // a sole staker loses at most the rounding wei
      let bobBefore = await usdg.balanceOf(bob.address);
      await (await staking.connect(bob)["claim()"]()).wait();
      expect((await usdg.balanceOf(bob.address)) - bobBefore).to.equal(earned);
      const creatorBefore = await usdg.balanceOf(creatorUsdg.address);
      await (await vault.connect(creatorUsdg).claim()).wait();
      expect((await usdg.balanceOf(creatorUsdg.address)) - creatorBefore).to.equal(tax);

      // The platform's USDG share goes to the fee wallet.
      const owed = await s.hook.platformOwed(USDG);
      expect(owed).to.be.greaterThan(0n);
      const walletBefore = await usdg.balanceOf(feeWallet.address);
      await expect(s.escrow.connect(dave).sweepPlatform(USDG)).to.emit(s.escrow, "PlatformSwept").withArgs(USDG, owed);
      expect((await usdg.balanceOf(feeWallet.address)) - walletBefore).to.equal(owed);
      expect(await s.hook.platformOwed(USDG)).to.equal(0n);
      // Every USDG fee the hook ever took has now been paid out: the escrow holds no USDG claims.
      expect(await pm.balanceOf(s.escrowAddress, currencyId(USDG))).to.equal(0n);
    });
  });

  describe("cbBTC launch (8 decimals), priced from the live cbBTC/WETH pool", () => {
    it("launches at the range the pool's 30-minute TWAP gives, starting at the ETH launch's value", async () => {
      const creator = (await ethers.getSigners())[7];
      const l = await launch(creator, CBBTC, { symbol: "IGXFORKBTC", firstBuy: 0n }, (await latestTs()) + 1);
      await expectOracleRange(l, pairEntry("cbBTC"));
      expect((await s.hook.config(l.id)).tokenIsCurrency0).to.equal(l.tokenIsCurrency0);
      // The whole supply is in the pool (the few units the seed could not place were burned), and no cbBTC.
      expect(await l.token.balanceOf(POOL_MANAGER)).to.equal(await l.token.totalSupply());
      // Within 1e-15 of the supply when the token is currency1; only with the token as currency0 against
      // a pair this valuable per raw unit does getLiquidityForAmount0's rounding reach ~1e-12.
      const dustBound = l.tokenIsCurrency0 ? TOTAL_SUPPLY / 10n ** 11n : TOTAL_SUPPLY / 10n ** 15n;
      expect(TOTAL_SUPPLY - (await l.token.totalSupply())).to.be.lessThan(dustBound);
      const fees = await slot0Fees(l.id);
      expect(fees.lpFee).to.equal(0n);
      expect(fees.protocolFee).to.equal(0n);
    });
  });
});
