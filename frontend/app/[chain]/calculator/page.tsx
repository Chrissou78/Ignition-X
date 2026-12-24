"use client";

// Profit / entry calculator — inspired by the reference page at
// sportsbrackets.net/brackets-robinhood-calculator (dollar-in / ownership-%
// sliders against a live price feed). Deliberately built from Ignition X's
// own already-existing utilities rather than any new price-fetching or
// bonding-curve math:
//   - previewTokensOut()/GRADUATION_ETH_THRESHOLD/GRADUATION_MARKET_CAP_ETH
//     (lib/launchConstants.ts) for the bonding-curve preview and graduation
//     target.
//   - useLaunchesWithStats() for the live per-token market cap / ETH
//     collected / wethUsdPrice (same data source the main listing page and
//     token page already use — no separate on-chain reads needed for that
//     part).
//   - The exact APY formula from components/stake/StakingPanel.tsx (same
//     stakingPoolOf/totalStaked reads) for the optional "+ staking yield"
//     projection, so the number shown here always matches what the token's
//     own Stake page would show.
//
// Deliberately a plain path, not a CHAIN_FEATURES/subdomain entry (see
// lib/routes.ts's docsHref comment for the same reasoning) — this is a tool
// page, not a per-chain feature that needs its own subdomain/DNS/middleware.
import { useMemo, useState } from "react";
import { notFound, useParams } from "next/navigation";
import { useReadContract } from "wagmi";
import { formatUnits, zeroAddress } from "viem";
import { Calculator, TrendingUp } from "lucide-react";
import { getChainConfig } from "@/config/chains";
import { launchFactoryAbi, stakingPoolAbi } from "@/config/abis";
import { useLaunchesWithStats, EnrichedLaunch } from "@/hooks/useLaunchesWithStats";
import { useStakingRewardHistory } from "@/hooks/useStakingRewardHistory";
import {
  previewTokensOut,
  graduationThreshold,
  GRADUATION_MARKET_CAP_ETH,
  PROJECT_SUPPLY,
} from "@/lib/launchConstants";
import { formatUsd, formatCompactNumber } from "@/lib/format";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { ChainUiConfig } from "@/config/chains";

