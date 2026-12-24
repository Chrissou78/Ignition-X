import { useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { LaunchListRow } from "@/lib/api";
import { buyEthOf, type FlashSwapRow } from "@/lib/buyFlash";

// One realtime channel for the whole grid (not one per card) — watches
// every swap on this chain and flags a launch as "flashing" for a couple
// seconds after a real buy, so the main page's project cards can show a
// brief highlight halo when a buy happens rather than each of up to 100
// cards opening its own subscription.
const FLASH_DURATION_MS = 2500;
// Below this, bots/dust buys were triggering the halo non-stop on active
// tokens — a real, noticeable "someone just bought" moment should mean a
// few real dollars changed hands, not a $0.01 sniper-bot ping.
const MIN_BUY_USD = 2;

export function useRecentBuyFlashes(
  chainId: number | undefined,
  launches: Pick<LaunchListRow, "id" | "token_address" | "version" | "token_is_currency0">[] | undefined,
  wethAddress: string | undefined,
  wethUsdPrice: number | undefined
): Set<number> {
  const [flashing, setFlashing] = useState<Set<number>>(new Set());
  const timeoutsRef = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    if (chainId === undefined || !launches || launches.length === 0 || !wethAddress) return;
    // No known ETH/USD rate yet — fail closed (no flash) rather than flash
    // on every buy regardless of size, which would defeat the threshold.
    if (!wethUsdPrice) return;

    // V1 and V2 rows sign their amounts differently (pool deltas vs the
    // trader's), so each row is read by its launch's own rules: lib/buyFlash.ts.
    const launchById = new Map(launches.map((l) => [l.id, l]));

    const channel = supabase
      .channel(`buy-flashes-${chainId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "swaps", filter: `chain_id=eq.${chainId}` },
        (payload) => {
          const row = payload.new as FlashSwapRow;
          const launch = launchById.get(row.launch_id);
          if (!launch) return;
          // Only buys get the flash; what the buy paid, in ETH terms.
          const buyEth = buyEthOf(row, launch, wethAddress);
          if (buyEth === null) return;
          const buyUsd = buyEth * wethUsdPrice;
          if (buyUsd < MIN_BUY_USD) return;

          const launchId = row.launch_id;
          setFlashing((prev) => {
            if (prev.has(launchId)) return prev;
            const next = new Set(prev);
            next.add(launchId);
            return next;
          });

          const existing = timeoutsRef.current.get(launchId);
          if (existing) clearTimeout(existing);
          timeoutsRef.current.set(
            launchId,
            setTimeout(() => {
              setFlashing((prev) => {
                if (!prev.has(launchId)) return prev;
                const next = new Set(prev);
                next.delete(launchId);
                return next;
              });
              timeoutsRef.current.delete(launchId);
            }, FLASH_DURATION_MS)
          );
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
      timeoutsRef.current.forEach((t) => clearTimeout(t));
      timeoutsRef.current.clear();
    };
  }, [chainId, launches, wethAddress, wethUsdPrice]);

  return flashing;
}
