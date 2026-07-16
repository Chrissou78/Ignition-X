"use client";

import { useEffect, useRef } from "react";
import { createChart, ColorType, LineSeries } from "lightweight-charts";
import { tickToPrice } from "@/lib/uniswapMath";
import { PROJECT_SUPPLY } from "@/lib/launchConstants";

interface SwapPoint {
  timestamp: string;
  tick: number;
}

export function PriceChart({
  swaps,
  projectTokenIsToken0,
  wethUsdPrice,
}: {
  swaps: SwapPoint[];
  projectTokenIsToken0: boolean;
  wethUsdPrice: number | undefined;
}) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!containerRef.current || !wethUsdPrice) return;

    const chart = createChart(containerRef.current, {
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: "#a9c1a5",
        fontFamily: "Space Grotesk, monospace",
      },
      grid: {
        vertLines: { color: "rgba(230,184,63,0.08)" },
        horzLines: { color: "rgba(230,184,63,0.08)" },
      },
      width: containerRef.current.clientWidth,
      height: 320,
      timeScale: { timeVisible: true, secondsVisible: false },
    });

    const series = chart.addSeries(LineSeries, {
      color: "#e6b83f",
      lineWidth: 2,
    });

    if (swaps.length > 0) {
      // Plot market cap in USD rather than the raw ETH-denominated token
      // price — at ~0.0000026 ETH per token, the price alone renders as a
      // flat line at the bottom of the chart and looks broken/zero.
      const data = swaps.map((s) => ({
        time: Math.floor(new Date(s.timestamp).getTime() / 1000) as any,
        value: tickToPrice(s.tick, projectTokenIsToken0) * PROJECT_SUPPLY * wethUsdPrice,
      }));
      series.setData(data);
      chart.timeScale().fitContent();
    }

    const handleResize = () => {
      if (containerRef.current) {
        chart.applyOptions({ width: containerRef.current.clientWidth });
      }
    };
    window.addEventListener("resize", handleResize);

    return () => {
      window.removeEventListener("resize", handleResize);
      chart.remove();
    };
  }, [swaps, projectTokenIsToken0, wethUsdPrice]);

  if (swaps.length === 0) {
    return (
      <div className="h-80 flex items-center justify-center text-muted border border-line rounded-panel bg-grad-panel">
        No trades yet — chart will populate once trading begins.
      </div>
    );
  }

  if (!wethUsdPrice) {
    return (
      <div className="h-80 flex items-center justify-center text-muted border border-line rounded-panel bg-grad-panel">
        Loading price data…
      </div>
    );
  }

  return <div ref={containerRef} className="border border-line rounded-panel bg-grad-panel p-2" />;
}
