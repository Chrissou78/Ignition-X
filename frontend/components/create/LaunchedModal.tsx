"use client";

// Shown the moment a launch is confirmed: the new token's contract address
// (copiable — it's the first thing a creator pastes into X and Telegram) and
// its page on the platform, then an automatic move to that page. Ten seconds
// is long enough to copy the address without having to hunt for it later,
// short enough that nobody is left waiting on a finished screen.
//
// The token's metadata is saved while this is open (the create flow runs the
// on-chain sync in the background and passes its status). A banner or extra
// links need one wallet signature, asked for by a button here so the popup
// follows a click. While that button is outstanding there is no countdown, so
// nobody is moved away from an unfinished action.
import { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, Rocket } from "lucide-react";

export const LAUNCHED_REDIRECT_SECONDS = 10;

export type LaunchMetadataStatus = "saving" | "saved" | "failed";

// The wallet's "no" arrives as an Error whose text and shape differ by wallet (viem's UserRejectedRequestError,
// EIP-1193 code 4001, "User denied message signature"), so it is recognised by any of them.
function isSignatureDeclined(err: unknown): boolean {
  const e = err as { code?: number; name?: string; message?: string; shortMessage?: string } | null;
  const text = `${e?.name ?? ""} ${e?.shortMessage ?? ""} ${e?.message ?? ""}`;
  return e?.code === 4001 || /reject|denied|declined|cancel/i.test(text);
}

