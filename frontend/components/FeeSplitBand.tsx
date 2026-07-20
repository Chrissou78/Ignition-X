"use client";

import { useReadContracts } from "wagmi";
import { ChainUiConfig } from "@/config/chains";
import { feeLockerAbi } from "@/config/abis";
import { Reveal } from "@/components/ui/Reveal";

/// Reads the live, on-chain fee split straight from FeeLocker instead of
/// hardcoding marketing numbers — these bps are owner-adjustable, so this is
/// the only way this section can't go stale or misrepresent the protocol.
export function FeeSplitBand({ chain }: { chain: ChainUiConfig }) {
  const contractBase = { address: chain.feeLockerAddress, abi: feeLockerAbi } as const;

  const { data } = useReadContracts({
    contracts: [
      { ...contractBase, functionName: "tokenBurnBps" },
      { ...contractBase, functionName: "tokenStakingBps" },
      { ...contractBase, functionName: "wethStakingBps" },
      { ...contractBase, functionName: "wethPlatformBps" },
    ],
  });

  const tokenBurnBps = Number(data?.[0]?.result ?? 5000);
  const tokenStakingBps = Number(data?.[1]?.result ?? 5000);
  const wethStakingBps = Number(data?.[2]?.result ?? 5000);
  const wethPlatformBps = Number(data?.[3]?.result ?? 5000);

  const pct = (bps: number) => (bps / 100).toFixed(0) + "%";

  return (
    <section className="border-t border-line bg-gradient-to-b from-bg to-bg-2">
      <div className="max-w-6xl mx-auto px-4 py-16 md:py-20">
        <Reveal className="text-center max-w-2xl mx-auto mb-10">
          <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-gold mb-2">
            The split · every trade
          </div>
          <h2 className="font-display font-black uppercase text-3xl md:text-5xl leading-[0.95]">
            Where the fees go
          </h2>
          <p className="text-muted mt-4">
            No hidden cut. Every LP fee collected splits automatically on-chain — read live from FeeLocker, not a promise in a deck.
          </p>
        </Reveal>

        <Reveal delayMs={100} className="grid grid-cols-1 md:grid-cols-2 gap-6 max-w-4xl mx-auto">
          <div className="border border-line rounded-panel bg-grad-panel p-6">
            <div className="text-xs font-bold uppercase tracking-wide text-muted mb-3">Project token fees</div>
            <div className="flex h-3.5 rounded-full overflow-hidden border border-line mb-3">
              <div className="bg-burn" style={{ width: `${tokenBurnBps / 100}%` }} />
              <div className="bg-grad-gold" style={{ width: `${tokenStakingBps / 100}%` }} />
            </div>
            <div className="flex justify-between text-sm">
              <span><span className="text-burn font-bold">{pct(tokenBurnBps)}</span> <span className="text-muted">burned forever</span></span>
              <span><span className="text-gold font-bold">{pct(tokenStakingBps)}</span> <span className="text-muted">to staking pool</span></span>
            </div>
          </div>

          <div className="border border-line rounded-panel bg-grad-panel p-6">
            <div className="text-xs font-bold uppercase tracking-wide text-muted mb-3">{chain.nativeCurrencyLabel} fees</div>
            <div className="flex h-3.5 rounded-full overflow-hidden border border-line mb-3">
              <div className="bg-grad-gold" style={{ width: `${wethStakingBps / 100}%` }} />
              <div className="bg-grad-green" style={{ width: `${wethPlatformBps / 100}%` }} />
            </div>
            <div className="flex justify-between text-sm">
              <span><span className="text-gold font-bold">{pct(wethStakingBps)}</span> <span className="text-muted">to staking pool</span></span>
              <span><span className="text-green font-bold">{pct(wethPlatformBps)}</span> <span className="text-muted">keeps the lights on</span></span>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
