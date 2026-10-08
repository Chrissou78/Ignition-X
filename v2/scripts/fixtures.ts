// Records the recorded scenario the indexer's V2 decoding and row-building tests run against.
//
// It deploys the V2 stack on a local fork of Robinhood Chain mainnet (the same deployment code the
// rehearsal and the fork suite use), plays a full life of three launches through the live Universal
// Router, and writes every log our contracts and the PoolManager emitted for our pools, with the
// timestamps and senders the indexer would otherwise fetch over RPC, to
// indexer/src/v2/fixtures/fork-scenario.json. Nothing is sent to the chain: every transaction is mined
// by the in-process fork and discarded when the script exits, and the file holds only public chain data.
//
// Run from v2/, with the fork pinned a few blocks behind the head (the public RPC only serves state for
// the last ~6,200 blocks):
//
//   RH_FORK_BLOCK=<latest - 50> npx hardhat run --build-profile production scripts/fixtures.ts --network rhfork
//
// The scenario, in order:
//   A  on ETH: first buy, 2-wallet whitelist, stealth 10, 1% base fee to Stakers, 100 bps tax to Creator.
//      In its snipe window (launch + 1 s) a whitelisted buy and a non-whitelisted buy; later a buy and a
//      sell; stake, distribute, claim, a second round of the same, unstake.
//   B  on USDG: base fee to Creator, no tax. A buy, distribute, the creator's vault claim, then the
//      owner's CTO.
//   C  on cbBTC: base fee burned. A buy, then distribute (the buy-back burn).

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import hre, { network } from "hardhat";
import { chainConfig } from "./chains.js";
import { NATIVE } from "./pairs.js";
import { registerPairs } from "./lib/deploy.js";
import { deployStack } from "./lib/stack.js";
import { PERMIT2_ABI, v4SwapCommand } from "./lib/universalRouter.js";

const E18 = 10n ** 18n;
const Dest = { Stakers: 0, Creator: 1, Burn: 2 };

// Blocks on this chain often share a timestamp, and the snipe window is keyed on block.timestamp.
const conn: any = await network.create({ override: { allowBlocksWithSameTimestamp: true } });
const { ethers, networkHelpers } = conn;

// Everything below impersonates accounts and moves time, which only a local fork allows.
assert.equal(conn.networkName, "rhfork", "run this with --network rhfork");
assert.equal(conn.networkConfig.type, "edr-simulated", "the fixture producer only runs on a local fork");
assert.ok(conn.networkConfig.forking?.url, "the network is not a fork");
assert.ok(process.env.RH_FORK_BLOCK, "set RH_FORK_BLOCK to a block from the last few minutes (latest - 50)");
const chainId: bigint = (await ethers.provider.getNetwork()).chainId;
assert.equal(chainId, 4663n, "the fork is not of Robinhood Chain");
const buildProfile: string = hre.globalOptions.buildProfile ?? "default";
// The hook's mined address depends on its exact bytecode, and mainnet is deployed with the production
// profile, so the recording must run the same compiled contracts. The addresses in the recording are still
// the fork's own (a different deployer and nonce than mainnet's), not mainnet's.
assert.equal(buildProfile, "production", "run with --build-profile production");

const cfg = chainConfig(chainId);
const forkBlock: number = await ethers.provider.getBlockNumber();
const forkBlockTimestamp: number = (await ethers.provider.getBlock(forkBlock)).timestamp;
const [UNIVERSAL_ROUTER] = cfg.universalRouters;
const pairEntry = (symbol: string) => cfg.pairs.find((p) => p.symbol === symbol)!;
const usdg = pairEntry("USDG");
const cbbtc = pairEntry("cbBTC");

const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function approve(address spender, uint256 amount) returns (bool)",
];

// Pin the first local block one second after the fork block, so the whole run sits within minutes of real
// history: the reference pools' 30-minute TWAP the factory reads for the USDG and cbBTC launches is then
// covered by their own recorded observations.
await networkHelpers.time.setNextBlockTimestamp(forkBlockTimestamp + 1);

const [deployer, creatorA, creatorB, creatorC, bob, carol, dave, erin, feeWallet] = await ethers.getSigners();
// A stand-in for the owner Safe: an address with code, as the rehearsal does. It becomes the hook's owner
// below so that `hook.cto` is sent by the owner, impersonated.
const SAFE: string = ethers.getAddress(ethers.dataSlice(ethers.id("ignitionx.v2.fixtures.safe"), 12));
await networkHelpers.setCode(SAFE, "0x00");

