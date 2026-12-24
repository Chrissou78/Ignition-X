"use client";

// Music RWA campaign detail page — mirrors app/[chain]/nft/collection/
// [address]/page.tsx's overall structure (useQuery for the off-chain row,
// live on-chain reads for anything time-sensitive, Panel-based sections,
// loading/not-found states) but with several more moving parts: a KYC-gated
// invest flow, an investor position/claim panel, an artist-only proceeds/
// distribution panel, and a per-distribution dividend claim panel.
import { useEffect, useMemo, useState } from "react";
import { notFound, useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { parseUnits } from "viem";
import { useAccount, useReadContract, useSignMessage } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { waitForTransactionReceipt } from "wagmi/actions";
import { wagmiConfig } from "@/app/providers";
import { getChainConfig, musicRwaPaymentTokenAddress } from "@/config/chains";
import { erc20Abi, musicRevenueSaleAbi, dividendDistributorAbi } from "@/config/abis";
import { getCampaign, getCampaignDistributions, MusicCampaignRow, MusicDistributionRow } from "@/lib/musicRwaApi";
import { formatTokenAmount } from "@/lib/format";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";
import { AdminGate } from "@/components/AdminGate";

const LEVEL_INVESTOR = 1;

const STATE_LABEL: Record<MusicCampaignRow["state"], string> = { active: "Active", funded: "Funded", failed: "Failed" };
const STATE_CLASS: Record<MusicCampaignRow["state"], string> = {
  active: "text-ignite border-ignite/40 bg-ignite/10",
  funded: "text-gold border-gold/40 bg-gold/10",
  failed: "text-red-400 border-red-400/40 bg-red-400/10",
};

interface KycApplication {
  id: number;
  level: number;
  status: string;
}

// Shared KYC lookup — same GET /api/kyc/status shape the create wizard uses,
// generalized over the required level (1=Investor here, 2=Artist there).
function useKycStatus(chainId: number | undefined, wallet: string | undefined, level: number) {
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

  const approvedApp = applications?.find((a) => a.level === level && a.status === "approved") ?? null;
  return { loading, approvedApp };
}

export default function CampaignDetailPage() {
  const params = useParams<{ chain: string; address: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const { address: sender } = useAccount();
  const tokenAddress = params.address as `0x${string}`;

  const { data: campaign, isLoading, refetch: refetchCampaign } = useQuery({
    queryKey: ["musicCampaign", chainConfig.slug, tokenAddress],
    queryFn: () => getCampaign(chainConfig, tokenAddress),
  });

  const { data: distributions, refetch: refetchDistributions } = useQuery({
    queryKey: ["musicDistributions", campaign?.id],
    queryFn: () => getCampaignDistributions(campaign!.id),
    enabled: !!campaign,
  });

  const saleAddress = campaign?.sale_address as `0x${string}` | undefined;
  const distributorAddress = campaign?.distributor_address as `0x${string}` | undefined;
  const paymentTokenAddress = musicRwaPaymentTokenAddress(chainConfig);

  // Live on-chain reads — the true source of truth for anything
  // time-sensitive, same "on-chain wins" philosophy as the NFT collection
  // page's totalMinted/mintPrice reads.
  const stateQuery = useReadContract({
    address: saleAddress, abi: musicRevenueSaleAbi, functionName: "state", chainId: chainConfig.chainId, query: { enabled: !!saleAddress },
  });
  const totalRaisedQuery = useReadContract({
    address: saleAddress, abi: musicRevenueSaleAbi, functionName: "totalRaised", chainId: chainConfig.chainId, query: { enabled: !!saleAddress },
  });
  const artistWithdrawnQuery = useReadContract({
    address: saleAddress, abi: musicRevenueSaleAbi, functionName: "artistWithdrawn", chainId: chainConfig.chainId, query: { enabled: !!saleAddress },
  });
  const contributionsQuery = useReadContract({
    address: saleAddress, abi: musicRevenueSaleAbi, functionName: "contributions", args: sender ? [sender] : undefined,
    chainId: chainConfig.chainId, query: { enabled: !!saleAddress && !!sender },
  });
  const hasClaimedTokensQuery = useReadContract({
    address: saleAddress, abi: musicRevenueSaleAbi, functionName: "hasClaimedTokens", args: sender ? [sender] : undefined,
    chainId: chainConfig.chainId, query: { enabled: !!saleAddress && !!sender },
  });
  const usdgDecimalsQuery = useReadContract({
    address: paymentTokenAddress, abi: erc20Abi, functionName: "decimals", chainId: chainConfig.chainId,
    query: { enabled: Boolean(paymentTokenAddress) },
  });

  const usdgDecimals = usdgDecimalsQuery.data ?? 18;
  const saleStateNum = stateQuery.data !== undefined ? Number(stateQuery.data) : undefined;
  const saleState: MusicCampaignRow["state"] | undefined =
    saleStateNum === 0 ? "active" : saleStateNum === 1 ? "funded" : saleStateNum === 2 ? "failed" : campaign?.state;
  const totalRaised = totalRaisedQuery.data ?? (campaign ? BigInt(campaign.total_raised) : 0n);
  const artistWithdrawn = artistWithdrawnQuery.data ?? campaign?.artist_withdrawn ?? false;
  const myContribution = (contributionsQuery.data as bigint | undefined) ?? 0n;
  const hasClaimedTokens = (hasClaimedTokensQuery.data as boolean | undefined) ?? false;

  const refetchAll = () => {
    refetchCampaign();
    refetchDistributions();
    stateQuery.refetch();
    totalRaisedQuery.refetch();
    artistWithdrawnQuery.refetch();
    contributionsQuery.refetch();
    hasClaimedTokensQuery.refetch();
  };

  const goal = campaign ? BigInt(campaign.funding_goal) : 0n;
  const pct = goal > 0n ? Math.min(100, Number((totalRaised * 10000n) / goal) / 100) : 0;
  const deadlinePassed = campaign ? new Date(campaign.deadline).getTime() <= Date.now() : false;
  const isArtist = Boolean(sender && campaign && campaign.artist.toLowerCase() === sender.toLowerCase());

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-4xl mx-auto px-4 pt-28 pb-16 space-y-6">
        {/* Admin-gated during development — remove once Music RWA is ready for public launch. See components/AdminGate.tsx. */}
        <AdminGate message="Music RWA is admin-only for now, while it's still in dev/test — sign to confirm access.">
          {isLoading ? (
            <p className="text-muted text-sm">Loading…</p>
          ) : !campaign ? (
            <p className="text-muted text-sm text-center">Campaign not found.</p>
          ) : (
            <>
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <h1 className="font-display font-black uppercase text-2xl truncate">
                    {campaign.name} <span className="text-muted font-mono text-base">${campaign.symbol}</span>
                  </h1>
                  <p className="text-xs text-muted mt-1">
                    by {campaign.artist.slice(0, 6)}…{campaign.artist.slice(-4)} · {tokenAddress.slice(0, 6)}…{tokenAddress.slice(-4)}
                  </p>
                </div>
                {saleState && (
                  <span className={`text-[10px] font-bold uppercase tracking-wide px-2 py-1 rounded-full border shrink-0 ${STATE_CLASS[saleState]}`}>
                    {STATE_LABEL[saleState]}
                  </span>
                )}
              </div>

              <Panel className="space-y-3">
                <div className="grid grid-cols-3 gap-3 text-xs">
                  <Stat label="Revenue share" value={`${(campaign.revenue_share_bps / 100).toFixed(2)}%`} />
                  <Stat label="Raised / goal" value={`${formatTokenAmount(totalRaised, usdgDecimals, 2)} / ${formatTokenAmount(goal, usdgDecimals, 2)} USDG`} />
                  <Stat label="Deadline" value={new Date(campaign.deadline).toLocaleDateString()} />
                </div>
                <div className="h-1.5 rounded-full bg-bg/70 border border-line/60 overflow-hidden">
                  <div className="h-full bg-grad-chrome transition-[width] duration-700 ease-out" style={{ width: `${pct}%` }} />
                </div>
                <div className="text-[11px] text-muted break-all">
                  Agreement hash: <span className="font-mono">{campaign.agreement_doc_hash}</span>
                  {/* TODO: the artist agreement PDF lives in a private Supabase Storage
                      bucket keyed by (wallet, campaign name, timestamp) — see
                      app/api/music-rwa/agreement/generate/route.ts. There's no lookup
                      from a deployed campaign's token address back to that storage
                      path/signed URL yet, so this page only shows the hash rather than
                      a "view PDF" link. Add an artist_agreements lookup by
                      (artist wallet, campaign name) + a signed-URL route if this is
                      needed later. */}
                </div>
              </Panel>

              {saleState === "active" && !deadlinePassed && saleAddress && (
                <InvestPanel chainConfig={chainConfig} saleAddress={saleAddress} usdgDecimals={usdgDecimals} onInvested={refetchAll} />
              )}

              {sender && myContribution > 0n && saleAddress && saleState && (
                <InvestorPositionPanel
                  chainConfig={chainConfig}
                  saleAddress={saleAddress}
                  saleState={saleState}
                  myContribution={myContribution}
                  hasClaimedTokens={hasClaimedTokens}
                  usdgDecimals={usdgDecimals}
                  onChanged={refetchAll}
                />
              )}

              {isArtist && saleAddress && distributorAddress && saleState && (
                <ArtistPanel
                  chainConfig={chainConfig}
                  saleAddress={saleAddress}
                  distributorAddress={distributorAddress}
                  saleState={saleState}
                  artistWithdrawn={artistWithdrawn}
                  usdgDecimals={usdgDecimals}
                  distributions={distributions ?? []}
                  onChanged={refetchAll}
                />
              )}

              {sender && distributorAddress && distributions && distributions.length > 0 && (
                <DividendsPanel
                  chainConfig={chainConfig}
                  distributorAddress={distributorAddress}
                  distributions={distributions}
                  usdgDecimals={usdgDecimals}
                  onClaimed={refetchAll}
                />
              )}
            </>
          )}
        </AdminGate>
      </main>
    </PageChrome>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-muted">{label}</div>
      <div className="font-mono text-text">{value}</div>
    </div>
  );
}

// --- Invest panel: KYC-gate, approve, generate-proof, invest ---

function InvestPanel({
  chainConfig, saleAddress, usdgDecimals, onInvested,
}: {
  chainConfig: NonNullable<ReturnType<typeof getChainConfig>>;
  saleAddress: `0x${string}`;
  usdgDecimals: number;
  onInvested: () => void;
}) {
  const { address: sender } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const { loading: kycLoading, approvedApp } = useKycStatus(chainConfig.chainId, sender, LEVEL_INVESTOR);
  const paymentTokenAddress = musicRwaPaymentTokenAddress(chainConfig);

  const [amount, setAmount] = useState("100");
  const [error, setError] = useState<string | null>(null);
  const [proofPending, setProofPending] = useState(false);

  const amountWei = useMemo(() => {
    try { return amount.trim() ? parseUnits(amount.trim(), usdgDecimals) : 0n; } catch { return 0n; }
  }, [amount, usdgDecimals]);

  const { data: allowance, refetch: refetchAllowance } = useReadContract({
    address: paymentTokenAddress, abi: erc20Abi, functionName: "allowance",
    args: sender && paymentTokenAddress ? [sender, saleAddress] : undefined,
    chainId: chainConfig.chainId, query: { enabled: !!sender && !!paymentTokenAddress },
  });
  const needsApproval = amountWei > 0n && (allowance ?? 0n) < amountWei;

  const { writeContractAsync: writeApprove, isPending: isApproving } = useWriteContractOnChain();
  const { writeContractAsync: writeInvest, isPending: isInvesting } = useWriteContractOnChain();

  async function handleApprove() {
    if (!sender || !paymentTokenAddress) return;
    setError(null);
    try {
      const hash = await writeApprove({
        address: paymentTokenAddress, abi: erc20Abi, functionName: "approve",
        args: [saleAddress, amountWei], chainId: chainConfig.chainId,
      });
      await waitForTransactionReceipt(wagmiConfig, { hash, chainId: chainConfig.chainId });
      await refetchAllowance();
    } catch (err: any) {
      setError(err?.shortMessage ?? "Approval failed");
    }
  }

  async function handleInvest() {
    if (!sender || !approvedApp) return;
    setError(null);
    setProofPending(true);
    try {
      const timestamp = Date.now();
      const message = `Ignition X KYC proof request\napplicationId:${approvedApp.id}\ntimestamp:${timestamp}`;
      const signature = await signMessageAsync({ message });

      const res = await fetch("/api/kyc/generate-proof", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chainId: chainConfig.chainId, wallet: sender, signature, timestamp, applicationId: approvedApp.id }),
      });
      const proof = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(proof?.error ?? "Failed to generate KYC proof");
      setProofPending(false);

      const hash = await writeInvest({
        address: saleAddress, abi: musicRevenueSaleAbi, functionName: "invest",
        args: [amountWei, proof.level, proof.countryCode, BigInt(proof.expiry), proof.signature],
        chainId: chainConfig.chainId,
      });
      await waitForTransactionReceipt(wagmiConfig, { hash, chainId: chainConfig.chainId });
      onInvested();
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Investment failed");
    } finally {
      setProofPending(false);
    }
  }

  if (!sender) {
    return (
      <Panel>
        <div className="flex flex-col items-center gap-3 py-2">
          <p className="text-sm text-amber-400 text-center">Connect your wallet to invest.</p>
          <ConnectWalletButton size="lg" />
        </div>
      </Panel>
    );
  }

  if (kycLoading) {
    return <Panel><p className="text-sm text-muted text-center">Checking KYC status…</p></Panel>;
  }

  if (!approvedApp) {
    return (
      <Panel>
        <p className="text-sm text-amber-400 text-center">Investing requires an approved Investor-tier KYC application.</p>
        <div className="mt-3 text-center"><Button href="/kyc">Complete KYC</Button></div>
      </Panel>
    );
  }

  return (
    <Panel className="space-y-3">
      <h3 className="font-bold text-sm">Invest</h3>
      <div className="flex items-center gap-3">
        <input
          type="text" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)}
          className="flex-1 bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono"
        />
        <span className="text-xs text-muted">USDG</span>
      </div>

      {needsApproval ? (
        <Button onClick={handleApprove} disabled={isApproving || amountWei === 0n}>
          {isApproving ? "Approving…" : "Approve USDG"}
        </Button>
      ) : (
        <Button onClick={handleInvest} disabled={isInvesting || proofPending || amountWei === 0n}>
          {proofPending ? "Signing KYC proof…" : isInvesting ? "Investing…" : "Invest"}
        </Button>
      )}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </Panel>
  );
}

