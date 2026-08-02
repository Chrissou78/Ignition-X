// frontend/components/token/PriceChart.tsx — full file
"use client";
import { useEffect, useRef, useState } from "react";
import { createChart, ColorType, CandlestickSeries, LineStyle, type IChartApi, type CandlestickData, type Time } from "lightweight-charts";
import { Copy, Check } from "lucide-react";
import { tickToPrice } from "@/lib/uniswapMath";
import { PROJECT_SUPPLY, initialMarketCapWeth, GRADUATION_MARKET_CAP_ETH, DUST_TRADE_ETH_THRESHOLD } from "@/lib/launchConstants";
import { Skeleton } from "@/components/ui/Skeleton";

// Random-ish but stable bar heights (%) that read as "candlestick chart"
// rather than a plain blank rectangle while price data is still loading.
const SKELETON_BAR_HEIGHTS = [35, 55, 42, 68, 50, 74, 60, 45, 80, 58, 66, 40, 52, 70, 48, 62, 38, 56, 72, 44];

interface SwapPoint { timestamp: string; tick: number; amount0: string; amount1: string; }

// The WETH-side leg of a swap — whichever of amount0/amount1 isn't the
// project token — as a plain ETH amount, regardless of trade direction
// (buy/sell flips the sign of both legs, so this always takes the magnitude).
function wethTradeSize(s: SwapPoint, projectTokenIsToken0: boolean): number {
  const raw = projectTokenIsToken0 ? s.amount1 : s.amount0;
  return Math.abs(Number(raw)) / 1e18;
}
type Timeframe = "1H" | "6H" | "24H" | "7D" | "ALL";
const TIMEFRAMES: Timeframe[] = ["1H", "6H", "24H", "7D", "ALL"];
const TF_MS: Record<Timeframe, number | null> = {
  "1H": 3600_000, "6H": 6 * 3600_000, "24H": 24 * 3600_000, "7D": 7 * 24 * 3600_000, "ALL": null,
};
// Fixed candle width per timeframe, in seconds. "ALL" is computed dynamically
// below instead, since its span varies wildly from one token to the next.
const BUCKET_SECONDS: Record<Exclude<Timeframe, "ALL">, number> = {
  "1H": 60, "6H": 5 * 60, "24H": 15 * 60, "7D": 2 * 3600,
};
const TARGET_ALL_BUCKETS = 80;
const MIN_ALL_BUCKET_SECONDS = 5 * 60;
// Safety cap on how many flat (no-trade) candles we'll synthesize to fill a
// gap between two real trades — avoids generating thousands of empty
// candles for a token that's had a long quiet stretch.
const MAX_GAP_FILL_CANDLES = 500;

// Groups chronological price points into OHLC candles of a fixed width,
// carrying the last close forward (as flat candles) across any gap where no
// trade happened — otherwise the chart would just show blank stretches.
function toCandles(points: { time: number; value: number }[], bucketSeconds: number): CandlestickData[] {
  if (points.length === 0) return [];
  const candles: CandlestickData[] = [];
  let bucketStart = Math.floor(points[0].time / bucketSeconds) * bucketSeconds;
  let o = points[0].value, h = points[0].value, l = points[0].value, c = points[0].value;

  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    const pBucket = Math.floor(p.time / bucketSeconds) * bucketSeconds;
    if (pBucket === bucketStart) {
      h = Math.max(h, p.value);
      l = Math.min(l, p.value);
      c = p.value;
      continue;
    }
    candles.push({ time: bucketStart as Time, open: o, high: h, low: l, close: c });

    let fill = bucketStart + bucketSeconds;
    let fillCount = 0;
    while (fill < pBucket && fillCount < MAX_GAP_FILL_CANDLES) {
      candles.push({ time: fill as Time, open: c, high: c, low: c, close: c });
      fill += bucketSeconds;
      fillCount++;
    }

    bucketStart = pBucket;
    o = p.value; h = p.value; l = p.value; c = p.value;
  }
  candles.push({ time: bucketStart as Time, open: o, high: h, low: l, close: c });
  return candles;
}