export default function CalculatorPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const { launches, isLoading, wethUsdPrice } = useLaunchesWithStats(chainConfig);
  const graduationEth = graduationThreshold(chainConfig.slug);

  // Default to the highest-market-cap launch once the list loads — gives the
  // page something sensible to show immediately instead of an empty state.
  const [selectedAddress, setSelectedAddress] = useState<string | null>(null);
  const sortedLaunches = useMemo(
    () => [...launches].sort((a, b) => (b.marketCapUsd ?? 0) - (a.marketCapUsd ?? 0)),
    [launches]
  );
  const selected: EnrichedLaunch | undefined =
    sortedLaunches.find((l) => l.token_address === selectedAddress) ?? sortedLaunches[0];

  // Sticky (see migrations/2026-08-08-sticky-graduation.sql) — never
  // re-derived from the live, reversible ethCollected reading, same fix as
  // MarketCapBar/useLaunchesWithStats' own status derivation.
  const graduated = selected?.graduated ?? false;
  const currentPriceUsd = selected?.marketCapUsd != null ? selected.marketCapUsd / PROJECT_SUPPLY : null;

  // --- Entry amount ---
  const [ethAmountStr, setEthAmountStr] = useState("0.1");
  const ethAmount = Math.max(0, Number(ethAmountStr) || 0);
  const usdAmount = wethUsdPrice ? ethAmount * wethUsdPrice : null;

  // Tokens received for this ETH amount. Pre-graduation, this is the exact
  // bonding-curve math (marginal from wherever the curve currently sits, not
  // fresh from zero — buying ethAmount on TOP of what's already collected).
  // Post-graduation, the curve itself is exhausted (previewTokensOut plateaus
  // at its terminal output) and real trading happens on the open Uniswap
  // pool instead — approximated here as a flat-price fill at today's price,
  // which ignores real AMM slippage. Both cases are labeled in the UI.
  const tokensOut = useMemo(() => {
    if (!selected) return 0;
    if (!graduated && selected.ethCollected !== null) {
      const before = previewTokensOut(selected.ethCollected, true);
      const after = previewTokensOut(Math.min(selected.ethCollected + ethAmount, graduationEth), true);
      return Math.max(0, after - before);
    }
    if (currentPriceUsd && wethUsdPrice) {
      const priceEth = currentPriceUsd / wethUsdPrice;
      return priceEth > 0 ? ethAmount / priceEth : 0;
    }
    return 0;
  }, [selected, graduated, ethAmount, currentPriceUsd, wethUsdPrice, graduationEth]);

  const valueTodayUsd = currentPriceUsd != null ? tokensOut * currentPriceUsd : null;

  // --- Target market cap projection ---
  const graduationMarketCapUsd = wethUsdPrice ? GRADUATION_MARKET_CAP_ETH * wethUsdPrice : null;
  // The natural default is "whichever is bigger, this token's current market
  // cap or its graduation market cap" — for an already-graduated token,
  // graduationMarketCapUsd is a fixed constant that can be BELOW the token's
  // real current cap, and defaulting to it would show a "projection" that's
  // actually a projection downward, which is nonsensical as a landing state.
  // This can't just be a useState initializer: wethUsdPrice/selected aren't
  // known yet on first render (still loading), so a plain useState would
  // freeze at whatever fallback ran before real data arrived and never
  // reconcile once it did. Instead this recomputes on every render from live
  // data and only stops once the user actually drags the slider themselves.
  const naturalDefaultTargetUsd = useMemo(() => {
    const fallback = Math.max(graduationMarketCapUsd ?? 0, selected?.marketCapUsd ?? 0);
    return fallback > 0 ? fallback : 100_000;
  }, [graduationMarketCapUsd, selected?.marketCapUsd]);
  const [targetMarketCapUsd, setTargetMarketCapUsd] = useState<number | null>(null);
  const [targetTouched, setTargetTouched] = useState(false);
  const effectiveTargetUsd = targetTouched && targetMarketCapUsd !== null ? targetMarketCapUsd : naturalDefaultTargetUsd;
  function handleTargetChange(v: number) {
    setTargetTouched(true);
    setTargetMarketCapUsd(v);
  }
  // Reset back to "follow the natural default" whenever the selected token
  // changes, so switching tokens doesn't carry over a stale manual target
  // from a completely different token's market cap scale.
  const [lastSelectedAddress, setLastSelectedAddress] = useState<string | undefined>(undefined);
  if (selected?.token_address !== lastSelectedAddress) {
    setLastSelectedAddress(selected?.token_address);
    if (targetTouched) {
      setTargetTouched(false);
      setTargetMarketCapUsd(null);
    }
  }
  // Slider range: from 0 up to 20x graduation market cap (or 20x current cap
  // for an already-big graduated token) — generous enough to model "what if
  // this really moons" without the range itself needing to be edited by hand.
  const sliderMax = Math.max((graduationMarketCapUsd ?? 100_000) * 20, effectiveTargetUsd);
  const projectedValueUsd = (tokensOut / PROJECT_SUPPLY) * effectiveTargetUsd;

  // --- Optional staking yield overlay ---
  const [includeStaking, setIncludeStaking] = useState(false);
  const [holdDays, setHoldDays] = useState(30);

  if (isLoading) {
    return (
      <PageChrome>
        <Nav activeChainSlug={chainConfig.slug} />
        <main className="max-w-4xl mx-auto px-4 pt-28 pb-16">
          <p className="text-muted text-sm">Loading launches…</p>
        </main>
      </PageChrome>
    );
  }

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-4xl mx-auto px-4 pt-28 pb-16 space-y-6">
        <div>
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-ignite mb-2 inline-flex items-center gap-2">
            <Calculator size={14} /> Profit Calculator
          </div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">
            Simulate your entry
          </h1>
          <p className="text-muted text-sm mt-2 max-w-2xl">
            Pick a token, choose how much {chainConfig.nativeCurrencyLabel} you'd put in, and see what that's worth today — and at a future market
            cap you set yourself. Informational only, not financial advice — nothing here is a guarantee of future
            price.
          </p>
        </div>

        <Panel>
          <label className="text-xs text-muted block mb-1.5">Token</label>
          <select
            value={selected?.token_address ?? ""}
            onChange={(e) => setSelectedAddress(e.target.value)}
            className="w-full bg-transparent border border-line rounded px-3 py-2 text-sm font-mono"
          >
            {sortedLaunches.map((l) => (
              <option key={l.token_address} value={l.token_address} className="bg-bg">
                {l.name} (${l.symbol}) — {formatUsd(l.marketCapUsd) ?? "—"} mcap
              </option>
            ))}
          </select>

          {selected && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4 text-xs">
              <Stat label="Current price" value={currentPriceUsd != null ? `$${formatCompactNumber(currentPriceUsd, 8)}` : "—"} />
              <Stat label="Market cap" value={formatUsd(selected.marketCapUsd) ?? "—"} />
              <Stat label="Status" value={graduated ? "Graduated" : selected.version === 2 ? "V2 launch (Uniswap V4)" : `${Math.round(selected.bondingPct)}% to graduation`} />
              <Stat label={`${chainConfig.nativeCurrencyLabel} in pool`} value={selected.ethCollected != null ? selected.ethCollected.toFixed(4) : "—"} />
            </div>
          )}
        </Panel>

        <Panel>
          <label className="text-xs text-muted block mb-1.5">Amount to put in ({chainConfig.nativeCurrencyLabel})</label>
          <input
            type="text"
            inputMode="decimal"
            value={ethAmountStr}
            onChange={(e) => setEthAmountStr(e.target.value)}
            placeholder="0.1"
            className="w-full bg-transparent border border-line rounded px-3 py-2 text-sm font-mono mb-1"
          />
          <p className="text-[11px] text-muted mb-3">{usdAmount != null ? `≈ ${formatUsd(usdAmount)}` : ""}</p>
          <div className="flex gap-2 flex-wrap">
            {[0.05, 0.1, 0.5, 1, 5].map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setEthAmountStr(String(v))}
                className="text-xs px-2.5 py-1 rounded-full border border-line hover:border-silver hover:text-chrome transition-colors"
              >
                {v} {chainConfig.nativeCurrencyLabel}
              </button>
            ))}
          </div>

          {!graduated && (
            <p className="text-[11px] text-muted mt-3">
              Pre-graduation bonding-curve pricing — the curve is convex (price rises faster the more of it's already
              sold), so this is the exact marginal output from where the curve sits right now, not a flat rate.
            </p>
          )}
          {graduated && (
            <p className="text-[11px] text-muted mt-3">
              This token has graduated — it trades on the open Uniswap pool now. This estimate uses today's flat price
              and doesn't account for real slippage on a larger buy.
            </p>
          )}
        </Panel>

        <Panel>
          <div className="flex justify-between items-baseline mb-1.5">
            <label className="text-xs text-muted">Project to a future market cap</label>
            <span className="text-sm font-mono text-gold">{formatUsd(effectiveTargetUsd)}</span>
          </div>
          <input
            type="range"
            min={0}
            max={sliderMax}
            step={Math.max(1, Math.round(sliderMax / 500))}
            value={effectiveTargetUsd}
            onChange={(e) => handleTargetChange(Number(e.target.value))}
            className="w-full accent-[#C9D0D6]"
          />
          {graduationMarketCapUsd != null && (
            <button
              type="button"
              onClick={() => handleTargetChange(graduationMarketCapUsd)}
              className="text-[11px] text-ignite-lite hover:text-chrome underline mt-1"
            >
              Jump to graduation market cap ({formatUsd(graduationMarketCapUsd)})
            </button>
          )}
        </Panel>

        <Panel className="border-gold/40 bg-gold/[0.04]">
          <div className="text-xs uppercase tracking-wide text-gold-lite font-bold mb-3 inline-flex items-center gap-1.5">
            <TrendingUp size={14} /> Your projected holdings
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <div className="text-[11px] text-muted">Estimated tokens received</div>
              <div className="font-mono text-lg font-bold">
                {selected ? formatCompactNumber(tokensOut) : "—"} {selected?.symbol}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-muted">Value today</div>
              <div className="font-mono text-lg font-bold text-cream">{formatUsd(valueTodayUsd) ?? "—"}</div>
            </div>
            <div>
              <div className="text-[11px] text-muted">Value at target market cap</div>
              <div className="font-mono text-xl font-black text-gold">{formatUsd(projectedValueUsd) ?? "—"}</div>
            </div>
          </div>

          <div className="border-t border-line mt-4 pt-4">
            <label className="flex items-center gap-2 text-xs text-muted cursor-pointer">
              <input
                type="checkbox"
                checked={includeStaking}
                onChange={(e) => setIncludeStaking(e.target.checked)}
                className="accent-[#C9D0D6]"
              />
              Add estimated staking yield if held {holdDays} days
            </label>
            {includeStaking && selected && (
              <div className="mt-2 space-y-2">
                <input
                  type="range"
                  min={1}
                  max={365}
                  value={holdDays}
                  onChange={(e) => setHoldDays(Number(e.target.value))}
                  className="w-full accent-[#C9D0D6]"
                />
                <StakingYieldOverlay
                  chain={chainConfig}
                  tokenAddress={selected.token_address as `0x${string}`}
                  launchId={selected.id}
                  decimals={18}
                  wethUsdPrice={wethUsdPrice}
                  tokenUsdPrice={currentPriceUsd}
                  principalUsd={projectedValueUsd}
                  holdDays={holdDays}
                />
              </div>
            )}
          </div>
        </Panel>

        <p className="text-[11px] text-muted text-center">
          For informational and entertainment purposes only — not financial advice. Bonding-curve output is exact
          pre-graduation math; everything else (future market cap, staking yield) is a projection, not a promise.
        </p>
      </main>
    </PageChrome>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-muted">{label}</div>
      <div className="font-mono text-text">{value}</div>
    </div>
  );
}

