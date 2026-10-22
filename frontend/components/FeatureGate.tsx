import { ComingSoonChain } from "@/components/ComingSoonChain";
import { featureAvailable, featureForSegment, resolveChain } from "@/lib/resolveChain";

/** Wraps a feature's layout: a live chain that does not offer this feature yet shows the coming-soon panel instead of
 *  the page. (An unknown or not-live chain is already handled by app/[chain]/layout.tsx.) `segment` is the route
 *  segment under /[chain]/ ("create", "lock", ...). */
export async function FeatureGate({ params, segment, children }: { params: Promise<{ chain: string }>; segment: string; children: React.ReactNode }) {
  const feature = featureForSegment(segment);
  const r = resolveChain((await params).chain);
  if (feature && r.kind === "live" && !featureAvailable(r.entry, feature)) return <ComingSoonChain entry={r.entry} feature={feature} />;
  return <>{children}</>;
}
