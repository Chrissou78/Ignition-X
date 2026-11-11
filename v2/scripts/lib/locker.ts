// TokenLockerV2's constructor arguments per chain and the checks a deployment must pass.
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export type LockerArgs = {
  feeRecipient: string;
  v1Factory: string;
  v2Factory: string;
  v2StakingImpl: string;
  weth: string;
  v3PositionManager: string;
  v4PositionManager: string;
  ownerSafe: string;
  /// LOCK_FEE in the chain's native currency, wei as a decimal string (0.001 ETH on Robinhood Chain).
  lockFee: string;
};

/// How far a deployment got: "deployed" (the contract exists, ownership still with the deployer),
/// "ownership-offered" (transferOwnership(Safe) confirmed; the Safe must acceptOwnership),
/// "checks-failed" (see `problems`), "verified" (the checks passed).
export type LockerStatus = "deployed" | "ownership-offered" | "checks-failed" | "verified";

export type LockerRecord = {
  chainId: number;
  address: string;
  deployer: string;
  ownerSafe: string;
  args: LockerArgs;
  block: number;
  txHash: string;
  writtenAt: string;
  buildProfile: string;
  status: LockerStatus;
  ownershipTxHash?: string;
  problems?: string[];
};

const SAFE_4663 = "0x72388d2b7ABaC743107a3251C6652B9d49C215C4";

export const LOCKER_ARGS: Record<number, LockerArgs> = {
  4663: {
    feeRecipient: SAFE_4663,
    v1Factory: "0x29cdeC8A83cD4017eC1Ec94e71CaC200eFE4d38a",
    v2Factory: "0xd3D4ba9673Dea4c871361a305455EE128486Da7e",
    v2StakingImpl: "0xfdf045aeC907f04E181890042C671af5781314a0",
    weth: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    v3PositionManager: "0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3",
    v4PositionManager: "0x58daec3116aae6D93017bAAea7749052E8a04fA7",
    ownerSafe: SAFE_4663,
    lockFee: (10n ** 15n).toString(),
  },
  // Elysium: V4 only (no V1 factory). The owner and fee recipient are the interim plain wallet until safe.global
  // supports the chain (deploy with V2_OWNER_IS_EOA=yes). 0.001 ETH at HYPE = 0.035543 ETH is 0.028 HYPE.
  99901: {
    feeRecipient: "0x25f39aE9329bA372D13b09E2Ae31A862dfB72be9",
    v1Factory: "0x0000000000000000000000000000000000000000",
    v2Factory: "0xc6eB200f91A58C4b5Ef25Ee0cD9C67e7a6953761",
    v2StakingImpl: "0xfC8DF4251118Dfa9562368f93d0A891BC7F2a500",
    weth: "0xbA876237B0F021A6c6D852d6c26E107997cC5E81",
    v3PositionManager: "0xF025e0Fe9E331A0eF05c2ad3C4E9C64b625cda6f",
    v4PositionManager: "0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518",
    ownerSafe: "0x25f39aE9329bA372D13b09E2Ae31A862dfB72be9",
    lockFee: (28n * 10n ** 15n).toString(),
  },
};

export function lockerArgs(chainId: number): LockerArgs {
  const a = LOCKER_ARGS[chainId];
  if (!a) throw new Error(`no TokenLockerV2 arguments for chain ${chainId}`);
  return a;
}

/// The constructor's argument list, in order (the deployer is the initial owner; the Safe takes over).
export function constructorArgs(deployer: string, a: LockerArgs): string[] {
  return [deployer, a.feeRecipient, a.v1Factory, a.v2Factory, a.v2StakingImpl, a.weth, a.v3PositionManager, a.v4PositionManager, a.lockFee];
}

/// Problems with a deployed locker (empty when everything matches the record).
export async function checkLocker(ethers: any, r: LockerRecord): Promise<string[]> {
  const problems: string[] = [];
  const code = await ethers.provider.getCode(r.address);
  if (code === "0x") return [`no code at ${r.address}`];
  const l = await ethers.getContractAt("TokenLockerV2", r.address);
  const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const pairs: [string, string, string][] = [
    ["feeRecipient", await l.feeRecipient(), r.args.feeRecipient],
    ["v1Factory", await l.v1Factory(), r.args.v1Factory],
    ["v2Factory", await l.v2Factory(), r.args.v2Factory],
    ["v2StakingImpl", await l.v2StakingImpl(), r.args.v2StakingImpl],
    ["weth", await l.weth(), r.args.weth],
    ["v3PositionManager", await l.v3PositionManager(), r.args.v3PositionManager],
    ["v4PositionManager", await l.v4PositionManager(), r.args.v4PositionManager],
  ];
  for (const [name, got, want] of pairs) if (!eq(got, want)) problems.push(`${name} is ${got}, expected ${want}`);
  const owner: string = await l.owner();
  const pending: string = await l.pendingOwner();
  if (!eq(owner, r.ownerSafe) && !eq(pending, r.ownerSafe)) problems.push(`neither owner (${owner}) nor pendingOwner (${pending}) is the Safe ${r.ownerSafe}`);
  if ((await l.LOCK_FEE()) !== BigInt(r.args.lockFee)) problems.push(`LOCK_FEE is not ${r.args.lockFee}`);
  if ((await l.FEE_BPS()) !== 1000n) problems.push("FEE_BPS is not 1000");
  return problems;
}

export function lockerRecordPath(root: string, networkName: string): string {
  return path.join(root, "scripts", `deployed-locker.${networkName}.json`);
}

/// The locker records under scripts/ made for `chainId`, by file name (an unreadable record counts: it may be one).
export function lockerRecordsForChain(root: string, chainId: number | bigint): string[] {
  const dir = path.join(root, "scripts");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^deployed-locker\..+\.json$/.test(f))
    .filter((f) => {
      try {
        return BigInt(JSON.parse(readFileSync(path.join(dir, f), "utf8")).chainId) === BigInt(chainId);
      } catch {
        return true;
      }
    });
}

/// Writes the record through a temporary file, so a process killed mid-write leaves the previous version.
export function writeLockerRecord(file: string, record: LockerRecord): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n");
  renameSync(tmp, file);
}

/// checkLocker, retried: a load-balanced public RPC can serve a read from a node that has not yet seen the
/// block just mined, so a mismatch right after a transaction is only believed after `attempts` tries.
export async function checkLockerWithRetry(ethers: any, r: LockerRecord, attempts = 3, delayMs = 5000): Promise<string[]> {
  let problems: string[] = [];
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await new Promise((res) => setTimeout(res, delayMs));
    problems = await checkLocker(ethers, r);
    if (problems.length === 0) return [];
  }
  return problems;
}