const s = await deployStack(ethers, deployer, {
  poolManager: cfg.poolManager,
  v1Factory: cfg.v1Factory,
  weth: cfg.weth,
  v3Factory: cfg.v3Factory,
  feeWallet: feeWallet.address,
  create2Deployer: cfg.create2Deployer,
});
await registerPairs(s.factory, cfg.pairs, []);
const firstScenarioBlock: number = (await ethers.provider.getBlockNumber()) + 1;
const pm = await ethers.getContractAt("PoolManager", cfg.poolManager);
const ur = new ethers.Contract(UNIVERSAL_ROUTER, ["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"], ethers.provider);
const permit2 = new ethers.Contract(cfg.permit2, PERMIT2_ABI, ethers.provider);

async function latestTs(): Promise<number> {
  return (await ethers.provider.getBlock("latest")).timestamp;
}

type Launch = Awaited<ReturnType<typeof launch>>;
const launches: Record<string, Launch> = {};
const steps: { label: string; launch: string; side: string; wallet: string; txHash: string; amountIn: string; zeroForOne: boolean }[] = [];

/// One createToken transaction mined at the next second, so launchTs is known before it is sent.
async function launch(label: string, creator: any, pair: string, o: { symbol: string; firstBuy: bigint; stealthMinutes: number; creatorTaxBps: number; baseDest: number; taxDest: number; whitelist: string[] }) {
  const ts = (await latestTs()) + 1;
  const params = {
    name: "Ignition X fixture " + o.symbol,
    symbol: o.symbol,
    pair,
    baseDest: o.baseDest,
    creatorTaxBps: o.creatorTaxBps,
    taxDest: o.taxDest,
    stealthMinutes: o.stealthMinutes,
    whitelist: o.whitelist,
    firstBuyAmount: o.firstBuy,
    minTokensOut: o.firstBuy > 0n ? 1n : 0n,
    info: {
      deployer: ethers.ZeroAddress,
      logo: "ipfs://logo",
      description: "An Ignition X fixture launch",
      socials: { telegram: "", twitter: "", discord: "", website: "", farcaster: "" },
    },
  };
  const value = (await s.factory.creationFee()) + (pair === NATIVE ? o.firstBuy : 0n);
  await networkHelpers.time.setNextBlockTimestamp(ts);
  const receipt = await (await s.factory.connect(creator).createToken(params, { value })).wait();
  assert.equal((await ethers.provider.getBlock(receipt.blockNumber)).timestamp, ts);
  const ev = receipt.logs
    .filter((l: any) => l.address === s.factoryAddress)
    .map((l: any) => s.factory.interface.parseLog(l))
    .find((e: any) => e?.name === "TokenLaunchedV2");
  const token: string = ev.args.token;
  const tokenIsCurrency0 = BigInt(token) < BigInt(pair);
  const key = {
    currency0: tokenIsCurrency0 ? token : pair,
    currency1: tokenIsCurrency0 ? pair : token,
    fee: 0,
    tickSpacing: 200,
    hooks: s.hookAddress,
  };
  const l = {
    label,
    id: ev.args.id as string,
    token,
    tokenContract: await ethers.getContractAt("LaunchToken", token),
    pair,
    creator: creator.address as string,
    key,
    buyZeroForOne: !tokenIsCurrency0,
    launchTs: ts,
    stakingPool: ev.args.stakingPool as string,
    creatorVault: ev.args.creatorVault as string,
    txHash: receipt.hash as string,
  };
  launches[label] = l;
  console.log(`Launched ${label} (${o.symbol}): token ${token}, pool ${l.id}, at ${ts}`);
  return l;
}

/// An exact-in swap through the real Universal Router, recorded as a step so the tests can find it.
async function urSwap(label: string, l: Launch, signer: any, zeroForOne: boolean, amountIn: bigint, ts?: number) {
  const { commands, inputs } = v4SwapCommand(ethers, l.key, zeroForOne, amountIn, 1n);
  if (ts !== undefined) await networkHelpers.time.setNextBlockTimestamp(ts);
  const deadline = (ts ?? (await latestTs())) + 3600;
  const native = (zeroForOne ? l.key.currency0 : l.key.currency1) === NATIVE;
  const receipt = await (await ur.connect(signer).execute(commands, inputs, deadline, { value: native ? amountIn : 0n })).wait();
  assert.equal(receipt.status, 1);
  steps.push({ label, launch: l.label, side: zeroForOne === l.buyZeroForOne ? "buy" : "sell", wallet: signer.address, txHash: receipt.hash, amountIn: amountIn.toString(), zeroForOne });
  if (ts !== undefined) assert.equal((await ethers.provider.getBlock(receipt.blockNumber)).timestamp, ts);
  console.log(`  ${label}: ${zeroForOne === l.buyZeroForOne ? "buy" : "sell"} ${amountIn} by ${signer.address}`);
  return receipt;
}

