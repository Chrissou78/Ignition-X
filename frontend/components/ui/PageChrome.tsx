import { SiteDisclaimer } from "./SiteDisclaimer";

// Every page wraps its content in this, which is why the affiliation
// disclaimer lives here rather than in a per-page footer — 25 routes get it
// from one place, including the chain-scoped ones under app/[chain]/.
export function PageChrome({ children }: { children: React.ReactNode }) {
  return (
    <>
      <div className="bg-forest" aria-hidden="true" />
      <div className="bg-glow" aria-hidden="true" />
      {children}
      <SiteDisclaimer />
    </>
  );
}
