import { FeatureGate } from "@/components/FeatureGate";
import { featureMetadata } from "@/lib/seo/routeMetadata";

export const generateMetadata = featureMetadata("pool", "pool");

export default function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ chain: string }> }) {
  return (
    <FeatureGate params={params} feature="pool">
      {children}
    </FeatureGate>
  );
}
