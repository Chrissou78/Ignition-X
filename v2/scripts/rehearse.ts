// The full deploy rehearsal on a local fork of a configured chain (Robinhood Chain: rhfork; Elysium: elyfork).
// Nothing is sent to the chain:
// every transaction is mined by the in-process fork and discarded when the script exits.
//
// Run from v2/, with the fork pinned a few blocks behind the head (the public RPC only serves state for
// the last ~6,200 blocks):
//
//   RH_FORK_BLOCK=<latest - 50> npx hardhat run --build-profile production scripts/rehearse.ts --network rhfork
//
// With V2_DEPLOYER=<the mainnet deployer's address> the deployment is sent from that address,
// impersonated on the fork (no key is needed), so the record shows the exact addresses the mainnet
// deploy will produce from that account's current nonce. Without it, the fork's first test account
// deploys.
//
// It runs the real deployment (lib/deploy.ts, the code scripts/deploy.ts runs) with a stand-in Safe,
// reads the addresses back from the record that deployment wrote (scripts/deployed.rhfork.json, which is
// git-ignored), and then checks the result the way the operator will after the real deploy: contract
// sizes, hook flags and wiring, routers, pairs, fee wallet, ownership pending to the Safe. It launches a
// token on every registered pair and trades one of them through the live Universal Router, then lets
// the stand-in Safe accept ownership. Any failed check throws, so the command exits non-zero.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import hre, { network } from "hardhat";
import { CHAINS, chainConfig } from "./chains.js";
import { NATIVE, RANGE_WIDTH } from "./pairs.js";
import { OWNED, recordPath, runDeploy, type DeploymentRecord } from "./lib/deploy.js";
import { oracleRange, supplyValueEth } from "./lib/oracle.js";
import { MAX_CODE_SIZE, checkDeployment, printResults, type Ownership } from "./lib/check.js";
import { sameAddress } from "./lib/stack.js";
import { PERMIT2_ABI, QUOTER_ABI, UR_ABI, v4SwapCommand } from "./lib/universalRouter.js";

const E18 = 10n ** 18n;

// Blocks on this chain often share a timestamp, and the snipe window is keyed on block.timestamp.
const conn: any = await network.create({ override: { allowBlocksWithSameTimestamp: true } });
const { ethers, networkHelpers } = conn;
const chainId: bigint = (await ethers.provider.getNetwork()).chainId;
// The rehearsal impersonates accounts and moves time, which only a local fork allows; it must never be
// pointed at a real chain.
assert.equal(conn.networkConfig.type, "edr-simulated", "the rehearsal only runs on a local fork (--network rhfork)");
assert.ok(conn.networkConfig.forking?.enabled !== false && conn.networkConfig.forking?.url, "the network is not a fork");
assert.ok(Number(chainId) in CHAINS, `the fork is of chain ${chainId}, which has no entry in scripts/chains.ts`);
const cfg = chainConfig(chainId);
const forkBlock: number = await ethers.provider.getBlockNumber();
const buildProfile: string = hre.globalOptions.buildProfile ?? "default";
// The hook address depends on the exact bytecode, and mainnet is deployed with the production profile
// (deploy.ts refuses anything else on a live network), so a rehearsal on another profile would predict
// addresses mainnet will never have.
assert.equal(buildProfile, "production", "run the rehearsal with --build-profile production");
console.log(`Rehearsal on a fork of ${cfg.name} at block ${forkBlock} (build profile ${buildProfile})\n`);

// A stand-in for the owner Safe: an address with code, so the deployment's "the Safe must be a contract"
// rule is exercised rather than skipped. The code only needs to exist; the Safe's own logic is not under
// test.
const SAFE: string = ethers.getAddress(ethers.dataSlice(ethers.id("ignitionx.v2.rehearsal.safe"), 12));
await networkHelpers.setCode(SAFE, "0x00");