// --- Investor position panel: contribution + claim tokens / claim refund ---

function InvestorPositionPanel({
  chainConfig, saleAddress, saleState, myContribution, hasClaimedTokens, usdgDecimals, onChanged,
}: {
  chainConfig: NonNullable<ReturnType<typeof getChainConfig>>;
  saleAddress: `0x${string}`;
  saleState: MusicCampaignRow["state"];
  myContribution: bigint;
  hasClaimedTokens: boolean;
  usdgDecimals: number;
  onChanged: () => void;
}) {
  const { writeContractAsync, isPending } = useWriteContractOnChain();
  const [error, setError] = useState<string | null>(null);

  async function handleClaimTokens() {
    setError(null);
    try {
      const hash = await writeContractAsync({ address: saleAddress, abi: musicRevenueSaleAbi, functionName: "claimTokens", chainId: chainConfig.chainId });
      await waitForTransactionReceipt(wagmiConfig, { hash, chainId: chainConfig.chainId });
      onChanged();
    } catch (err: any) {
      setError(err?.shortMessage ?? "Claim failed");
    }
  }

  async function handleClaimRefund() {
    setError(null);
    try {
      const hash = await writeContractAsync({ address: saleAddress, abi: musicRevenueSaleAbi, functionName: "claimRefund", chainId: chainConfig.chainId });
      await waitForTransactionReceipt(wagmiConfig, { hash, chainId: chainConfig.chainId });
      onChanged();
    } catch (err: any) {
      setError(err?.shortMessage ?? "Refund failed");
    }
  }

  return (
    <Panel className="space-y-3">
      <h3 className="font-bold text-sm">Your position</h3>
      <div className="text-xs text-muted">
        Total contributed: <span className="font-mono text-text">{formatTokenAmount(myContribution, usdgDecimals, 2)} USDG</span>
      </div>
      {saleState === "funded" && !hasClaimedTokens && (
        <Button onClick={handleClaimTokens} disabled={isPending}>{isPending ? "Claiming…" : "Claim tokens"}</Button>
      )}
      {saleState === "funded" && hasClaimedTokens && <p className="text-xs text-green-lite">Tokens claimed.</p>}
      {saleState === "failed" && (
        <Button onClick={handleClaimRefund} disabled={isPending} variant="ghost">{isPending ? "Claiming…" : "Claim refund"}</Button>
      )}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </Panel>
  );
}

