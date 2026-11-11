import "dotenv/config";
import { createPublicClient, createWalletClient, parseAbi, formatEther } from "viem";
import { rpcTransport } from "./lib/rpcTransport.js";
import { privateKeyToAccount } from "viem/accounts";
import { chains, type ChainConfig } from "./config/chains.js";
import { supabase } from "./lib/supabase.js";
import { isZeroAddress } from "./lib/v1Stack.js";
import { v2Deployments } from "./v2/generated.js";

// Below this, the gas cost of claiming likely exceeds the reward recovered —
// skip rather than burn the keeper wallet's gas on dust.
const MIN_CLAIM_WEI = 200_000_000_000_000n; // 0.0002 ETH

const feeRouterAbi = parseAbi([
  "function accruedFees(address token) view returns (uint256)",
  "function claimFees(address token) external",
]);
const disperseAbi = parseAbi([
  "function accruedFee() view returns (uint256)",
  "function claimFee() external",
]);
const launchFactoryAbi = parseAbi([
  "function feeLocker() view returns (address)",
  "function positionManager() view returns (address)",
]);
const feeLockerAbi = parseAbi([
  "function positions(uint256 positionId) view returns (uint256 tokenId, address projectToken, address weth, address stakingPool, bool exists, uint256 totalTokenBurned, uint256 burnCount, uint256 totalTokenClaimedToStaking, uint256 totalWethClaimedToStaking, uint256 totalWethClaimedToPlatform, uint256 claimCount)",
  "function collectAndDistribute(uint256 positionId) external",
]);
const positionManagerAbi = parseAbi([
  "function collect((uint256 tokenId, address recipient, uint128 amount0Max, uint128 amount1Max) params) returns (uint256 amount0, uint256 amount1)",
]);

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;
const MAX_UINT128 = (1n << 128n) - 1n;

function getAccount() {
  const pk = process.env.FEE_CLAIMER_PRIVATE_KEY;
  if (!pk) throw new Error("FEE_CLAIMER_PRIVATE_KEY is not set");
  return privateKeyToAccount((pk.startsWith("0x") ? pk : `0x${pk}`) as `0x${string}`);
}

async function getChainRowId(slug: string): Promise<number | null> {
  const { data, error } = await supabase.from("chains").select("id").eq("slug", slug).maybeSingle();
  if (error) throw error;
  return data?.id ?? null;
}

async function getLaunches(chainRowId: number) {
  const { data, error } = await supabase
    .from("launches")
    .select("token_address, position_id")
    .eq("chain_id", chainRowId)
    // V1 launches only: a V2 (Uniswap V4) launch has no pool contract and no
    // FeeLocker position (BigInt(null) would throw below), and its fees are
    // distributed by its own escrow, not claimed here.
    .not("pool_address", "is", null);
  if (error) throw error;
  return data ?? [];
}

