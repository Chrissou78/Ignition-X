// Deploying and wiring the whole V2 stack in production order. scripts/deploy.ts runs this against the
// chain, and the fork tests run exactly the same code against a local fork of it, so what the fork
// proves is what will be deployed.
//
// Every step waits for its receipt, checks its status, and checks that code landed at the address
// before the next step uses it. A deployment that fails on a live chain is only visible in its receipt,
// and the last step, `hook.initialize`, can only ever run once: wiring the hook to an address without
// code would brick it. Progress is reported before and after every transaction (`onProgress`), so the
// caller can keep a record of the addresses reached if the deployment stops part-way.

import { HOOK_FLAGS, mineHookSalt } from "../mineHook.js";

/// Robinhood Chain's native settings, the values the factory had as constants before they became per-chain.
export const ROBINHOOD_CREATION_FEE = 5n * 10n ** 14n; // 0.0005 ETH
export const ROBINHOOD_NATIVE_TICK_LOWER = 46_000;

/// The canonical CREATE2 deployer (Arachnid's "deterministic-deployment-proxy"), present on Robinhood
/// Chain with its canonical runtime (brief §2). Its calldata is the salt followed by the init code; it
/// reverts when its CREATE2 fails, for example because the address is already taken.
export const ARACHNID_CREATE2 = "0x4e59b44847b379578588920cA78FbF26c0B4956C";