// --- Artist panel: withdraw proceeds + deposit earnings + past distributions ---

function ArtistPanel({
  chainConfig, saleAddress, distributorAddress, saleState, artistWithdrawn, usdgDecimals, distributions, onChanged,
}: {
  chainConfig: NonNullable<ReturnType<typeof getChainConfig>>;
  saleAddress: `0x${string}`;
  distributorAddress: `0x${string}`;
  saleState: MusicCampaignRow["state"];
  artistWithdrawn: boolean;
  usdgDecimals: number;
  distributions: MusicDistributionRow[];
  onChanged: () => void;
}) {
  const { address: sender } = useAccount();
  const { writeContractAsync, isPending } = useWriteContractOnChain();
  const [error, setError] = useState<string | null>(null);
  const paymentTokenAddress = musicRwaPaymentTokenAddress(chainConfig);

  const [depositAmount, setDepositAmount] = useState("");
  const [description, setDescription] = useState("");
  const [depositing, setDepositing] = useState(false);

  const depositWei = useMemo(() => {
    try { return depositAmount.trim() ? parseUnits(depositAmount.trim(), usdgDecimals) : 0n; } catch { return 0n; }
  }, [depositAmount, usdgDecimals]);

  const { data: allowance, refetch: refetchAllowance } = useReadContract({
    address: paymentTokenAddress, abi: erc20Abi, functionName: "allowance",
    args: sender && paymentTokenAddress ? [sender, distributorAddress] : undefined,
    chainId: chainConfig.chainId, query: { enabled: !!sender && !!paymentTokenAddress },
  });
  const needsApproval = depositWei > 0n && (allowance ?? 0n) < depositWei;

  async function handleWithdraw() {
    setError(null);
    try {
      const hash = await writeContractAsync({ address: saleAddress, abi: musicRevenueSaleAbi, functionName: "withdrawArtistProceeds", chainId: chainConfig.chainId });
      await waitForTransactionReceipt(wagmiConfig, { hash, chainId: chainConfig.chainId });
      onChanged();
    } catch (err: any) {
      setError(err?.shortMessage ?? "Withdraw failed");
    }
  }

  async function handleApproveDeposit() {
    if (!paymentTokenAddress) return;
    setError(null);
    try {
      const hash = await writeContractAsync({
        address: paymentTokenAddress, abi: erc20Abi, functionName: "approve",
        args: [distributorAddress, depositWei], chainId: chainConfig.chainId,
      });
      await waitForTransactionReceipt(wagmiConfig, { hash, chainId: chainConfig.chainId });
      await refetchAllowance();
    } catch (err: any) {
      setError(err?.shortMessage ?? "Approval failed");
    }
  }

  async function handleDeposit() {
    if (!paymentTokenAddress) return;
    setError(null);
    setDepositing(true);
    try {
      const hash = await writeContractAsync({
        address: distributorAddress, abi: dividendDistributorAbi, functionName: "createDistributionWithSnapshot",
        args: [paymentTokenAddress, depositWei, description.trim()], chainId: chainConfig.chainId,
      });
      await waitForTransactionReceipt(wagmiConfig, { hash, chainId: chainConfig.chainId });
      setDepositAmount("");
      setDescription("");
      onChanged();
    } catch (err: any) {
      setError(err?.shortMessage ?? "Deposit failed");
    } finally {
      setDepositing(false);
    }
  }

  return (
    <Panel className="space-y-4">
      <h3 className="font-bold text-sm">Artist controls</h3>

      {saleState === "funded" && !artistWithdrawn && (
        <div>
          <Button onClick={handleWithdraw} disabled={isPending}>{isPending ? "Withdrawing…" : "Withdraw proceeds"}</Button>
        </div>
      )}
      {saleState === "funded" && artistWithdrawn && <p className="text-xs text-green-lite">Proceeds withdrawn.</p>}

      <div className="border-t border-line pt-3 space-y-2">
        <div className="text-xs text-muted">Deposit earnings for token holders</div>
        <div className="flex items-center gap-3">
          <input
            type="text" inputMode="decimal" placeholder="Amount (USDG)" value={depositAmount} onChange={(e) => setDepositAmount(e.target.value)}
            className="flex-1 bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono"
          />
        </div>
        <input
          type="text" placeholder="Description (e.g. Q1 streaming royalties)" value={description} onChange={(e) => setDescription(e.target.value)}
          className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm"
        />
        {needsApproval ? (
          <Button onClick={handleApproveDeposit} disabled={isPending || depositWei === 0n} variant="ghost">
            {isPending ? "Approving…" : "Approve USDG"}
          </Button>
        ) : (
          <Button onClick={handleDeposit} disabled={depositing || depositWei === 0n}>
            {depositing ? "Depositing…" : "Deposit"}
          </Button>
        )}
      </div>

      {distributions.length > 0 && (
        <div className="border-t border-line pt-3">
          <div className="text-xs text-muted mb-2">Past distributions</div>
          <div className="space-y-1">
            {distributions.map((d) => (
              <div key={d.distribution_id} className="flex justify-between text-xs">
                <span className="text-cream/80">{d.description || `Distribution #${d.distribution_id}`}</span>
                <span className="font-mono text-muted">{formatTokenAmount(BigInt(d.total_amount), usdgDecimals, 2)} USDG</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {error && <p className="text-xs text-red-400">{error}</p>}
    </Panel>
  );
}

// --- Investor dividends panel: per-distribution claimable amount + claim ---

function DividendsPanel({
  chainConfig, distributorAddress, distributions, usdgDecimals, onClaimed,
}: {
  chainConfig: NonNullable<ReturnType<typeof getChainConfig>>;
  distributorAddress: `0x${string}`;
  distributions: MusicDistributionRow[];
  usdgDecimals: number;
  onClaimed: () => void;
}) {
  return (
    <Panel className="space-y-3">
      <h3 className="font-bold text-sm">Your dividends</h3>
      <div className="space-y-2">
        {distributions.map((d) => (
          <DistributionRow
            key={d.distribution_id}
            chainConfig={chainConfig}
            distributorAddress={distributorAddress}
            distribution={d}
            usdgDecimals={usdgDecimals}
            onClaimed={onClaimed}
          />
        ))}
      </div>
    </Panel>
  );
}

function DistributionRow({
  chainConfig, distributorAddress, distribution, usdgDecimals, onClaimed,
}: {
  chainConfig: NonNullable<ReturnType<typeof getChainConfig>>;
  distributorAddress: `0x${string}`;
  distribution: MusicDistributionRow;
  usdgDecimals: number;
  onClaimed: () => void;
}) {
  const { address: sender } = useAccount();
  const distributionId = BigInt(distribution.distribution_id);

  const { data: claimable, refetch } = useReadContract({
    address: distributorAddress, abi: dividendDistributorAbi, functionName: "getClaimableAmount",
    args: sender ? [distributionId, sender] : undefined, chainId: chainConfig.chainId, query: { enabled: !!sender },
  });

  const { writeContractAsync, isPending } = useWriteContractOnChain();
  const [error, setError] = useState<string | null>(null);

  async function handleClaim() {
    setError(null);
    try {
      const hash = await writeContractAsync({
        address: distributorAddress, abi: dividendDistributorAbi, functionName: "claimDividend",
        args: [distributionId], chainId: chainConfig.chainId,
      });
      await waitForTransactionReceipt(wagmiConfig, { hash, chainId: chainConfig.chainId });
      await refetch();
      onClaimed();
    } catch (err: any) {
      setError(err?.shortMessage ?? "Claim failed");
    }
  }

  const claimableAmount = (claimable as bigint | undefined) ?? 0n;

  return (
    <div className="flex items-center justify-between gap-3 text-xs border-b border-line/40 pb-2 last:border-0 last:pb-0">
      <div>
        <div className="text-cream/80">{distribution.description || `Distribution #${distribution.distribution_id}`}</div>
        <div className="text-muted font-mono">{formatTokenAmount(claimableAmount, usdgDecimals, 4)} USDG claimable</div>
        {error && <div className="text-red-400 mt-0.5">{error}</div>}
      </div>
      <Button onClick={handleClaim} disabled={isPending || claimableAmount === 0n} size="sm">
        {isPending ? "Claiming…" : "Claim"}
      </Button>
    </div>
  );
}
