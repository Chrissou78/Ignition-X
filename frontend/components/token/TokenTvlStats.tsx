import { Droplet, Lock } from "lucide-react";
import { formatCompactUsd } from "@/lib/format";

// Renders nothing at all once both figures resolve to "nothing to show"
// (staking TVL genuinely 0, pool TVL null because this token has no
// tracked pool) — a token with no staking pool yet and no LP shouldn't
// show an empty panel just to say so.
export function TokenTvlStats({
  stakingTvlUsd,
  poolTvlUsd,
}: {
  stakingTvlUsd: number | null;
  poolTvlUsd: number | null;
}) {
  const hasStaking = stakingTvlUsd !== null && stakingTvlUsd > 0;
  const hasPool = poolTvlUsd !== null && poolTvlUsd > 0;
  if (!hasStaking && !hasPool) return null;

  return (
    <div className="mt-4 mb-4 rounded-panel border border-line bg-grad-panel p-4 space-y-2.5">
      {hasStaking && (
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted inline-flex items-center gap-1.5"><Lock size={14} /> Staking TVL</span>
          <span className="font-mono font-bold text-cream">{formatCompactUsd(stakingTvlUsd!)}</span>
        </div>
      )}
      {hasPool && (
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted inline-flex items-center gap-1.5"><Droplet size={14} /> Pool TVL</span>
          <span className="font-mono font-bold text-cream">{formatCompactUsd(poolTvlUsd!)}</span>
        </div>
      )}
    </div>
  );
}
