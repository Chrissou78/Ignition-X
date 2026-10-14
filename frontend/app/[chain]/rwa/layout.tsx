import type { Metadata } from "next";
import { buildPageMetadata } from "@/lib/seo/pageMetadata";

// canonical: null stops the /[chain] layout's canonical (the board) being inherited by a noindex page.
export const metadata: Metadata = { ...buildPageMetadata("rwa", null, { noindex: true }), alternates: { canonical: null } };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
