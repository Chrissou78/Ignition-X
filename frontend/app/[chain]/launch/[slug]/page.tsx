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
import { ProjectWebsitePreview } from "@/components/ProjectWebsitePreview";

interface PublicProject {
  slug: string;
  name: string | null;
  ticker: string | null;
  description: string | null;
  narrative: string | null;
  logoUrl: string | null;
  bannerUrl: string | null;
  status: "draft" | "launched" | "abandoned";
  launchedTokenAddress: string | null;
  hasWebsiteTier: boolean;
  socials: { website: string | null; twitter: string | null; telegram: string | null; discord: string | null };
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
          <ProjectWebsitePreview
            project={{
              name: project.name,
              ticker: project.ticker,
              description: project.description,
              narrative: project.narrative,
              logoUrl: project.logoUrl,
              bannerUrl: project.bannerUrl,
              showBanner: project.hasWebsiteTier,
              socials: project.socials,
              tokenAddress: project.launchedTokenAddress,
              chainName: chainConfig.name,
            }}
            launchedTokenHref={
              project.status === "launched" && project.launchedTokenAddress
                ? tokenHref(chainConfig.slug, project.launchedTokenAddress, subdomain)
                : undefined
            }
          />
        )}
      </main>
    </PageChrome>
  );
}
