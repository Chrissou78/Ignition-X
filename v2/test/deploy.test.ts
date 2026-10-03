import { expect } from "chai";
import hre, { network } from "hardhat";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CHAINS, chainConfig, type ChainConfig } from "../scripts/chains.js";
import { NATIVE, PAIRS_4663, RANGE_WIDTH, TICK_SPACING, tickUpperFor, type PairEntry } from "../scripts/pairs.js";
import {
  liveRecordsForChain,
  preflight,
  reconcileRouters,
  recordPath,
  runDeploy,
  verifyCommands,
  type Preflight,
} from "../scripts/lib/deploy.js";
import { checkDeployment } from "../scripts/lib/check.js";
import { ARACHNID_CREATE2, deployStack, requireCode } from "../scripts/lib/stack.js";
import { ALL_HOOK_MASK, HOOK_FLAGS } from "../scripts/mineHook.js";

// The deployment scripts, offline: their refusals (none of which may ever be tested against a real
// chain), the pair ranges and chain config they would deploy, and a whole deployment on the local
// network against a real PoolManager and the real Arachnid CREATE2 runtime. The same code runs against a
// fork of mainnet in the rehearsal (scripts/rehearse.ts).

const { ethers, networkHelpers } = await network.create();

// Arachnid's deterministic-deployment-proxy runtime, exactly as eth_getCode returns it on Robinhood
// Chain, so the offline deployment goes through the same CREATE2 path as mainnet.
const ARACHNID_RUNTIME =
  "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";

const SAFE = "0x5afe00000000000000000000000000000000cafe";
const DEPLOYER = "0x1111111111111111111111111111111111111111";

async function rejects(p: Promise<unknown>, re: RegExp) {
  let error: any;
  try {
    await p;
  } catch (e) {
    error = e;
  }
  expect(error, "expected a rejection").to.not.equal(undefined);
  expect(String(error?.message)).to.match(re);
}

function pf(over: Partial<Preflight> = {}): Preflight {
  return {
    networkName: "rhfork",
    live: false,
    chainId: 4663n,
    env: { V2_OWNER_SAFE: SAFE },
    deployer: DEPLOYER,
    safeHasCode: true,
    buildProfile: "production",
    recordExists: false,
    liveRecordsForChain: [],
    ...over,
  };
}