// The deploying account: the real mainnet deployer if given (impersonated), else the first test account.
const signers = await ethers.getSigners();
let deployer = signers[0];
if (process.env.V2_DEPLOYER) {
  const addr = ethers.getAddress(process.env.V2_DEPLOYER);
  await networkHelpers.impersonateAccount(addr);
  const balance: bigint = await ethers.provider.getBalance(addr);
  console.log(`Deploying from ${addr} (impersonated), mainnet balance ${ethers.formatEther(balance)} ETH, nonce ${await ethers.provider.getTransactionCount(addr)}`);
  // An unfunded deployer can still be rehearsed; the top-up exists only on the fork.
  if (balance < E18 / 10n) {
    console.log("  balance under 0.1 ETH: topped up on the fork only; fund it before the real deploy");
    await networkHelpers.setBalance(addr, E18);
  }
  deployer = await ethers.getSigner(addr);
}

const root: string = hre.config.paths.root;
await runDeploy(conn, { networkName: conn.networkName, buildProfile, root, env: { V2_OWNER_SAFE: SAFE }, deployer });

// Everything below works from the record on disk, as the operator and the site will.
const record: DeploymentRecord = JSON.parse(readFileSync(recordPath(root, conn.networkName), "utf8"));
console.log(`
Read back ${recordPath(root, conn.networkName)}
`);
const c = record.contracts;
const [, creatorEth, buyer, creatorUsdg, creatorBtc] = signers;
assert.equal(record.status, "ownership-pending");
assert.equal(record.deployer, deployer.address);
assert.equal(record.ownerSafe, SAFE);

const hook = await ethers.getContractAt("IgnitionXHook", c.IgnitionXHook.address);
const escrow = await ethers.getContractAt("FeeEscrowV2", c.FeeEscrowV2.address);
const factory = await ethers.getContractAt("LaunchFactoryV2", c.LaunchFactoryV2.address);
const pm = await ethers.getContractAt("PoolManager", cfg.poolManager);
const ur = new ethers.Contract(cfg.universalRouters[0], UR_ABI, ethers.provider);
const quoter = new ethers.Contract(cfg.v4Quoter, QUOTER_ABI, ethers.provider);
const permit2 = new ethers.Contract(cfg.permit2, PERMIT2_ABI, ethers.provider);

/// The operator's read-only checks (scripts/check.ts), required to pass in full.
async function check(state: Ownership) {
  const { results, ok } = await checkDeployment(ethers, record, cfg, state);
  console.log(`Checks with ownership ${state}:`);
  printResults(results);
  assert.ok(ok, "a deployment check failed");
}
await check("pending");

// ---- Sizes, for the summary (the checks above already bound them) ----------------------------------
const sizes: [string, number][] = [];
async function size(name: string, address: string) {
  const bytes = (await ethers.provider.getCode(address)).length / 2 - 1;
  assert.ok(bytes > 0, `${name} has no code`);
  assert.ok(bytes < MAX_CODE_SIZE, `${name} is ${bytes} bytes, over the ${MAX_CODE_SIZE}-byte limit`);
  sizes.push([name, bytes]);
}
for (const [name, x] of Object.entries(c)) await size(name, x.address);
const owned: Record<string, any> = { hook, escrow, factory };

// ---- Launches on every pair, and trades through the live Universal Router ---------------------------
const gas: [string, bigint][] = [];

