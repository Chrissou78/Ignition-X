import { FeatureGate } from "@/components/FeatureGate";
import { featureMetadata } from "@/lib/seo/routeMetadata";

export const generateMetadata = featureMetadata("leaderboard", "leaderboard");

export default function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ chain: string }> }) {
  return (
    <FeatureGate params={params} segment="leaderboard">
      {children}
    </FeatureGate>
  );
}
