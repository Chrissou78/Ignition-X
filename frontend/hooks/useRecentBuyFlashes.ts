import { useEffect, useRef, useState } from "react";
import { formatEther } from "viem";
import { supabase } from "@/lib/supabase";
import { LaunchListRow } from "@/lib/api";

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
  launches: Pick<LaunchListRow, "id" | "token_address">[] | undefined,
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

    // Uniswap orders a pool's tokens by raw address — same trick used
    // throughout this codebase to tell which side of a swap is WETH
    // without an extra on-chain read.
    const projectTokenIsToken0ByLaunchId = new Map(
      launches.map((l) => [l.id, BigInt(l.token_address) < BigInt(wethAddress)])
    );

    const channel = supabase
      .channel(`buy-flashes-${chainId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "swaps", filter: `chain_id=eq.${chainId}` },
        (payload) => {
          const row = payload.new as { launch_id: number; amount0: string; amount1: string; is_fee_liquidation?: boolean };
          if (row.is_fee_liquidation) return;
          const projectTokenIsToken0 = projectTokenIsToken0ByLaunchId.get(row.launch_id);
          if (projectTokenIsToken0 === undefined) return;

          // Negative project-token delta = pool sent tokens to the trader = buy.
          const tokenAmountRaw = BigInt(projectTokenIsToken0 ? row.amount0 : row.amount1);
          if (tokenAmountRaw >= 0n) return; // a sell — only buys get the flash

          // The WETH-side delta is on the other field — its magnitude is
          // what the trader actually paid, in ETH terms, for this buy.
          const wethAmountRaw = BigInt(projectTokenIsToken0 ? row.amount1 : row.amount0);
          const wethAmountAbs = wethAmountRaw < 0n ? -wethAmountRaw : wethAmountRaw;
          const buyUsd = Number(formatEther(wethAmountAbs)) * wethUsdPrice;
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