async function claimFromFeeRouter(
  label: string,
  routerAddress: `0x${string}`,
  tokens: `0x${string}`[],
  publicClient: ReturnType<typeof createPublicClient>,
  walletClient: ReturnType<typeof createWalletClient>,
  account: ReturnType<typeof privateKeyToAccount>
) {
  if (isZeroAddress(routerAddress)) return; // a V2-only chain has no such router
  for (const token of tokens) {
    let amount: bigint;
    try {
      amount = (await publicClient.readContract({
        address: routerAddress,
        abi: feeRouterAbi,
        functionName: "accruedFees",
        args: [token],
      })) as bigint;
    } catch (err) {
      console.error(`[feeClaimer] ${label} accruedFees(${token}) read failed:`, err);
      continue;
    }

    if (amount < MIN_CLAIM_WEI) {
      if (amount > 0n) console.log(`[feeClaimer] ${label} ${token}: ${formatEther(amount)} accrued, below threshold — skipping`);
      continue;
    }

    console.log(`[feeClaimer] ${label} ${token}: claiming ${formatEther(amount)}`);
    try {
      const hash = await walletClient.writeContract({
        address: routerAddress,
        abi: feeRouterAbi,
        functionName: "claimFees",
        args: [token],
        account,
        chain: undefined,
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      console.log(`[feeClaimer] ${label} ${token}: claim tx ${hash} status=${receipt.status}`);
    } catch (err) {
      console.error(`[feeClaimer] ${label} ${token}: claim failed:`, err);
    }
  }
}

async function claimDisperseFee(
  cfg: ChainConfig,
  publicClient: ReturnType<typeof createPublicClient>,
  walletClient: ReturnType<typeof createWalletClient>,
  account: ReturnType<typeof privateKeyToAccount>
) {
  if (isZeroAddress(cfg.disperseAddress)) return;
  let amount: bigint;
  try {
    amount = (await publicClient.readContract({
      address: cfg.disperseAddress,
      abi: disperseAbi,
      functionName: "accruedFee",
    })) as bigint;
  } catch (err) {
    console.error(`[feeClaimer][${cfg.slug}] DisperseFee accruedFee() read failed:`, err);
    return;
  }

  if (amount < MIN_CLAIM_WEI) {
    if (amount > 0n) console.log(`[feeClaimer][${cfg.slug}] DisperseFee: ${formatEther(amount)} accrued, below threshold — skipping`);
    return;
  }

  console.log(`[feeClaimer][${cfg.slug}] DisperseFee: claiming ${formatEther(amount)}`);
  try {
    const hash = await walletClient.writeContract({
      address: cfg.disperseAddress,
      abi: disperseAbi,
      functionName: "claimFee",
      account,
      chain: undefined,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    console.log(`[feeClaimer][${cfg.slug}] DisperseFee: claim tx ${hash} status=${receipt.status}`);
  } catch (err) {
    console.error(`[feeClaimer][${cfg.slug}] DisperseFee: claim failed:`, err);
  }
}

async function claimLaunchPositions(
  cfg: ChainConfig,
  launches: { token_address: string; position_id: number | string }[],
  publicClient: ReturnType<typeof createPublicClient>,
  walletClient: ReturnType<typeof createWalletClient>,
  account: ReturnType<typeof privateKeyToAccount>
) {
  if (launches.length === 0 || isZeroAddress(cfg.factoryAddress)) return;

  // FeeLocker is deployed fresh per LaunchFactory instance — read it live off
  // the factory instead of hardcoding it, so this never drifts out of sync
  // with whichever factory generation is actually live.
  let feeLockerAddress: `0x${string}`;
  let positionManagerAddress: `0x${string}`;
  try {
    feeLockerAddress = (await publicClient.readContract({
      address: cfg.factoryAddress,
      abi: launchFactoryAbi,
      functionName: "feeLocker",
    })) as `0x${string}`;
    positionManagerAddress = (await publicClient.readContract({
      address: cfg.factoryAddress,
      abi: launchFactoryAbi,
      functionName: "positionManager",
    })) as `0x${string}`;
  } catch (err) {
    console.error(`[feeClaimer][${cfg.slug}] failed to read feeLocker/positionManager off factory:`, err);
    return;
  }

  for (const launch of launches) {
    const positionId = BigInt(launch.position_id);
    let pos: readonly [bigint, `0x${string}`, `0x${string}`, `0x${string}`, boolean, bigint, bigint, bigint, bigint, bigint, bigint];
    try {
      pos = (await publicClient.readContract({
        address: feeLockerAddress,
        abi: feeLockerAbi,
        functionName: "positions",
        args: [positionId],
      })) as typeof pos;
    } catch (err) {
      console.error(`[feeClaimer][${cfg.slug}] positions(${positionId}) read failed:`, err);
      continue;
    }

    const [tokenId, projectToken, weth, , exists] = pos;
    if (!exists) continue;

    let amount0: bigint, amount1: bigint;
    try {
      const result = (await publicClient.simulateContract({
        address: positionManagerAddress,
        abi: positionManagerAbi,
        functionName: "collect",
        args: [{ tokenId, recipient: feeLockerAddress, amount0Max: MAX_UINT128, amount1Max: MAX_UINT128 }],
        account: feeLockerAddress, // preview only — collect() requires the position's owner/operator as caller
      })) as { result: readonly [bigint, bigint] };
      [amount0, amount1] = result.result;
    } catch (err) {
      console.error(`[feeClaimer][${cfg.slug}] collect() preview failed for position ${positionId}:`, err);
      continue;
    }

    const wethIsToken0 = BigInt(weth) < BigInt(projectToken);
    const wethAmount = wethIsToken0 ? amount0 : amount1;

    if (wethAmount < MIN_CLAIM_WEI) {
      if (wethAmount > 0n) {
        console.log(`[feeClaimer][${cfg.slug}] position ${positionId} (${launch.token_address}): ${formatEther(wethAmount)} WETH pending, below threshold — skipping`);
      }
      continue;
    }

    console.log(`[feeClaimer][${cfg.slug}] position ${positionId} (${launch.token_address}): collecting ~${formatEther(wethAmount)} WETH-side fees`);
    try {
      const hash = await walletClient.writeContract({
        address: feeLockerAddress,
        abi: feeLockerAbi,
        functionName: "collectAndDistribute",
        args: [positionId],
        account,
        chain: undefined,
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      console.log(`[feeClaimer][${cfg.slug}] position ${positionId}: collect tx ${hash} status=${receipt.status}`);
    } catch (err) {
      console.error(`[feeClaimer][${cfg.slug}] position ${positionId}: collectAndDistribute failed:`, err);
    }
  }
}

// V2: the platform's 0.5% (and the snipe tax, in the launched token) accrues on the hook, per currency, and reaches the
// fee wallet only when someone calls FeeEscrowV2.sweepPlatform(currency). Nothing did, so the fees sat on the hook
// (0.6 ETH by 2026-10-28). The sweep is permissionless and pays only the escrow's fixed fee wallet.
const v2HookAbi = parseAbi(["function platformOwed(address c) view returns (uint256)"]);
const v2EscrowAbi = parseAbi(["function sweepPlatform(address c) external"]);

async function sweepV2Platform(
  cfg: ChainConfig,
  tokens: `0x${string}`[],
  publicClient: ReturnType<typeof createPublicClient>,
  walletClient: ReturnType<typeof createWalletClient>,
  account: ReturnType<typeof privateKeyToAccount>
) {
  const d = (v2Deployments as Record<number, { hook: `0x${string}`; escrow: `0x${string}`; pairs: readonly { symbol: string; address: string }[] }>)[cfg.chainId];
  if (!d) return;
  const currencies = new Map<string, string>();
  for (const p of d.pairs) currencies.set(p.address.toLowerCase(), p.symbol);
  for (const t of tokens) if (!currencies.has(t.toLowerCase())) currencies.set(t.toLowerCase(), t);

  for (const [currency, label] of currencies) {
    let owed: bigint;
    try {
      owed = (await publicClient.readContract({ address: d.hook, abi: v2HookAbi, functionName: "platformOwed", args: [currency as `0x${string}`] })) as bigint;
    } catch (err) {
      console.error(`[feeClaimer][${cfg.slug}] V2 platformOwed(${label}) read failed:`, err);
      continue;
    }
    if (owed === 0n) continue;
    // Native ETH keeps the dust threshold the other claims use; any other currency is swept when anything is owed
    // (its value in ETH is not known here, and a sweep costs a fraction of a cent of gas on this chain).
    if (currency === ZERO_ADDRESS.toLowerCase() && owed < MIN_CLAIM_WEI) {
      console.log(`[feeClaimer][${cfg.slug}] V2 platform ETH: ${formatEther(owed)} owed, below threshold — skipping`);
      continue;
    }
    console.log(`[feeClaimer][${cfg.slug}] V2 platform ${label}: sweeping ${owed} (raw units)`);
    try {
      const hash = await walletClient.writeContract({ address: d.escrow, abi: v2EscrowAbi, functionName: "sweepPlatform", args: [currency as `0x${string}`], account, chain: undefined });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      console.log(`[feeClaimer][${cfg.slug}] V2 platform ${label}: sweep tx ${hash} status=${receipt.status}`);
    } catch (err) {
      console.error(`[feeClaimer][${cfg.slug}] V2 platform ${label}: sweep failed:`, err);
    }
  }
}

async function claimForChain(cfg: ChainConfig, account: ReturnType<typeof privateKeyToAccount>) {
  const publicClient = createPublicClient({ transport: rpcTransport(cfg.rpcUrl, cfg.chainId) });
  const walletClient = createWalletClient({ account, transport: rpcTransport(cfg.rpcUrl, cfg.chainId) });

  const chainRowId = await getChainRowId(cfg.slug);
  const launches = chainRowId !== null ? await getLaunches(chainRowId) : [];
  const projectTokens = launches.map((l) => l.token_address as `0x${string}`);
  const candidateTokens = Array.from(new Set([cfg.wethAddress, ...projectTokens]));

  await claimFromFeeRouter("PlatformFeeRouterV2", cfg.platformFeeRouterV2Address, candidateTokens, publicClient, walletClient, account);
  await claimFromFeeRouter("LiquidityFeeRouter", cfg.liquidityFeeRouterAddress, [...candidateTokens, ZERO_ADDRESS], publicClient, walletClient, account);
  await claimDisperseFee(cfg, publicClient, walletClient, account);
  await claimLaunchPositions(cfg, launches, publicClient, walletClient, account);
  await sweepV2Platform(cfg, projectTokens, publicClient, walletClient, account);
}

export async function runFeeClaimer() {
  const account = getAccount();
  console.log(`[feeClaimer] run starting as ${account.address}`);

  for (const cfg of chains) {
    try {
      await claimForChain(cfg, account);
    } catch (err) {
      console.error(`[feeClaimer][${cfg.slug}] run failed:`, err);
    }
  }

  console.log("[feeClaimer] run complete");
}
