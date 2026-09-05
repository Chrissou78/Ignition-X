"use client";

import { useReadContracts } from "wagmi";
import { Flame, Gift, Zap } from "lucide-react";
import { ChainUiConfig } from "@/config/chains";
import { feeLockerAbi } from "@/config/abis";
import { Reveal } from "@/components/ui/Reveal";

/// Reads the live, on-chain fee split straight from FeeLocker instead of
/// hardcoding marketing numbers — these bps are owner-adjustable, so this is
/// the only way this section can't go stale or misrepresent the protocol.
/// Visually mirrors the mockup's feeband (3 big cards + a segment bar), but
/// honest about there being two independent splits (project token, and ETH)
/// rather than forcing a single fictional 3-way split.
export function FeeSplitBand({ chain }: { chain: ChainUiConfig }) {
  const contractBase = { address: chain.feeLockerAddress, abi: feeLockerAbi, chainId: chain.chainId } as const;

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
    <section
      className="relative isolate border-t border-b border-line overflow-hidden py-16 md:py-24"
      style={{ background: "radial-gradient(1000px 500px at 50% -10%, rgba(71,138,102,.10), transparent 60%), linear-gradient(180deg, #030C07, #071510)" }}
    >
      <div className="max-w-5xl mx-auto px-4">
        <Reveal className="text-center max-w-2xl mx-auto mb-10">
          <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-gold mb-2">
            The split · every trade
          </div>
          <h2
            className="font-display font-black uppercase text-4xl md:text-6xl leading-[0.95]"
            style={{
              background: "linear-gradient(180deg, #8FD4A8, #66A983 52%, #357153)",
              WebkitBackgroundClip: "text",
              backgroundClip: "text",
              color: "transparent",
            }}
          >
            Where the fees go
          </h2>
          <p className="text-muted mt-4">
            No hidden cut. Every LP fee collected splits automatically on-chain — read live from FeeLocker, not a promise in a deck.
          </p>
          {/* The percentages are identical in both modes — FeeLocker's split
              does not know which destination a launch chose. Only the middle
              share's recipient differs, so that is the only thing this says
              twice. */}
          <p className="text-muted text-sm mt-2">
            The middle share goes to the token&rsquo;s stakers, or to whoever launched it — decided at
            launch. The burn and the platform cut are the same either way.
          </p>
        </Reveal>

        <Reveal delayMs={100} className="grid grid-cols-1 sm:grid-cols-3 gap-4 max-w-3xl mx-auto mb-10 items-stretch">
          <div className="border border-burn/40 rounded-2xl p-7 text-center bg-gradient-to-b from-[#0D1F16]/90 to-[#05130C]/90 shadow-panel">
            <Flame className="mx-auto mb-1 text-burn" size={30} strokeWidth={2} />
            <div className="font-display font-black text-5xl md:text-6xl leading-none text-burn">{pct(tokenBurnBps)}</div>
            <div className="font-display font-bold uppercase text-lg mt-1">Burned</div>
            <div className="text-muted text-xs mt-2">Project token supply — gone forever</div>
          </div>

          <div
            className="border border-gold/55 rounded-2xl p-7 text-center sm:-translate-y-2 shadow-panel relative overflow-hidden"
            style={{ background: "linear-gradient(180deg, rgba(102,169,131,.14), rgba(102,169,131,.03)), rgba(5,19,12,.92)" }}
          >
            <Gift className="mx-auto mb-1 text-gold" size={30} strokeWidth={2} />
            <div
              className="font-display font-black text-4xl md:text-5xl leading-none"
              style={{ background: "linear-gradient(180deg, #8FD4A8, #66A983 60%, #357153)", WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent" }}
            >
              {pct(tokenStakingBps)} · {pct(wethStakingBps)}
            </div>
            <div className="font-display font-bold uppercase text-lg mt-1 text-gold">Stakers or creator</div>
            <div className="text-muted text-xs mt-2">
              Token side · {chain.nativeCurrencyLabel} side — to a staking pool, or to the creator
            </div>
          </div>

          <div className="border border-green/30 rounded-2xl p-7 text-center bg-gradient-to-b from-[#0D1F16]/90 to-[#05130C]/90 shadow-panel">
            <Zap className="mx-auto mb-1 text-green" size={30} strokeWidth={2} />
            <div className="font-display font-black text-5xl md:text-6xl leading-none text-green">{pct(wethPlatformBps)}</div>
            <div className="font-display font-bold uppercase text-lg mt-1">Platform</div>
            <div className="text-muted text-xs mt-2">Keeps the lights on</div>
          </div>
        </Reveal>

        <Reveal delayMs={180} className="max-w-3xl mx-auto space-y-3">
          <div>
            <div className="text-[11px] text-muted uppercase tracking-wide mb-1">Project token fees</div>
            <div className="flex h-4 rounded-full overflow-hidden border border-line text-[10px] font-bold uppercase">
              <div className="bg-burn flex items-center justify-center text-[#1a1204]" style={{ width: `${tokenBurnBps / 100}%` }}>
                {tokenBurnBps >= 1200 && `${pct(tokenBurnBps)} burn`}
              </div>
              <div className="bg-grad-gold flex items-center justify-center text-[#1a1204]" style={{ width: `${tokenStakingBps / 100}%` }}>
                {tokenStakingBps >= 1200 && `${pct(tokenStakingBps)} rewards`}
              </div>
            </div>
          </div>
          <div>
            <div className="text-[11px] text-muted uppercase tracking-wide mb-1">{chain.nativeCurrencyLabel} fees</div>
            <div className="flex h-4 rounded-full overflow-hidden border border-line text-[10px] font-bold uppercase">
              <div className="bg-grad-gold flex items-center justify-center text-[#1a1204]" style={{ width: `${wethStakingBps / 100}%` }}>
                {wethStakingBps >= 1200 && `${pct(wethStakingBps)} rewards`}
              </div>
              <div className="bg-grad-green flex items-center justify-center text-[#04160C]" style={{ width: `${wethPlatformBps / 100}%` }}>
                {wethPlatformBps >= 1200 && `${pct(wethPlatformBps)} platform`}
              </div>
            </div>
          </div>
          {/* "Rewards" rather than "staking" in the bars above, because the
              segment is the same size either way and only its destination
              changes — labelling it "staking" made the split look like it
              only had one possible outcome. */}
          <p className="text-[11px] text-muted pt-1">
            Rewards go to the staking pool on launches that chose one, or to the creator&rsquo;s
            claimable balance on launches that chose creator fees.
          </p>
        </Reveal>
      </div>
    </section>
  );
}
