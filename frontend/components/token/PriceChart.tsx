// frontend/components/token/PriceChart.tsx — full file
"use client";
import { useEffect, useRef, useState } from "react";
import { createChart, ColorType, LineSeries } from "lightweight-charts";
import { tickToPrice } from "@/lib/uniswapMath";
import { PROJECT_SUPPLY, initialMarketCapWeth } from "@/lib/launchConstants";

interface SwapPoint { timestamp: string; tick: number; }
type Timeframe = "1H" | "6H" | "24H" | "7D" | "ALL";
const TIMEFRAMES: Timeframe[] = ["1H", "6H", "24H", "7D", "ALL"];
const TF_MS: Record<Timeframe, number | null> = {
  "1H": 3600_000, "6H": 6 * 3600_000, "24H": 24 * 3600_000, "7D": 7 * 24 * 3600_000, "ALL": null,
};

export function PriceChart({
  swaps, projectTokenIsToken0, wethUsdPrice, launchTimestamp,
}: {
  swaps: SwapPoint[];
  projectTokenIsToken0: boolean;
  wethUsdPrice: number | undefined;
  launchTimestamp: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [timeframe, setTimeframe] = useState<Timeframe>("24H");

  useEffect(() => {
    if (!containerRef.current || !wethUsdPrice) return;

    const chart = createChart(containerRef.current, {
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#7C9088", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" },
      grid: { vertLines: { color: "rgba(0,230,118,0.08)" }, horzLines: { color: "rgba(0,230,118,0.08)" } },
      width: containerRef.current.clientWidth,
      height: 320,
      timeScale: { timeVisible: true, secondsVisible: false },
    });
    const series = chart.addSeries(LineSeries, { color: "#00E676", lineWidth: 2 });

    const cutoff = TF_MS[timeframe] ? Date.now() - TF_MS[timeframe]! : 0;
    const filtered = swaps.filter((s) => new Date(s.timestamp).getTime() >= cutoff);

    // Anchor point: the pool's actual seeded starting market cap (~1.35 ETH),
    // not the first trade's price — a first-buy or two can already move the
    // curve away from the true starting point.
    const anchorPoint = {
      time: Math.floor(new Date(launchTimestamp).getTime() / 1000) as any,
      value: initialMarketCapWeth(projectTokenIsToken0) * wethUsdPrice,
    };

    const tradePoints = filtered.map((s) => ({
      time: Math.floor(new Date(s.timestamp).getTime() / 1000) as any,
      value: tickToPrice(s.tick, projectTokenIsToken0) * PROJECT_SUPPLY * wethUsdPrice,
    }));

    const data = timeframe === "ALL" || cutoff <= new Date(launchTimestamp).getTime()
      ? [anchorPoint, ...tradePoints]
      : tradePoints;

    series.setData(data);
    chart.timeScale().fitContent();

    const handleResize = () => { if (containerRef.current) chart.applyOptions({ width: containerRef.current.clientWidth }); };
    window.addEventListener("resize", handleResize);
    return () => { window.removeEventListener("resize", handleResize); chart.remove(); };
  }, [swaps, projectTokenIsToken0, wethUsdPrice, timeframe, launchTimestamp]);

  if (!wethUsdPrice) {
    return <div className="h-80 flex items-center justify-center text-muted border border-line rounded-panel bg-grad-panel">Loading price data…</div>;
  }

  return (
    <div>
      <div className="flex gap-1.5 mb-2 justify-end">
        {TIMEFRAMES.map((tf) => (
          <button key={tf} onClick={() => setTimeframe(tf)}
            className={`px-2.5 py-1 text-xs font-bold rounded-full border transition-colors ${
              timeframe === tf ? "bg-grad-green text-[#04160C] border-transparent" : "border-line text-muted hover:text-green hover:border-green/50"
            }`}>
            {tf}
          </button>
        ))}
      </div>
      <div ref={containerRef} className="border border-line rounded-panel bg-grad-panel p-2" />
    </div>
  );
}