// Reuses the EXACT same reads and APY formula as components/stake/
// StakingPanel.tsx (stakingPoolOf -> totalStaked, useStakingRewardHistory,
// annualizedRewardUsd / totalStakedUsd) so the % shown here always matches
// what that token's own Stake page would show — no separate/divergent yield
// math. Applied here as a simple (non-compounding) projection: bonus =
// principal * apyPct/100 * (holdDays/365).
function StakingYieldOverlay({
  chain,
  tokenAddress,
  launchId,
  decimals,
  wethUsdPrice,
  tokenUsdPrice,
  principalUsd,
  holdDays,
}: {
  chain: ChainUiConfig;
  tokenAddress: `0x${string}`;
  launchId: number;
  decimals: number;
  wethUsdPrice: number | undefined;
  tokenUsdPrice: number | null;
  principalUsd: number;
  holdDays: number;
}) {
  const { data: poolAddress } = useReadContract({
    address: chain.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "stakingPoolOf",
    args: [tokenAddress],
    chainId: chain.chainId,
  });
  const hasPool = !!poolAddress && poolAddress !== zeroAddress;

  const { data: totalStakedRaw } = useReadContract({
    address: poolAddress as `0x${string}`,
    abi: stakingPoolAbi,
    functionName: "totalStaked",
    chainId: chain.chainId,
    query: { enabled: hasPool },
  });
  const totalStaked = (totalStakedRaw as bigint) ?? 0n;

  const { data: rewardHistory } = useStakingRewardHistory(chain, hasPool ? launchId : undefined, decimals);

  const apyPct = useMemo(() => {
    if (!rewardHistory || !wethUsdPrice || !tokenUsdPrice) return null;
    const totalStakedTokens = Number(formatUnits(totalStaked, decimals));
    const totalStakedUsd = totalStakedTokens * tokenUsdPrice;
    if (totalStakedUsd <= 0) return null;
    const rewardUsdOverWindow = rewardHistory.totalWeth * wethUsdPrice + rewardHistory.totalTokenRewards * tokenUsdPrice;
    const annualizedRewardUsd = rewardUsdOverWindow * (365 / rewardHistory.windowDays);
    return (annualizedRewardUsd / totalStakedUsd) * 100;
  }, [rewardHistory, wethUsdPrice, tokenUsdPrice, totalStaked, decimals]);

  if (!hasPool) {
    return <p className="text-[11px] text-muted">No staking pool exists for this token.</p>;
  }
  if (apyPct === null) {
    return <p className="text-[11px] text-muted">APY estimate not available yet — this pool has no reward history.</p>;
  }

  const bonusUsd = principalUsd * (apyPct / 100) * (holdDays / 365);

  return (
    <p className="text-[11px] text-muted">
      At the pool's current ~{apyPct.toFixed(1)}% estimated APY, staking that projected value for {holdDays} days adds
      roughly <span className="text-gold-lite font-semibold">{formatUsd(bonusUsd)}</span> (simple, non-compounding).
    </p>
  );
}
