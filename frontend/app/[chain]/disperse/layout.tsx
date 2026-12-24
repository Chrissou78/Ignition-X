import { FeatureGate } from "@/components/FeatureGate";
import { featureMetadata } from "@/lib/seo/routeMetadata";

export const generateMetadata = featureMetadata("disperse", "disperse");

export default function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ chain: string }> }) {
  return (
    <FeatureGate params={params} feature="disperse">
      {children}
    </FeatureGate>
  );
}
