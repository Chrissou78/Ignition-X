// generateMetadata factories for the route layouts. Unknown chains, testnets, chains that are not live yet and
// chains that do not offer the feature are noindex with no canonical.
import type { Metadata } from "next";
import { featureAvailable, SEGMENT_FEATURE, type FeatureKey, type FeatureSegment, type RegistryChain } from "@/lib/chainRegistry";
import { FEATURE_LABEL } from "@/lib/featureLabels";
import { resolveChain, type ResolvedChain } from "@/lib/resolveChain";
import { apexCanonical, featureCanonical } from "./canonical";
import { NOINDEX, buildPageMetadata, noindexMetadata, withTitleTemplate, type PageKey } from "./pageMetadata";

type ChainParams = { params: Promise<{ chain: string }> };

/** What a page that shows the coming-soon panel says about itself: noindex, no canonical, a plain title. The chain
 *  name goes in the title only for a chain that is not live (brand rule: nothing else names a chain in a title); a live
 *  chain missing one feature gets a name-free "{Feature} — coming soon". */
export function comingSoonMetadata(entry: RegistryChain, feature?: FeatureKey): Metadata {
  const title = entry.status !== "live" ? `Coming soon on ${entry.name}` : feature ? `${FEATURE_LABEL[feature]} — coming soon` : "Coming soon";
  return { ...NOINDEX, title: { absolute: `${title} | Ignition X`, template: "%s | Ignition X" } };
}

/** The metadata decision, separated from the params plumbing so it can be tested for every chain and feature. */
export function resolvedMetadata(r: ResolvedChain, key: PageKey, feature: FeatureKey | undefined, indexed: (routeSlug: string) => Metadata): Metadata {
  if (r.kind === "unknown") return noindexMetadata(key);
  if (r.kind === "coming-soon") return comingSoonMetadata(r.entry);
  if (feature && !featureAvailable(r.entry, feature)) return comingSoonMetadata(r.entry, feature);
  if (r.config.isTestnet) return noindexMetadata(key);
  return withTitleTemplate(key, indexed(r.config.routeSlug));
}

async function metadataFor(params: ChainParams["params"], key: PageKey, feature: FeatureKey | undefined, indexed: (routeSlug: string) => Metadata) {
  return resolvedMetadata(resolveChain((await params).chain), key, feature, indexed);
}

export function featureMetadata(key: PageKey, feature: FeatureSegment, rest = "") {
  return ({ params }: ChainParams): Promise<Metadata> =>
    metadataFor(params, key, SEGMENT_FEATURE[feature], (slug) => buildPageMetadata(key, featureCanonical(feature, slug, rest)));
}

export function apexMetadata(key: PageKey, pathAfterChain: string, feature?: FeatureKey) {
  return ({ params }: ChainParams): Promise<Metadata> =>
    metadataFor(params, key, feature, (slug) => buildPageMetadata(key, apexCanonical(`/${slug}${pathAfterChain}`)));
}

/** app/[chain]/layout.tsx: the board's metadata for a live chain (what every page below inherits), coming-soon
 *  metadata for a chain that is not live. */
export const chainMetadata = apexMetadata("board", "");
