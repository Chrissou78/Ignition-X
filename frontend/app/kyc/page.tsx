"use client";

// Chain-agnostic (per-wallet, not per-chain UX, same reasoning as /docs)
// two-tier KYC submission — Investor (basic ID + OCR) and Artist (adds a
// liveness check, required before creating a Music RWA campaign). Leaner
// than Qwilon's ~1868-line four-tier version by design (this platform only
// needs two tiers), but reuses its actual OCR/liveness engines verbatim
// (lib/documentValidation.ts, lib/livenessCheck.ts).
import { useState } from "react";
import { useAccount, useSignMessage } from "wagmi";
import { UserCheck, Mic, ImageIcon } from "lucide-react";
import { validateIdDocument, fileToDataUrl, DocumentType } from "@/lib/documentValidation";
import { COUNTRIES, RESTRICTED_COUNTRY_CODES } from "@/lib/isoCountries";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { defaultLiveChain } from "@/lib/chainRegistry";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";
import { LivenessCapture } from "@/components/kyc/LivenessCapture";
import type { LivenessResult } from "@/lib/livenessCheck";

const LEVEL_INVESTOR = 1;
const LEVEL_ARTIST = 2;

type Step = "tier" | "form" | "documents" | "liveness" | "review" | "done";

export default function KYCPage() {
  const { address: sender } = useAccount();
  // KYC is per wallet, not per chain: the submission is recorded against the default chain (the one the nav links to),
  // never against whichever chain the wallet happens to be on.
  const chainId = defaultLiveChain().chainId;
  const { signMessageAsync } = useSignMessage();

  const [step, setStep] = useState<Step>("tier");
  const [level, setLevel] = useState<number | null>(null);

  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [dateOfBirth, setDateOfBirth] = useState("");
  const [countryCode, setCountryCode] = useState(840);
  const [email, setEmail] = useState("");
  const [documentType, setDocumentType] = useState<DocumentType>("passport");

  const [frontFile, setFrontFile] = useState<File | null>(null);
  const [backFile, setBackFile] = useState<File | null>(null);
  const [ocrProgress, setOcrProgress] = useState<{ stage: string; percent: number } | null>(null);
  const [ocrConfidence, setOcrConfidence] = useState<number | null>(null);
  const [ocrErrors, setOcrErrors] = useState<string[]>([]);

  const [livenessResult, setLivenessResult] = useState<LivenessResult | null>(null);

  const [applicationId, setApplicationId] = useState<number | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [finalStatus, setFinalStatus] = useState<string | null>(null);

  const countryRestricted = RESTRICTED_COUNTRY_CODES.has(countryCode);

  async function runOcrCheck() {
    if (!frontFile) return;
    setOcrErrors([]);
    const frontDataUrl = await fileToDataUrl(frontFile);
    const backDataUrl = backFile ? await fileToDataUrl(backFile) : null;

    const result = await validateIdDocument(
      frontDataUrl,
      backDataUrl,
      { fullName: `${firstName} ${lastName}`.trim(), dateOfBirth, country: COUNTRIES.find((c) => c.code === countryCode)?.name ?? "" },
      documentType,
      (stage, percent) => setOcrProgress({ stage, percent })
    );

    setOcrConfidence(result.confidence);
    setOcrErrors(result.errors);
    setOcrProgress(null);
  }

  // First submit call — creates the draft row before any document upload,
  // per api/kyc/submit's two-call design.
  async function createDraftApplication(): Promise<number> {
    if (!sender) throw new Error("Not connected");
    const timestamp = Date.now();
    const message = `Ignition X KYC submission\ntimestamp:${timestamp}`;
    const signature = await signMessageAsync({ message });

    const res = await fetch("/api/kyc/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chainId, wallet: sender, signature, timestamp, level,
        firstName, lastName, dateOfBirth, countryCode, email,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error ?? "Failed to create application");
    return data.applicationId as number;
  }

  async function uploadDocument(appId: number, file: File, documentTypeLabel: string) {
    if (!sender) return;
    const timestamp = Date.now();
    const message = `Ignition X KYC document upload\napplicationId:${appId}\ntimestamp:${timestamp}`;
    const signature = await signMessageAsync({ message });

    const formData = new FormData();
    formData.append("file", file);
    formData.append("applicationId", String(appId));
    formData.append("documentType", documentTypeLabel);
    formData.append("wallet", sender);
    formData.append("signature", signature);
    formData.append("timestamp", String(timestamp));

    const res = await fetch("/api/kyc/upload", { method: "POST", body: formData });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data?.error ?? "Document upload failed");
    }
  }

  async function handleFinalSubmit() {
    if (!sender || !frontFile) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const appId = applicationId ?? (await createDraftApplication());
      setApplicationId(appId);

      await uploadDocument(appId, frontFile, "id_front");
      if (backFile) await uploadDocument(appId, backFile, "id_back");
      if (livenessResult) {
        // Liveness screenshots are data URLs — convert to Files for the
        // same upload path documents use.
        for (let i = 0; i < livenessResult.screenshots.length; i++) {
          const blob = await (await fetch(livenessResult.screenshots[i])).blob();
          const file = new File([blob], `liveness-${i}.jpg`, { type: "image/jpeg" });
          await uploadDocument(appId, file, "liveness_frame");
        }
      }

      const timestamp = Date.now();
      const message = `Ignition X KYC submission\ntimestamp:${timestamp}`;
      const signature = await signMessageAsync({ message });

      const res = await fetch("/api/kyc/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chainId, wallet: sender, signature, timestamp,
          applicationId: appId, finalize: true, ocrConfidence,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Submission failed");

      setFinalStatus(data.status);
      setStep("done");
    } catch (err: any) {
      setSubmitError(err?.message ?? "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <PageChrome>
      <Nav activeChainSlug={defaultLiveChain().slug} />
      <main className="max-w-lg mx-auto px-4 pt-28 pb-16 space-y-6">
        <div className="text-center">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-ignite mb-2">Identity verification</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">KYC</h1>
          <p className="text-muted text-sm mt-2">
            Required to invest in or launch a Music RWA campaign. Documents are stored privately and reviewed by the
            platform, never shared beyond what's needed to verify your identity.
          </p>
        </div>

        {!sender ? (
          <Panel>
            <div className="flex flex-col items-center gap-3 py-2">
              <p className="text-sm text-amber-400 text-center">Connect your wallet to start.</p>
              <ConnectWalletButton size="lg" />
            </div>
          </Panel>
        ) : step === "tier" ? (
          <Panel className="space-y-3">
            <p className="text-sm text-muted mb-2">Which tier do you need?</p>
            <button
              type="button"
              onClick={() => { setLevel(LEVEL_INVESTOR); setStep("form"); }}
              className="w-full flex items-center gap-3 p-4 rounded-panel border border-line hover:border-silver transition-colors text-left"
            >
              <UserCheck className="text-ignite" size={22} />
              <div>
                <div className="font-bold text-sm">Investor</div>
                <div className="text-xs text-muted">Basic ID verification — lets you invest in campaigns.</div>
              </div>
            </button>
            <button
              type="button"
              onClick={() => { setLevel(LEVEL_ARTIST); setStep("form"); }}
              className="w-full flex items-center gap-3 p-4 rounded-panel border border-line hover:border-silver transition-colors text-left"
            >
              <Mic className="text-ignite" size={22} />
              <div>
                <div className="font-bold text-sm">Artist</div>
                <div className="text-xs text-muted">ID + liveness check — required to launch a campaign.</div>
              </div>
            </button>
          </Panel>
        ) : step === "form" ? (
          <Panel className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-muted block mb-1">First name</label>
                <input value={firstName} onChange={(e) => setFirstName(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
              </div>
              <div>
                <label className="text-xs text-muted block mb-1">Last name</label>
                <input value={lastName} onChange={(e) => setLastName(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-muted block mb-1">Date of birth</label>
                <input type="date" value={dateOfBirth} onChange={(e) => setDateOfBirth(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
              </div>
              <div>
                <label className="text-xs text-muted block mb-1">Country</label>
                <select
                  value={countryCode}
                  onChange={(e) => setCountryCode(Number(e.target.value))}
                  className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm"
                >
                  {COUNTRIES.map((c) => (
                    <option key={c.code} value={c.code} className="bg-bg">{c.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="text-xs text-muted block mb-1">Email</label>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm" />
            </div>

            {countryRestricted && (
              <p className="text-xs text-red-400">Sorry — we can't accept applicants from this country.</p>
            )}

            <Button
              onClick={() => setStep("documents")}
              disabled={!firstName || !lastName || !dateOfBirth || countryRestricted}
            >
              Continue
            </Button>
          </Panel>
        ) : step === "documents" ? (
          <Panel className="space-y-3">
            <div>
              <label className="text-xs text-muted block mb-1">Document type</label>
              <select
                value={documentType}
                onChange={(e) => setDocumentType(e.target.value as DocumentType)}
                className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm"
              >
                <option value="passport" className="bg-bg">Passport</option>
                <option value="national_id" className="bg-bg">National ID Card</option>
              </select>
            </div>

            <div>
              <label className="text-xs text-muted block mb-1">Front</label>
              <input type="file" accept="image/*" onChange={(e) => setFrontFile(e.target.files?.[0] ?? null)} className="text-xs" />
            </div>
            {documentType === "national_id" && (
              <div>
                <label className="text-xs text-muted block mb-1">Back</label>
                <input type="file" accept="image/*" onChange={(e) => setBackFile(e.target.files?.[0] ?? null)} className="text-xs" />
              </div>
            )}

            {frontFile && (
              <Button variant="ghost" onClick={runOcrCheck} disabled={!!ocrProgress}>
                <ImageIcon size={14} /> {ocrProgress ? `${ocrProgress.stage} (${Math.round(ocrProgress.percent)}%)` : "Check document"}
              </Button>
            )}

            {ocrConfidence !== null && (
              <div className="text-xs">
                <p className={ocrConfidence >= 50 ? "text-green-lite" : "text-amber-400"}>
                  Match confidence: {ocrConfidence}% {ocrConfidence < 50 && "— will need manual review"}
                </p>
                {ocrErrors.map((e, i) => <p key={i} className="text-red-400">{e}</p>)}
              </div>
            )}

            <Button
              onClick={() => setStep(level === LEVEL_ARTIST ? "liveness" : "review")}
              disabled={!frontFile || (documentType === "national_id" && !backFile) || ocrConfidence === null}
            >
              Continue
            </Button>
          </Panel>
        ) : step === "liveness" ? (
          <Panel className="space-y-3">
            <p className="text-xs text-muted text-center">Follow the on-screen prompts — this confirms you're a real person, live.</p>
            <LivenessCapture onComplete={(result) => { setLivenessResult(result); setStep("review"); }} />
          </Panel>
        ) : step === "review" ? (
          <Panel className="space-y-3">
            <p className="text-sm text-muted">
              Ready to submit. Your documents will be reviewed by the platform
              {level === LEVEL_INVESTOR && ocrConfidence !== null && ocrConfidence >= 80
                ? " — high-confidence Investor applications may be approved automatically."
                : "."}
            </p>
            {livenessResult && (
              <p className="text-xs text-muted">
                Liveness: {livenessResult.completedChallenges}/{livenessResult.totalChallenges} challenges completed
                {!livenessResult.passed && " — some challenges timed out, this will need manual review."}
              </p>
            )}
            {submitError && <p className="text-xs text-red-400">{submitError}</p>}
            <Button onClick={handleFinalSubmit} disabled={submitting}>
              {submitting ? "Submitting…" : "Submit application"}
            </Button>
          </Panel>
        ) : (
          <Panel className="text-center py-6">
            <p className="text-lg font-bold mb-2">
              {finalStatus === "approved" ? "✅ Approved" : "Application submitted"}
            </p>
            <p className="text-sm text-muted">
              {finalStatus === "approved"
                ? "You're verified — you can now invest in or create campaigns requiring this tier."
                : "We'll review your application and notify you once it's approved."}
            </p>
          </Panel>
        )}
      </main>
    </PageChrome>
  );
}