async function launch(creator: any, pair: string, symbol: string, firstBuy: bigint) {
  const latest = (await ethers.provider.getBlock("latest")).timestamp;
  const ts = latest + 1;
  await networkHelpers.time.setNextBlockTimestamp(ts);
  const params = {
    name: "Ignition X rehearsal " + symbol,
    symbol,
    pair,
    baseDest: 0,
    creatorTaxBps: 100,
    taxDest: 1,
    stealthMinutes: 0,
    whitelist: [],
    firstBuyAmount: firstBuy,
    minTokensOut: firstBuy > 0n ? 1n : 0n,
    info: {
      deployer: ethers.ZeroAddress,
      logo: "ipfs://logo",
      description: "An Ignition X deploy rehearsal launch",
      socials: { telegram: "", twitter: "", discord: "", website: "", farcaster: "" },
    },
  };
  const value = (await factory.creationFee()) + (pair === NATIVE ? firstBuy : 0n);
  const receipt = await (await factory.connect(creator).createToken(params, { value })).wait();
  assert.equal(receipt.status, 1);
  gas.push([`createToken ${symbol}${firstBuy > 0n ? " (with first buy)" : ""}`, receipt.gasUsed]);
  const ev = receipt.logs
    .filter((l: any) => sameAddress(l.address, c.LaunchFactoryV2.address))
    .map((l: any) => factory.interface.parseLog(l))
    .find((e: any) => e?.name === "TokenLaunchedV2");
  const init = receipt.logs
    .filter((l: any) => sameAddress(l.address, cfg.poolManager))
    .map((l: any) => pm.interface.parseLog(l))
    .find((e: any) => e?.name === "Initialize");
  const token: string = ev.args.token;
  const tokenIsCurrency0 = BigInt(token) < BigInt(pair);
  const key = {
    currency0: tokenIsCurrency0 ? token : pair,
    currency1: tokenIsCurrency0 ? pair : token,
    fee: 0,
    tickSpacing: 200,
    hooks: c.IgnitionXHook.address,
  };
  // The pool starts at the token's edge of the range the pair's reference pool gives in the launch
  // block (read here from the V3 pool itself, not from the factory), in whichever orientation the token
  // sorted, and the launch event carries that range and the mean tick.
  const p = cfg.pairs.find((x) => sameAddress(x.address, pair))!;
  const want = await oracleRange(ethers, p, receipt.blockNumber, cfg.nativeTickLower);
  const placed = tokenIsCurrency0 ? [-want.tickUpper, -want.tickLower] : [want.tickLower, want.tickUpper];
  assert.equal(Number(init.args.tick), tokenIsCurrency0 ? placed[0] : placed[1], `${symbol} start tick`);
  assert.deepEqual([Number(ev.args.tickLower), Number(ev.args.tickUpper), Number(ev.args.meanTick)], [...placed, want.meanTick], `${symbol} event range`);
  assert.equal(init.args.id, ev.args.id);
  // Every pair starts at the native launch's value, within one tick spacing (2%). Values are in the chain's native
  // currency (ETH on Robinhood Chain, HYPE on Elysium).
  const startEth = supplyValueEth(want.tickUpper, want);
  const ethStart = supplyValueEth(cfg.nativeTickLower + RANGE_WIDTH, { tickLower: 0, tickUpper: 0, meanTick: 0, pairIsToken0: false });
  assert.ok(startEth >= ethStart * (1 - 1e-9) && startEth < ethStart * 1.0001 ** 200, `${symbol} starts at ${startEth} ETH, not ${ethStart}`);
  await size(`LaunchToken (${symbol})`, token);
  console.log(
    `Launched ${symbol} against ${p.symbol}: token ${token}, currency${tokenIsCurrency0 ? 0 : 1}, start tick ${init.args.tick}` +
      ` (range [${want.tickLower}, ${want.tickUpper}] as currency1, mean tick ${want.meanTick}, start ${startEth.toFixed(4)} ETH fully diluted)`,
  );
  return { token: await ethers.getContractAt("LaunchToken", token), tokenAddress: token, key, buyZeroForOne: !tokenIsCurrency0, ts };
}

async function urSwap(signer: any, key: any, zeroForOne: boolean, amountIn: bigint, minOut: bigint) {
  const { commands, inputs } = v4SwapCommand(ethers, key, zeroForOne, amountIn, minOut);
  const deadline = (await ethers.provider.getBlock("latest")).timestamp + 3600;
  const native = (zeroForOne ? key.currency0 : key.currency1) === NATIVE;
  const receipt = await (await ur.connect(signer).execute(commands, inputs, deadline, { value: native ? amountIn : 0n })).wait();
  assert.equal(receipt.status, 1);
  return receipt;
}

async function quote(key: any, zeroForOne: boolean, amountIn: bigint): Promise<bigint> {
  const [out] = await quoter.quoteExactInputSingle.staticCall({ poolKey: key, zeroForOne, exactAmount: amountIn, hookData: "0x" });
  return out;
}

const eth = await launch(creatorEth, NATIVE, "IGXRHETH", E18 / 100n);
// Trade after the snipe window, so the trade shows the steady-state fee only.
await networkHelpers.time.setNextBlockTimestamp(eth.ts + 3);
await networkHelpers.mine();

