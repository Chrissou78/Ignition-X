"use client";

// Shown the moment a launch is confirmed: the new token's contract address
// (copiable — it's the first thing a creator pastes into X and Telegram) and
// its page on the platform, then an automatic move to that page. Ten seconds
// is long enough to copy the address without having to hunt for it later,
// short enough that nobody is left waiting on a finished screen.
import { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, Rocket } from "lucide-react";

export const LAUNCHED_REDIRECT_SECONDS = 10;

export function LaunchedModal({
  tokenAddress,
  tokenPageHref,
  openHref = tokenPageHref,
  name,
  symbol,
  metadataFailed,
  extrasPending = false,
}: {
  tokenAddress: string;
  tokenPageHref: string;
  /** Where the link and the automatic move go, when that differs from the shareable page link shown and copied
   *  (the V2 form adds the launch transaction, so the page can show the token before the indexer has it). */
  openHref?: string;
  name: string;
  symbol: string;
  /** The token's on-chain metadata did not reach the database within the wait (the indexer was slow). The token is
   *  live regardless; the indexer's backfill fills the logo and description within a few minutes. */
  metadataFailed: boolean;
  /** The banner or extra links were not saved at launch (the wallet signature they need was declined, the save
   *  failed, or the sync gave up so there was nothing to attach them to). Nothing retries them: they can be added
   *  from the token page's edit panel. */
  extrasPending?: boolean;
}) {
  const [secondsLeft, setSecondsLeft] = useState(LAUNCHED_REDIRECT_SECONDS);
  const [copied, setCopied] = useState(false);

  // tokenHref returns a path on the root domain and a full URL from a feature
  // subdomain; show (and copy) the full URL either way.
  const absoluteHref = tokenPageHref.startsWith("/") ? `${window.location.origin}${tokenPageHref}` : tokenPageHref;

  useEffect(() => {
    const id = setInterval(() => setSecondsLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (secondsLeft === 0) window.location.href = openHref;
  }, [secondsLeft, openHref]);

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

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 backdrop-blur-sm px-4" role="dialog" aria-modal="true" aria-labelledby="launched-title">
      <div className="w-full max-w-md rounded-panel border border-silver/40 bg-grad-panel shadow-goldGlow p-6 text-center">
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

        {metadataFailed && (
          <p className="text-[11px] text-gold-lite mt-3">
            Your token is live. Its logo and description will appear on the token page within a few minutes.
          </p>
        )}

        {/* Shown whatever the on-chain sync did: nothing will retry the banner or extra links, so they are always
            the creator's to add. */}
        {extrasPending && (
          <p className="text-[11px] text-gold-lite mt-3">
            {metadataFailed ? "" : "Your token info is saved. "}The banner and extra links were not saved. You can add them any time from the Edit info panel on your token page.
          </p>
        )}

        <p className="text-xs text-muted mt-5">
          Opening your token page in <span className="text-cream font-bold">{secondsLeft}s</span>…
        </p>
      </div>
    </div>
  );
}
