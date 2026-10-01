"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { formatEther, parseEther, decodeEventLog } from "viem";
import {
  useAccount,
  useBalance,
  usePublicClient,
  useReadContract,
  useSendTransaction,
  useSignMessage,
  useWaitForTransactionReceipt,
  useWriteContract,
} from "wagmi";
import { getChainConfig } from "@/config/chains";
import { launchFactoryAbi } from "@/config/abis";
import { previewTokensOut, PROJECT_SUPPLY } from "@/lib/launchConstants";
import { formatNumber } from "@/lib/format";
import { saveLaunchMetadata } from "@/lib/api";
import { supabase } from "@/lib/supabase";
import { useSubdomain } from "@/lib/subdomain-context";
import { tokenHref } from "@/lib/routes";
import { LAUNCH_TIER_PRICING, type PaidTier } from "@/lib/launchPricing";
import type { ProjectDraft } from "@/lib/projectDrafts";
import { buildAdminSignPayload, isPublicAdminWallet } from "@/lib/adminAuth";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";
import { ProjectWebsitePreview } from "@/components/ProjectWebsitePreview";

type Step = "narrative" | "name" | "ticker" | "description" | "logo" | "addons" | "review";
const STEP_ORDER: Step[] = ["narrative", "name", "ticker", "description", "logo", "addons", "review"];

async function apiPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? "Request failed");
  return data as T;
}

async function apiPatch<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? "Request failed");
  return data as T;
}

function StepDots({ current }: { current: Step }) {
  const idx = STEP_ORDER.indexOf(current);
  return (
    <div className="flex items-center justify-center gap-1.5 mb-6">
      {STEP_ORDER.map((s, i) => (
        <div
          key={s}
          className={`h-1.5 rounded-full transition-all ${i === idx ? "w-6 bg-silver" : i < idx ? "w-1.5 bg-silver/50" : "w-1.5 bg-line"}`}
        />
      ))}
    </div>
  );
}

// The popup shows Stripe's own hosted Checkout page; the ONLY way this
// window learns the payment actually went through is by polling the draft
// until the webhook (checkout.session.completed) marks the tier paid —
// there's no postMessage/event from a cross-origin Stripe-hosted page to
// listen for. Stops early if the user closes the popup without paying.
async function pollDraftPaidOrPopupClosed(
  popup: Window | null,
  draftId: number,
  creatorWallet: string,
  tier: PaidTier
): Promise<ProjectDraft | null> {
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    if (popup && popup.closed) return null;
    try {
      const res = await fetch(`/api/launch-ai/draft?id=${draftId}&creatorWallet=${creatorWallet}`);
      const data = await res.json();
      if (res.ok && data.draft?.paid_tiers?.[tier]) return data.draft as ProjectDraft;
    } catch {
      // keep polling — a transient fetch failure shouldn't abort the wait
    }
  }
  return null;
}

