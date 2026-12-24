import { ComingSoonChain } from "@/components/ComingSoonChain";
import { featureAvailable, type FeatureKey } from "@/lib/chainRegistry";
import { resolveChain } from "@/lib/resolveChain";

/** Wraps a feature's layout: a live chain that does not offer this feature yet shows the coming-soon panel instead of
 *  the page. (An unknown or not-live chain is already handled by app/[chain]/layout.tsx.) */
export async function FeatureGate({ params, feature, children }: { params: Promise<{ chain: string }>; feature: FeatureKey; children: React.ReactNode }) {
  const r = resolveChain((await params).chain);
  if (r.kind === "live" && !featureAvailable(r.entry, feature)) return <ComingSoonChain entry={r.entry} feature={feature} />;
  return <>{children}</>;
}