const buyIn = E18 / 20n;
const buyQuote = await quote(eth.key, eth.buyZeroForOne, buyIn);
const before = await eth.token.balanceOf(buyer.address);
const buyRc = await urSwap(buyer, eth.key, eth.buyZeroForOne, buyIn, buyQuote);
const bought = (await eth.token.balanceOf(buyer.address)) - before;
assert.equal(bought, buyQuote, "the buy filled at the V4Quoter's quote");
gas.push(["Universal Router buy (0.05 ETH, exact in)", buyRc.gasUsed]);
console.log(`Bought ${ethers.formatEther(bought)} IGXRHETH for 0.05 ETH through ${cfg.universalRouters[0]}`);

const sellIn = bought / 2n;
await (await eth.token.connect(buyer).approve(cfg.permit2, ethers.MaxUint256)).wait();
await (await permit2.connect(buyer).approve(eth.tokenAddress, cfg.universalRouters[0], (1n << 160n) - 1n, (1n << 48n) - 1n)).wait();
const sellQuote = await quote(eth.key, !eth.buyZeroForOne, sellIn);
const ethBefore = await ethers.provider.getBalance(buyer.address);
const sellRc = await urSwap(buyer, eth.key, !eth.buyZeroForOne, sellIn, sellQuote);
const received = (await ethers.provider.getBalance(buyer.address)) - ethBefore + sellRc.fee;
assert.equal(received, sellQuote, "the sell paid out the V4Quoter's quote");
gas.push(["Universal Router sell (exact in, via Permit2)", sellRc.gasUsed]);
console.log(`Sold half back for ${ethers.formatEther(received)} ETH`);
assert.ok((await hook.platformOwed(NATIVE)) > 0n, "the platform's ETH fees accrued");

// The other pairs: a launch without a first buy needs only the ETH creation fee, and proves that each
// pair's live reference pool prices a launch (30 minutes of history, enough liquidity) and that the
// PoolManager accepts the range derived from it.
for (const [creator, p, symbol] of [
  [creatorUsdg, cfg.pairs.find((x) => x.symbol === "USDG")!, "IGXRHUSDG"],
  [creatorBtc, cfg.pairs.find((x) => x.symbol === "cbBTC")!, "IGXRHBTC"],
] as const) {
  if (p) await launch(creator, p.address, symbol, 0n);
}

// ---- The Safe accepts ownership (README step), and the deployer loses it -----------------------------
await networkHelpers.impersonateAccount(SAFE);
await networkHelpers.setBalance(SAFE, E18);
const safeSigner = await ethers.getSigner(SAFE);
for (const name of OWNED) {
  const rc = await (await owned[name].connect(safeSigner).acceptOwnership()).wait();
  gas.push([`${name}.acceptOwnership (from the Safe)`, rc.gasUsed]);
  assert.equal(await owned[name].owner(), SAFE, `${name}.owner() after acceptance`);
  assert.equal(await owned[name].pendingOwner(), ethers.ZeroAddress);
}
await networkHelpers.stopImpersonatingAccount(SAFE);
await check("accepted");
let deployerStillOwns = true;
try {
  await factory.connect(deployer).setPair.staticCall(NATIVE, { enabled: false, decimals: 18, tickSpacing: 200, oraclePool: NATIVE, minOracleLiquidity: 0n });
} catch {
  deployerStillOwns = false;
}
assert.equal(deployerStillOwns, false, "the deployer can no longer call owner functions");
console.log(`The Safe accepted ownership of hook, escrow and factory; the deployer can no longer setPair: OK`);

// ---- Summary ------------------------------------------------------------------------------------------
console.log(`\nRuntime sizes (limit ${MAX_CODE_SIZE} bytes):`);
for (const [name, bytes] of sizes) console.log(`  ${name.padEnd(24)} ${String(bytes).padStart(6)}`);
console.log("\nGas, launches and trades:");
for (const [name, g] of gas) console.log(`  ${name.padEnd(52)} ${String(g).padStart(10)}`);
console.log(`\nRehearsal passed at fork block ${forkBlock}. Nothing was sent to the chain.`);