function PayTierButtons({
  tier,
  draft,
  chainSlug,
  onPaid,
}: {
  tier: PaidTier;
  draft: ProjectDraft;
  chainSlug: string;
  onPaid: (draft: ProjectDraft) => void;
}) {
  const chainConfig = getChainConfig(chainSlug);
  const pricing = LAUNCH_TIER_PRICING[tier];
  const paid = Boolean(draft.paid_tiers?.[tier]);
  const isFree = pricing.usdCents <= 0;
  const { sendTransactionAsync, isPending: isSending } = useSendTransaction();
  const publicClient = usePublicClient({ chainId: chainConfig?.chainId });
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [awaitingPopup, setAwaitingPopup] = useState(false);
  const { address } = useAccount();

  if (paid) {
    return <p className="text-xs text-green-lite">✓ Paid ({draft.paid_tiers[tier].method === "onchain" ? "on-chain" : draft.paid_tiers[tier].method === "free" ? "free" : "card"})</p>;
  }
  if (!chainConfig) return null;

  // Priced at 0 (testing) — skip both payment rails entirely rather than
  // making the user confirm a pointless 0-value on-chain tx in MetaMask.
  const enableFree = async () => {
    if (!address) return;
    setError(null);
    try {
      const res = await apiPost<{ free?: boolean; paidTiers?: ProjectDraft["paid_tiers"] }>("/api/launch-ai/checkout", {
        draftId: draft.id,
        creatorWallet: address,
        tier,
      });
      onPaid({ ...draft, paid_tiers: res.paidTiers ?? draft.paid_tiers });
    } catch (err: any) {
      setError(err?.message ?? "Failed to enable");
    }
  };

  if (isFree) {
    return (
      <div className="space-y-2">
        <button
          type="button"
          onClick={enableFree}
          className="text-xs font-bold uppercase tracking-wide border border-silver/40 rounded-full px-3 py-2 text-chrome hover:border-silver transition-colors"
        >
          Enable (free — testing)
        </button>
        {error && <p className="text-xs text-red-400">{error}</p>}
      </div>
    );
  }

  const payOnchain = async () => {
    if (!address) return;
    setError(null);
    try {
      const hash = await sendTransactionAsync({
        to: chainConfig.platformFeeRecipient,
        value: parseEther(pricing.ethAmount),
        chainId: chainConfig.chainId,
      });
      setConfirming(true);
      // Wait for the tx to actually be mined before asking the server to
      // validate it — otherwise the server's own RPC node can 404 on
      // getTransaction() for a hash MetaMask only just broadcast, which is
      // what "Transaction not found on this chain" was coming from.
      if (publicClient) {
        await publicClient.waitForTransactionReceipt({ hash });
      }
      const updated = await apiPost<{ paidTiers: ProjectDraft["paid_tiers"] }>("/api/launch-ai/confirm-payment", {
        draftId: draft.id,
        creatorWallet: address,
        tier,
        txHash: hash,
        chainId: chainConfig.chainId,
      });
      onPaid({ ...draft, paid_tiers: updated.paidTiers });
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Payment failed");
    } finally {
      setConfirming(false);
    }
  };

  const payWithCard = async () => {
    if (!address) return;
    setError(null);
    // Open the popup synchronously (before the await below) so browsers
    // don't treat it as a blocked pop-up — it starts blank and gets
    // pointed at the real Checkout URL once the session is created.
    const popup = window.open("", "hoodxchange_stripe_checkout", "width=480,height=760,noopener=no,noreferrer=no");
    try {
      const res = await apiPost<{ free?: boolean; paidTiers?: ProjectDraft["paid_tiers"]; checkoutUrl?: string }>(
        "/api/launch-ai/checkout",
        { draftId: draft.id, creatorWallet: address, tier, chainSlug }
      );
      if (res.free) {
        popup?.close();
        onPaid({ ...draft, paid_tiers: res.paidTiers ?? draft.paid_tiers });
        return;
      }
      if (!res.checkoutUrl) throw new Error("Checkout did not return a URL");
      if (popup) {
        popup.location.href = res.checkoutUrl;
      } else {
        // Popup blocked — fall back to a normal same-tab redirect rather
        // than silently doing nothing.
        window.location.href = res.checkoutUrl;
        return;
      }
      setAwaitingPopup(true);
      const updated = await pollDraftPaidOrPopupClosed(popup, draft.id, address, tier);
      setAwaitingPopup(false);
      if (updated) {
        popup.close();
        onPaid(updated);
      } else {
        setError("Payment window closed before completing — try again if you didn't mean to cancel.");
      }
    } catch (err: any) {
      popup?.close();
      setError(err?.message ?? "Checkout failed to start");
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <button
          type="button"
          onClick={payOnchain}
          disabled={isSending || confirming}
          className="flex-1 text-xs font-bold uppercase tracking-wide border border-silver/40 rounded-full px-3 py-2 text-chrome hover:border-silver transition-colors disabled:opacity-50"
        >
          {isSending ? "Confirm in wallet…" : confirming ? "Verifying…" : `Pay ${pricing.ethAmount} ${chainConfig.nativeCurrencyLabel}`}
        </button>
        <button
          type="button"
          onClick={payWithCard}
          disabled={awaitingPopup}
          className="flex-1 text-xs font-bold uppercase tracking-wide border border-line rounded-full px-3 py-2 text-muted hover:text-cream hover:border-cream/40 transition-colors disabled:opacity-50"
        >
          {awaitingPopup ? "Waiting for payment…" : `Pay $${(pricing.usdCents / 100).toFixed(2)} by card`}
        </button>
      </div>
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  );
}

export default function LaunchWizardPage() {
  // useSearchParams() requires a Suspense boundary in the App Router build.
  return (
    <Suspense fallback={null}>
      <LaunchWizardInner />
    </Suspense>
  );
}

function LaunchWizardInner() {
  const params = useParams<{ chain: string }>();
  const searchParams = useSearchParams();
  const chainConfig = getChainConfig(params.chain);
  const subdomain = useSubdomain();
  const { address: sender, status } = useAccount();

  // Launch Wizard is admin-only for the moment (explicit product decision,
  // not permanent) — same signed-message pattern as /admin, checked
  // server-side too (see app/api/launch-ai/draft/route.ts) since that's
  // the real gate. Auto-authenticates a recognized admin wallet the moment
  // it connects (checked client-side against NEXT_PUBLIC_ADMIN_WALLETS, a
  // UX hint only — verifyAdmin() server-side on every draft API call
  // remains the real boundary) so there's no button to notice and click;
  // anyone else just sees a clear message instead of a wizard that fails
  // opaquely on its first API call.
  const { signMessageAsync } = useSignMessage();
  const [adminAuth, setAdminAuth] = useState<{ wallet: string; signature: string; timestamp: number } | null>(null);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const attemptedFor = useRef<string | null>(null);

  useEffect(() => {
    // Only once wagmi says "connected". While it is still "reconnecting" from
    // the saved session the address is already there but the connector is the
    // plain object restored from storage, and signing throws
    // "connector.getChainId is not a function".
    if (status !== "connected") return;
    if (!sender || !isPublicAdminWallet(sender)) return;
    if (adminAuth?.wallet === sender) return;
    if (attemptedFor.current === sender) return;
    attemptedFor.current = sender;

    (async () => {
      setUnlockError(null);
      try {
        const timestamp = Date.now();
        const message = buildAdminSignPayload(timestamp);
        const signature = await signMessageAsync({ message });
        setAdminAuth({ wallet: sender, signature, timestamp });
      } catch (err: any) {
        setUnlockError(err?.shortMessage ?? err?.message ?? "Failed to confirm access");
        attemptedFor.current = null;
      }
    })();
  }, [sender, status, adminAuth, signMessageAsync]);

  const [step, setStep] = useState<Step>("narrative");
  const [draft, setDraft] = useState<ProjectDraft | null>(null);
  const [narrative, setNarrative] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [nameOptions, setNameOptions] = useState<string[]>([]);
  const [regensLeft, setRegensLeft] = useState(2);
  const [selectedName, setSelectedName] = useState("");

  const [tickerOptions, setTickerOptions] = useState<string[]>([]);
  const [selectedTicker, setSelectedTicker] = useState("");

  const [description, setDescription] = useState("");
  const [logoInstructions, setLogoInstructions] = useState("");
  const [bannerInstructions, setBannerInstructions] = useState("");

  // Resume mid-wizard on refresh/reopen (e.g. a dropped tab). Also covers
  // the popup Checkout window itself navigating to success_url/cancel_url
  // (only happens if the user clicks Stripe's own back/done link inside the
  // popup rather than it just closing) — either way, the main tab's own
  // polling in PayTierButtons is what actually detects payment, this is
  // just a "don't lose the draft" safety net.
  useEffect(() => {
    const resumeId = searchParams.get("draftId");
    if (!resumeId || !sender || draft) return;
    (async () => {
      try {
        const res = await fetch(`/api/launch-ai/draft?id=${resumeId}&creatorWallet=${sender}`);
        const data = await res.json();
        if (res.ok && data.draft) {
          setDraft(data.draft);
          setSelectedName(data.draft.chosen_name ?? "");
          setSelectedTicker(data.draft.chosen_ticker ?? "");
          setDescription(data.draft.description ?? "");
          setStep(data.draft.chosen_name ? (data.draft.chosen_ticker ? "addons" : "ticker") : "name");
        }
      } catch {
        // Resume is best-effort — worst case the user just starts over.
      }
    })();
  }, [searchParams, sender, draft]);

  // --- Socials (real, user-provided — not AI-inventable) ---
  const [website, setWebsite] = useState("");
  const [twitter, setTwitter] = useState("");
  const [telegram, setTelegram] = useState("");
  const [discord, setDiscord] = useState("");

  // --- Same launch mechanics as app/[chain]/create/page.tsx ---
  const [firstBuyEth, setFirstBuyEth] = useState("");
  const [submittedHash, setSubmittedHash] = useState<`0x${string}` | undefined>();
  const [metaStatus, setMetaStatus] = useState<"idle" | "saving" | "done" | "failed">("idle");
  const [launchedToken, setLaunchedToken] = useState<`0x${string}` | null>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);

  const ethBalance = useBalance({ address: sender, chainId: chainConfig?.chainId, query: { enabled: Boolean(sender) } });
  const launchFeeQuery = useReadContract({
    address: chainConfig?.factoryAddress, abi: launchFactoryAbi, functionName: "launchFee",
    chainId: chainConfig?.chainId,
    query: { enabled: Boolean(chainConfig) },
  });
  const minBalanceQuery = useReadContract({
    address: chainConfig?.factoryAddress, abi: launchFactoryAbi, functionName: "minWalletBalance",
    chainId: chainConfig?.chainId,
    query: { enabled: Boolean(chainConfig) },
  });

  const launchFee = (launchFeeQuery.data as bigint | undefined) ?? 0n;
  const minWalletBalance = (minBalanceQuery.data as bigint | undefined) ?? 0n;

  const firstBuyWei = useMemo(() => {
    if (!firstBuyEth.trim()) return 0n;
    try { return parseEther(firstBuyEth.trim()); } catch { return 0n; }
  }, [firstBuyEth]);
  const totalRequired = launchFee + firstBuyWei;
  const predictedTokensOut = useMemo(() => previewTokensOut(Number(firstBuyEth) || 0, true), [firstBuyEth]);
  const walletBalanceInsufficient = ethBalance.data ? ethBalance.data.value < minWalletBalance : false;
  const feeAffordable = ethBalance.data ? ethBalance.data.value >= totalRequired : false;

  const { writeContractAsync, isPending: isSubmitting } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash: submittedHash, query: { enabled: Boolean(submittedHash) } });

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
    if (!launchedToken || !chainConfig || !draft) return;
    (async () => {
      setMetaStatus("saving");
      const { data: chainRow } = await supabase.from("chains").select("id").eq("slug", chainConfig.slug).single();
      try {
        if (chainRow) {
          await saveLaunchMetadata({
            chainId: chainRow.id,
            tokenAddress: launchedToken,
            description,
            logoUrl: draft.logo_url ?? undefined,
            bannerUrl: draft.banner_url ?? undefined,
            websiteUrl: website,
            twitterUrl: twitter,
            telegramUrl: telegram,
            discordUrl: discord,
          });
        }
        await apiPatchLaunched(draft.id, sender!, launchedToken);
        setMetaStatus("done");
      } catch (err) {
        console.error("Post-launch save failed:", err);
        setMetaStatus("failed");
      }
      window.location.href = tokenHref(chainConfig.slug, launchedToken, subdomain);
    })();
  }, [launchedToken, chainConfig, draft]);

  async function apiPatchLaunched(draftId: number, creatorWallet: string, tokenAddress: string) {
    // Not exposed via the generic PATCH /draft route on purpose (that route
    // deliberately can't set launched_token_address/status — see its
    // PATCHABLE_FIELDS comment) — this hits a dedicated, narrower endpoint.
    await fetch("/api/launch-ai/mark-launched", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ draftId, creatorWallet, tokenAddress }),
    }).catch(() => {});
  }

  if (!chainConfig) return null;

  async function handleStartNarrative() {
    if (!sender || !narrative.trim() || !adminAuth) return;
    setBusy(true);
    setError(null);
    try {
      const { draft: created } = await apiPost<{ draft: ProjectDraft }>("/api/launch-ai/draft", {
        chainSlug: chainConfig!.slug,
        creatorWallet: sender,
        narrative,
        adminWallet: adminAuth.wallet,
        adminSignature: adminAuth.signature,
        adminTimestamp: adminAuth.timestamp,
      });
      setDraft(created);
      await handleGenerateNames(created);
      setStep("name");
    } catch (err: any) {
      setError(err?.message ?? "Failed to start");
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerateNames(target?: ProjectDraft) {
    const d = target ?? draft;
    if (!d || !sender) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiPost<{ names: string[]; regenerationsLeft: number }>("/api/launch-ai/name", {
        draftId: d.id,
        creatorWallet: sender,
      });
      setNameOptions(res.names);
      setRegensLeft(res.regenerationsLeft);
    } catch (err: any) {
      setError(err?.message ?? "Name generation failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmName() {
    if (!draft || !sender || !selectedName) return;
    setBusy(true);
    setError(null);
    try {
      const { draft: updated } = await apiPatch<{ draft: ProjectDraft }>("/api/launch-ai/draft", {
        draftId: draft.id,
        creatorWallet: sender,
        patch: { chosen_name: selectedName },
      });
      setDraft(updated);
      const res = await apiPost<{ tickers: string[] }>("/api/launch-ai/ticker", { draftId: draft.id, creatorWallet: sender });
      setTickerOptions(res.tickers);
      setStep("ticker");
    } catch (err: any) {
      setError(err?.message ?? "Failed to continue");
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmTicker() {
    if (!draft || !sender || !selectedTicker.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { draft: updated } = await apiPatch<{ draft: ProjectDraft }>("/api/launch-ai/draft", {
        draftId: draft.id,
        creatorWallet: sender,
        patch: { chosen_ticker: selectedTicker.trim().toUpperCase() },
      });
      setDraft(updated);
      const res = await apiPost<{ description: string }>("/api/launch-ai/description", { draftId: draft.id, creatorWallet: sender });
      setDescription(res.description);
      setStep("description");
    } catch (err: any) {
      setError(err?.message ?? "Failed to continue");
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmDescription() {
    if (!draft || !sender) return;
    setBusy(true);
    setError(null);
    try {
      const { draft: updated } = await apiPatch<{ draft: ProjectDraft }>("/api/launch-ai/draft", {
        draftId: draft.id,
        creatorWallet: sender,
        patch: { description },
      });
      setDraft(updated);
      const res = await apiPost<{ logoUrl: string }>("/api/launch-ai/logo", { draftId: draft.id, creatorWallet: sender });
      setDraft({ ...updated, logo_url: res.logoUrl });
      setStep("logo");
    } catch (err: any) {
      setError(err?.message ?? "Logo generation failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleRegenerateLogo() {
    if (!draft || !sender) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiPost<{ logoUrl: string }>("/api/launch-ai/logo", {
        draftId: draft.id,
        creatorWallet: sender,
        instructions: logoInstructions.trim() || undefined,
      });
      setDraft({ ...draft, logo_url: res.logoUrl });
    } catch (err: any) {
      setError(err?.message ?? "Logo generation failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmSocialsAndContinue() {
    if (!draft || !sender) return;
    setBusy(true);
    setError(null);
    try {
      // Persisted (not just kept in local state) so the generated project
      // website at launch.hoodxchange.com/<slug> can show real social links
      // even before the token itself is launched.
      const { draft: updated } = await apiPatch<{ draft: ProjectDraft }>("/api/launch-ai/draft", {
        draftId: draft.id,
        creatorWallet: sender,
        patch: {
          website_url: website.trim() || null,
          twitter_url: twitter.trim() || null,
          telegram_url: telegram.trim() || null,
          discord_url: discord.trim() || null,
        },
      });
      setDraft(updated);
      setStep("review");
    } catch (err: any) {
      setError(err?.message ?? "Failed to save social links");
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerateBanner() {
    if (!draft || !sender) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiPost<{ bannerUrl: string }>("/api/launch-ai/banner", {
        draftId: draft.id,
        creatorWallet: sender,
        instructions: bannerInstructions.trim() || undefined,
        // Carries the logo's color/style notes into the banner prompt so
        // the two stay visually correlated (see banner/route.ts's buildPrompt).
        logoNotes: logoInstructions.trim() || undefined,
      });
      setDraft({ ...draft, banner_url: res.bannerUrl });
    } catch (err: any) {
      setError(err?.message ?? "Banner generation failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreate() {
    if (!chainConfig || !sender || !draft) return;
    setLaunchError(null);

    const info = {
      deployer: sender,
      logo: draft.logo_url ?? "",
      description: description.trim(),
      socials: {
        telegram: telegram.trim(),
        twitter: twitter.trim(),
        discord: discord.trim(),
        website: website.trim(),
        farcaster: "",
      },
    };

    try {
      const hash = await writeContractAsync({
        address: chainConfig.factoryAddress,
        abi: launchFactoryAbi,
        functionName: "createToken",
        // Generated launches keep the staking-pool default; the creator-fee
        // choice lives on the manual create flow, where the trade-off can
        // actually be explained before it is made.
        args: [draft.chosen_name ?? "", draft.chosen_ticker ?? "", firstBuyWei, 0n, info, false],
        value: totalRequired,
        chainId: chainConfig.chainId,
      });
      setSubmittedHash(hash);
    } catch (err: any) {
      setLaunchError(err?.shortMessage ?? "Transaction failed");
    }
  }

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-lg mx-auto px-4 pt-28 pb-16 space-y-6">
        <div className="text-center">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-green mb-2">AI-assisted · guided launch</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">Launch Wizard</h1>
          <p className="text-muted text-sm mt-2">Describe your idea — we generate the rest, you launch when ready.</p>
        </div>

        {!sender ? (
          <Panel>
            <div className="flex flex-col items-center gap-3 py-2">
              <p className="text-sm text-amber-400 text-center">Connect your wallet to start.</p>
              <ConnectWalletButton size="lg" />
            </div>
          </Panel>
        ) : !adminAuth ? (
          <Panel>
            <div className="flex flex-col items-center gap-3 py-2">
              <p className="text-sm text-amber-400 text-center">
                {isPublicAdminWallet(sender) ? "Confirming access…" : "The Launch Wizard is admin-only for now."}
              </p>
              {unlockError && <p className="text-xs text-red-400">{unlockError}</p>}
            </div>
          </Panel>
        ) : (
          <Panel>
            <StepDots current={step} />
            {step !== "narrative" && !submittedHash && (
              <button
                type="button"
                onClick={() => {
                  const idx = STEP_ORDER.indexOf(step);
                  if (idx > 0) {
                    setError(null);
                    setStep(STEP_ORDER[idx - 1]);
                  }
                }}
                disabled={busy}
                className="text-xs text-muted hover:text-cream transition-colors mb-3 -mt-1 disabled:opacity-40"
              >
                ← Back
              </button>
            )}
            {error && <p className="text-red-400 text-sm mb-3">{error}</p>}

            {step === "narrative" && (
              <div className="space-y-4">
                <div>
                  <label className="text-sm text-muted block mb-1">What's your project idea?</label>
                  <textarea
                    className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-silver transition-colors min-h-[100px]"
                    placeholder="e.g. A community token for coffee lovers, playful branding, cozy morning vibes…"
                    value={narrative}
                    onChange={(e) => setNarrative(e.target.value)}
                  />
                </div>
                <Button onClick={handleStartNarrative} disabled={!narrative.trim() || busy}>
                  {busy ? "Generating names…" : "Generate name ideas"}
                </Button>
              </div>
            )}

            {step === "name" && (
              <div className="space-y-4">
                <label className="text-sm text-muted block">Pick a name (regenerate {regensLeft} more time{regensLeft === 1 ? "" : "s"} if you want)</label>
                <div className="space-y-1.5 max-h-72 overflow-y-auto">
                  {nameOptions.map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setSelectedName(n)}
                      className={`w-full text-left px-3 py-2 rounded-lg border text-sm transition-colors ${
                        selectedName === n ? "border-silver bg-white/[0.06] text-chrome" : "border-line hover:border-silver/50"
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleGenerateNames()}
                    disabled={busy || regensLeft <= 0}
                    className="flex-1 text-xs font-bold uppercase tracking-wide border border-line rounded-full px-3 py-2 text-muted hover:text-cream hover:border-cream/40 transition-colors disabled:opacity-40"
                  >
                    {busy ? "Regenerating…" : "Regenerate"}
                  </button>
                  <div className="flex-1"><Button onClick={handleConfirmName} disabled={!selectedName || busy}>Continue</Button></div>
                </div>
              </div>
            )}

            {step === "ticker" && (
              <div className="space-y-4">
                <label className="text-sm text-muted block">Pick or edit a ticker for &quot;{draft?.chosen_name}&quot;</label>
                <div className="flex flex-wrap gap-2">
                  {tickerOptions.map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setSelectedTicker(t)}
                      className={`px-3 py-1.5 rounded-full border text-sm font-mono transition-colors ${
                        selectedTicker === t ? "border-silver bg-white/[0.06] text-chrome" : "border-line hover:border-silver/50"
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>
                <input
                  className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-silver transition-colors font-mono uppercase"
                  placeholder="Or type your own"
                  value={selectedTicker}
                  maxLength={12}
                  onChange={(e) => setSelectedTicker(e.target.value)}
                />
                <Button onClick={handleConfirmTicker} disabled={!selectedTicker.trim() || busy}>
                  {busy ? "Writing description…" : "Continue"}
                </Button>
              </div>
            )}

            {step === "description" && (
              <div className="space-y-4">
                <label className="text-sm text-muted block">Description (edit freely)</label>
                <textarea
                  className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-silver transition-colors min-h-[100px]"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
                <Button onClick={handleConfirmDescription} disabled={!description.trim() || busy}>
                  {busy ? "Generating logo…" : "Continue"}
                </Button>
              </div>
            )}

            {step === "logo" && draft && (
              <div className="space-y-4">
                <label className="text-sm text-muted block">Your logo</label>
                {draft.logo_url && (
                  <img src={draft.logo_url} alt="Generated logo" className="w-32 h-32 rounded-full mx-auto object-cover border border-line" />
                )}
                <div>
                  <label className="text-xs text-muted block mb-1">Want changes? Describe them (optional)</label>
                  <textarea
                    className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-silver transition-colors min-h-[60px]"
                    placeholder="e.g. make it blue, add a background, change the shape…"
                    value={logoInstructions}
                    onChange={(e) => setLogoInstructions(e.target.value)}
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleRegenerateLogo}
                    disabled={busy}
                    className="flex-1 text-xs font-bold uppercase tracking-wide border border-line rounded-full px-3 py-2 text-muted hover:text-cream hover:border-cream/40 transition-colors"
                  >
                    {busy ? "Generating…" : "Regenerate"}
                  </button>
                  <div className="flex-1"><Button onClick={() => setStep("addons")} disabled={busy || !draft.logo_url}>Continue</Button></div>
                </div>
              </div>
            )}

            {step === "addons" && draft && (
              <div className="space-y-5">
                <div>
                  <h3 className="text-sm font-bold text-cream mb-1">Custom banner</h3>
                  <p className="text-xs text-muted mb-2">AI-generated banner image for your token page, matched to your logo's colors and style.</p>
                  {draft.paid_tiers?.banner ? (
                    <div className="space-y-2">
                      {draft.banner_url && (
                        <img src={draft.banner_url} alt="Generated banner" className="w-full h-24 rounded-lg object-cover border border-line" />
                      )}
                      <textarea
                        className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-silver transition-colors min-h-[50px]"
                        placeholder="e.g. more vibrant, add a skyline, keep it minimal…"
                        value={bannerInstructions}
                        onChange={(e) => setBannerInstructions(e.target.value)}
                      />
                      <button
                        type="button"
                        onClick={handleGenerateBanner}
                        disabled={busy}
                        className="text-xs font-bold uppercase tracking-wide border border-silver/40 rounded-full px-3 py-2 text-chrome hover:border-silver transition-colors disabled:opacity-50"
                      >
                        {busy ? "Generating…" : draft.banner_url ? "Regenerate" : "Generate banner"}
                      </button>
                    </div>
                  ) : (
                    <PayTierButtons tier="banner" draft={draft} chainSlug={chainConfig.slug} onPaid={(d) => setDraft(d)} />
                  )}
                </div>

                <div className="border-t border-line pt-4">
                  <h3 className="text-sm font-bold text-cream mb-1">Project website</h3>
                  <p className="text-xs text-muted mb-2">
                    An enhanced project page at launch.hoodxchange.com/{draft.slug}, live once you launch.
                  </p>
                  <div className="rounded-lg border border-line overflow-hidden mb-3">
                    <div className="bg-bg-2 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wide text-muted border-b border-line">
                      Preview — updates as you go
                    </div>
                    <div className="p-3 pointer-events-none">
                      <ProjectWebsitePreview
                        project={{
                          name: draft.chosen_name,
                          ticker: draft.chosen_ticker,
                          description,
                          narrative: draft.narrative,
                          logoUrl: draft.logo_url,
                          bannerUrl: draft.banner_url,
                          // Matches the real page's gating (see
                          // app/[chain]/launch/[slug]/page.tsx) — the
                          // banner only actually shows once the website
                          // tier is paid, so the preview shouldn't promise
                          // more than what'll really render.
                          showBanner: Boolean(draft.paid_tiers?.website),
                          socials: { website, twitter, telegram, discord },
                          chainName: chainConfig.name,
                        }}
                      />
                    </div>
                  </div>
                  <PayTierButtons tier="website" draft={draft} chainSlug={chainConfig.slug} onPaid={(d) => setDraft(d)} />
                </div>

                <div className="border-t border-line pt-4">
                  <h3 className="text-sm font-bold text-cream mb-1">Dexscreener enhanced profile</h3>
                  <p className="text-xs text-muted mb-2">
                    Our team submits the Dexscreener order for your token after launch (manual, usually within 24-48h).
                  </p>
                  <PayTierButtons tier="dexscreener" draft={draft} chainSlug={chainConfig.slug} onPaid={(d) => setDraft(d)} />
                </div>

                <div className="border-t border-line pt-4">
                  <label className="text-sm text-muted block mb-2">Social links (optional)</label>
                  <div className="grid grid-cols-2 gap-3">
                    <input className="bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-silver transition-colors" placeholder="Website" value={website} onChange={(e) => setWebsite(e.target.value)} />
                    <input className="bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-silver transition-colors" placeholder="Twitter/X" value={twitter} onChange={(e) => setTwitter(e.target.value)} />
                    <input className="bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-silver transition-colors" placeholder="Telegram" value={telegram} onChange={(e) => setTelegram(e.target.value)} />
                    <input className="bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-silver transition-colors" placeholder="Discord" value={discord} onChange={(e) => setDiscord(e.target.value)} />
                  </div>
                </div>

                <Button onClick={handleConfirmSocialsAndContinue} disabled={busy}>Continue to launch</Button>
              </div>
            )}

            {step === "review" && draft && (
              <div className="space-y-4">
                <div className="flex items-center gap-3">
                  {draft.logo_url && <img src={draft.logo_url} alt="" className="w-12 h-12 rounded-full object-cover border border-line" />}
                  <div>
                    <div className="font-bold text-cream">{draft.chosen_name}</div>
                    <div className="text-xs font-mono text-muted">${draft.chosen_ticker}</div>
                  </div>
                </div>
                <p className="text-xs text-muted">{description}</p>

                <div>
                  <label className="text-sm text-muted block mb-1">
                    First buy (optional) — buy your own token the instant it launches
                  </label>
                  <input
                    className="w-full bg-transparent border border-line rounded-lg px-3 py-2 text-sm outline-none focus:border-silver transition-colors font-mono"
                    placeholder="0.0"
                    value={firstBuyEth}
                    onChange={(e) => setFirstBuyEth(e.target.value)}
                    disabled={Boolean(submittedHash)}
                  />
                  {predictedTokensOut > 0 && (
                    <p className="text-xs text-green mt-1">
                      ≈ {formatNumber(predictedTokensOut, 0)} tokens ({formatNumber((predictedTokensOut / PROJECT_SUPPLY) * 100, 2)}% of supply)
                    </p>
                  )}
                </div>

                <div className="border-t border-line pt-3 space-y-1 text-sm">
                  <div className="flex justify-between"><span className="text-muted">Launch fee</span><span className="font-mono text-cream">{formatEther(launchFee)} {chainConfig.nativeCurrencyLabel}</span></div>
                  <div className="flex justify-between"><span className="text-muted">First buy</span><span className="font-mono text-cream">{formatEther(firstBuyWei)} {chainConfig.nativeCurrencyLabel}</span></div>
                  <div className="flex justify-between"><span className="text-muted">Total required</span><span className="font-mono text-gold-lite">{formatEther(totalRequired)} {chainConfig.nativeCurrencyLabel}</span></div>
                  <div className="flex justify-between"><span className="text-muted">Your balance</span><span className="font-mono text-cream">{ethBalance.data ? formatEther(ethBalance.data.value) : "—"} {chainConfig.nativeCurrencyLabel}</span></div>
                </div>

                {walletBalanceInsufficient && <p className="text-red-400 text-sm">Balance below minimum required to launch.</p>}
                {!walletBalanceInsufficient && !feeAffordable && <p className="text-red-400 text-sm">Insufficient balance for launch fee + first buy.</p>}
                {launchError && <p className="text-red-400 text-sm">{launchError}</p>}

                {!submittedHash ? (
                  <Button onClick={handleCreate} disabled={!feeAffordable || walletBalanceInsufficient || isSubmitting}>
                    {isSubmitting ? "Confirm in wallet…" : "Launch project"}
                  </Button>
                ) : (
                  <div className="text-sm space-y-1">
                    <p className="text-muted">
                      {receipt.isLoading && "Waiting for confirmation…"}
                      {receipt.isSuccess && !launchedToken && "Confirmed — reading launch event…"}
                      {launchedToken && metaStatus === "saving" && "Saving project…"}
                      {launchedToken && metaStatus !== "saving" && "Launched! Redirecting…"}
                    </p>
                    <a href={`${chainConfig.explorerUrl}/tx/${submittedHash}`} target="_blank" rel="noreferrer" className="underline text-green text-xs">
                      View transaction
                    </a>
                  </div>
                )}
              </div>
            )}
          </Panel>
        )}
      </main>
    </PageChrome>
  );
}