export type StackParams = {
  /// The Uniswap V4 PoolManager the hook and the launches live on.
  poolManager: string;
  /// The newest V1 LaunchFactory, whose tickers V2 reserves (zero on a chain without V1).
  v1Factory: string;
  /// The chain's wrapped native token, which the factory prices every non-native pair against.
  weth: string;
  /// The chain's Uniswap V3 factory, whose pools alone may price a pair.
  v3Factory: string;
  /// Where the escrow sends creation fees and the platform's share.
  feeWallet: string;
  /// The factory's native settings (LaunchFactoryV2 CREATION_FEE and ETH_TICK_LOWER), amounts of the chain's
  /// native currency. scripts/lib/deploy.ts always passes the chain's own (scripts/chains.ts); the defaults,
  /// Robinhood Chain's, are for the tests.
  creationFee?: bigint;
  nativeTickLower?: number;
  /// The CREATE2 deployer the hook address is mined against.
  create2Deployer?: string;
  /// Blocks to wait for on every transaction. One is enough on a single-sequencer chain, whose
  /// sequencer orders transactions finally; more only slows the deploy down.
  confirmations?: number;
  /// Progress output; silent when omitted, which is what the tests want.
  log?: (line: string) => void;
  /// Called before the hook transaction is sent, after every transaction is sent, and after every step
  /// is confirmed, with everything known so far. scripts/deploy.ts writes a partial record from it.
  onProgress?: (p: StackProgress) => void | Promise<void>;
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

/// The addresses a deployment has reached. Only confirmed contracts are listed.
export type StackAddresses = {
  hook?: string;
  hookSalt?: string;
  escrow?: string;
  tokenDeployer?: string;
  factory?: string;
  stakingPoolImplementation?: string;
  creatorVaultImplementation?: string;
};

/// A transaction that was sent (or, for the hook, is about to be) but is not confirmed yet. If the
/// deployment stops here, its hash, when there is one, is what to look up on the explorer.
export type PendingTx = { step: string; tx?: string; address?: string; salt?: string };

export type StackProgress = {
  /// The last confirmed step, or "started".
  lastStep: string;
  pending?: PendingTx;
  addresses: StackAddresses;
  steps: DeployStep[];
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

/// Deploys a contract from `deployer`, reports the sent transaction, waits for it to be mined and checks
/// that its code is there.
async function deploy(
  ethers: any,
  deployer: any,
  name: string,
  args: unknown[],
  steps: DeployStep[],
  confirmations: number,
  sent: (pending: PendingTx) => Promise<void>,
) {
  const contract = await ethers.deployContract(name, args, deployer);
  const address: string = await contract.getAddress();
  const tx = contract.deploymentTransaction();
  await sent({ step: `deploy ${name}`, tx: tx.hash, address });
  const receipt = await confirmTx(tx, `deploy ${name}`, steps, confirmations, address);
  if (receipt.contractAddress != null && !sameAddress(receipt.contractAddress, address)) {
    throw new Error(`deploy ${name}: receipt names ${receipt.contractAddress}, expected ${address}`);
  }
  await requireCode(ethers, address, `deploy ${name}`);
  return { contract, address };
}

/// Whether the code at the mined hook address is a hook this deployment can adopt: present, naming our
/// EOA as its wiring account and our PoolManager, and not wired yet.
async function adoptableHook(ethers: any, hookAddress: string, deployer: string, poolManager: string): Promise<boolean> {
  if ((await ethers.provider.getCode(hookAddress)) === "0x") return false;
  try {
    const hook = await ethers.getContractAt("IgnitionXHook", hookAddress);
    return sameAddress(await hook.deployer(), deployer) && sameAddress(await hook.poolManager(), poolManager)
      && BigInt(await hook.factory()) === 0n;
  } catch {
    return false;
  }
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
  const addresses: StackAddresses = {};
  let lastStep = "started";
  const report = async (pending?: PendingTx) => {
    await p.onProgress?.({ lastStep, pending, addresses: { ...addresses }, steps: [...steps] });
  };
  const confirmed = async (step: string) => {
    lastStep = step;
    await report();
  };

  await requireCode(ethers, create2Deployer, "CREATE2 deployer");
  await requireCode(ethers, p.poolManager, "PoolManager");
  if (BigInt(p.v1Factory) !== 0n) await requireCode(ethers, p.v1Factory, "V1 factory");
  await requireCode(ethers, p.weth, "WETH");
  await requireCode(ethers, p.v3Factory, "Uniswap V3 factory");
  if (BigInt(p.feeWallet) === 0n) throw new Error("fee wallet is the zero address");

  // 1. The hook, at an address whose low 14 bits are its permission flags.
  const HookF = await ethers.getContractFactory("IgnitionXHook", deployer);
  const initCode: string = (await HookF.getDeployTransaction(p.poolManager, deployer.address)).data;
  const { salt, address: hookAddress } = await mineHookSalt(ethers, create2Deployer, initCode, HOOK_FLAGS);
  log(`  hook salt ${salt} -> ${hookAddress}`);
  const hookStep = "deploy IgnitionXHook (CREATE2)";
  await report({ step: hookStep, address: hookAddress, salt });
  let hookTxHash: string | undefined;
  try {
    const hookTx = await deployer.sendTransaction({ to: create2Deployer, data: ethers.concat([salt, initCode]) });
    hookTxHash = hookTx.hash;
    await report({ step: hookStep, tx: hookTx.hash, address: hookAddress, salt });
    await confirmTx(hookTx, hookStep, steps, confirmations, hookAddress);
  } catch (e) {
    // The Arachnid deployer reverts when the address is already taken. That happens when someone sends
    // the same salt and init code first (both are public once our transaction is in the mempool), or
    // when our own transaction succeeded and only the RPC lost its receipt. Either way the contract there
    // is ours: a CREATE2 address commits to the deployer contract, the salt and the hash of the init
    // code, and the init code includes our EOA as the wiring account, so the code at this address can
    // only be this build of the hook, wireable only by us. It is adopted if it is still unwired;
    // anything else (no code, or already wired) stops the deployment.
    if (!(await adoptableHook(ethers, hookAddress, deployer.address, p.poolManager))) throw e;
    const rc = hookTxHash ? await ethers.provider.getTransactionReceipt(hookTxHash).catch(() => null) : null;
    const ours = rc !== null && rc.status === 1;
    const note = hookTxHash === undefined
      ? ": already deployed by another transaction; ours was not sent"
      : rc === null
        ? ": already deployed; our transaction's receipt is unavailable"
        : ours ? "" : ": already deployed by another transaction";
    steps.push({
      step: hookStep + note,
      tx: hookTxHash ?? "",
      block: rc?.blockNumber ?? 0,
      gasUsed: rc?.gasUsed ?? 0n,
      address: hookAddress,
    });
    log(`  the hook is already at ${hookAddress}${ours ? " (our transaction; its receipt was lost at first)" : note}: identical code, unwired, adopted`);
  }
  await requireCode(ethers, hookAddress, "deploy IgnitionXHook");
  if ((BigInt(hookAddress) & 0x3fffn) !== HOOK_FLAGS) throw new Error("hook address does not carry the flags");
  const hook = await ethers.getContractAt("IgnitionXHook", hookAddress, deployer);
  if (!sameAddress(await hook.deployer(), deployer.address)) throw new Error("hook deployed with the wrong wiring account");
  addresses.hook = hookAddress;
  addresses.hookSalt = salt;
  log(`  IgnitionXHook    ${hookAddress}`);
  await confirmed(hookStep);

  // 2-4. The escrow, the token deployer and the factory, each confirmed before the next names it.
  const sent = (pending: PendingTx) => report(pending);
  const { contract: escrow, address: escrowAddress } = await deploy(
    ethers, deployer, "FeeEscrowV2", [p.poolManager, hookAddress, deployer.address, p.feeWallet], steps, confirmations, sent,
  );
  addresses.escrow = escrowAddress;
  log(`  FeeEscrowV2      ${escrowAddress}`);
  await confirmed("deploy FeeEscrowV2");
  const { contract: tokenDeployer, address: tokenDeployerAddress } = await deploy(
    ethers, deployer, "TokenDeployerV2", [], steps, confirmations, sent,
  );
  addresses.tokenDeployer = tokenDeployerAddress;
  log(`  TokenDeployerV2  ${tokenDeployerAddress}`);
  await confirmed("deploy TokenDeployerV2");
  const { contract: factory, address: factoryAddress } = await deploy(
    ethers, deployer, "LaunchFactoryV2",
    [
      p.poolManager, hookAddress, escrowAddress, tokenDeployerAddress, p.weth, p.v3Factory, p.v1Factory, deployer.address,
      p.creationFee ?? ROBINHOOD_CREATION_FEE, p.nativeTickLower ?? ROBINHOOD_NATIVE_TICK_LOWER,
    ],
    steps, confirmations, sent,
  );
  const stakingPoolImplementation: string = await factory.stakingPoolImplementation();
  const creatorVaultImplementation: string = await factory.creatorVaultImplementation();
  await requireCode(ethers, stakingPoolImplementation, "StakingPoolV2 implementation");
  await requireCode(ethers, creatorVaultImplementation, "CreatorVaultV2 implementation");
  Object.assign(addresses, { factory: factoryAddress, stakingPoolImplementation, creatorVaultImplementation });
  log(`  LaunchFactoryV2  ${factoryAddress}`);
  await confirmed("deploy LaunchFactoryV2");

  // 5-6. Wiring. Both calls are one-shot, so each is confirmed and read back.
  const setFactoryTx = await tokenDeployer.setFactory(factoryAddress);
  await sent({ step: "tokenDeployer.setFactory", tx: setFactoryTx.hash });
  await confirmTx(setFactoryTx, "tokenDeployer.setFactory", steps, confirmations);
  if (!sameAddress(await tokenDeployer.factory(), factoryAddress)) throw new Error("tokenDeployer.factory() does not read back");
  await confirmed("tokenDeployer.setFactory");
  const initializeTx = await hook.initialize(factoryAddress, escrowAddress);
  await sent({ step: "hook.initialize", tx: initializeTx.hash });
  await confirmTx(initializeTx, "hook.initialize", steps, confirmations);
  if (!sameAddress(await hook.factory(), factoryAddress) || !sameAddress(await hook.escrow(), escrowAddress)) {
    throw new Error("hook wiring does not read back");
  }
  log("  wired: tokenDeployer.setFactory, hook.initialize");
  await confirmed("hook.initialize");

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
