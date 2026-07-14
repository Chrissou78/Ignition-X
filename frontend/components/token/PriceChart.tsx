"use client";

import { useEffect, useRef } from "react";
import { createChart, ColorType, LineSeries } from "lightweight-charts";
import { sqrtPriceX96ToPrice } from "@/lib/uniswapMath";

interface SwapPoint {
  timestamp: string;
  sqrt_price_x96: string;
}

export function PriceChart({
  swaps,
  projectTokenIsToken0,
}: {
  swaps: SwapPoint[];
  projectTokenIsToken0: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!containerRef.current) return;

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
      const data = swaps.map((s) => ({
        time: Math.floor(new Date(s.timestamp).getTime() / 1000) as any,
        value: sqrtPriceX96ToPrice(BigInt(s.sqrt_price_x96), projectTokenIsToken0),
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
  }, [swaps, projectTokenIsToken0]);

  if (swaps.length === 0) {
    return (
      <div className="h-80 flex items-center justify-center text-muted border border-line rounded-panel bg-grad-panel">
        No trades yet — chart will populate once trading begins.
      </div>
    );
  }

  return <div ref={containerRef} className="border border-line rounded-panel bg-grad-panel p-2" />;
}
