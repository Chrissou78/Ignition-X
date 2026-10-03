// Deploying and wiring the whole V2 stack in production order. scripts/deploy.ts runs this against the
// chain, and the fork tests run exactly the same code against a local fork of it, so what the fork
// proves is what will be deployed.
//
// On a live chain a failed deployment does not throw by itself: the Arachnid deployer swallows a failed
// inner CREATE, and a plain deployment that runs out of gas is only visible in its receipt. Every step
// here therefore waits for its receipt, checks its status, and checks that code landed at the address
// before the next step uses it. That matters most for the last step: `hook.initialize` can only ever
// run once, so wiring the hook to an address without code would brick it.

import { HOOK_FLAGS, mineHookSalt } from "../mineHook.js";

/// The canonical CREATE2 deployer (Arachnid's "deterministic-deployment-proxy"), present on Robinhood
/// Chain with its canonical runtime (brief §2). Its calldata is the salt followed by the init code.
export const ARACHNID_CREATE2 = "0x4e59b44847b379578588920cA78FbF26c0B4956C";

export type StackParams = {
  /// The Uniswap V4 PoolManager the hook and the launches live on.
  poolManager: string;
  /// The newest V1 LaunchFactory, whose tickers V2 reserves (zero on a chain without V1).
  v1Factory: string;
  /// Where the escrow sends creation fees and the platform's share.
  feeWallet: string;
  /// The CREATE2 deployer the hook address is mined against.
  create2Deployer?: string;
  /// Blocks to wait for on every transaction. One is enough on a single-sequencer chain, whose
  /// sequencer orders transactions finally; more only slows the deploy down.
  confirmations?: number;
  /// Progress output; silent when omitted, which is what the tests want.
  log?: (line: string) => void;
};

/// One transaction of the deployment, for the gas report and the deployment record.
export type DeployStep = {
  step: string;
  tx: string;
  block: number;
  gasUsed: bigint;
  /// The contract the step created, if it created one.
  address?: string;
};

/// Waits for a transaction's receipt and refuses to go on unless it succeeded. ethers already throws on
/// a reverted receipt; the explicit status check keeps that guarantee independent of the library.
export async function confirmTx(tx: any, step: string, steps: DeployStep[], confirmations = 1, address?: string) {
  const receipt = await tx.wait(confirmations);
  if (receipt === null || receipt.status !== 1) throw new Error(`${step}: transaction ${tx.hash} failed`);
  steps.push({ step, tx: tx.hash, block: receipt.blockNumber, gasUsed: receipt.gasUsed, address });
  return receipt;
}

