"use client";

// Shared visual template for the Launch Wizard's generated project website —
// used both by the real public page (app/[chain]/launch/[slug]/page.tsx,
// fetching a launched/in-progress draft by slug) and by the wizard's own
// "website" add-on step (rendering the in-memory draft directly, before
// anything is paid for or launched, as a live preview of the same layout).
// A real landing page, not just a name+logo card: hero banner, narrative,
// socials, contract address, and a buy CTA back to the launchpad once live.
import { useState } from "react";
import { Copy, Check } from "lucide-react";
import { withProtocol } from "@/lib/format";
import { Button } from "@/components/ui/Button";

export interface ProjectWebsiteSocials {
  website?: string | null;
  twitter?: string | null;
  telegram?: string | null;
  discord?: string | null;
}

export interface ProjectWebsiteData {
  name: string | null;
  ticker: string | null;
  description: string | null;
  // The original wizard "idea" prompt — shown as a fuller "About" section
  // beneath the short description, when it's not just a duplicate of it.
  narrative: string | null;
  logoUrl: string | null;
  bannerUrl: string | null;
  showBanner: boolean;
  socials: ProjectWebsiteSocials;
  tokenAddress?: string | null;
  chainName?: string;
}

function shortenAddress(addr: string) {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

function CopyAddress({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    await navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button
      onClick={handleCopy}
      className="inline-flex items-center gap-1.5 text-xs font-mono border border-line rounded-full px-3 py-1.5 text-muted hover:text-chrome hover:border-silver transition-colors"
      title="Copy contract address"
    >
      {copied ? (
        <>
          <Check size={12} /> copied
        </>
      ) : (
        <>
          {shortenAddress(address)} <Copy size={12} />
        </>
      )}
    </button>
  );
}

export function ProjectWebsitePreview({
  project,
  launchedTokenHref,
}: {
  project: ProjectWebsiteData;
  // Omitted entirely in the wizard preview — there's no launched token yet,
  // so there's nothing to buy or link a contract address to.
  launchedTokenHref?: string;
}) {
  const socialLinks = [
    { url: project.socials.website, label: "Website" },
    { url: project.socials.twitter, label: "X" },
    { url: project.socials.telegram, label: "Telegram" },
    { url: project.socials.discord, label: "Discord" },
  ];
  const hasAnySocial = socialLinks.some((s) => s.url);
  // Only worth its own section if it actually adds something beyond the
  // short description (they start out identical, since description is
  // AI-summarized FROM the narrative) — avoids showing the same paragraph twice.
  const showNarrativeSection = Boolean(project.narrative && project.narrative.trim() !== project.description?.trim());

  return (
    <div className="space-y-6">
      {/* Hero */}
      <div
        className="rounded-panel border border-line overflow-hidden relative"
        style={
          project.bannerUrl && project.showBanner
            ? {
                backgroundImage: `linear-gradient(rgba(10,13,17,0.55), rgba(10,13,17,0.85)), url(${withProtocol(project.bannerUrl)})`,
                backgroundSize: "cover",
                backgroundPosition: "center",
              }
            : { background: "linear-gradient(135deg, rgba(201,208,214,0.10), rgba(10,13,17,0.9))" }
        }
      >
        <div className="p-6 sm:p-8 text-center flex flex-col items-center">
          {project.logoUrl ? (
            <img
              src={withProtocol(project.logoUrl)}
              alt={project.name ?? ""}
              className="w-20 h-20 rounded-full object-cover border-2 border-silver/60 shadow-goldGlow mb-4"
            />
          ) : (
            <div className="w-20 h-20 rounded-full border-2 border-silver/40 bg-bg/70 mb-4" />
          )}
          <h1 className="font-display font-black uppercase text-3xl sm:text-4xl leading-none text-cream">
            {project.name ?? "Untitled project"}
          </h1>
          {project.ticker && <div className="text-sm font-mono text-green-lite mt-2">${project.ticker}</div>}
          {project.description && (
            <p className="text-sm text-cream/85 mt-4 max-w-xl leading-relaxed">{project.description}</p>
          )}

          <div className="flex flex-wrap items-center justify-center gap-2 mt-5">
            {launchedTokenHref ? (
              <Button href={launchedTokenHref}>Buy ${project.ticker ?? "token"} on the launchpad</Button>
            ) : (
              <span className="text-xs text-amber-400 uppercase tracking-wide font-bold border border-amber-400/40 rounded-full px-3 py-1.5">
                Not launched yet
              </span>
            )}
            {project.tokenAddress && <CopyAddress address={project.tokenAddress} />}
          </div>

          {hasAnySocial && (
            <div className="flex flex-wrap items-center justify-center gap-2 mt-4">
              {socialLinks.map((s) =>
                s.url ? (
                  <a
                    key={s.label}
                    href={withProtocol(s.url)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-bold uppercase tracking-wide border border-line rounded-full px-3 py-1.5 text-muted hover:text-chrome hover:border-silver transition-colors bg-bg/40"
                  >
                    {s.label}
                  </a>
                ) : null
              )}
            </div>
          )}
        </div>
      </div>

      {/* About / narrative */}
      {showNarrativeSection && (
        <div className="rounded-panel border border-line p-6">
          <div className="text-[11px] font-bold uppercase tracking-wide text-muted mb-2">About</div>
          <p className="text-sm text-cream/85 leading-relaxed whitespace-pre-line">{project.narrative}</p>
        </div>
      )}

      {/* Token info */}
      {(project.tokenAddress || project.chainName) && (
        <div className="rounded-panel border border-line p-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wide text-muted mb-1">Contract</div>
            {project.tokenAddress ? (
              <CopyAddress address={project.tokenAddress} />
            ) : (
              <span className="text-xs text-muted">Assigned once launched</span>
            )}
          </div>
          {project.chainName && (
            <div className="text-right">
              <div className="text-[11px] font-bold uppercase tracking-wide text-muted mb-1">Chain</div>
              <div className="text-sm font-mono text-cream">{project.chainName}</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
