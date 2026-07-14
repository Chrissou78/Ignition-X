"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { formatEther } from "viem";
import { useAccount, useBalance, useReadContract, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { decodeEventLog } from "viem";
import { getChainConfig } from "@/config/chains";
import { launchFactoryAbi } from "@/config/abis";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";

function useCooldownLabel(lastLaunchAt: bigint | undefined, cooldown: bigint | undefined) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);

  if (lastLaunchAt === undefined || cooldown === undefined) return { active: false, label: "" };

  const availableAt = Number(lastLaunchAt) + Number(cooldown);
  const remaining = availableAt - now;

  if (remaining <= 0) return { active: false, label: "" };

  const mins = Math.floor(remaining / 60);
  const secs = remaining % 60;
  return { active: true, label: `${mins}m ${secs}s` };
}

export default function CreateTokenPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  const router = useRouter();
  const { address: sender } = useAccount();

  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [submittedHash, setSubmittedHash] = useState<`0x${string}` | undefined>();

  const ethBalance = useBalance({
    address: sender,
    query: { enabled: Boolean(sender) },
  });

  const launchFeeQuery = useReadContract({
    address: chainConfig?.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "launchFee",
    query: { enabled: Boolean(chainConfig) },
  });
  const minBalanceQuery = useReadContract({
    address: chainConfig?.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "minWalletBalance",
    query: { enabled: Boolean(chainConfig) },
  });
  const cooldownQuery = useReadContract({
    address: chainConfig?.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "launchCooldown",
    query: { enabled: Boolean(chainConfig) },
  });
  const lastLaunchQuery = useReadContract({
    address: chainConfig?.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "lastLaunchAt",
    args: sender ? [sender] : undefined,
    query: { enabled: Boolean(chainConfig) && Boolean(sender) },
  });

  const launchFee = (launchFeeQuery.data as bigint | undefined) ?? 0n;
  const minWalletBalance = (minBalanceQuery.data as bigint | undefined) ?? 0n;
  const cooldown = cooldownQuery.data as bigint | undefined;
  const lastLaunchAt = lastLaunchQuery.data as bigint | undefined;

  const { active: cooldownActive, label: cooldownLabel } = useCooldownLabel(lastLaunchAt, cooldown);

  const symbolError = useMemo(() => {
    if (symbol.length === 0) return null; // no error while empty/untouched
    if (symbol.length > 12) return "Ticker must be 12 characters or fewer";
    return null;
  }, [symbol]);

  const nameValid = name.trim().length > 0;
  const symbolValid = symbol.trim().length > 0 && symbol.length <= 12;

  const walletBalanceInsufficient = ethBalance.data ? ethBalance.data.value < minWalletBalance : false;
  const feeAffordable = ethBalance.data ? ethBalance.data.value >= launchFee : false;

  const canSubmit =
    Boolean(sender) &&
    nameValid &&
    symbolValid &&
    !cooldownActive &&
    !walletBalanceInsufficient &&
    feeAffordable &&
    !submittedHash;

  const { writeContractAsync, isPending: isSubmitting } = useWriteContract();

  const receipt = useWaitForTransactionReceipt({
    hash: submittedHash,
    query: { enabled: Boolean(submittedHash) },
  });

  const [launchedToken, setLaunchedToken] = useState<`0x${string}` | null>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);

  useEffect(() => {
    if (!receipt.data || !chainConfig) return;

    for (const log of receipt.data.logs) {
      try {
        const decoded = decodeEventLog({
          abi: launchFactoryAbi,
          data: log.data,
          topics: log.topics,
          eventName: "TokenLaunched",
        });
        setLaunchedToken(decoded.args.token as `0x${string}`);
        return;
      } catch {
        // not the event we're looking for — skip this log
      }
    }
  }, [receipt.data, chainConfig]);

  useEffect(() => {
    if (launchedToken && chainConfig) {
      router.push(`/${chainConfig.slug}/token/${launchedToken}`);
    }
  }, [launchedToken, chainConfig, router]);

  async function handleCreate() {
    if (!chainConfig) return;
    setLaunchError(null);
    try {
      const hash = await writeContractAsync({
        address: chainConfig.factoryAddress,
        abi: launchFactoryAbi,
        functionName: "createToken",
        args: [name.trim(), symbol.trim()],
        value: launchFee,
      });
      setSubmittedHash(hash);
    } catch (err: any) {
      setLaunchError(err?.shortMessage ?? "Transaction failed");
    }
  }

  if (!chainConfig) return null;

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-lg mx-auto px-4 pt-28 pb-16 space-y-6">
        <h1 className="font-display font-black text-2xl">Launch a token</h1>
        <p className="text-muted text-sm">
          Deploys your token, seeds Uniswap V3 liquidity, and locks it permanently — all in one
          transaction. This cannot be undone or reversed once submitted.
        </p>

        <Panel>
          <div className="space-y-4">
            <div>
              <label className="text-sm text-muted block mb-1">Token name</label>
              <input
                className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm"
                placeholder="e.g. Cash Cat"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={Boolean(submittedHash)}
              />
            </div>

            <div>
              <label className="text-sm text-muted block mb-1">Ticker (max 12 characters)</label>
              <input
                className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm font-mono uppercase"
                placeholder="e.g. CASHCAT"
                value={symbol}
                maxLength={12}
                onChange={(e) => setSymbol(e.target.value)}
                disabled={Boolean(submittedHash)}
              />
              {symbolError && <p className="text-red-400 text-xs mt-1">{symbolError}</p>}
            </div>

            <div className="border-t border-line pt-3 space-y-1 text-sm">
              <div className="flex justify-between">
                <span className="text-muted">Launch fee</span>
                <span className="font-mono text-cream">
                  {formatEther(launchFee)} {chainConfig.nativeCurrencyLabel}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Minimum wallet balance required</span>
                <span className="font-mono text-cream">
                  {formatEther(minWalletBalance)} {chainConfig.nativeCurrencyLabel}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Your balance</span>
                <span className="font-mono text-cream">
                  {ethBalance.data ? formatEther(ethBalance.data.value) : "—"} {chainConfig.nativeCurrencyLabel}
                </span>
              </div>
            </div>

            {walletBalanceInsufficient && (
              <p className="text-red-400 text-sm">
                Your wallet balance is below the minimum required to launch ({formatEther(minWalletBalance)}{" "}
                {chainConfig.nativeCurrencyLabel}). This is an anti-spam requirement, separate from the launch fee.
              </p>
            )}
            {!walletBalanceInsufficient && !feeAffordable && (
              <p className="text-red-400 text-sm">
                Insufficient balance to cover the {formatEther(launchFee)} {chainConfig.nativeCurrencyLabel} launch fee.
              </p>
            )}
            {cooldownActive && (
              <p className="text-gold-lite text-sm">
                You've launched recently — you can launch again in {cooldownLabel}.
              </p>
            )}
            {launchError && <p className="text-red-400 text-sm">{launchError}</p>}

            {!submittedHash ? (
              <Button onClick={handleCreate} disabled={!canSubmit || isSubmitting}>
                {isSubmitting ? "Confirm in wallet…" : "Launch token"}
              </Button>
            ) : (
              <div className="text-sm space-y-1">
                <p className="text-muted">
                  {receipt.isLoading && "Waiting for confirmation…"}
                  {receipt.isSuccess && !launchedToken && "Confirmed — reading launch event…"}
                  {launchedToken && "Launched! Redirecting to your token page…"}
                </p>
                <a
                  href={`${chainConfig.explorerUrl}/tx/${submittedHash}`}
                  target="_blank"
                  rel="noreferrer"
                  className="underline text-gold text-xs"
                >
                  View transaction
                </a>
              </div>
            )}
          </div>
        </Panel>
      </main>
    </PageChrome>
  );
}