/// Lets a wallet pay with an ERC-20 pair or sell a launched token through the Universal Router, via Permit2.
async function approveForRouter(signer: any, token: string) {
  await (await new ethers.Contract(token, ERC20_ABI, signer).approve(cfg.permit2, ethers.MaxUint256)).wait();
  await (await permit2.connect(signer).approve(token, UNIVERSAL_ROUTER, (1n << 160n) - 1n, (1n << 48n) - 1n)).wait();
}

/// Funds wallets with a pair token from its V3 reference pool, which holds a great deal of it and is only
/// impersonated on this fork. Moving the pool's balance does not touch its price or its observations,
/// which are what the factory reads.
async function fund(pair: { address: string; oraclePool: string; symbol: string }, to: string[], amount: bigint) {
  const token = new ethers.Contract(pair.address, ERC20_ABI, ethers.provider);
  assert.ok((await token.balanceOf(pair.oraclePool)) >= amount * BigInt(to.length), `${pair.symbol} reference pool holds too little`);
  await networkHelpers.impersonateAccount(pair.oraclePool);
  await networkHelpers.setBalance(pair.oraclePool, E18);
  const holder = await ethers.getSigner(pair.oraclePool);
  for (const a of to) await (await token.connect(holder).transfer(a, amount)).wait();
  await networkHelpers.stopImpersonatingAccount(pair.oraclePool);
}

// ---- The owner: the hook's ownership goes to the stand-in Safe, which accepts it ---------------------
await (await s.hook.connect(deployer).transferOwnership(SAFE)).wait();
await networkHelpers.impersonateAccount(SAFE);
await networkHelpers.setBalance(SAFE, E18);
const safeSigner = await ethers.getSigner(SAFE);
await (await s.hook.connect(safeSigner).acceptOwnership()).wait();
assert.equal(await s.hook.owner(), SAFE);

// ---- Launch A on ETH ------------------------------------------------------------------------------------
const A = await launch("A", creatorA, NATIVE, {
  symbol: "IGXFXA",
  firstBuy: E18 / 100n,
  stealthMinutes: 10,
  creatorTaxBps: 100,
  baseDest: Dest.Stakers,
  taxDest: Dest.Creator,
  whitelist: [carol.address, erin.address],
});
// Inside the snipe window, one second after launch: a whitelisted wallet is exempt, another is taxed.
await urSwap("A.snipe.whitelisted", A, carol, A.buyZeroForOne, E18 / 100n, A.launchTs + 1);
await urSwap("A.snipe.taxed", A, dave, A.buyZeroForOne, E18 / 100n, A.launchTs + 1);
// After the window: a buy and a sell.
await networkHelpers.time.setNextBlockTimestamp(A.launchTs + 4);
await networkHelpers.mine();
await urSwap("A.buy", A, bob, A.buyZeroForOne, E18 / 20n);
const bobTokens: bigint = await A.tokenContract.balanceOf(bob.address);
await approveForRouter(bob, A.token);
await urSwap("A.sell", A, bob, !A.buyZeroForOne, bobTokens / 2n);

// ---- Launch B on USDG -----------------------------------------------------------------------------------
await fund(usdg, [bob.address], 2_000n * 10n ** 6n);
await approveForRouter(bob, usdg.address);
const B = await launch("B", creatorB, usdg.address, {
  symbol: "IGXFXB",
  firstBuy: 0n,
  stealthMinutes: 0,
  creatorTaxBps: 0,
  baseDest: Dest.Creator,
  taxDest: Dest.Creator,
  whitelist: [],
});
await networkHelpers.time.setNextBlockTimestamp(B.launchTs + 4);
await networkHelpers.mine();
await urSwap("B.buy", B, bob, B.buyZeroForOne, 100n * 10n ** 6n);

// ---- Staking on A: stake, distribute, claim, a second round, unstake -----------------------------------
const staking = await ethers.getContractAt("StakingPoolV2", A.stakingPool);
const stake = (await A.tokenContract.balanceOf(bob.address)) / 2n;
await (await A.tokenContract.connect(bob).approve(A.stakingPool, stake)).wait();
// The stake first harvests what accrued while nobody was staked, which goes on to the fee wallet.
await (await staking.connect(bob).stake(stake)).wait();
await urSwap("A.buy.afterStake1", A, dave, A.buyZeroForOne, E18 / 50n);
await (await s.escrow.connect(dave).distribute(A.key)).wait();
await (await staking.connect(bob)["claim()"]()).wait();
await urSwap("A.buy.afterStake2", A, carol, A.buyZeroForOne, E18 / 50n);
await (await s.escrow.connect(dave).distribute(A.key)).wait();
await (await staking.connect(bob)["claim()"]()).wait();
await (await staking.connect(bob).unstake(stake)).wait();
console.log("  A: stake, two distributions, two claims, unstake");

