import { FeatureGate } from "@/components/FeatureGate";
import type { Metadata } from "next";
import { buildPageMetadata } from "@/lib/seo/pageMetadata";

// canonical: null stops the /[chain] layout's canonical (the board) being inherited by a noindex page.
export const metadata: Metadata = { ...buildPageMetadata("rwa", null, { noindex: true }), alternates: { canonical: null } };

export default function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ chain: string }> }) {
  return (
    <FeatureGate params={params} feature="rwa">
      {children}
    </FeatureGate>
  );
}
