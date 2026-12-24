"use client";

import { useEffect, useState } from "react";
import { notFound, useParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { getChainConfig } from "@/config/chains";
import { isV2Enabled } from "@/config/v2";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import type { TradeRow } from "@/hooks/useTradesHistory";
import { bondingPercent } from "@/lib/v2/math";
import { mapV2Swap, marketCapEthAtTick, summarizeSafety, v2GraduationProgress } from "@/lib/v2/tokenPage";
import { graduationThreshold } from "@/lib/launchConstants";
import { PREVIEW_LAUNCH_A, PREVIEW_SWAPS_A, PREVIEW_TICK_A, PREVIEW_WHITELIST_A } from "@/lib/v2/previewFixture";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { MarketCapBar } from "@/components/token/MarketCapBar";
import { TradesTable } from "@/components/token/TradesTable";
import { V2Badge } from "@/components/v2/V2Badge";
import { V2TokenView } from "@/components/v2/V2TokenView";
import { V2SafetyPanelView } from "@/components/v2/V2SafetyPanel";
import { SnipeWarning } from "@/components/v2/V2BuySellPanel";
import { V2StakingPanelView } from "@/components/v2/V2StakingPanel";
import { V2ClaimPanelView } from "@/components/v2/V2ClaimPanel";
import { V2DistributeBoxView } from "@/components/v2/V2DistributeBox";
import { describeStakingError } from "@/lib/v2/stakingErrors";
import { isListedLaunch } from "@/lib/v2/listing";
import { buildCtoInstruction } from "@/lib/v2/adminCto";
import { V2CtoInstructionView } from "@/components/admin/V2ProjectPanel";
import { TokenCard } from "@/components/TokenCard";
import { TopIgnitor } from "@/components/TopIgnitor";
import type { EnrichedLaunch } from "@/hooks/useLaunchesWithStats";

// Dev-only preview of the V2 token page, for checking layout, states and copy before a real V2 launch exists.
// It renders the page's components with a synthetic launch (lib/v2/previewFixture.ts, launch A of the fork
// fixture). It is not linked from anywhere, and it is a 404 in a production build and whenever V2 is off.
//
// The top half is the real page body with that row: its on-chain reads find nothing on mainnet (the fixture's
// pool exists only on the fork) and it reads nothing from the database (the row's id is negative), so it shows
// the empty and error states. The bottom half feeds the same components the fixture's data directly to show the
// populated states, including the staking, creator-claim and Distribute panels (their views take the chain reads as
// props). The one database touch is the trades table's own read for the made-up launch id below,
// a read-only query that matches no row; its rows are seeded into the query cache instead.
const PREVIEW_TRADES_LAUNCH_ID = -2;

export default function V2PreviewPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (process.env.NODE_ENV === "production" || !chainConfig || !isV2Enabled(chainConfig.chainId)) notFound();
  return <Preview chain={chainConfig!} />;
}