// ---- B: the creator's vault claim, then the owner's CTO -------------------------------------------------
await (await s.escrow.connect(dave).distribute(B.key)).wait();
const vaultB = await ethers.getContractAt("CreatorVaultV2", B.creatorVault);
await (await vaultB.connect(creatorB).claim()).wait();
await (await s.hook.connect(safeSigner).cto(B.id)).wait();
console.log("  B: distribute, vault claim, CTO");

// ---- Launch C on cbBTC: base fee burned -----------------------------------------------------------------
await fund(cbbtc, [bob.address], 10_000_000n);
await approveForRouter(bob, cbbtc.address);
const C = await launch("C", creatorC, cbbtc.address, {
  symbol: "IGXFXC",
  firstBuy: 0n,
  stealthMinutes: 0,
  creatorTaxBps: 0,
  baseDest: Dest.Burn,
  taxDest: Dest.Burn,
  whitelist: [],
});
await networkHelpers.time.setNextBlockTimestamp(C.launchTs + 4);
await networkHelpers.mine();
await urSwap("C.buy", C, bob, C.buyZeroForOne, 1_000_000n);
await (await s.escrow.connect(dave).distribute(C.key)).wait();
console.log("  C: distribute (buy-back burn)");
await networkHelpers.stopImpersonatingAccount(SAFE);

// ---- Dump -----------------------------------------------------------------------------------------------
const lastBlock: number = await ethers.provider.getBlockNumber();
const poolIds = new Set(Object.values(launches).map((l) => l.id.toLowerCase()));
const receivers = Object.values(launches).flatMap((l) => [l.stakingPool, l.creatorVault]);
const ourLogs = await ethers.provider.getLogs({
  address: [s.hookAddress, s.escrowAddress, s.factoryAddress, ...receivers],
  fromBlock: firstScenarioBlock,
  toBlock: lastBlock,
});
// The PoolManager emits for every pool on the chain; only the Swap events of our pools are wanted.
const swapTopic = pm.interface.getEvent("Swap").topicHash;
const pmLogs = (
  await ethers.provider.getLogs({ address: cfg.poolManager, topics: [swapTopic], fromBlock: firstScenarioBlock, toBlock: lastBlock })
).filter((l: any) => poolIds.has(String(l.topics[1]).toLowerCase()));
const logs = [...ourLogs, ...pmLogs].sort((a: any, b: any) => a.blockNumber - b.blockNumber || a.index - b.index);

const blocks: Record<string, number> = {};
const txs: Record<string, { from: string }> = {};
for (const l of logs) {
  const n = String(l.blockNumber);
  if (blocks[n] === undefined) blocks[n] = (await ethers.provider.getBlock(l.blockNumber)).timestamp;
  if (txs[l.transactionHash] === undefined) txs[l.transactionHash] = { from: (await ethers.provider.getTransaction(l.transactionHash)).from };
}

const out = {
  note:
    "Recorded by v2/scripts/fixtures.ts on a local fork of Robinhood Chain mainnet; nothing was sent to the chain. " +
    "Public chain data only. The stack was deployed on the fork, so the contract addresses below are the fork's, not the mainnet deployment's.",
  chainId: Number(chainId),
  forkBlock,
  forkBlockTimestamp,
  contracts: { hook: s.hookAddress, escrow: s.escrowAddress, factory: s.factoryAddress, poolManager: cfg.poolManager, universalRouter: UNIVERSAL_ROUTER },
  owner: SAFE,
  pairs: Object.fromEntries(
    [pairEntry("ETH"), usdg, cbbtc].map((p) => [p.address, { symbol: p.symbol, decimals: p.decimals }]),
  ),
  launches: Object.values(launches).map((l) => ({
    label: l.label,
    poolId: l.id,
    token: l.token,
    pair: l.pair,
    creator: l.creator,
    launchTimestamp: l.launchTs,
    stakingPool: l.stakingPool,
    creatorVault: l.creatorVault,
    txHash: l.txHash,
  })),
  steps,
  blocks,
  txs,
  logs: logs.map((l: any) => ({
    address: l.address,
    topics: l.topics,
    data: l.data,
    blockNumber: String(l.blockNumber),
    transactionHash: l.transactionHash,
    logIndex: l.index,
  })),
};

const file = path.resolve(hre.config.paths.root, "..", "indexer", "src", "v2", "fixtures", "fork-scenario.json");
mkdirSync(path.dirname(file), { recursive: true });
writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
console.log(`\nWrote ${logs.length} logs, ${Object.keys(blocks).length} blocks, ${Object.keys(txs).length} transactions to ${file}`);
console.log(`Fork block ${forkBlock}. Nothing was sent to the chain.`);
