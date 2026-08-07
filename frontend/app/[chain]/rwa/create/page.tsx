"use client";

// Artist campaign creation wizard — mirrors app/[chain]/nft/create/page.tsx's
// shape (useParams, on-chain factory-bound reads, useWriteContract +
// useWaitForTransactionReceipt + decodeEventLog, Panel/Button styling) but
// with an extra step up front: an Artist-tier (level 2) KYC gate, and the
// AgreementSignPanel step between the form and the on-chain createCampaign
// call — MusicCampaignFactory.createCampaign only deploys anything once the
// artist's EIP-712 signature over the exact agreement document is present.
import { useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { parseUnits, decodeEventLog } from "viem";
import { useAccount, useReadContract, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { getChainConfig, musicRwaPaymentTokenAddress } from "@/config/chains";
import { musicCampaignFactoryAbi, erc20Abi } from "@/config/abis";
import { musicCampaignHref } from "@/lib/routes";
import { useSubdomain } from "@/lib/subdomain-context";
import { AgreementSignPanel, SignedAgreement } from "@/components/rwa/AgreementSignPanel";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";

const LEVEL_ARTIST = 2;

interface KycApplication {
  id: number;
  level: number;
  status: string;
}

function useArtistKycStatus(chainId: number | undefined, wallet: string | undefined) {
  const [applications, setApplications] = useState<KycApplication[] | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!chainId || !wallet) {
      setApplications(null);
      return;
    }
    setLoading(true);
    fetch(`/api/kyc/status?chainId=${chainId}&wallet=${wallet}`)
      .then((res) => res.json())
      .then((data) => setApplications(data.applications ?? []))
      .catch(() => setApplications([]))
      .finally(() => setLoading(false));
  }, [chainId, wallet]);

  const approvedArtistApp = applications?.find((a) => a.level === LEVEL_ARTIST && a.status === "approved") ?? null;
  return { loading, applications, approvedArtistApp };
}

