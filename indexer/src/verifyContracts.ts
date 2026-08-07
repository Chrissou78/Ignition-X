// Automatic Blockscout verification for a freshly-launched token's
// LaunchToken and StakingPool contracts. Reuses the exact same approach
// (hardhat verify, with constructor args reconstructed from on-chain state)
// used to manually verify STAG — just triggered automatically from
// indexer.ts right after a new TokenLaunched is detected, instead of by hand.
//
// Runs `npx hardhat verify` as a child process from the repo root (one level
// up from indexer/), since that's where hardhat.config.js and contracts/
// live — the indexer package itself has no hardhat/solidity tooling of its
// own. Best-effort throughout: a verification failure here should never
// crash the indexing loop, just get logged for a manual look later.
import { execFile } from "node:child_process";
import { writeFile, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, http } from "viem";
import type { ChainConfig } from "./config/chains.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", ".."); // indexer/src -> indexer -> repo root

const launchTokenAbi = [
  {
    type: "function",
    name: "getTokenInfo",
    inputs: [],
    outputs: [
      {
        type: "tuple",
        components: [
          { name: "deployer", type: "address" },
          { name: "logo", type: "string" },
          { name: "description", type: "string" },
          {
            name: "socials",
            type: "tuple",
            components: [
              { name: "telegram", type: "string" },
              { name: "twitter", type: "string" },
              { name: "discord", type: "string" },
              { name: "website", type: "string" },
              { name: "farcaster", type: "string" },
            ],
          },
        ],
      },
    ],
    stateMutability: "view",
  },
] as const;

const feeLockerAbi = [
  {
    type: "function",
    name: "positions",
    inputs: [{ type: "uint256", name: "positionId" }],
    outputs: [
      { type: "uint256", name: "tokenId" },
      { type: "address", name: "projectToken" },
      { type: "address", name: "weth" },
      { type: "address", name: "stakingPool" },
      { type: "bool", name: "exists" },
      { type: "uint256", name: "totalTokenBurned" },
      { type: "uint256", name: "burnCount" },
      { type: "uint256", name: "totalTokenClaimedToStaking" },
      { type: "uint256", name: "totalWethClaimedToStaking" },
      { type: "uint256", name: "totalWethClaimedToPlatform" },
      { type: "uint256", name: "claimCount" },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "platformRecipient",
    inputs: [],
    outputs: [{ type: "address" }],
    stateMutability: "view",
  },
] as const;

const launchFactoryAbi = [
  { type: "function", name: "feeLocker", inputs: [], outputs: [{ type: "address" }], stateMutability: "view" },
] as const;

function networkNameForChain(cfg: ChainConfig): string {
  // Matches the network names defined in hardhat.config.js.
  return cfg.slug === "robinhood" ? "robinhood" : "robinhoodTestnet";
}

function runHardhatVerify(networkName: string, address: string, constructorArgsPath?: string): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const args = ["hardhat", "verify", "--network", networkName];
    if (constructorArgsPath) args.push("--constructor-args-path", constructorArgsPath);
    args.push(address);
    // shell: true — npx is a .cmd shim on Windows; execFile without a shell
    // either fails outright or behaves inconsistently there. The production
    // indexer only ever runs on Linux, where this is a no-op difference, but
    // it's what makes local testing on Windows actually exercise this path.
    execFile("npx", args, { cwd: REPO_ROOT, timeout: 150_000, shell: true }, (err, stdout, stderr) => {
      const output = `${stdout}\n${stderr}${err ? `\n[spawn error] ${err.message}` : ""}`;
      // Blockscout's status-check step is flaky (has returned transient
      // 500/429 even when the underlying submission succeeded) — treat
      // "already verified" as success too, and let the caller do a direct
      // API check afterward for a definitive answer either way.
      const ok = !err || /already (been )?verified/i.test(output);
      resolve({ ok, output });
    });
  });
}

async function confirmVerified(explorerApiUrl: string, address: string): Promise<boolean> {
  try {
    const res = await fetch(`${explorerApiUrl}/v2/smart-contracts/${address}`);
    if (!res.ok) return false;
    const json = (await res.json()) as { is_verified?: boolean };
    return Boolean(json.is_verified);
  } catch {
    return false;
  }
}

