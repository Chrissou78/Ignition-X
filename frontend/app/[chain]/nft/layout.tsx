import { FeatureGate } from "@/components/FeatureGate";
import { noindexMetadata } from "@/lib/seo/pageMetadata";

// Admin-only for now (AdminGate), so not indexed. Switch back to featureMetadata when it opens to everyone.
export const metadata = noindexMetadata("nft");

export default function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ chain: string }> }) {
  return (
    <FeatureGate params={params} segment="nft">
      {children}
    </FeatureGate>
  );
}