export function LaunchedModal({
  tokenAddress,
  tokenPageHref,
  openHref = tokenPageHref,
  name,
  symbol,
  metadataStatus,
  onSaveExtras,
}: {
  tokenAddress: string;
  tokenPageHref: string;
  /** Where the link and the automatic move go, when that differs from the shareable page link shown and copied
   *  (the V2 form adds the launch transaction, so the page can show the token before the indexer has it). */
  openHref?: string;
  name: string;
  symbol: string;
  /** The background copy of the token's on-chain metadata (logo, description, main links) into the database.
   *  "failed": the indexer was slow; the token is live regardless and the token page finishes the sync. */
  metadataStatus: LaunchMetadataStatus;
  /** Given only when the creator gave a banner or extra links, which exist off-chain and need one wallet signature.
   *  Called from the button's click so the wallet popup is tied to it; it rejects when the signature is declined or
   *  the save fails. */
  onSaveExtras?: () => Promise<void>;
}) {
  const [secondsLeft, setSecondsLeft] = useState(LAUNCHED_REDIRECT_SECONDS);
  const [copied, setCopied] = useState(false);
  const [extras, setExtras] = useState<{ step: "idle" | "signing" | "saved" | "declined" | "error"; error?: string }>({ step: "idle" });

  // The save needs the row the sync creates. If the sync gave up, the button runs it again before asking for the
  // signature (the caller's onSaveExtras), so the banner the creator uploaded is never left behind: it is recorded
  // nowhere else. Until the extras are saved the pop-up stays open rather than moving on to the token page.
  const extrasOutstanding = Boolean(onSaveExtras) && extras.step !== "saved";
  const redirecting = !extrasOutstanding;

  // tokenHref returns a path on the root domain and a full URL from a feature
  // subdomain; show (and copy) the full URL either way.
  const absoluteHref = tokenPageHref.startsWith("/") ? `${window.location.origin}${tokenPageHref}` : tokenPageHref;

  // The countdown starts when nothing is left to do: at once without extras, or when they have been saved.
  useEffect(() => {
    if (!redirecting) return;
    setSecondsLeft(LAUNCHED_REDIRECT_SECONDS);
    const id = setInterval(() => setSecondsLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(id);
  }, [redirecting]);

  useEffect(() => {
    if (redirecting && secondsLeft === 0) window.location.href = openHref;
  }, [redirecting, secondsLeft, openHref]);

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(tokenAddress);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can be blocked (insecure context, permissions); the address
      // is selectable text as a fallback.
    }
  }

  async function saveExtras() {
    if (!onSaveExtras || extras.step === "signing") return;
    setExtras({ step: "signing" });
    try {
      await onSaveExtras();
      setExtras({ step: "saved" });
    } catch (err) {
      console.warn("Banner and extra links not saved at launch:", err);
      setExtras(isSignatureDeclined(err) ? { step: "declined" } : { step: "error", error: (err as Error)?.message || "Save failed" });
    }
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 backdrop-blur-sm px-4" role="dialog" aria-modal="true" aria-labelledby="launched-title">
      <div className="w-full max-w-md max-h-[92vh] overflow-y-auto rounded-panel border border-silver/40 bg-grad-panel shadow-goldGlow p-6 text-center">
        <div className="mx-auto w-12 h-12 rounded-full border border-ignite/50 bg-ignite/[0.08] text-ignite flex items-center justify-center">
          <Rocket size={22} />
        </div>
        <h2 id="launched-title" className="font-display font-black uppercase text-2xl mt-3">Token launched</h2>
        <p className="text-sm text-muted mt-1">
          <span className="text-cream font-bold">{name}</span> <span className="font-mono">${symbol}</span> is live.
        </p>

        <div className="mt-5 text-left">
          <div className="text-[11px] uppercase tracking-wider font-bold text-muted mb-1">Contract address</div>
          <div className="flex items-center gap-2 rounded-lg border border-line bg-bg/60 px-3 py-2">
            <span className="font-mono text-xs text-cream break-all select-all flex-1">{tokenAddress}</span>
            <button
              type="button"
              onClick={copyAddress}
              className="shrink-0 inline-flex items-center gap-1 text-xs font-bold text-muted hover:text-chrome transition-colors"
              aria-label="Copy contract address"
            >
              {copied ? <Check size={14} className="text-green" /> : <Copy size={14} />}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>

          <div className="text-[11px] uppercase tracking-wider font-bold text-muted mt-4 mb-1">Token page</div>
          <a
            href={openHref}
            className="flex items-center gap-2 rounded-lg border border-line bg-bg/60 px-3 py-2 text-xs text-cream hover:border-silver transition-colors"
          >
            <span className="font-mono break-all flex-1">{absoluteHref}</span>
            <ExternalLink size={14} className="shrink-0 text-muted" />
          </a>
        </div>

        {/* One small line for the background sync; the token page link above works whichever it says. */}
        <p
          role="status"
          className={`text-[11px] mt-3 ${metadataStatus === "failed" ? "text-gold-lite" : metadataStatus === "saved" ? "text-green" : "text-muted"}`}
        >
          {metadataStatus === "saving" && "Saving token info…"}
          {metadataStatus === "saved" && "Token info saved."}
          {metadataStatus === "failed" && "Your token is live. Its logo and description will appear on the token page within a few minutes."}
        </p>

        {onSaveExtras && (
          <div className="mt-4">
            {extras.step === "saved" ? (
              <p className="text-xs text-green font-bold">Saved</p>
            ) : (
              <button
                type="button"
                onClick={saveExtras}
                disabled={metadataStatus === "saving" || extras.step === "signing"}
                className="inline-flex items-center justify-center gap-2 font-extrabold rounded-full px-5 py-2.5 text-sm bg-grad-ignite text-[#04121F] shadow-igniteGlow transition-all duration-200 hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:brightness-100"
              >
                {metadataStatus === "saving"
                  ? "Waiting for the token to be indexed…"
                  : extras.step === "signing"
                    ? "Confirm in your wallet…"
                    : "Save banner and links (one signature)"}
              </button>
            )}
            {extras.step === "declined" && (
              <p className="text-[11px] text-gold-lite mt-2">
                No problem. You can add the banner and extra links any time from the Edit info panel on your token page.
              </p>
            )}
            {extras.step === "error" && (
              <p className="text-[11px] text-red-400 mt-2 break-words">
                {extras.error}. You can try again, or add them later from the Edit info panel on your token page.
              </p>
            )}
          </div>
        )}
        {onSaveExtras && metadataStatus === "failed" && extras.step !== "saved" && (
          <p className="text-[11px] text-gold-lite mt-2">
            Your banner is uploaded but not saved yet. The button checks the token again, then asks for the signature.
          </p>
        )}

        {redirecting ? (
          <p className="text-xs text-muted mt-5">
            Opening your token page in <span className="text-cream font-bold">{secondsLeft}s</span>…
          </p>
        ) : (
          <a
            href={openHref}
            className="mt-5 inline-flex items-center justify-center gap-2 font-extrabold rounded-full px-5 py-2.5 text-sm bg-white/5 text-cream border border-line backdrop-blur transition-all duration-200 hover:border-silver hover:text-chrome"
          >
            Open token page
          </a>
        )}
      </div>
    </div>
  );
}
