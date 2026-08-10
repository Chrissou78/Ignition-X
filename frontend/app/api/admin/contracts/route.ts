import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, http, formatEther } from "viem";
import { chains, toViemChain, type ChainUiConfig } from "@/config/chains";
import { disperseAbi, feeLockerAbi, launchFactoryAbi, liquidityFeeRouterAbi, platformFeeRouterV2Abi, tokenLockerAbi } from "@/config/abis";
import { verifyAdmin } from "@/lib/adminAuth";

// Read-only snapshot of every owner-controlled platform contract, across
// both chains, for the admin monitoring dashboard. Actual writes (setter
// calls, ownership transfer, renounceOwnership) happen client-side via the
// connected admin's own wallet (wagmi useWriteContract) — this route never
// broadcasts a transaction, it only reads public on-chain state. Gated by
// verifyAdmin purely to keep ADMIN_WALLETS/the dashboard itself private;
// none of the values read here are secret (they're all public getters).

interface ContractSnapshot {
  key: string;
  label: string;
  address: string;
  ownable: "none" | "single-step" | "two-step";
  owner: string | null;
  pendingOwner: string | null;
  variables: Record<string, string>;
}

async function readOrNull<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

async function snapshotChain(chainConfig: ChainUiConfig) {
  const client = createPublicClient({ chain: toViemChain(chainConfig), transport: http(chainConfig.rpcUrl) });

  const contracts: ContractSnapshot[] = [];

  // --- LaunchFactory ---
  {
    const address = chainConfig.factoryAddress;
    const abi = launchFactoryAbi;
    const [owner, pendingOwner, launchFee, minWalletBalance, launchCooldown] = await Promise.all([
      readOrNull(() => client.readContract({ address, abi, functionName: "owner" }) as Promise<string>),
      readOrNull(() => client.readContract({ address, abi, functionName: "pendingOwner" }) as Promise<string>),
      readOrNull(() => client.readContract({ address, abi, functionName: "launchFee" }) as Promise<bigint>),
      readOrNull(() => client.readContract({ address, abi, functionName: "minWalletBalance" }) as Promise<bigint>),
      readOrNull(() => client.readContract({ address, abi, functionName: "launchCooldown" }) as Promise<bigint>),
    ]);
    contracts.push({
      key: "launchFactory",
      label: "LaunchFactory",
      address,
      ownable: "two-step",
      owner: owner ?? null,
      pendingOwner: pendingOwner && pendingOwner !== "0x0000000000000000000000000000000000000000" ? pendingOwner : null,
      variables: {
        launchFee: launchFee !== null ? `${formatEther(launchFee)} ETH` : "?",
        minWalletBalance: minWalletBalance !== null ? `${formatEther(minWalletBalance)} ETH` : "?",
        launchCooldown: launchCooldown !== null ? `${launchCooldown.toString()}s` : "?",
      },
    });
  }

  // --- FeeLocker ---
  {
    const address = chainConfig.feeLockerAddress;
    const abi = feeLockerAbi;
    const [owner, pendingOwner, platformRecipient, wethPlatformBps, wethStakingBps, tokenBurnBps, tokenStakingBps] = await Promise.all([
      readOrNull(() => client.readContract({ address, abi, functionName: "owner" }) as Promise<string>),
      readOrNull(() => client.readContract({ address, abi, functionName: "pendingOwner" }) as Promise<string>),
      readOrNull(() => client.readContract({ address, abi, functionName: "platformRecipient" }) as Promise<string>),
      readOrNull(() => client.readContract({ address, abi, functionName: "wethPlatformBps" }) as Promise<number>),
      readOrNull(() => client.readContract({ address, abi, functionName: "wethStakingBps" }) as Promise<number>),
      readOrNull(() => client.readContract({ address, abi, functionName: "tokenBurnBps" }) as Promise<number>),
      readOrNull(() => client.readContract({ address, abi, functionName: "tokenStakingBps" }) as Promise<number>),
    ]);
    contracts.push({
      key: "feeLocker",
      label: "FeeLocker",
      address,
      ownable: "two-step",
      owner: owner ?? null,
      pendingOwner: pendingOwner && pendingOwner !== "0x0000000000000000000000000000000000000000" ? pendingOwner : null,
      variables: {
        platformRecipient: platformRecipient ?? "?",
        wethPlatformBps: wethPlatformBps !== null ? `${wethPlatformBps} bps` : "?",
        wethStakingBps: wethStakingBps !== null ? `${wethStakingBps} bps` : "?",
        tokenBurnBps: tokenBurnBps !== null ? `${tokenBurnBps} bps` : "?",
        tokenStakingBps: tokenStakingBps !== null ? `${tokenStakingBps} bps` : "?",
      },
    });
  }

  // --- DisperseFee (single-step Ownable — no pendingOwner) ---
  {
    const address = chainConfig.disperseAddress;
    const abi = disperseAbi;
    const [owner, feeRecipient, flatFee, transferGasLimit] = await Promise.all([
      readOrNull(() => client.readContract({ address, abi, functionName: "owner" }) as Promise<string>),
      readOrNull(() => client.readContract({ address, abi, functionName: "feeRecipient" }) as Promise<string>),
      readOrNull(() => client.readContract({ address, abi, functionName: "flatFee" }) as Promise<bigint>),
      readOrNull(() => client.readContract({ address, abi, functionName: "transferGasLimit" }) as Promise<bigint>),
    ]);
    contracts.push({
      key: "disperseFee",
      label: "DisperseFee",
      address,
      ownable: "single-step",
      owner: owner ?? null,
      pendingOwner: null,
      variables: {
        feeRecipient: feeRecipient ?? "?",
        flatFee: flatFee !== null ? `${formatEther(flatFee)} ETH` : "?",
        transferGasLimit: transferGasLimit !== null ? transferGasLimit.toString() : "?",
      },
    });
  }

  // --- LiquidityFeeRouter ---
  {
    const address = chainConfig.liquidityFeeRouterAddress;
    const abi = liquidityFeeRouterAbi;
    const [owner, pendingOwner, feeRecipient, liquidityFeeBps] = await Promise.all([
      readOrNull(() => client.readContract({ address, abi, functionName: "owner" }) as Promise<string>),
      readOrNull(() => client.readContract({ address, abi, functionName: "pendingOwner" }) as Promise<string>),
      readOrNull(() => client.readContract({ address, abi, functionName: "feeRecipient" }) as Promise<string>),
      readOrNull(() => client.readContract({ address, abi, functionName: "liquidityFeeBps" }) as Promise<bigint>),
    ]);
    contracts.push({
      key: "liquidityFeeRouter",
      label: "LiquidityFeeRouter",
      address,
      ownable: "two-step",
      owner: owner ?? null,
      pendingOwner: pendingOwner && pendingOwner !== "0x0000000000000000000000000000000000000000" ? pendingOwner : null,
      variables: {
        feeRecipient: feeRecipient ?? "?",
        liquidityFeeBps: liquidityFeeBps !== null ? `${liquidityFeeBps.toString()} bps` : "?",
      },
    });
  }

  // --- PlatformFeeRouterV2 ---
  {
    const address = chainConfig.platformFeeRouterV2Address;
    const abi = platformFeeRouterV2Abi;
    const [owner, pendingOwner, feeRecipient, swapFeeBps] = await Promise.all([
      readOrNull(() => client.readContract({ address, abi, functionName: "owner" }) as Promise<string>),
      readOrNull(() => client.readContract({ address, abi, functionName: "pendingOwner" }) as Promise<string>),
      readOrNull(() => client.readContract({ address, abi, functionName: "feeRecipient" }) as Promise<string>),
      readOrNull(() => client.readContract({ address, abi, functionName: "swapFeeBps" }) as Promise<bigint>),
    ]);
    contracts.push({
      key: "platformFeeRouterV2",
      label: "PlatformFeeRouterV2",
      address,
      ownable: "two-step",
      owner: owner ?? null,
      pendingOwner: pendingOwner && pendingOwner !== "0x0000000000000000000000000000000000000000" ? pendingOwner : null,
      variables: {
        feeRecipient: feeRecipient ?? "?",
        swapFeeBps: swapFeeBps !== null ? `${swapFeeBps.toString()} bps` : "?",
      },
    });
  }

  // --- TokenLocker (only on chains it's actually deployed on) ---
  if (chainConfig.tokenLockerAddress) {
    const address = chainConfig.tokenLockerAddress;
    const abi = tokenLockerAbi;
    const [owner, pendingOwner, feeRecipient, feeBps, lockFee] = await Promise.all([
      readOrNull(() => client.readContract({ address, abi, functionName: "owner" }) as Promise<string>),
      readOrNull(() => client.readContract({ address, abi, functionName: "pendingOwner" }) as Promise<string>),
      readOrNull(() => client.readContract({ address, abi, functionName: "feeRecipient" }) as Promise<string>),
      readOrNull(() => client.readContract({ address, abi, functionName: "FEE_BPS" }) as Promise<number>),
      readOrNull(() => client.readContract({ address, abi, functionName: "LOCK_FEE" }) as Promise<bigint>),
    ]);
    contracts.push({
      key: "tokenLocker",
      label: "TokenLocker",
      address,
      ownable: "two-step",
      owner: owner ?? null,
      pendingOwner: pendingOwner && pendingOwner !== "0x0000000000000000000000000000000000000000" ? pendingOwner : null,
      variables: {
        feeRecipient: feeRecipient ?? "?",
        feeBps: feeBps !== null ? `${feeBps} bps (of rewards only, at unlock)` : "?",
        lockFee: lockFee !== null ? `${formatEther(lockFee)} ETH (flat, per lock)` : "?",
      },
    });
  }

  return {
    slug: chainConfig.slug,
    name: chainConfig.name,
    chainId: chainConfig.chainId,
    explorerUrl: chainConfig.explorerUrl,
    contracts,
  };
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { wallet, signature, timestamp } = body ?? {};
  if (!(await verifyAdmin(wallet, signature, timestamp))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  // Testnet contract state isn't useful for ops monitoring — same
  // production-only scope as /api/admin/fee-wallets already has.
  const results = await Promise.all(chains.filter((c) => !c.isTestnet).map((c) => snapshotChain(c)));
  return NextResponse.json({ chains: results });
}