describe("deployment scripts", () => {
  describe("preflight refusals (before any transaction)", () => {
    const run = (over: Partial<Preflight>) => () => preflight(pf(over), ethers.isAddress);

    it("refuses a live network unless CONFIRM_MAINNET=yes", () => {
      const live = { networkName: "robinhood", live: true };
      expect(run(live)).to.throw(/CONFIRM_MAINNET=yes/);
      expect(run({ ...live, env: { V2_OWNER_SAFE: SAFE, CONFIRM_MAINNET: "true" } })).to.throw(/CONFIRM_MAINNET=yes/);
      expect(run({ ...live, env: { V2_OWNER_SAFE: SAFE, CONFIRM_MAINNET: "yes" } })).to.not.throw();
    });

    it("refuses to run without a valid V2_OWNER_SAFE that is not the deployer", () => {
      expect(run({ env: {} })).to.throw(/V2_OWNER_SAFE is not set/);
      expect(run({ env: { V2_OWNER_SAFE: "  " } })).to.throw(/V2_OWNER_SAFE is not set/);
      expect(run({ env: { V2_OWNER_SAFE: "0x1234" } })).to.throw(/not a valid address/);
      expect(run({ env: { V2_OWNER_SAFE: NATIVE } })).to.throw(/not a valid address/);
      // A mixed-case address with a broken checksum is a typo, not an address.
      expect(run({ env: { V2_OWNER_SAFE: "0x5AFE00000000000000000000000000000000cafe" } })).to.throw(/not a valid address/);
      expect(run({ env: { V2_OWNER_SAFE: DEPLOYER } })).to.throw(/the deployer itself/);
    });

    it("requires the Safe to have code on a live network, and only warns on a local simulation", () => {
      const env = { V2_OWNER_SAFE: SAFE, CONFIRM_MAINNET: "yes" };
      expect(run({ live: true, networkName: "robinhood", env, safeHasCode: false })).to.throw(/has no code/);
      const { warnings } = preflight(pf({ safeHasCode: false }), ethers.isAddress);
      expect(warnings).to.have.length(1);
      expect(warnings[0]).to.match(/local simulation/);
    });

    it("requires the production build profile and refuses to overwrite a record on a live network", () => {
      const live = { live: true, networkName: "robinhood", env: { V2_OWNER_SAFE: SAFE, CONFIRM_MAINNET: "yes" } };
      expect(run({ ...live, buildProfile: "default" })).to.throw(/--build-profile production/);
      expect(run({ ...live, recordExists: true })).to.throw(/already exists/);
      // A simulation may use either profile and overwrite its own throw-away record.
      expect(run({ buildProfile: "default", recordExists: true })).to.not.throw();
    });

    it("refuses a live deployment to a chain that already has a live record under any network name", () => {
      const live = { live: true, networkName: "robinhood2", env: { V2_OWNER_SAFE: SAFE, CONFIRM_MAINNET: "yes" } };
      expect(run({ ...live, liveRecordsForChain: ["deployed.robinhood.json"] })).to.throw(/chain 4663 is already recorded in deployed.robinhood.json/);
      expect(run({ liveRecordsForChain: ["deployed.robinhood.json"] })).to.not.throw();

      // The records are matched on chain id and the `live` flag, and an unreadable one counts as live.
      const dir = mkdtempSync(path.join(os.tmpdir(), "igx-records-"));
      try {
        mkdirSync(path.join(dir, "scripts"));
        const put = (name: string, body: string) => writeFileSync(path.join(dir, "scripts", name), body);
        put("deployed.alias.json", JSON.stringify({ chainId: 4663, live: true }));
        put("deployed.rhfork.json", JSON.stringify({ chainId: 4663, live: false }));
        put("deployed.other.json", JSON.stringify({ chainId: 1, live: true }));
        put("deployed.old.json", JSON.stringify({ chainId: 4663 }));
        put("deployed.broken.json", "not json");
        put("notes.json", JSON.stringify({ chainId: 4663, live: true }));
        expect(liveRecordsForChain(dir, 4663n).sort()).to.deep.equal(["deployed.alias.json", "deployed.broken.json", "deployed.old.json"]);
        expect(liveRecordsForChain(dir, 1)).to.deep.equal(["deployed.broken.json", "deployed.other.json"]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("refuses a chain without a config entry", () => {
      expect(run({ chainId: 1n })).to.throw(/no V2 deployment config for chain 1/);
      expect(() => chainConfig(31337)).to.throw(/scripts\/chains.ts/);
    });
  });

  describe("pair ranges (brief §5)", () => {
    const bySymbol = (s: string) => PAIRS_4663.find((p) => p.symbol === s)!;

    it("reproduces V1's ETH range and the brief's USDG and cbBTC rows", () => {
      expect([bySymbol("ETH").tickLower, bySymbol("ETH").tickUpper]).to.deep.equal([46000, 206800]);
      expect([bySymbol("USDG").tickLower, bySymbol("USDG").tickUpper]).to.deep.equal([243400, 404200]);
      expect([bySymbol("cbBTC").tickLower, bySymbol("cbBTC").tickUpper]).to.deep.equal([312600, 473400]);
      // The brief's tokenized-stock row, as a check of the formula on an 18-decimal ERC-20.
      expect(tickUpperFor(18, 250)).to.equal(183200);
    });

    it("every range is on the spacing, V1's width, and inside the tick bounds in both orientations", () => {
      for (const p of PAIRS_4663) {
        expect(p.tickUpper - p.tickLower, p.symbol).to.equal(RANGE_WIDTH);
        expect(p.tickLower % TICK_SPACING, p.symbol).to.equal(0);
        expect(p.tickUpper % TICK_SPACING, p.symbol).to.equal(0);
        expect(p.tickUpper, p.symbol).to.be.lessThan(887272);
        expect(-p.tickUpper, p.symbol).to.be.greaterThan(-887272);
      }
    });
  });

  describe("chain config", () => {
    it("every address is a valid, correctly checksummed address", () => {
      for (const cfg of Object.values(CHAINS)) {
        const all = [cfg.poolManager, cfg.v4Quoter, cfg.permit2, cfg.weth, cfg.v1Factory, cfg.create2Deployer, cfg.feeWallet, ...cfg.universalRouters, ...cfg.pairs.map((p) => p.address)];
        for (const a of all) expect(ethers.getAddress(a), a).to.equal(a);
      }
    });

    it("4663 carries the fee wallet, routers and V1 factory the deploy must use", () => {
      const rh = CHAINS[4663];
      expect(rh.feeWallet).to.equal("0x72388d2b7ABaC743107a3251C6652B9d49C215C4");
      expect(rh.universalRouters).to.deep.equal(["0x8876789976dEcBfCbBbe364623C63652db8C0904", "0x204FAca1764B154221e35c0d20aBb3c525710498"]);
      expect(rh.v1Factory).to.equal("0x29cdeC8A83cD4017eC1Ec94e71CaC200eFE4d38a");
      expect(rh.create2Deployer).to.equal(ARACHNID_CREATE2);
      expect(rh.pairs.map((p) => p.symbol)).to.deep.equal(["ETH", "USDG", "cbBTC"]);
    });

    it("every configured chain has a matching explorer in hardhat.config.js, which hardhat-verify reads", () => {
      const descriptors: any = hre.config.chainDescriptors;
      for (const cfg of Object.values(CHAINS)) {
        const d = descriptors.get(BigInt(cfg.chainId));
        expect(d, `chain descriptor ${cfg.chainId}`).to.not.equal(undefined);
        expect(d.blockExplorers.blockscout.url).to.equal(cfg.explorer.url);
        expect(d.blockExplorers.blockscout.apiUrl).to.equal(cfg.explorer.apiUrl);
      }
    });
  });

  describe("a whole deployment on the local network", () => {
    let deployer: any, feeWallet: any, other: any;
    let pmAddress: string;
    let usd: any;
    let testChain: ChainConfig;
    let root: string;

    before(async () => {
      [deployer, feeWallet, other] = await ethers.getSigners();
      await networkHelpers.setCode(ARACHNID_CREATE2, ARACHNID_RUNTIME);
      const pm = await ethers.deployContract("PoolManager", [deployer.address]);
      pmAddress = await pm.getAddress();
      usd = await ethers.deployContract("MockERC20Decimals", ["Test USD", "TUSD", 6]);
      const usdPair: PairEntry = { ...PAIRS_4663.find((p) => p.symbol === "USDG")!, symbol: "TUSD", address: await usd.getAddress() };
      // A stand-in chain: no V1, and one router that is not one of the hook's Robinhood Chain defaults,
      // which is what every future chain will look like.
      testChain = {
        ...CHAINS[4663],
        chainId: 31337,
        name: "local",
        poolManager: pmAddress,
        universalRouters: [other.address],
        v1Factory: NATIVE,
        feeWallet: feeWallet.address,
        pairs: [PAIRS_4663[0], usdPair],
      };
      root = mkdtempSync(path.join(os.tmpdir(), "igx-deploy-"));
    });

    after(() => {
      delete CHAINS[31337];
      rmSync(root, { recursive: true, force: true });
    });

    it("refuses to wire anything when the CREATE2 deployer or the PoolManager has no code", async () => {
      const p = { poolManager: pmAddress, v1Factory: NATIVE, feeWallet: feeWallet.address };
      await rejects(deployStack(ethers, deployer, { ...p, create2Deployer: other.address }), /CREATE2 deployer: no code/);
      await rejects(deployStack(ethers, deployer, { ...p, poolManager: other.address }), /PoolManager: no code/);
      await rejects(requireCode(ethers, other.address, "x"), /x: no code/);
    });

    it("runDeploy deploys, wires, configures and hands ownership to the Safe, and records it all", async () => {
      CHAINS[31337] = testChain;
      const safe = await ethers.deployContract("MockERC20", ["stand-in Safe", "SAFE"]);
      const safeAddress = await safe.getAddress();
      const lines: string[] = [];
      const { record, file } = await runDeploy(
        { ethers, networkConfig: { type: "edr-simulated" } },
        { networkName: "offline", buildProfile: "default", root, env: { V2_OWNER_SAFE: safeAddress }, log: (l) => lines.push(l) },
      );

      const onDisk = JSON.parse(readFileSync(file, "utf8"));
      expect(onDisk).to.deep.equal(record);
      expect(record.status).to.equal("ownership-pending");
      expect(record.live).to.equal(false);
      expect(record.pendingTx).to.equal(undefined);
      expect(record.ownerSafe).to.equal(safeAddress);
      const c = record.contracts;
      for (const { address } of Object.values(c)) expect((await ethers.provider.getCode(address)).length).to.be.greaterThan(2);
      expect(BigInt(c.IgnitionXHook.address) & ALL_HOOK_MASK).to.equal(HOOK_FLAGS);

      const hook = await ethers.getContractAt("IgnitionXHook", c.IgnitionXHook.address);
      const escrow = await ethers.getContractAt("FeeEscrowV2", c.FeeEscrowV2.address);
      const factory = await ethers.getContractAt("LaunchFactoryV2", c.LaunchFactoryV2.address);
      const tokenDeployer = await ethers.getContractAt("TokenDeployerV2", c.TokenDeployerV2.address);
      expect(await hook.factory()).to.equal(c.LaunchFactoryV2.address);
      expect(await hook.escrow()).to.equal(c.FeeEscrowV2.address);
      expect(await tokenDeployer.factory()).to.equal(c.LaunchFactoryV2.address);
      expect(await escrow.feeWallet()).to.equal(feeWallet.address);
      expect(await factory.stakingPoolImplementation()).to.equal(c.StakingPoolV2.address);
      expect(await factory.creatorVaultImplementation()).to.equal(c.CreatorVaultV2.address);

      // The hook's Robinhood Chain defaults are switched off on a chain that does not configure them.
      expect(await hook.routerAllowed(await hook.UNIVERSAL_ROUTER())).to.equal(false);
      expect(await hook.routerAllowed(await hook.UNIVERSAL_ROUTER_2_1_2())).to.equal(false);
      expect(await hook.routerAllowed(other.address)).to.equal(true);

      expect((await factory.pairConfig(NATIVE)).tickUpper).to.equal(206800n);
      expect((await factory.pairConfig(await usd.getAddress())).tickUpper).to.equal(404200n);

      for (const x of [hook, escrow, factory]) {
        expect(await x.owner()).to.equal(deployer.address);
        expect(await x.pendingOwner()).to.equal(safeAddress);
      }
      expect(BigInt(record.totalGas)).to.equal(record.steps.reduce((a, s) => a + BigInt(s.gasUsed), 0n));
      expect(record.steps.map((s) => s.step)).to.include.members([
        "deploy IgnitionXHook (CREATE2)",
        "deploy FeeEscrowV2",
        "deploy TokenDeployerV2",
        "deploy LaunchFactoryV2",
        "tokenDeployer.setFactory",
        "hook.initialize",
        "factory.setPair TUSD",
        "hook.transferOwnership",
        "escrow.transferOwnership",
        "factory.transferOwnership",
      ]);
      expect(lines.some((l) => l.includes("ownership pending"))).to.equal(true);

      const cmds = verifyCommands(record);
      expect(cmds).to.have.length(6);
      expect(cmds[0]).to.equal(
        `npx hardhat verify blockscout --network offline --contract contracts/IgnitionXHook.sol:IgnitionXHook ${c.IgnitionXHook.address} ${pmAddress} ${deployer.address}`,
      );

      // The operator's read-only check (scripts/check.ts) passes in full, and tells pending from accepted.
      const check = await checkDeployment(ethers, record, testChain, "pending");
      expect(check.results.filter((r) => !r.ok), "failed checks").to.deep.equal([]);
      expect(check.ownership).to.equal("pending");
      expect((await checkDeployment(ethers, record, testChain, "accepted")).ok).to.equal(false);

      // Reconciling again is a no-op: nothing to send when the allowlist already matches.
      const steps: any[] = [];
      await reconcileRouters(hook, [other.address], steps);
      expect(steps).to.have.length(0);
    });

    it("a deployment that fails mid-stack leaves a partial record with every address it reached", async () => {
      CHAINS[31337] = testChain;
      const signers = await ethers.getSigners();
      const from = signers[5];
      const safe = await ethers.deployContract("MockERC20", ["stand-in Safe", "SAFE"], signers[6]);
      // The token deployer is the third transaction (hook, escrow, token deployer). Code planted at the
      // address it would be created at makes that creation fail, as any on-chain failure would.
      const nonce = await ethers.provider.getTransactionCount(from.address);
      await networkHelpers.setCode(ethers.getCreateAddress({ from: from.address, nonce: nonce + 2 }), "0x00");

      const lines: string[] = [];
      await rejects(
        runDeploy(
          { ethers, networkConfig: { type: "edr-simulated" } },
          { networkName: "partial", buildProfile: "default", root, env: { V2_OWNER_SAFE: await safe.getAddress() }, log: (l) => lines.push(l), deployer: from },
        ),
        /./,
      );

      const record = JSON.parse(readFileSync(recordPath(root, "partial"), "utf8"));
      expect(record.status).to.equal("partial:deploy FeeEscrowV2");
      expect(Object.keys(record.contracts)).to.deep.equal(["IgnitionXHook", "FeeEscrowV2"]);
      expect(record.steps.map((x: any) => x.step)).to.deep.equal(["deploy IgnitionXHook (CREATE2)", "deploy FeeEscrowV2"]);
      for (const { address } of Object.values<any>(record.contracts)) {
        expect((await ethers.provider.getCode(address)).length).to.be.greaterThan(2);
      }
      // The hook is the stranded, unwired one the runbook says to ignore: only this deployer could wire it.
      const hook = await ethers.getContractAt("IgnitionXHook", record.contracts.IgnitionXHook.address);
      expect(await hook.factory()).to.equal(NATIVE);
      expect(await hook.deployer()).to.equal(from.address);
      expect(record.contracts.FeeEscrowV2.constructorArgs[1]).to.equal(record.contracts.IgnitionXHook.address);
      // If the failing transaction had been sent, the record would name it for the explorer.
      if (record.pendingTx !== undefined) expect(record.pendingTx.step).to.equal("deploy TokenDeployerV2");
    });

    it("adopts the hook when identical calldata front-runs the hook deployment, and finishes the stack", async () => {
      const signers = await ethers.getSigners();
      const from = signers[7];
      const frontRunner = signers[8];
      const initCode = (await (await ethers.getContractFactory("IgnitionXHook")).getDeployTransaction(pmAddress, from.address)).data;
      let frontRan = "";
      const s = await deployStack(ethers, from, {
        poolManager: pmAddress,
        v1Factory: NATIVE,
        feeWallet: feeWallet.address,
        // Between mining the salt and sending, someone replays the exact calldata (salt and init code).
        onProgress: async (p) => {
          if (p.pending?.salt && !p.pending.tx && !frontRan) {
            frontRan = p.pending.address!;
            await (await frontRunner.sendTransaction({ to: ARACHNID_CREATE2, data: ethers.concat([p.pending.salt, initCode]) })).wait();
          }
        },
      });
      expect(s.hookAddress).to.equal(frontRan);
      expect(s.steps[0].step).to.match(/^deploy IgnitionXHook \(CREATE2\): already deployed by another transaction/);
      expect(await s.hook.deployer()).to.equal(from.address);
      expect(await s.hook.factory()).to.equal(s.factoryAddress);
      expect(await s.tokenDeployer.factory()).to.equal(s.factoryAddress);
    });
  });
});
