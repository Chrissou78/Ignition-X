"use client";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from "recharts";
import { getSwapHistory } from "@/lib/api";
import { getGeckoTerminalOhlcv } from "@/lib/geckoterminal";
import { formatCompactNumber } from "@/lib/format";

type PeriodKey = "24H" | "1W" | "1M" | "3M";

interface PeriodConfig {
  label: PeriodKey;
  hours: number; // window passed to the Supabase live-trade query
  geckoTimeframe: "hour" | "day";
  geckoAggregate: number;
  geckoLimit: number;
  tickFormat: (iso: string) => string;
}

const PERIODS: PeriodConfig[] = [
  {
    label: "24H",
    hours: 24,
    geckoTimeframe: "hour",
    geckoAggregate: 1,
    geckoLimit: 24,
    tickFormat: (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }),
  },
  {
    label: "1W",
    hours: 24 * 7,
    geckoTimeframe: "hour",
    geckoAggregate: 4, // 4h candles x 42 ≈ 7 days, keeps point count reasonable
    geckoLimit: 42,
    tickFormat: (iso) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
  },
  {
    label: "1M",
    hours: 24 * 30,
    geckoTimeframe: "day",
    geckoAggregate: 1,
    geckoLimit: 30,
    tickFormat: (iso) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
  },
  {
    label: "3M",
    hours: 24 * 90,
    geckoTimeframe: "day",
    geckoAggregate: 1,
    geckoLimit: 90,
    tickFormat: (iso) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
  },
];

export function PriceChart({
  poolAddress,
  projectTokenIsToken0,
  projectTokenAddress,
  chainSlug,
}: {
  poolAddress?: `0x${string}`;
  projectTokenIsToken0: boolean;
  projectTokenAddress?: string;
  chainSlug?: string;
}) {
  const [period, setPeriod] = useState<PeriodConfig>(PERIODS[0]);

  const { data: supabaseData } = useQuery({
    queryKey: ["swapHistory", poolAddress, projectTokenIsToken0, period.hours],
    queryFn: () => getSwapHistory(poolAddress!, projectTokenIsToken0, period.hours),
    enabled: !!poolAddress,
    refetchInterval: 15000,
  });

  const shouldFallback = !!poolAddress && supabaseData !== undefined && supabaseData.length === 0;

  const { data: geckoData } = useQuery({
    queryKey: ["geckoOhlcv", poolAddress, projectTokenAddress, period.label],
    queryFn: () =>
      getGeckoTerminalOhlcv(
        chainSlug!,
        poolAddress!,
        projectTokenAddress!,
        period.geckoTimeframe,
        period.geckoAggregate,
        period.geckoLimit
      ),
    enabled: shouldFallback && !!chainSlug && !!projectTokenAddress,
    refetchInterval: 60_000,
  });

  const data = supabaseData && supabaseData.length > 0 ? supabaseData : geckoData;

  // Header stats: current price and simple % change across the visible
  // window — first point vs. last point. This is what makes the chart feel
  // "populated" at a glance, before the user even looks at the axes.
  const { currentPrice, pctChange } = useMemo(() => {
    if (!data || data.length === 0) return { currentPrice: null, pctChange: null };
    const first = data[0].price;
    const last = data[data.length - 1].price;
    return {
      currentPrice: last,
      pctChange: first > 0 ? ((last - first) / first) * 100 : null,
    };
  }, [data]);

  if (!poolAddress) return <div className="h-56 flex items-center justify-center text-muted text-sm">No pool yet</div>;

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <div>
          {currentPrice !== null && (
            <div className="font-mono text-lg text-cream">{formatCompactNumber(currentPrice, 6)}</div>
          )}
          {pctChange !== null && (
            <div className={`text-xs font-mono ${pctChange >= 0 ? "text-green-lite" : "text-red-400"}`}>
              {pctChange >= 0 ? "+" : ""}
              {pctChange.toFixed(2)}% ({period.label})
            </div>
          )}
        </div>
        <div className="flex gap-1">
          {PERIODS.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => setPeriod(p)}
              className={`text-xs px-2 py-1 rounded-md border ${
                p.label === period.label
                  ? "border-green text-green-lite"
                  : "border-line text-muted hover:border-green hover:text-green-lite"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {!data || data.length === 0 ? (
        <div className="h-56 flex items-center justify-center text-muted text-sm">No trades yet</div>
      ) : (
        <ResponsiveContainer width="100%" height={224}>
          <LineChart data={data} margin={{ top: 4, right: 8, bottom: 4, left: 4 }}>
            <CartesianGrid stroke="rgba(0,230,118,0.08)" vertical horizontal />
            <XAxis
              dataKey="timestamp"
              tickFormatter={period.tickFormat}
              tick={{ fill: "#9a9a9a", fontSize: 11 }}
              axisLine={{ stroke: "rgba(230,184,63,0.18)" }}
              tickLine={false}
              minTickGap={40}
            />
            <YAxis
              domain={["auto", "auto"]}
              tickFormatter={(v: number) => formatCompactNumber(v, 4)}
              tick={{ fill: "#9a9a9a", fontSize: 11 }}
              axisLine={{ stroke: "rgba(230,184,63,0.18)" }}
              tickLine={false}
              width={64}
            />
            <Tooltip
              contentStyle={{ background: "#0e2415", border: "1px solid rgba(230,184,63,0.18)" }}
              labelFormatter={(v) => new Date(v).toLocaleString()}
              formatter={((value: number) => [formatCompactNumber(value, 6), "Price"]) as any}
            />
            <Line type="monotone" dataKey="price" stroke="#00E676" dot={false} strokeWidth={2} />
          </LineChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}
