// Builds a page's Metadata from its copy and canonical URL. openGraph and twitter always carry the default image: a
// segment's openGraph object replaces its parent's, so leaving images out would drop the share image.
import type { Metadata } from "next";
import { PAGE_COPY, type PageKey } from "./pageCopy";

export { PAGE_COPY, type PageKey };
export const DEFAULT_OG_IMAGE = { url: "/brand/og-1200x630.jpg", width: 1200, height: 630, alt: "Ignition X — Launchpad for the people" };
// canonical: null stops a noindex page inheriting its parent layout's canonical (a noindex page must not point at an indexed one).
export const NOINDEX: Metadata = { robots: { index: false, follow: false }, alternates: { canonical: null } };

export function buildPageMetadata(key: PageKey, canonical: string | null, opts: { noindex?: boolean } = {}): Metadata {
  const { title, description } = PAGE_COPY[key];
  const full = `${title} | Ignition X`;
  const index = !opts.noindex;
  return {
    title,
    description,
    ...(canonical ? { alternates: { canonical } } : {}),
    robots: { index, follow: index },
    openGraph: { title: full, description, siteName: "Ignition X", type: "website", ...(canonical ? { url: canonical } : {}), images: [DEFAULT_OG_IMAGE] },
    twitter: { card: "summary_large_image", title: full, description, images: [DEFAULT_OG_IMAGE.url] },
  };
}

// A segment that sets a plain-string title resets the root layout's title template for every segment below it, so a
// nested layout (/[chain] -> nft -> marketplace) would lose the " | Ignition X" suffix. This returns the title as an
// absolute one that carries the template on for whatever lies below.
export function withTitleTemplate(key: PageKey, m: Metadata): Metadata {
  return { ...m, title: { absolute: `${PAGE_COPY[key].title} | Ignition X`, template: "%s | Ignition X" } };
}

// A page that must not be indexed and must not point search engines anywhere: noindex, and `canonical: null` clears
// any canonical a parent layout would otherwise pass down. Used for admin-only pages, unknown chains and testnets.
export function noindexMetadata(key: PageKey): Metadata {
  return withTitleTemplate(key, { ...buildPageMetadata(key, null, { noindex: true }), alternates: { canonical: null } });
}
