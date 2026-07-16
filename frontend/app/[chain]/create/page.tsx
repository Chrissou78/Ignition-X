"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { formatEther, parseEther, decodeEventLog } from "viem";
import { useAccount, useBalance, useReadContract, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { getChainConfig } from "@/config/chains";
import { launchFactoryAbi } from "@/config/abis";
import { uploadTokenMedia, saveLaunchMetadata } from "@/lib/api";
import { supabase } from "@/lib/supabase";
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
  const remaining = Number(lastLaunchAt) + Number(cooldown) - now;
  if (remaining <= 0) return { active: false, label: "" };
  return { active: true, label: `${Math.floor(remaining / 60)}m ${remaining % 60}s` };
}

function ImagePicker({
  label,
  file,
  onChange,
  aspect,
}: {
  label: string;
  file: File | null;
  onChange: (f: File | null) => void;
  aspect: string;
}) {
  const preview = file ? URL.createObjectURL(file) : null;
  return (
    <div>
      <label className="text-sm text-muted block mb-1">{label}</label>
      <label
        className={`block ${aspect} border border-dashed border-line rounded-lg cursor-pointer bg-bg-2 overflow-hidden flex items-center justify-center hover:border-gold transition-colors`}
      >
        {preview ? (
          <img src={preview} className="w-full h-full object-cover" alt={label} />
        ) : (
          <span className="text-muted text-xs">Click to upload</span>
        )}
        <input
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => onChange(e.target.files?.[0] ?? null)}
        />
      </label>
    </div>
  );
}

