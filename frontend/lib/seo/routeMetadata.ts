// generateMetadata factories for the route layouts. An unknown chain or a testnet chain is noindex with no canonical.
import type { Metadata } from "next";
import { getChainConfig } from "@/config/chains";
import { apexCanonical, featureCanonical } from "./canonical";
import { buildPageMetadata, noindexMetadata, withTitleTemplate, type PageKey } from "./pageMetadata";

type ChainParams = { params: Promise<{ chain: string }> };

export function featureMetadata(key: PageKey, feature: string, rest = "") {
  return async ({ params }: ChainParams): Promise<Metadata> => {
    const c = getChainConfig((await params).chain);
    if (!c || c.isTestnet) return noindexMetadata(key);
    return withTitleTemplate(key, buildPageMetadata(key, featureCanonical(feature, c.routeSlug, rest)));
  };
}

export function apexMetadata(key: PageKey, pathAfterChain: string) {
  return async ({ params }: ChainParams): Promise<Metadata> => {
    const c = getChainConfig((await params).chain);
    if (!c || c.isTestnet) return noindexMetadata(key);
    return withTitleTemplate(key, buildPageMetadata(key, apexCanonical(`/${c.routeSlug}${pathAfterChain}`)));
  };
}