export default function CreateCampaignPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  const subdomain = useSubdomain();
  const { address: sender } = useAccount();

  const { loading: kycLoading, approvedArtistApp } = useArtistKycStatus(chainConfig?.chainId, sender);

  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [totalSupply, setTotalSupply] = useState("1000000");
  const [fundingGoalUsdg, setFundingGoalUsdg] = useState("1000");
  const [durationDays, setDurationDays] = useState("30");
  const [revenueSharePct, setRevenueSharePct] = useState("10");

  const [step, setStep] = useState<"form" | "agreement" | "submitting">("form");
  const [createError, setCreateError] = useState<string | null>(null);
  const [submittedHash, setSubmittedHash] = useState<`0x${string}` | undefined>();
  const [createdToken, setCreatedToken] = useState<`0x${string}` | null>(null);

  const minFundingGoalQuery = useReadContract({
    address: chainConfig?.musicCampaignFactoryAddress, abi: musicCampaignFactoryAbi, functionName: "minFundingGoal",
    chainId: chainConfig?.chainId, query: { enabled: Boolean(chainConfig?.musicCampaignFactoryAddress) },
  });
  const minDurationQuery = useReadContract({
    address: chainConfig?.musicCampaignFactoryAddress, abi: musicCampaignFactoryAbi, functionName: "minDurationDays",
    chainId: chainConfig?.chainId, query: { enabled: Boolean(chainConfig?.musicCampaignFactoryAddress) },
  });
  const maxDurationQuery = useReadContract({
    address: chainConfig?.musicCampaignFactoryAddress, abi: musicCampaignFactoryAbi, functionName: "maxDurationDays",
    chainId: chainConfig?.chainId, query: { enabled: Boolean(chainConfig?.musicCampaignFactoryAddress) },
  });
  const platformFeeQuery = useReadContract({
    address: chainConfig?.musicCampaignFactoryAddress, abi: musicCampaignFactoryAbi, functionName: "platformSaleFeeBps",
    chainId: chainConfig?.chainId, query: { enabled: Boolean(chainConfig?.musicCampaignFactoryAddress) },
  });
  const paymentTokenAddress = chainConfig ? musicRwaPaymentTokenAddress(chainConfig) : undefined;
  const usdgDecimalsQuery = useReadContract({
    address: paymentTokenAddress, abi: erc20Abi, functionName: "decimals",
    chainId: chainConfig?.chainId, query: { enabled: Boolean(paymentTokenAddress) },
  });

  const minFundingGoal = minFundingGoalQuery.data ?? 0n;
  const minDurationDays = minDurationQuery.data ?? 0n;
  const maxDurationDays = maxDurationQuery.data ?? 0n;
  const platformFeeBps = platformFeeQuery.data ?? 0;
  const usdgDecimals = usdgDecimalsQuery.data ?? 18;

  const revenueShareBps = useMemo(() => Math.max(0, Math.min(10000, Math.round((Number(revenueSharePct) || 0) * 100))), [revenueSharePct]);
  const totalSupplyNum = useMemo(() => Math.max(0, Math.floor(Number(totalSupply) || 0)), [totalSupply]);
  const fundingGoalNum = useMemo(() => Math.max(0, Number(fundingGoalUsdg) || 0), [fundingGoalUsdg]);
  const durationDaysNum = useMemo(() => Math.max(0, Math.floor(Number(durationDays) || 0)), [durationDays]);

  const fundingGoalWei = useMemo(() => {
    try { return fundingGoalUsdg.trim() ? parseUnits(fundingGoalUsdg.trim(), usdgDecimals) : 0n; } catch { return 0n; }
  }, [fundingGoalUsdg, usdgDecimals]);

  const nameValid = name.trim().length > 0;
  const symbolValid = symbol.trim().length > 0 && symbol.length <= 12;
  const supplyValid = totalSupplyNum > 0;
  const revenueShareValid = revenueShareBps > 0 && revenueShareBps <= 10000;
  const fundingGoalValid = minFundingGoalQuery.isSuccess ? fundingGoalWei >= minFundingGoal : fundingGoalNum > 0;
  const durationValid = minDurationQuery.isSuccess && maxDurationQuery.isSuccess
    ? durationDaysNum >= Number(minDurationDays) && durationDaysNum <= Number(maxDurationDays)
    : durationDaysNum > 0;

  const formValid = nameValid && symbolValid && supplyValid && revenueShareValid && fundingGoalValid && durationValid;

  const { writeContractAsync, isPending: isSubmitting } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash: submittedHash, query: { enabled: Boolean(submittedHash) } });

  useEffect(() => {
    if (!receipt.data || !chainConfig) return;
    for (const log of receipt.data.logs) {
      try {
        const decoded = decodeEventLog({ abi: musicCampaignFactoryAbi, data: log.data, topics: log.topics, eventName: "CampaignCreated" });
        setCreatedToken(decoded.args.token as `0x${string}`);
        return;
      } catch {}
    }
  }, [receipt.data, chainConfig]);

  useEffect(() => {
    if (!createdToken || !chainConfig) return;
    window.location.href = musicCampaignHref(chainConfig.slug, createdToken, subdomain);
  }, [createdToken, chainConfig, subdomain]);

  async function handleAgreementSigned(agreement: SignedAgreement) {
    if (!chainConfig?.musicCampaignFactoryAddress) return;
    setStep("submitting");
    setCreateError(null);
    try {
      const hash = await writeContractAsync({
        address: chainConfig.musicCampaignFactoryAddress,
        abi: musicCampaignFactoryAbi,
        functionName: "createCampaign",
        args: [
          name.trim(),
          symbol.trim(),
          parseUnits(totalSupply.trim(), 18),
          fundingGoalWei,
          BigInt(durationDaysNum),
          revenueShareBps,
          agreement.documentHash,
          BigInt(agreement.timestamp),
          agreement.signature,
        ],
        chainId: chainConfig.chainId,
      });
      setSubmittedHash(hash);
    } catch (err: any) {
      setCreateError(err?.shortMessage ?? "Transaction failed");
      setStep("agreement");
    }
  }

  if (!chainConfig) return null;

  if (!chainConfig.musicCampaignFactoryAddress) {
    return (
      <PageChrome>
        <Nav activeChainSlug={chainConfig.slug} />
        <main className="max-w-lg mx-auto px-4 pt-28 pb-16 text-center">
          <p className="text-muted text-sm">The Music RWA platform isn&rsquo;t deployed on {chainConfig.name} yet.</p>
        </main>
      </PageChrome>
    );
  }

  if (!sender) {
    return (
      <PageChrome>
        <Nav activeChainSlug={chainConfig.slug} />
        <main className="max-w-lg mx-auto px-4 pt-28 pb-16 space-y-6 text-center">
          <h1 className="font-display font-black uppercase text-3xl leading-[0.98]">Launch a campaign</h1>
          <Panel>
            <div className="flex flex-col items-center gap-3 py-2">
              <p className="text-sm text-amber-400 text-center">Connect your wallet to continue.</p>
              <ConnectWalletButton size="lg" />
            </div>
          </Panel>
        </main>
      </PageChrome>
    );
  }

  if (kycLoading) {
    return (
      <PageChrome>
        <Nav activeChainSlug={chainConfig.slug} />
        <main className="max-w-lg mx-auto px-4 pt-28 pb-16"><p className="text-muted text-sm text-center">Checking KYC status…</p></main>
      </PageChrome>
    );
  }

  if (!approvedArtistApp) {
    return (
      <PageChrome>
        <Nav activeChainSlug={chainConfig.slug} />
        <main className="max-w-lg mx-auto px-4 pt-28 pb-16 space-y-6 text-center">
          <h1 className="font-display font-black uppercase text-3xl leading-[0.98]">Launch a campaign</h1>
          <Panel>
            <p className="text-sm text-amber-400 text-center">
              Launching a campaign requires an approved Artist-tier KYC application.
            </p>
            <div className="mt-3">
              <Button href="/kyc">Complete KYC</Button>
            </div>
          </Panel>
        </main>
      </PageChrome>
    );
  }

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-lg mx-auto px-4 pt-28 pb-16 space-y-6">
        <div className="text-center">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-green mb-2">Music RWA</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">Launch a campaign</h1>
          <p className="text-muted text-sm mt-2">
            Raise USDG from investors in exchange for a revenue-share token — a binding agreement commits you to
            depositing future earnings into the campaign's distributor.
          </p>
        </div>

        {step === "form" && (
          <Panel className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-muted block mb-1">Campaign name</label>
                <input value={name} onChange={(e) => setName(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
              </div>
              <div>
                <label className="text-xs text-muted block mb-1">Symbol</label>
                <input value={symbol} onChange={(e) => setSymbol(e.target.value)} maxLength={12} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-muted block mb-1">Total token supply</label>
                <input type="text" inputMode="numeric" value={totalSupply} onChange={(e) => setTotalSupply(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono" />
              </div>
              <div>
                <label className="text-xs text-muted block mb-1">Revenue share % (of earnings)</label>
                <input type="text" inputMode="decimal" value={revenueSharePct} onChange={(e) => setRevenueSharePct(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono" />
              </div>
              <div>
                <label className="text-xs text-muted block mb-1">Funding goal (USDG)</label>
                <input type="text" inputMode="decimal" value={fundingGoalUsdg} onChange={(e) => setFundingGoalUsdg(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono" />
                {minFundingGoalQuery.isSuccess && (
                  <p className="text-[11px] text-muted mt-1">Min {Number(minFundingGoal) / 10 ** usdgDecimals} USDG</p>
                )}
              </div>
              <div>
                <label className="text-xs text-muted block mb-1">Duration (days)</label>
                <input type="text" inputMode="numeric" value={durationDays} onChange={(e) => setDurationDays(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono" />
                {minDurationQuery.isSuccess && maxDurationQuery.isSuccess && (
                  <p className="text-[11px] text-muted mt-1">{minDurationDays.toString()}–{maxDurationDays.toString()} days</p>
                )}
              </div>
            </div>

            <div className="border-t border-line pt-3 text-xs text-muted space-y-1">
              <div className="flex justify-between"><span>Platform fee on raised funds</span><span className="font-mono">{(Number(platformFeeBps) / 100).toFixed(2)}%</span></div>
            </div>

            {!nameValid && name.length > 0 && <p className="text-xs text-red-400">Name is required.</p>}
            {!symbolValid && symbol.length > 0 && <p className="text-xs text-red-400">Symbol must be 1-12 characters.</p>}
            {!fundingGoalValid && fundingGoalUsdg.length > 0 && <p className="text-xs text-red-400">Funding goal is below the platform minimum.</p>}
            {!durationValid && durationDays.length > 0 && <p className="text-xs text-red-400">Duration is outside the allowed range.</p>}
            {!revenueShareValid && revenueSharePct.length > 0 && <p className="text-xs text-red-400">Revenue share must be between 0.01% and 100%.</p>}

            <Button onClick={() => setStep("agreement")} disabled={!formValid}>
              Continue to agreement
            </Button>
          </Panel>
        )}

        {(step === "agreement" || step === "submitting") && (
          <div className="space-y-4">
            <AgreementSignPanel
              chain={chainConfig}
              campaignName={name.trim()}
              revenueShareBps={revenueShareBps}
              fundingGoalUsdg={fundingGoalNum}
              durationDays={durationDaysNum}
              platformFeeBps={Number(platformFeeBps)}
              onSigned={handleAgreementSigned}
            />

            {createError && <p className="text-xs text-red-400 text-center">{createError}</p>}
            {(step === "submitting" || isSubmitting || receipt.isLoading) && (
              <p className="text-xs text-muted text-center">
                {isSubmitting ? "Confirm in wallet…" : receipt.isLoading ? "Deploying campaign…" : "Waiting…"}
              </p>
            )}

            <Button onClick={() => setStep("form")} variant="ghost" disabled={isSubmitting || receipt.isLoading}>
              Back to form
            </Button>
          </div>
        )}
      </main>
    </PageChrome>
  );
}
