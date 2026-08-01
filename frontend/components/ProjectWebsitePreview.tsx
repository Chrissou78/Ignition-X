// Shared visual template for the Launch Wizard's generated project website —
// used both by the real public page (app/[chain]/launch/[slug]/page.tsx,
// fetching a launched/in-progress draft by slug) and by the wizard's own
// "website" add-on step (rendering the in-memory draft directly, before
// anything is paid for or launched, as a live preview of the same layout).
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";

export interface ProjectWebsiteData {
  name: string | null;
  ticker: string | null;
  description: string | null;
  logoUrl: string | null;
  bannerUrl: string | null;
  showBanner: boolean;
}

export function ProjectWebsitePreview({
  project,
  launchedTokenHref,
}: {
  project: ProjectWebsiteData;
  // Omitted entirely in the wizard preview — there's no launched token yet.
  launchedTokenHref?: string;
}) {
  return (
    <div className="space-y-6">
      {project.bannerUrl && project.showBanner && (
        <div className="w-full h-40 sm:h-56 rounded-panel overflow-hidden border border-line">
          <img src={project.bannerUrl} alt="" className="w-full h-full object-cover" />
        </div>
      )}

      <Panel>
        <div className="flex items-center gap-4">
          {project.logoUrl && (
            <img src={project.logoUrl} alt="" className="w-16 h-16 rounded-full object-cover border border-line shrink-0" />
          )}
          <div className="min-w-0">
            <h1 className="font-display font-black uppercase text-2xl leading-none truncate">{project.name ?? "Untitled project"}</h1>
            {project.ticker && <div className="text-sm font-mono text-muted mt-1">${project.ticker}</div>}
          </div>
        </div>

        {project.description && <p className="text-sm text-muted mt-4">{project.description}</p>}

        <div className="mt-6">
          {launchedTokenHref ? (
            <Button href={launchedTokenHref}>View live token page</Button>
          ) : (
            <p className="text-xs text-amber-400 uppercase tracking-wide font-bold">Not launched yet</p>
          )}
        </div>
      </Panel>
    </div>
  );
}