export function PriceChart({
  swaps, projectTokenIsToken0, wethUsdPrice, launchTimestamp,
}: {
  swaps: SwapPoint[];
  projectTokenIsToken0: boolean;
  wethUsdPrice: number | undefined;
  launchTimestamp: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const [timeframe, setTimeframe] = useState<Timeframe>("24H");
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const handleCopyImage = async () => {
    setCopyError(null);
    const chart = chartRef.current;
    if (!chart) return;
    try {
      // lightweight-charts renders straight to canvas — takeScreenshot()
      // returns a fresh canvas snapshot of exactly what's currently drawn,
      // no need to re-render anything separately for the copy.
      const canvas = chart.takeScreenshot();
      const blob: Blob | null = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("Couldn't render chart image");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (err: any) {
      setCopyError(err?.message ?? "Copy failed — your browser may not support image clipboard access.");
    }
  };

  useEffect(() => {
    if (!containerRef.current || !wethUsdPrice) return;

    const chart = createChart(containerRef.current, {
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#8D9D92", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" },
      grid: { vertLines: { color: "rgba(102,169,131,0.08)" }, horzLines: { color: "rgba(102,169,131,0.08)" } },
      width: containerRef.current.clientWidth,
      height: 320,
      timeScale: { timeVisible: true, secondsVisible: false },
    });
    chartRef.current = chart;
    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#66A983", downColor: "#FF5A6E",
      borderUpColor: "#66A983", borderDownColor: "#FF5A6E",
      wickUpColor: "#66A983", wickDownColor: "#FF5A6E",
    });

    const cutoff = TF_MS[timeframe] ? Date.now() - TF_MS[timeframe]! : 0;
    const filtered = swaps
      .filter((s) => new Date(s.timestamp).getTime() >= cutoff)
      .filter((s) => wethTradeSize(s, projectTokenIsToken0) >= DUST_TRADE_ETH_THRESHOLD);

    // Anchor point: the pool's actual seeded starting market cap (~1.35 ETH),
    // not the first trade's price — a first-buy or two can already move the
    // curve away from the true starting point.
    const anchorPoint = {
      time: Math.floor(new Date(launchTimestamp).getTime() / 1000),
      value: initialMarketCapWeth(projectTokenIsToken0) * wethUsdPrice,
    };

    const tradePoints = filtered.map((s) => ({
      time: Math.floor(new Date(s.timestamp).getTime() / 1000),
      value: tickToPrice(s.tick, projectTokenIsToken0) * PROJECT_SUPPLY * wethUsdPrice,
    }));

    const points = timeframe === "ALL" || cutoff <= new Date(launchTimestamp).getTime()
      ? [anchorPoint, ...tradePoints]
      : tradePoints;

    const bucketSeconds = timeframe === "ALL"
      ? Math.max(
          MIN_ALL_BUCKET_SECONDS,
          points.length > 1
            ? Math.floor((points[points.length - 1].time - points[0].time) / TARGET_ALL_BUCKETS)
            : MIN_ALL_BUCKET_SECONDS
        )
      : BUCKET_SECONDS[timeframe];

    series.setData(toCandles(points, bucketSeconds));

    // Graduation line — market cap (in $, live off the current ETH price)
    // at which the bonding curve completes and liquidity migrates to a
    // full Uniswap V3 pool. See launchConstants.ts for the threshold.
    series.createPriceLine({
      price: GRADUATION_MARKET_CAP_ETH * wethUsdPrice,
      color: "#FF5A6E",
      lineWidth: 2,
      lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: "Graduation",
    });

    chart.timeScale().fitContent();

    const handleResize = () => { if (containerRef.current) chart.applyOptions({ width: containerRef.current.clientWidth }); };
    window.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("resize", handleResize);
      chart.remove();
      chartRef.current = null;
    };
  }, [swaps, projectTokenIsToken0, wethUsdPrice, timeframe, launchTimestamp]);

  if (!wethUsdPrice) {
    return (
      <div className="h-80 flex items-end gap-1 px-4 pb-6 border border-line rounded-panel bg-grad-panel">
        {SKELETON_BAR_HEIGHTS.map((h, i) => (
          <Skeleton key={i} className="flex-1 rounded-sm" style={{ height: `${h}%` }} />
        ))}
      </div>
    );
  }

  return (
    <div>
      <div className="flex gap-1.5 mb-2 justify-end items-center">
        <button
          onClick={handleCopyImage}
          title="Copy chart image to clipboard"
          className="p-1.5 rounded-full border border-line text-muted hover:text-green hover:border-green/50 transition-colors"
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
        {TIMEFRAMES.map((tf) => (
          <button key={tf} onClick={() => setTimeframe(tf)}
            className={`px-2.5 py-1 text-xs font-bold rounded-full border transition-colors ${
              timeframe === tf ? "bg-grad-green text-[#04160C] border-transparent" : "border-line text-muted hover:text-green hover:border-green/50"
            }`}>
            {tf}
          </button>
        ))}
      </div>
      {copyError && <p className="text-xs text-red-400 mb-2 text-right">{copyError}</p>}
      <div ref={containerRef} className="border border-line rounded-panel bg-grad-panel p-2" />
    </div>
  );
}