/// Address equality regardless of checksum casing.
export function sameAddress(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/// Refuses an address without code: everything this deployment wires together must already exist.
export async function requireCode(ethers: any, address: string, what: string) {
  if ((await ethers.provider.getCode(address)) === "0x") throw new Error(`${what}: no code at ${address}`);
}

/// Deploys a contract from `deployer`, waits for it to be mined and checks that its code is there.
async function deploy(ethers: any, deployer: any, name: string, args: unknown[], steps: DeployStep[], confirmations: number) {
  const contract = await ethers.deployContract(name, args, deployer);
  const address: string = await contract.getAddress();
  const receipt = await confirmTx(contract.deploymentTransaction(), `deploy ${name}`, steps, confirmations, address);
  if (receipt.contractAddress != null && !sameAddress(receipt.contractAddress, address)) {
    throw new Error(`deploy ${name}: receipt names ${receipt.contractAddress}, expected ${address}`);
  }
  await requireCode(ethers, address, `deploy ${name}`);
  return { contract, address };
}

/// Deploy and wire the V2 stack from one EOA, in the only order that works: hook (mined CREATE2) ->
/// FeeEscrowV2 -> TokenDeployerV2 -> LaunchFactoryV2 (which deploys the StakingPoolV2 and CreatorVaultV2
/// implementations in its constructor) -> tokenDeployer.setFactory(factory) -> hook.initialize(factory,
/// escrow). The same EOA must send every step: it is the hook's wiring account (a constructor argument,
/// so part of the mined address) and the only account allowed to set the token deployer's factory. It
/// starts as the owner of everything; handing ownership to a Safe is a separate, later step.
export async function deployStack(ethers: any, deployer: any, p: StackParams) {
  const create2Deployer = p.create2Deployer ?? ARACHNID_CREATE2;
  const confirmations = p.confirmations ?? 1;
  const log = p.log ?? (() => {});
  const steps: DeployStep[] = [];

  await requireCode(ethers, create2Deployer, "CREATE2 deployer");
  await requireCode(ethers, p.poolManager, "PoolManager");
  if (BigInt(p.v1Factory) !== 0n) await requireCode(ethers, p.v1Factory, "V1 factory");
  if (BigInt(p.feeWallet) === 0n) throw new Error("fee wallet is the zero address");

  // 1. The hook, at an address whose low 14 bits are its permission flags.
  const HookF = await ethers.getContractFactory("IgnitionXHook", deployer);
  const initCode: string = (await HookF.getDeployTransaction(p.poolManager, deployer.address)).data;
  const { salt, address: hookAddress } = await mineHookSalt(ethers, create2Deployer, initCode, HOOK_FLAGS);
  log(`  hook salt ${salt} -> ${hookAddress}`);
  const hookTx = await deployer.sendTransaction({ to: create2Deployer, data: ethers.concat([salt, initCode]) });
  await confirmTx(hookTx, "deploy IgnitionXHook (CREATE2)", steps, confirmations, hookAddress);
  // The Arachnid deployer does not revert when the inner CREATE fails, so a successful receipt proves
  // nothing on its own: the code has to be there.
  await requireCode(ethers, hookAddress, "deploy IgnitionXHook");
  if ((BigInt(hookAddress) & 0x3fffn) !== HOOK_FLAGS) throw new Error("hook address does not carry the flags");
  const hook = await ethers.getContractAt("IgnitionXHook", hookAddress, deployer);
  if (!sameAddress(await hook.deployer(), deployer.address)) throw new Error("hook deployed with the wrong wiring account");
  log(`  IgnitionXHook    ${hookAddress}`);

  // 2-4. The escrow, the token deployer and the factory, each confirmed before the next names it.
  const { contract: escrow, address: escrowAddress } = await deploy(
    ethers, deployer, "FeeEscrowV2", [p.poolManager, hookAddress, deployer.address, p.feeWallet], steps, confirmations,
  );
  log(`  FeeEscrowV2      ${escrowAddress}`);
  const { contract: tokenDeployer, address: tokenDeployerAddress } = await deploy(
    ethers, deployer, "TokenDeployerV2", [], steps, confirmations,
  );
  log(`  TokenDeployerV2  ${tokenDeployerAddress}`);
  const { contract: factory, address: factoryAddress } = await deploy(
    ethers, deployer, "LaunchFactoryV2",
    [p.poolManager, hookAddress, escrowAddress, tokenDeployerAddress, p.v1Factory, deployer.address],
    steps, confirmations,
  );
  log(`  LaunchFactoryV2  ${factoryAddress}`);
  const stakingPoolImplementation: string = await factory.stakingPoolImplementation();
  const creatorVaultImplementation: string = await factory.creatorVaultImplementation();
  await requireCode(ethers, stakingPoolImplementation, "StakingPoolV2 implementation");
  await requireCode(ethers, creatorVaultImplementation, "CreatorVaultV2 implementation");

  // 5-6. Wiring. Both calls are one-shot, so each is confirmed and read back.
  await confirmTx(await tokenDeployer.setFactory(factoryAddress), "tokenDeployer.setFactory", steps, confirmations);
  if (!sameAddress(await tokenDeployer.factory(), factoryAddress)) throw new Error("tokenDeployer.factory() does not read back");
  await confirmTx(await hook.initialize(factoryAddress, escrowAddress), "hook.initialize", steps, confirmations);
  if (!sameAddress(await hook.factory(), factoryAddress) || !sameAddress(await hook.escrow(), escrowAddress)) {
    throw new Error("hook wiring does not read back");
  }
  log("  wired: tokenDeployer.setFactory, hook.initialize");

  return {
    hook,
    hookAddress,
    hookSalt: salt,
    escrow,
    escrowAddress,
    tokenDeployer,
    tokenDeployerAddress,
    factory,
    factoryAddress,
    stakingPoolImplementation,
    creatorVaultImplementation,
    steps,
  };
}

export type Stack = Awaited<ReturnType<typeof deployStack>>;
