// generateMetadata factories for the route layouts. An unknown chain or a testnet chain is noindex.
import type { Metadata } from "next";
import { getChainConfig } from "@/config/chains";
import { apexCanonical, featureCanonical } from "./canonical";
import { buildPageMetadata, PAGE_COPY, type PageKey } from "./pageMetadata";

type ChainParams = { params: Promise<{ chain: string }> };

// A segment that sets a plain-string title resets the root layout's title template for every segment below it, so a
// nested layout (/[chain] -> nft -> marketplace) would lose the " | Ignition X" suffix. The factories therefore return
// the title as an absolute one that carries the template on for whatever lies below.
function withTitleTemplate(key: PageKey, m: Metadata): Metadata {
  return { ...m, title: { absolute: `${PAGE_COPY[key].title} | Ignition X`, template: "%s | Ignition X" } };
}

export function featureMetadata(key: PageKey, feature: string, rest = "") {
  return async ({ params }: ChainParams): Promise<Metadata> => {
    const c = getChainConfig((await params).chain);
    return withTitleTemplate(key, buildPageMetadata(key, c ? featureCanonical(feature, c.routeSlug, rest) : null, { noindex: !c || c.isTestnet }));
  };
}

export function apexMetadata(key: PageKey, pathAfterChain: string) {
  return async ({ params }: ChainParams): Promise<Metadata> => {
    const c = getChainConfig((await params).chain);
    return withTitleTemplate(key, buildPageMetadata(key, c ? apexCanonical(`/${c.routeSlug}${pathAfterChain}`) : null, { noindex: !c || c.isTestnet }));
  };
}

// For a page that is not open to everyone yet (admin-only): its title and description, noindex, no canonical, and the
// title template carried on for any layout below it.
export function noindexMetadata(key: PageKey): Metadata {
  return withTitleTemplate(key, { ...buildPageMetadata(key, null, { noindex: true }), alternates: { canonical: null } });
}
