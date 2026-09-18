"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { X, Rocket, Coins, Activity, Droplet, Lock, TrendingUp } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { ChainUiConfig } from "@/config/chains";
import { useLaunchpadAnalytics, AnalyticsPeriod, AnalyticsBucket } from "@/hooks/useLaunchpadAnalytics";
import { formatCompactUsd, formatNumber } from "@/lib/format";
import { Skeleton } from "@/components/ui/Skeleton";
import { StatsSnapshotButton, SnapshotData } from "@/components/token/StatsSnapshot";

const PERIODS: { key: AnalyticsPeriod; label: string }[] = [
  { key: "daily", label: "Daily" },
  { key: "monthly", label: "Monthly" },
  { key: "all", label: "All time" },
];

export function AnalyticsModal({
  open,
  onClose,
  chain,
  wethUsdPrice,
  totalMcUsd,
  poolTvlUsd,
  stakingTvlUsd,
  poolWeth,
  poolWethUsd,
  poolTokenUsd,
  nativeLabel = "ETH",
}: {
  open: boolean;
  onClose: () => void;
  chain: ChainUiConfig;
  wethUsdPrice: number | undefined;
  totalMcUsd: number;
  // Both null until every launch's on-chain reads (pool reserves / staking
  // totalStaked, batched via wagmi multicall) have resolved — distinct from
  // 0, which would mean "confirmed empty."
  poolTvlUsd: number | null;
  stakingTvlUsd: number | null;
  /** The ETH side of every pool, as an AMOUNT — same asset everywhere, so
   *  it aggregates meaningfully. */
  poolWeth?: number | null;
  poolWethUsd?: number | null;
  /** The project-token side, in USD only. Adding a count of one token to a
   *  count of another produces a number that means nothing, so there is no
   *  platform-wide "tokens in LP" figure to show. */
  poolTokenUsd?: number | null;
  nativeLabel?: string;
}) {
  const [period, setPeriod] = useState<AnalyticsPeriod>("daily");
  const { data, isLoading, isError } = useLaunchpadAnalytics(chain, period, wethUsdPrice, open);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    // Stop the page behind the overlay scrolling along with it.
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;

  const periodLabel = period === "daily" ? "24h" : period === "monthly" ? "30d" : "all time";

  // The same formatted strings the tiles below show, so the card cannot say
  // anything different from the modal it was taken from. Held back until the
  // on-chain TVL reads resolve: those arrive as null, and a card reading "—"
  // for two of its six figures is not worth sharing.
  const pending = isLoading || poolTvlUsd === null || stakingTvlUsd === null;
  const snapshotData: SnapshotData | null = pending
    ? null
    : {
        eyebrow: "Launchpad analytics",
        title: `The numbers on ${chain.name}`,
        note: `Onchain activity · ${periodLabel}`,
        filename: `hoodxchange-${chain.slug}-${period}`,
        rows: [
          [
            {
              label: `Volume · ${periodLabel}`,
              value: wethUsdPrice ? formatCompactUsd(data?.volumeUsd ?? 0) : "—",
              tone: "up" as const,
            },
            { label: `Launches · ${periodLabel}`, value: formatNumber(data?.launches ?? 0) },
            { label: `Trades · ${periodLabel}`, value: formatNumber(data?.trades ?? 0) },
          ],
          [
            { label: "Total market cap", value: formatCompactUsd(totalMcUsd), tone: "up" as const },
            { label: "Pool TVL", value: formatCompactUsd(poolTvlUsd) },
            { label: "Staking TVL", value: formatCompactUsd(stakingTvlUsd) },
          ],
        ],
      };

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto bg-bg/85 backdrop-blur-sm p-4 sm:p-8"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Launchpad analytics"
    >
      <div
        className="relative w-full max-w-3xl my-auto rounded-panel border border-line bg-grad-panel shadow-panel p-5 sm:p-7"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={onClose}
          className="absolute top-4 right-4 text-muted hover:text-green transition-colors"
          aria-label="Close analytics"
        >
          <X size={20} />
        </button>

        <div className="flex items-center gap-3 mb-1 pr-8">
          <div className="text-[12px] font-bold uppercase tracking-[0.26em] text-green">Launchpad analytics</div>
          <StatsSnapshotButton data={snapshotData} disabled={pending} />
        </div>
        <h2 className="font-display font-black uppercase text-2xl md:text-3xl leading-[0.95] mb-1">
          The numbers on {chain.name}.
        </h2>
        <p className="text-muted text-sm mb-5">Onchain activity, read straight from indexed swaps and launches.</p>

        <div className="flex gap-2 mb-5">
          {PERIODS.map((p) => (
            <button
              key={p.key}
              onClick={() => setPeriod(p.key)}
              className={`px-3.5 py-1.5 rounded-full text-sm font-bold border transition-colors ${
                period === p.key
                  ? "bg-grad-green text-[#04160C] border-transparent shadow-greenGlow"
                  : "border-line text-muted hover:text-cream hover:border-green/50"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        {isError && <p className="text-sm text-red-400 mb-4">Couldn't load analytics.</p>}

        <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 mb-6">
          <StatCard
            icon={Coins}
            label={`Volume · ${periodLabel}`}
            value={isLoading ? null : wethUsdPrice ? formatCompactUsd(data?.volumeUsd ?? 0) : "—"}
          />
          <StatCard
            icon={Rocket}
            label={`Launches · ${periodLabel}`}
            value={isLoading ? null : formatNumber(data?.launches ?? 0)}
          />
          <StatCard
            icon={Activity}
            label={`Trades · ${periodLabel}`}
            value={isLoading ? null : formatNumber(data?.trades ?? 0)}
          />
          <StatCard
            icon={TrendingUp}
            label="Total market cap"
            value={formatCompactUsd(totalMcUsd)}
          />
          <StatCard
            icon={Droplet}
            label="Pool TVL"
            value={poolTvlUsd === null ? null : formatCompactUsd(poolTvlUsd)}
          />
          <StatCard
            icon={Lock}
            label="Staking TVL"
            value={stakingTvlUsd === null ? null : formatCompactUsd(stakingTvlUsd)}
          />
          <StatCard
            icon={Droplet}
            label={`${nativeLabel} in LPs`}
            value={
              poolWeth === null || poolWeth === undefined
                ? null
                : `${formatNumber(poolWeth, 3)}${poolWethUsd != null ? ` · ${formatCompactUsd(poolWethUsd)}` : ""}`
            }
          />
          <StatCard
            icon={Coins}
            label="Tokens in LPs"
            value={poolTokenUsd === null || poolTokenUsd === undefined ? null : formatCompactUsd(poolTokenUsd)}
          />
        </div>

        <BarChart
          title="Trading volume"
          buckets={data?.buckets ?? []}
          loading={isLoading}
          period={period}
          valueOf={(b) => b.volumeUsd}
          formatValue={(v) => formatCompactUsd(v)}
        />
        <BarChart
          title="Token launches"
          buckets={data?.buckets ?? []}
          loading={isLoading}
          period={period}
          valueOf={(b) => b.launches}
          formatValue={(v) => formatNumber(v)}
        />

        <p className="text-[11px] text-muted/70 mt-4">
          Derived from indexed onchain swaps and launches on {chain.name}. Volume is measured on the{" "}
          {chain.nativeCurrencyLabel} side of each trade
          {wethUsdPrice ? "" : " (USD conversion unavailable right now)"}.
          {data?.truncated && " Older history beyond the row limit is excluded."}
        </p>
      </div>
    </div>,
    document.body
  );
}

function StatCard({ icon: Icon, label, value }: { icon: LucideIcon; label: string; value: string | null }) {
  return (
    <div className="rounded-xl border border-line bg-bg/50 p-3">
      <Icon className="text-green mb-1.5" size={18} strokeWidth={2} />
      {value === null ? (
        <Skeleton className="h-6 w-20" />
      ) : (
        <div className="font-display font-black text-xl leading-none text-cream">{value}</div>
      )}
      <div className="text-[10px] uppercase tracking-wide text-muted font-bold mt-1">{label}</div>
    </div>
  );
}

function BarChart({
  title,
  buckets,
  loading,
  period,
  valueOf,
  formatValue,
}: {
  title: string;
  buckets: AnalyticsBucket[];
  loading: boolean;
  period: AnalyticsPeriod;
  valueOf: (b: AnalyticsBucket) => number;
  formatValue: (v: number) => string;
}) {
  const total = buckets.reduce((s, b) => s + valueOf(b), 0);
  const max = Math.max(1, ...buckets.map(valueOf));
  const labelFor = (ms: number) =>
    period === "daily"
      ? `${new Date(ms).getHours()}:00`
      : new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });

  return (
    <div className="mb-5 rounded-xl border border-line bg-bg/40 p-4">
      <div className="flex items-baseline justify-between mb-3">
        <span className="text-[11px] font-bold uppercase tracking-wide text-muted">{title}</span>
        {!loading && <span className="font-display font-black text-lg text-cream">{formatValue(total)}</span>}
      </div>
      {loading ? (
        <Skeleton className="h-24 w-full" />
      ) : buckets.length === 0 ? (
        <p className="text-xs text-muted">No activity in this period.</p>
      ) : (
        <>
          <div className="flex items-end gap-[3px] h-24">
            {buckets.map((b, i) => {
              const v = valueOf(b);
              // Latest bucket highlighted — it's the in-progress one, so it
              // reads as "now" rather than looking like a dropoff.
              const isLast = i === buckets.length - 1;
              return (
                <div
                  key={b.start}
                  className="flex-1 h-full flex items-end"
                  title={`${labelFor(b.start)} · ${formatValue(v)}`}
                >
                  <div
                    className={`w-full rounded-t min-h-[2px] ${isLast ? "bg-gold" : "bg-grad-green"}`}
                    style={{ height: `${(v / max) * 100}%` }}
                  />
                </div>
              );
            })}
          </div>
          {/* Endpoints are described relatively — an absolute "17:00 → 16:00"
              spanning midnight reads as though the axis runs backwards. */}
          <div className="flex justify-between text-[9px] text-muted/70 mt-1.5">
            <span>{period === "daily" ? "24h ago" : labelFor(buckets[0].start)}</span>
            <span>now</span>
          </div>
        </>
      )}
    </div>
  );
}
