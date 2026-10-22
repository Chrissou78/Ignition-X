import { FeatureGate } from "@/components/FeatureGate";

// A route group: the board (/[chain]) is the launchpad's page, so it is gated on `launchpad` without affecting the
// other pages under /[chain]. The group adds nothing to the URL.
export default function Layout({ children, params }: { children: React.ReactNode; params: Promise<{ chain: string }> }) {
  return (
    <FeatureGate params={params} feature="launchpad">
      {children}
    </FeatureGate>
  );
}
