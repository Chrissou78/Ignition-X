import { useEffect, useRef } from "react";
import { syncLaunchMetadata } from "@/lib/launchMetadata";

/**
 * Finishes the post-launch metadata sync for a creator who left the launched pop-up before it was done. A token page
 * whose launch exists but has no launch_metadata row asks the server to copy the on-chain metadata (the logo,
 * description and main links) into it, once per mount, with syncLaunchMetadata's own retries, then calls `onSynced`
 * so the page reads the row. The route is idempotent and copies only chain data, so any visitor calling it is safe.
 *
 * `hasMetadata` is true when the row exists, and also while the launch itself has not loaded (or does not exist):
 * the sync only makes sense for a launch the indexer has recorded.
 */
export function useEnsureLaunchMetadata(
  chainId: number,
  tokenAddress: string,
  hasMetadata: boolean,
  onSynced?: () => void,
) {
  const started = useRef(false);
  // The latest callback without making it a dependency: a new function each render must not restart the sync.
  const onSyncedRef = useRef(onSynced);
  onSyncedRef.current = onSynced;

  useEffect(() => {
    if (hasMetadata || started.current) return;
    started.current = true;
    syncLaunchMetadata(chainId, tokenAddress).then((ok) => {
      if (ok) onSyncedRef.current?.();
    });
  }, [chainId, tokenAddress, hasMetadata]);
}