async function verifyOne(params: {
  label: string;
  networkName: string;
  explorerApiUrl: string;
  address: string;
  constructorArgs?: unknown[];
}) {
  let argsPath: string | undefined;
  if (params.constructorArgs) {
    argsPath = path.join(REPO_ROOT, `.verify-args-${randomUUID()}.cjs`);
    await writeFile(argsPath, `module.exports = ${JSON.stringify(params.constructorArgs)};\n`);
  }

  try {
    let result = await runHardhatVerify(params.networkName, params.address, argsPath);
    if (!result.ok) {
      // One retry — Blockscout's API has been flaky enough in practice that
      // a single transient failure isn't worth treating as final.
      await new Promise((r) => setTimeout(r, 10_000));
      result = await runHardhatVerify(params.networkName, params.address, argsPath);
    }

    await new Promise((r) => setTimeout(r, 5_000));
    const confirmed = await confirmVerified(params.explorerApiUrl, params.address);
    console.log(`[verify] ${params.label} ${params.address}: ${confirmed ? "verified" : "NOT verified"}`);
    if (!confirmed) console.error(`[verify] ${params.label} last hardhat output:\n${result.output.slice(0, 2000)}`);
  } catch (err) {
    console.error(`[verify] ${params.label} ${params.address} threw:`, err);
  } finally {
    if (argsPath) await unlink(argsPath).catch(() => {});
  }
}

export async function verifyNewLaunch(
  cfg: ChainConfig,
  launch: { tokenAddress: string; positionId: string; poolAddress: string; name: string; symbol: string }
) {
  const networkName = networkNameForChain(cfg);
  const explorerApiUrl = `${cfg.explorerUrl}/api`;
  const client = createPublicClient({ transport: http(cfg.rpcUrl) });

  // --- LaunchToken ---
  try {
    const info = (await client.readContract({
      address: launch.tokenAddress as `0x${string}`,
      abi: launchTokenAbi,
      functionName: "getTokenInfo",
    })) as any;

    await verifyOne({
      label: "LaunchToken",
      networkName,
      explorerApiUrl,
      address: launch.tokenAddress,
      constructorArgs: [
        launch.name,
        launch.symbol,
        cfg.factoryAddress,
        {
          deployer: info.deployer,
          logo: info.logo,
          description: info.description,
          socials: {
            telegram: info.socials.telegram,
            twitter: info.socials.twitter,
            discord: info.socials.discord,
            website: info.socials.website,
            farcaster: info.socials.farcaster,
          },
        },
      ],
    });
  } catch (err) {
    console.error(`[verify] LaunchToken ${launch.tokenAddress}: failed to read on-chain TokenInfo:`, err);
  }

  // --- StakingPool ---
  try {
    const feeLockerAddress = (await client.readContract({
      address: cfg.factoryAddress,
      abi: launchFactoryAbi,
      functionName: "feeLocker",
    })) as `0x${string}`;

    const pos = (await client.readContract({
      address: feeLockerAddress,
      abi: feeLockerAbi,
      functionName: "positions",
      args: [BigInt(launch.positionId)],
    })) as any;

    const stakingPoolAddress = pos[3] as string;
    const exists = pos[4] as boolean;
    if (!exists || !stakingPoolAddress || /^0x0+$/.test(stakingPoolAddress)) {
      console.error(`[verify] StakingPool for ${launch.tokenAddress}: position/staking pool not found yet, skipping`);
      return;
    }

    const treasury = (await client.readContract({
      address: feeLockerAddress,
      abi: feeLockerAbi,
      functionName: "platformRecipient",
    })) as `0x${string}`;

    await verifyOne({
      label: "StakingPool",
      networkName,
      explorerApiUrl,
      address: stakingPoolAddress,
      constructorArgs: [launch.tokenAddress, cfg.wethAddress, launch.poolAddress, treasury, cfg.factoryAddress],
    });
  } catch (err) {
    console.error(`[verify] StakingPool for ${launch.tokenAddress}: failed:`, err);
  }
}

// LaunchNFT collections are EIP-1167 minimal-proxy clones, not their own
// compiled contract — there's no separate source to submit for a clone the
// way LaunchToken/StakingPool above need. Blockscout auto-detects the EIP-
// 1167 proxy pattern and shows the clone as "verified" (proxied to a
// verified implementation) once LaunchNFT.sol's implementation contract
// itself has been verified once — this just confirms that auto-detection
// actually happened and logs a clear warning if a given chain's explorer
// doesn't support it, rather than silently assuming success.
export async function verifyNewCollection(
  cfg: ChainConfig,
  collection: { collectionAddress: string; name: string; symbol: string }
) {
  const explorerApiUrl = `${cfg.explorerUrl}/api`;
  // Give Blockscout's indexer a moment to notice the freshly-deployed clone
  // before asking whether it's been proxy-detected yet.
  await new Promise((r) => setTimeout(r, 15_000));
  const confirmed = await confirmVerified(explorerApiUrl, collection.collectionAddress);
  console.log(
    `[verify] LaunchNFT clone "${collection.name}" (${collection.symbol}) ${collection.collectionAddress}: ${
      confirmed ? "verified (proxy-detected)" : "NOT auto-detected as verified yet"
    }`
  );
}
