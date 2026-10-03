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
      // Translucent so the circuit board behind every page reads through.
      style={{ background: "radial-gradient(1000px 500px at 50% -10%, rgba(201,208,214,.08), transparent 60%), linear-gradient(180deg, rgba(10,13,17,.72), rgba(14,17,21,.72))" }}
    >
      <div className="max-w-5xl mx-auto px-4">
        <Reveal className="text-center max-w-2xl mx-auto mb-10">
          <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-steel mb-2">
            The split · every trade
          </div>
          <h2 className="font-display font-black uppercase text-4xl md:text-6xl leading-[0.95] text-chrome">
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
          <div className="border border-silver/40 rounded-2xl p-7 text-center bg-gradient-to-b from-[#181D23]/90 to-[#12161B]/90 shadow-panel">
            <Flame className="mx-auto mb-1 text-silver" size={30} strokeWidth={2} />
            <div className="font-display font-black text-5xl md:text-6xl leading-none text-silver">{pct(tokenBurnBps)}</div>
            <div className="font-display font-bold uppercase text-lg mt-1">Burned</div>
            <div className="text-muted text-xs mt-2">Project token supply — gone forever</div>
          </div>

          <div
            className="border border-ignite/45 rounded-2xl p-7 text-center sm:-translate-y-2 shadow-panel relative overflow-hidden"
            style={{ background: "linear-gradient(180deg, rgba(58,168,255,.10), rgba(58,168,255,.02)), rgba(18,22,27,.92)" }}
          >
            <Gift className="mx-auto mb-1 text-ignite" size={30} strokeWidth={2} />
            <div
              className="font-display font-black text-4xl md:text-5xl leading-none"
              style={{ background: "linear-gradient(180deg, #A6E6FF, #3AA8FF 60%, #1462C8)", WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent" }}
            >
              {pct(tokenStakingBps)} · {pct(wethStakingBps)}
            </div>
            <div className="font-display font-bold uppercase text-lg mt-1 text-ignite-lite">Stakers or creator</div>
            <div className="text-muted text-xs mt-2">
              Token side · {chain.nativeCurrencyLabel} side — to a staking pool, or to the creator
            </div>
          </div>

          <div className="border border-line rounded-2xl p-7 text-center bg-gradient-to-b from-[#181D23]/90 to-[#12161B]/90 shadow-panel">
            <Zap className="mx-auto mb-1 text-silver" size={30} strokeWidth={2} />
            <div className="font-display font-black text-5xl md:text-6xl leading-none text-chrome">{pct(wethPlatformBps)}</div>
            <div className="font-display font-bold uppercase text-lg mt-1">Platform</div>
            <div className="text-muted text-xs mt-2">Keeps the lights on</div>
          </div>
        </Reveal>

        <Reveal delayMs={180} className="max-w-3xl mx-auto space-y-3">
          <div>
            <div className="text-[11px] text-muted uppercase tracking-wide mb-1">Project token fees</div>
            <div className="flex h-4 rounded-full overflow-hidden border border-line text-[10px] font-bold uppercase">
              <div className="bg-grad-chrome flex items-center justify-center text-[#0A0D11]" style={{ width: `${tokenBurnBps / 100}%` }}>
                {tokenBurnBps >= 1200 && `${pct(tokenBurnBps)} burn`}
              </div>
              <div className="bg-grad-ignite flex items-center justify-center text-[#04121F]" style={{ width: `${tokenStakingBps / 100}%` }}>
                {tokenStakingBps >= 1200 && `${pct(tokenStakingBps)} rewards`}
              </div>
            </div>
          </div>
          <div>
            <div className="text-[11px] text-muted uppercase tracking-wide mb-1">{chain.nativeCurrencyLabel} fees</div>
            <div className="flex h-4 rounded-full overflow-hidden border border-line text-[10px] font-bold uppercase">
              <div className="bg-grad-ignite flex items-center justify-center text-[#04121F]" style={{ width: `${wethStakingBps / 100}%` }}>
                {wethStakingBps >= 1200 && `${pct(wethStakingBps)} rewards`}
              </div>
              <div className="bg-grad-chrome flex items-center justify-center text-[#0A0D11]" style={{ width: `${wethPlatformBps / 100}%` }}>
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