export default function CreateTokenPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  const router = useRouter();
  const { address: sender } = useAccount();

  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [description, setDescription] = useState("");
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [bannerFile, setBannerFile] = useState<File | null>(null);
  const [website, setWebsite] = useState("");
  const [twitter, setTwitter] = useState("");
  const [telegram, setTelegram] = useState("");
  const [discord, setDiscord] = useState("");
  const [firstBuyEth, setFirstBuyEth] = useState("");
  const [submittedHash, setSubmittedHash] = useState<`0x${string}` | undefined>();
  const [metaStatus, setMetaStatus] = useState<"idle" | "saving" | "done" | "failed">("idle");

  const ethBalance = useBalance({ address: sender, query: { enabled: Boolean(sender) } });

  const launchFeeQuery = useReadContract({
    address: chainConfig?.factoryAddress, abi: launchFactoryAbi, functionName: "launchFee",
    query: { enabled: Boolean(chainConfig) },
  });
  const minBalanceQuery = useReadContract({
    address: chainConfig?.factoryAddress, abi: launchFactoryAbi, functionName: "minWalletBalance",
    query: { enabled: Boolean(chainConfig) },
  });
  const cooldownQuery = useReadContract({
    address: chainConfig?.factoryAddress, abi: launchFactoryAbi, functionName: "launchCooldown",
    query: { enabled: Boolean(chainConfig) },
  });
  const lastLaunchQuery = useReadContract({
    address: chainConfig?.factoryAddress, abi: launchFactoryAbi, functionName: "lastLaunchAt",
    args: sender ? [sender] : undefined,
    query: { enabled: Boolean(chainConfig) && Boolean(sender) },
  });

  const launchFee = (launchFeeQuery.data as bigint | undefined) ?? 0n;
  const minWalletBalance = (minBalanceQuery.data as bigint | undefined) ?? 0n;
  const cooldown = cooldownQuery.data as bigint | undefined;
  const lastLaunchAt = lastLaunchQuery.data as bigint | undefined;
  const { active: cooldownActive, label: cooldownLabel } = useCooldownLabel(lastLaunchAt, cooldown);

  const firstBuyWei = useMemo(() => {
    if (!firstBuyEth.trim()) return 0n;
    try {
      return parseEther(firstBuyEth.trim());
    } catch {
      return 0n;
    }
  }, [firstBuyEth]);

  const totalRequired = launchFee + firstBuyWei;

  const nameValid = name.trim().length > 0;
  const symbolValid = symbol.trim().length > 0 && symbol.length <= 12;
  const walletBalanceInsufficient = ethBalance.data ? ethBalance.data.value < minWalletBalance : false;
  const feeAffordable = ethBalance.data ? ethBalance.data.value >= totalRequired : false;

  const canSubmit =
    Boolean(sender) && nameValid && symbolValid && !cooldownActive &&
    !walletBalanceInsufficient && feeAffordable && !submittedHash;

  const { writeContractAsync, isPending: isSubmitting } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash: submittedHash, query: { enabled: Boolean(submittedHash) } });

  const [launchedToken, setLaunchedToken] = useState<`0x${string}` | null>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);

  useEffect(() => {
    if (!receipt.data || !chainConfig) return;
    for (const log of receipt.data.logs) {
      try {
        const decoded = decodeEventLog({ abi: launchFactoryAbi, data: log.data, topics: log.topics, eventName: "TokenLaunched" });
        setLaunchedToken(decoded.args.token as `0x${string}`);
        return;
      } catch {}
    }
  }, [receipt.data, chainConfig]);

  useEffect(() => {
    if (!launchedToken || !chainConfig) return;

    (async () => {
      setMetaStatus("saving");
      try {
        // Metadata rows are keyed by the internal Supabase chains.id, not the
        // on-chain chainId — those are two different numbers (e.g. 184 vs
        // 4663). Passing chainConfig.chainId here was the bug that silently
        // orphaned every metadata row: getToken()/getLaunches() filter on
        // chains.id, so nothing ever joined and logo/banner/description/
        // socials all rendered blank regardless of what was uploaded.
        const { data: chainRow, error: chainRowError } = await supabase
          .from("chains")
          .select("id")
          .eq("slug", chainConfig.slug)
          .single();
        if (chainRowError || !chainRow) throw chainRowError ?? new Error("Unknown chain");

        const logoUrl = logoFile ? await uploadTokenMedia(logoFile, launchedToken, "logo") : undefined;
        const bannerUrl = bannerFile ? await uploadTokenMedia(bannerFile, launchedToken, "banner") : undefined;
        await saveLaunchMetadata({
          chainId: chainRow.id,
          tokenAddress: launchedToken,
          description: description || undefined,
          logoUrl,
          bannerUrl,
          websiteUrl: website || undefined,
          twitterUrl: twitter || undefined,
          telegramUrl: telegram || undefined,
          discordUrl: discord || undefined,
        });
        setMetaStatus("done");
      } catch (err) {
        console.error("Metadata save failed:", err);
        setMetaStatus("failed");
      } finally {
        router.push(`/${chainConfig.slug}/token/${launchedToken}`);
      }
    })();
  }, [launchedToken, chainConfig]);

  async function handleCreate() {
    if (!chainConfig) return;
    setLaunchError(null);
    try {
      const hash = await writeContractAsync({
        address: chainConfig.factoryAddress,
        abi: launchFactoryAbi,
        functionName: "createToken",
        args: [name.trim(), symbol.trim(), firstBuyWei],
        value: totalRequired,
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
          Deploys your token, seeds Uniswap V3 liquidity, and locks it permanently — all in one transaction.
        </p>

        <Panel>
          <div className="space-y-4">
            <ImagePicker label="Logo (square)" file={logoFile} onChange={setLogoFile} aspect="w-24 h-24 rounded-full" />
            <ImagePicker label="Banner (wide)" file={bannerFile} onChange={setBannerFile} aspect="w-full h-32 rounded-lg" />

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
            </div>

            <div>
              <label className="text-sm text-muted block mb-1">Description</label>
              <textarea
                className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm min-h-[80px]"
                placeholder="What's this token about?"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <input className="bg-transparent border border-line rounded-lg px-3 py-2 text-sm" placeholder="Website" value={website} onChange={(e) => setWebsite(e.target.value)} />
              <input className="bg-transparent border border-line rounded-lg px-3 py-2 text-sm" placeholder="Twitter/X" value={twitter} onChange={(e) => setTwitter(e.target.value)} />
              <input className="bg-transparent border border-line rounded-lg px-3 py-2 text-sm" placeholder="Telegram" value={telegram} onChange={(e) => setTelegram(e.target.value)} />
              <input className="bg-transparent border border-line rounded-lg px-3 py-2 text-sm" placeholder="Discord" value={discord} onChange={(e) => setDiscord(e.target.value)} />
            </div>

            <div>
              <label className="text-sm text-muted block mb-1">
                First buy (optional) — buy your own token the instant it launches
              </label>
              <input
                className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm font-mono"
                placeholder="0.0"
                value={firstBuyEth}
                onChange={(e) => setFirstBuyEth(e.target.value)}
                disabled={Boolean(submittedHash)}
              />
            </div>

            <div className="border-t border-line pt-3 space-y-1 text-sm">
              <div className="flex justify-between"><span className="text-muted">Launch fee</span><span className="font-mono text-cream">{formatEther(launchFee)} {chainConfig.nativeCurrencyLabel}</span></div>
              <div className="flex justify-between"><span className="text-muted">First buy</span><span className="font-mono text-cream">{formatEther(firstBuyWei)} {chainConfig.nativeCurrencyLabel}</span></div>
              <div className="flex justify-between"><span className="text-muted">Total required</span><span className="font-mono text-gold-lite">{formatEther(totalRequired)} {chainConfig.nativeCurrencyLabel}</span></div>
              <div className="flex justify-between"><span className="text-muted">Min wallet balance</span><span className="font-mono text-cream">{formatEther(minWalletBalance)} {chainConfig.nativeCurrencyLabel}</span></div>
              <div className="flex justify-between"><span className="text-muted">Your balance</span><span className="font-mono text-cream">{ethBalance.data ? formatEther(ethBalance.data.value) : "—"} {chainConfig.nativeCurrencyLabel}</span></div>
            </div>

            {walletBalanceInsufficient && <p className="text-red-400 text-sm">Balance below minimum required to launch.</p>}
            {!walletBalanceInsufficient && !feeAffordable && <p className="text-red-400 text-sm">Insufficient balance for launch fee + first buy.</p>}
            {cooldownActive && <p className="text-gold-lite text-sm">Cooldown active — {cooldownLabel} remaining.</p>}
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
                  {launchedToken && metaStatus === "saving" && "Uploading media & metadata…"}
                  {launchedToken && metaStatus !== "saving" && "Launched! Redirecting…"}
                </p>
                <a href={`${chainConfig.explorerUrl}/tx/${submittedHash}`} target="_blank" rel="noreferrer" className="underline text-gold text-xs">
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
