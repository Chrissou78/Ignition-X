"use client";

// The Launch Wizard's generated project website — a fixed, hand-built
// template (not AI-authored HTML rendered directly, which would be an XSS/
// reliability risk) populated with the draft's AI-generated content. Lives
// at launch.hoodxchange.com/<chain>/<slug> — see lib/routes.ts's
// launchProjectHref and middleware.ts's "launch" feature entry.
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { getChainConfig } from "@/config/chains";
import { useSubdomain } from "@/lib/subdomain-context";
import { tokenHref } from "@/lib/routes";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";

interface PublicProject {
  slug: string;
  name: string | null;
  ticker: string | null;
  description: string | null;
  logoUrl: string | null;
  bannerUrl: string | null;
  status: "draft" | "launched" | "abandoned";
  launchedTokenAddress: string | null;
  hasWebsiteTier: boolean;
}

export default function ProjectWebsitePage() {
  const params = useParams<{ chain: string; slug: string }>();
  const chainConfig = getChainConfig(params.chain);
  const subdomain = useSubdomain();

  const [project, setProject] = useState<PublicProject | null>(null);
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    (async () => {
      const res = await fetch(`/api/launch-ai/project/${params.slug}`);
      if (!res.ok) {
        setNotFound(true);
        return;
      }
      const data = await res.json();
      setProject(data.project);
    })();
  }, [params.slug]);

  if (!chainConfig) return null;

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-3xl mx-auto px-4 pt-28 pb-16">
        {notFound && <p className="text-center text-muted">This project doesn't exist.</p>}

        {project && (
          <div className="space-y-6">
            {project.bannerUrl && project.hasWebsiteTier && (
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
                {project.status === "launched" && project.launchedTokenAddress ? (
                  <Button href={tokenHref(chainConfig.slug, project.launchedTokenAddress, subdomain)}>
                    View live token page
                  </Button>
                ) : (
                  <p className="text-xs text-amber-400 uppercase tracking-wide font-bold">Not launched yet</p>
                )}
              </div>
            </Panel>
          </div>
        )}
      </main>
    </PageChrome>
  );
}
