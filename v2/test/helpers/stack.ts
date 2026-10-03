// Deploying the whole V2 stack in production order. The fork tests use it against the real Robinhood
// Chain PoolManager and the real Arachnid CREATE2 deployer, and the mainnet deploy script is meant to
// run exactly this sequence, so what the fork proves is what will be deployed.

import { HOOK_FLAGS, mineHookSalt } from "./v4.js";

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
};

/// Deploy and wire the V2 stack from one EOA, in the only order that works: hook (mined CREATE2) ->
/// FeeEscrowV2 -> TokenDeployerV2 -> LaunchFactoryV2 -> tokenDeployer.setFactory(factory) ->
/// hook.initialize(factory, escrow). The same EOA must send every step: it is the hook's wiring account
/// (a constructor argument, so part of the mined address) and the only account allowed to set the
/// token deployer's factory. It starts as the owner of everything; handing ownership to a Safe is a
/// separate, later step.
export async function deployStack(ethers: any, deployer: any, p: StackParams) {
  const create2Deployer = p.create2Deployer ?? ARACHNID_CREATE2;
  if ((await ethers.provider.getCode(create2Deployer)) === "0x") throw new Error("no CREATE2 deployer at " + create2Deployer);

  const HookF = await ethers.getContractFactory("IgnitionXHook", deployer);
  const initCode: string = (await HookF.getDeployTransaction(p.poolManager, deployer.address)).data;
  const { salt, address: hookAddress } = await mineHookSalt(ethers, create2Deployer, initCode, HOOK_FLAGS);
  await (await deployer.sendTransaction({ to: create2Deployer, data: ethers.concat([salt, initCode]) })).wait();
  // The Arachnid deployer does not revert when the inner CREATE fails, so check the code landed.
  if ((await ethers.provider.getCode(hookAddress)) === "0x") throw new Error("hook deployment failed at " + hookAddress);
  const hook = await ethers.getContractAt("IgnitionXHook", hookAddress, deployer);

  const escrow = await ethers.deployContract("FeeEscrowV2", [p.poolManager, hookAddress, deployer.address, p.feeWallet], deployer);
  const escrowAddress = await escrow.getAddress();
  const tokenDeployer = await ethers.deployContract("TokenDeployerV2", [], deployer);
  const tokenDeployerAddress = await tokenDeployer.getAddress();
  const factory = await ethers.deployContract(
    "LaunchFactoryV2",
    [p.poolManager, hookAddress, escrowAddress, tokenDeployerAddress, p.v1Factory, deployer.address],
    deployer,
  );
  const factoryAddress = await factory.getAddress();
  await (await tokenDeployer.setFactory(factoryAddress)).wait();
  await (await hook.initialize(factoryAddress, escrowAddress)).wait();

  return { hook, hookAddress, hookSalt: salt, escrow, escrowAddress, tokenDeployer, tokenDeployerAddress, factory, factoryAddress };
}
