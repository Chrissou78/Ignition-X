import { FeatureGate } from "@/components/FeatureGate";
import { featureMetadata } from "@/lib/seo/routeMetadata";

export const generateMetadata = featureMetadata("create", "create");

export default function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ chain: string }> }) {
  return (
    <FeatureGate params={params} feature="launchpad">
      {children}
    </FeatureGate>
  );
}
