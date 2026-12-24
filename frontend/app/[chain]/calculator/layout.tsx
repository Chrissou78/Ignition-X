import { FeatureGate } from "@/components/FeatureGate";
import { apexMetadata } from "@/lib/seo/routeMetadata";

export const generateMetadata = apexMetadata("calculator", "/calculator", "calculator");

export default function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ chain: string }> }) {
  return (
    <FeatureGate params={params} feature="calculator">
      {children}
    </FeatureGate>
  );
}