function Preview({ chain }: { chain: NonNullable<ReturnType<typeof getChainConfig>> }) {
  const row = PREVIEW_LAUNCH_A;
  const queryClient = useQueryClient();
  // Seeded once under the key useTradesHistory uses for a V2 launch, in an effect (a cache write during render
  // would update other components mid-render); the table mounts after it.
  const [seeded, setSeeded] = useState(false);
  useEffect(() => {
    const trades = PREVIEW_SWAPS_A.map((s) => mapV2Swap(s, false, 18)).filter((t): t is NonNullable<typeof t> => t !== null).reverse();
    queryClient.setQueryData<TradeRow[]>(["trades", chain.slug, PREVIEW_TRADES_LAUNCH_ID, false, "v2", false, 18], trades);
    setSeeded(true);
  }, [queryClient, chain.slug]);

  const { data: prices } = useTokenPrices([
    { address: chain.wethAddress, decimals: 18, symbol: "WETH", isNative: false, name: "WETH" } as any,
  ]);
  const wethUsd = prices?.[chain.wethAddress.toLowerCase()];
  const mcapEth = marketCapEthAtTick(PREVIEW_TICK_A, row, 1);
  const now = Date.now();
  const safety = summarizeSafety(row, PREVIEW_WHITELIST_A, PREVIEW_SWAPS_A, now);
  const stealthRow = { ...row, timestamp: new Date(now - 60_000).toISOString(), stealth_until: new Date(now + 9 * 60_000).toISOString() };
  const usdgRow = { ...row, pair_symbol: "USDG", pair_decimals: 6, creator_tax_bps: 0, base_dest: 2, first_buy_amount: "25000000" };

  // A USDG launch whose base share goes to Stakers and whose creator tax goes to the Creator.
  const usdgStakeRow = { ...row, pair_symbol: "USDG", pair_decimals: 6, base_dest: 0, tax_dest: 1 };
  const noop3 = { stake: async () => true, unstake: async () => true, claim: async () => true };

  // Part 4: list rows. A V1 row, the fixture launch in a stealth window (ends in 9 minutes), a USDG launch burning
  // its base fee, and one whose window already ended. The buttons move the clock the list rule reads.
  const enrich = (l: typeof row): EnrichedLaunch => ({
    ...l, launch_metadata: null, fee_locker_positions: null,
    marketCapUsd: null, bondingPct: 0, ethCollected: null, lastActivityAt: l.timestamp, change24h: null, swapCount24h: 3,
    status: "new", isHot: false, isFlashing: false, totalVolumeWeth: 0, totalTrades: 0, athMcapEth: 0, holderCount: 0,
    totalBurned: 0, totalVolume7dWeth: 0, totalTrades7d: 0, trendingScore: 0,
  });
  const v1Row: typeof row = {
    ...row, id: -10, version: 1, name: "Old Style", symbol: "OLD", pool_address: "0x0000000000000000000000000000000000000001",
    position_id: "1", pool_id: null, pair_symbol: null, pair_decimals: null, base_dest: null, tax_dest: null, stealth_until: null,
    fee_mode: "creator", token_address: "0x00000000000000000000000000000000000000a1",
  };
  const listRows: (typeof row)[] = [
    v1Row,
    { ...row, id: -11, name: "Stealth Fixture", symbol: "STL", stealth_until: new Date(now + 9 * 60_000).toISOString(), token_address: "0x00000000000000000000000000000000000000b1" },
    { ...usdgRow, id: -12, name: "Burn Fixture", symbol: "BRN", stealth_until: null, token_address: "0x00000000000000000000000000000000000000c1" },
    { ...row, id: -13, name: "Ended Fixture", symbol: "END", pair_symbol: "cbBTC", pair_decimals: 8, base_dest: 1, stealth_until: new Date(now - 60_000).toISOString(), token_address: "0x00000000000000000000000000000000000000d1" },
  ];
  const clocks = { now: { label: "Now (V2 on)", at: now, v2: true }, later: { label: "10 minutes later (V2 on)", at: now + 10 * 60_000, v2: true }, off: { label: "V2 off", at: now, v2: false } } as const;
  const [clock, setClock] = useState<keyof typeof clocks>("now");
  const shown = listRows.filter((r) => isListedLaunch(r, clocks[clock].v2, clocks[clock].at));
  const adminInstruction = buildCtoInstruction("0x2201b9402093d631A4bD5178204571616b0DaACC", row.pool_id);

  return (
    <PageChrome>
      <Nav activeChainSlug={chain.slug} />
      <main className="max-w-6xl mx-auto px-4 pt-32 pb-16">
        <div className="mb-6 rounded-panel border border-ignite/45 bg-ignite/[0.06] p-4 text-sm text-cream">
          <b className="text-ignite">Dev preview.</b> A synthetic Ignition X V2 launch (launch A of the fork fixture). Nothing here is a
          real token; it is not available in production builds.
        </div>

        <h2 className="font-display font-black text-xl mb-3">1. The token page with the synthetic row (live reads, empty on mainnet)</h2>
        <V2TokenView row={row} chain={chain} />

        <h2 className="font-display font-black text-xl mt-10 mb-3">2. Populated states from the fixture</h2>
        <div className="mb-3 flex gap-2 flex-wrap">
          <V2Badge pairSymbol="ETH" />
          <V2Badge pairSymbol="USDG" />
          <V2Badge pairSymbol="cbBTC" size="sm" />
        </div>
        <MarketCapBar
          marketCapUsd={wethUsd ? mcapEth * wethUsd : null}
          ethCollected={null}
          symbol={row.symbol}
          graduated={false}
          percent={v2GraduationProgress(row, graduationThreshold(chain.slug)).percent}
          venue="v4"
          poolValueEth={v2GraduationProgress(row, graduationThreshold(chain.slug)).ethValue}
          graduationEth={v2GraduationProgress(row, graduationThreshold(chain.slug)).thresholdEth}
          nativeLabel={chain.nativeCurrencyLabel}
          rangePercent={bondingPercent(PREVIEW_TICK_A, row.range_tick_lower!, row.range_tick_upper!, false)}
        />
        <MarketCapBar
          marketCapUsd={null}
          ethCollected={null}
          symbol={row.symbol}
          graduated
          percent={100}
          venue="v4"
          poolValueEth={4.3}
          graduationEth={v2GraduationProgress(row, graduationThreshold(chain.slug)).thresholdEth}
          nativeLabel={chain.nativeCurrencyLabel}
        />

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2">
            {seeded && (
              <TradesTable
                chain={chain}
                launchId={PREVIEW_TRADES_LAUNCH_ID}
                projectTokenIsToken0={false}
                symbol={row.symbol}
                wethUsdPrice={wethUsd}
                v2={{ pairSymbol: "ETH", pairDecimals: 18, tokenIsCurrency0: false }}
              />
            )}
          </div>
          <div>
            <SnipeWarning bps={9900} secondsLeft={3} pairSymbol="ETH" />
            <SnipeWarning bps={6600} secondsLeft={2} pairSymbol="USDG" buyAnyway={false} onBuyAnyway={() => {}} />
            <SnipeWarning bps={6600} secondsLeft={2} pairSymbol="USDG" buyAnyway onBuyAnyway={() => {}} />
            <SnipeWarning bps={3300} secondsLeft={1} pairSymbol="ETH" />
            <V2SafetyPanelView row={row} chain={chain} safety={safety} />
            <V2SafetyPanelView row={stealthRow} chain={chain} safety={summarizeSafety(stealthRow, [], [], now)} />
            <V2SafetyPanelView row={usdgRow} chain={chain} safety={summarizeSafety(usdgRow, PREVIEW_WHITELIST_A, [], now)} loading />
          </div>
        </div>

        <h2 className="font-display font-black text-xl mt-10 mb-3">3. Staking, creator claim and Distribute (fixture data)</h2>
        <p className="text-xs text-muted mb-3">
          Left: a USDG launch with a staker (6-decimal reward, APY in USDG), then the same panel while a stake is mining and after a refused stake.
          Right: the creator vault panel (also as shown after a community takeover) and the Distribute box in four states. The actions here do nothing.
        </p>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div>
            <V2StakingPanelView
              row={usdgStakeRow}
              data={{ staked: 5_000_000n * 10n ** 18n, earned: 12_345_678n, wallet: 20_000_000n * 10n ** 18n, totalStaked: 80_000_000n * 10n ** 18n, apy: { stakerPct: 42.8, poolPct: 3.42, stakedShareOfMcPct: 8, windowDays: 12, lifetimeDays: 20 } }}
              tx={{ busy: false, step: null, error: null }}
              actions={noop3}
            />
            <V2StakingPanelView
              row={usdgStakeRow}
              data={{ staked: 0n, earned: 0n, wallet: 20_000_000n * 10n ** 18n, totalStaked: 0n, apy: { stakerPct: null, poolPct: 1.2, stakedShareOfMcPct: 0, windowDays: 0, lifetimeDays: 3 } }}
              tx={{ busy: true, step: "Approve token for staking", error: null }}
              actions={noop3}
            />
            <V2StakingPanelView
              row={usdgStakeRow}
              data={{ staked: 1_000_000n * 10n ** 18n, earned: 0n, wallet: 0n, totalStaked: 1_000_000n * 10n ** 18n, apy: null }}
              tx={{ busy: false, step: null, error: describeStakingError("StakersPayoutPending", [], { tokenSymbol: usdgStakeRow.symbol, pairSymbol: "USDG", pairDecimals: 6 }) }}
              actions={noop3}
            />
          </div>
          <div>
            <V2ClaimPanelView row={usdgStakeRow} claimable={7_250_000n} waiting={1_550_000n} tx={{ busy: false, step: null, error: null }} actions={{ claim: async () => true, distributeAndClaim: async () => ({ claimed: 8_800_000n }), handOver: async () => true }} />
            <V2DistributeBoxView
              row={usdgStakeRow}
              waiting={{ stakers: 3_100_000n, creator: 1_550_000n, burn: 900_000n, total: 5_550_000n }}
              maxBuyback={400_000n}
              tx={{ busy: false, error: null }}
              onDistribute={async () => true}
            />
            <V2ClaimPanelView row={usdgStakeRow} claimable={2_000_000n} takenOver tx={{ busy: false, step: null, error: null }} actions={{ claim: async () => true, distributeAndClaim: async () => ({ claimed: 8_800_000n }), handOver: async () => true }} />
            <V2DistributeBoxView
              row={usdgStakeRow}
              waiting={{ stakers: 0n, creator: 0n, burn: 900_000n, total: 900_000n }}
              maxBuyback={0n}
              tx={{ busy: false, error: null }}
              onDistribute={async () => true}
            />
            <V2DistributeBoxView row={row} waiting={{ stakers: 0n, creator: 0n, burn: 0n, total: 0n }} maxBuyback={0n} tx={{ busy: false, error: null }} onDistribute={async () => true} />
            <V2DistributeBoxView
              row={row}
              waiting={{ stakers: 25_000_000_000_000n, creator: 50_000_000_000_000n, burn: 0n, total: 75_000_000_000_000n }}
              maxBuyback={0n}
              tx={{ busy: false, error: describeStakingError("PayoutOutOfGas", [], { tokenSymbol: row.symbol, pairSymbol: "ETH", pairDecimals: 18 }) }}
              onDistribute={async () => false}
            />
          </div>
        </div>

        <h2 className="font-display font-black text-xl mt-10 mb-3">4. Lists: badges and stealth, and the admin takeover instruction</h2>
        <div className="mb-3 flex gap-2 flex-wrap">
          {(Object.keys(clocks) as (keyof typeof clocks)[]).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setClock(k)}
              className={`text-xs font-bold px-3 py-1.5 rounded-full border ${clock === k ? "border-ignite text-ignite bg-ignite/10" : "border-line text-muted"}`}
            >
              {clocks[k].label}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted mb-3" data-testid="listed-symbols">Listed: {shown.map((r) => r.symbol).join(", ") || "none"}</p>
        {shown.length > 0 && <div className="mb-4"><TopIgnitor chain={chain} launch={enrich(shown[shown.length - 1])} wethUsdPrice={wethUsd} /></div>}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-8">
          {shown.map((r) => (
            <TokenCard key={r.id} chain={chain} launch={enrich(r)} wethUsdPrice={wethUsd} />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-8">
          <V2CtoInstructionView
            instruction={adminInstruction}
            owner="0x72388d2b7ABaC743107a3251C6652B9d49C215C4"
            ctoAt={null}
          />
          <V2CtoInstructionView instruction={adminInstruction} ctoAt="2026-10-09T10:00:00.000Z" />
        </div>
      </main>
    </PageChrome>
  );
}
