// generateMetadata factories for the route layouts. Unknown chains, testnets, chains that are not live yet and
// chains that do not offer the feature are noindex with no canonical.
import type { Metadata } from "next";
import type { FeatureKey } from "@/config/chains.generated";
import type { RegistryChain } from "@/lib/chainRegistry";
import { featureForSegment, isIndexable, resolveChain } from "@/lib/resolveChain";
import { apexCanonical, featureCanonical } from "./canonical";
import { NOINDEX, buildPageMetadata, noindexMetadata, withTitleTemplate, type PageKey } from "./pageMetadata";

type ChainParams = { params: Promise<{ chain: string }> };

/** What a page that shows the coming-soon panel says about itself: noindex, no canonical, a plain title. */
export function comingSoonMetadata(entry: RegistryChain): Metadata {
  const title = `Coming soon on ${entry.name}`;
  return { ...NOINDEX, title: { absolute: `${title} | Ignition X`, template: "%s | Ignition X" } };
}

async function metadataFor(params: ChainParams["params"], key: PageKey, feature: FeatureKey | undefined, indexed: (slug: string) => Metadata) {
  const r = resolveChain((await params).chain);
  if (r.kind === "coming-soon" || (r.kind === "live" && feature && !r.config.isTestnet && !isIndexable(r, feature))) return comingSoonMetadata(r.entry);
  if (!isIndexable(r, feature) || r.kind !== "live") return noindexMetadata(key);
  return withTitleTemplate(key, indexed(r.config.routeSlug));
}

export function featureMetadata(key: PageKey, feature: string, rest = "") {
  const featureKey = featureForSegment(feature);
  return ({ params }: ChainParams): Promise<Metadata> =>
    metadataFor(params, key, featureKey, (slug) => buildPageMetadata(key, featureCanonical(feature, slug, rest)));
}

export function apexMetadata(key: PageKey, pathAfterChain: string, feature?: FeatureKey) {
  return ({ params }: ChainParams): Promise<Metadata> =>
    metadataFor(params, key, feature, (slug) => buildPageMetadata(key, apexCanonical(`/${slug}${pathAfterChain}`)));
}
