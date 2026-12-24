"use client";

// Generates + signs the binding artist-commitment agreement — the
// cryptographic-signature-over-a-document-hash design from the Music RWA
// plan. Used by the campaign-creation wizard (Phase 3.8); built standalone
// here since agreement generation/signing is a complete, reusable step on
// its own regardless of which wizard step wraps it.
import { useState } from "react";
import { useAccount, useSignMessage, useSignTypedData } from "wagmi";
import { ChainUiConfig } from "@/config/chains";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { useEnsureChain } from "@/hooks/useWriteOnChain";

export interface SignedAgreement {
  agreementId: number;
  documentHash: `0x${string}`;
  signature: `0x${string}`;
  timestamp: number;
}

export function AgreementSignPanel({
  chain,
  campaignName,
  revenueShareBps,
  fundingGoalUsdg,
  durationDays,
  platformFeeBps,
  onSigned,
}: {
  chain: ChainUiConfig;
  campaignName: string;
  revenueShareBps: number;
  fundingGoalUsdg: number;
  durationDays: number;
  platformFeeBps: number;
  onSigned: (result: SignedAgreement) => void;
}) {
  const { address: sender } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const { signTypedDataAsync } = useSignTypedData();
  const ensureChain = useEnsureChain();

  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [agreementId, setAgreementId] = useState<number | null>(null);
  const [documentHash, setDocumentHash] = useState<`0x${string}` | null>(null);
  const [generating, setGenerating] = useState(false);
  const [signing, setSigning] = useState(false);
  const [signed, setSigned] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleGenerate() {
    if (!sender) return;
    setGenerating(true);
    setError(null);
    try {
      const timestamp = Date.now();
      const message = `Ignition X agreement generation request\ncampaign:${campaignName}\ntimestamp:${timestamp}`;
      const signature = await signMessageAsync({ message });

      const res = await fetch("/api/music-rwa/agreement/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chainId: chain.chainId, wallet: sender, signature, timestamp,
          campaignName, revenueShareBps, fundingGoalUsdg, durationDays, platformFeeBps,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Failed to generate agreement");

      setAgreementId(data.agreementId);
      setDocumentHash(data.documentHash);
      setPdfUrl(data.pdfUrl);
    } catch (err: any) {
      setError(err?.message ?? "Failed to generate agreement");
    } finally {
      setGenerating(false);
    }
  }

  async function handleSign() {
    if (!sender || !agreementId || !documentHash || !chain.musicCampaignFactoryAddress) return;
    setSigning(true);
    setError(null);
    try {
      const timestamp = Math.floor(Date.now() / 1000);

      // The wallet refuses typed data whose domain chain differs from its own, and the nav no longer switches it.
      await ensureChain(chain.chainId);

      // Must match MusicCampaignFactory.sol's ArtistCommitment struct
      // exactly (Phase 3.6) — this is the actual on-chain enforcement
      // point; /api/music-rwa/agreement/sign only records it for the UI.
      const signature = await signTypedDataAsync({
        domain: {
          name: "HoodXchange Music RWA",
          version: "1",
          chainId: chain.chainId,
          verifyingContract: chain.musicCampaignFactoryAddress,
        },
        types: {
          ArtistCommitment: [
            { name: "artist", type: "address" },
            { name: "name", type: "string" },
            { name: "revenueShareBps", type: "uint16" },
            { name: "documentHash", type: "bytes32" },
            { name: "timestamp", type: "uint256" },
          ],
        },
        primaryType: "ArtistCommitment",
        message: {
          artist: sender,
          name: campaignName,
          revenueShareBps,
          documentHash,
          timestamp: BigInt(timestamp),
        },
      });

      const res = await fetch("/api/music-rwa/agreement/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chainId: chain.chainId, wallet: sender, agreementId, signature, timestamp }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Failed to record signature");

      setSigned(true);
      onSigned({ agreementId, documentHash, signature, timestamp });
    } catch (err: any) {
      setError(err?.message ?? "Signing failed");
    } finally {
      setSigning(false);
    }
  }

  return (
    <Panel className="space-y-3">
      <h3 className="font-bold text-sm">Artist commitment agreement</h3>
      <p className="text-[11px] text-muted">
        This document records your commitment to share {(revenueShareBps / 100).toFixed(2)}% of this campaign's
        future music earnings with token holders. Signing cryptographically binds your wallet to this exact
        document — review it carefully before signing.
      </p>

      {!pdfUrl ? (
        <Button onClick={handleGenerate} disabled={generating || !sender}>
          {generating ? "Generating…" : "Generate agreement"}
        </Button>
      ) : (
        <div className="space-y-2">
          <a href={pdfUrl} target="_blank" rel="noreferrer" className="text-ignite hover:underline text-sm inline-block">
            Review agreement PDF ↗
          </a>
          {!signed ? (
            <Button onClick={handleSign} disabled={signing}>
              {signing ? "Confirm in wallet…" : "Sign agreement"}
            </Button>
          ) : (
            <p className="text-xs text-green-lite">✅ Signed — this commitment will be verified on-chain when the campaign deploys.</p>
          )}
        </div>
      )}

      {error && <p className="text-xs text-red-400">{error}</p>}
    </Panel>
  );
}
