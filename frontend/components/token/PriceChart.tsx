// frontend/components/token/PriceChart.tsx — full file
"use client";
import { useEffect, useRef, useState } from "react";
import {
  createChart, ColorType, CandlestickSeries, HistogramSeries, LineStyle,
  type AutoscaleInfo, type IChartApi, type CandlestickData, type HistogramData, type Time,
} from "lightweight-charts";
import { Copy, Check } from "lucide-react";
import { GRADUATION_MARKET_CAP_ETH } from "@/lib/launchConstants";
import { useCandles, CANDLE_INTERVALS, type CandleInterval } from "@/hooks/useCandles";
import { Skeleton } from "@/components/ui/Skeleton";
import type { ChainUiConfig } from "@/config/chains";

// Random-ish but stable bar heights (%) that read as "candlestick chart"
// rather than a plain blank rectangle while price data is still loading.
const SKELETON_BAR_HEIGHTS = [35, 55, 42, 68, 50, 74, 60, 45, 80, 58, 66, 40, 52, 70, 48, 62, 38, 56, 72, 44];

export function PriceChart({
  chain, launchId, wethUsdPrice, graduated, graduationMcapEth = GRADUATION_MARKET_CAP_ETH,
}: {
  chain: ChainUiConfig;
  launchId: number;
  wethUsdPrice: number | undefined;
  // Sticky, indexer-tracked (see migrations/2026-08-08-sticky-graduation.sql)
  // — once graduated, the bonding curve is done, permanently, so the
  // graduation reference line below has nothing left to mark. Optional so
  // existing callers that haven't been updated yet still compile; treated
  // as "not graduated" (i.e. still draws the line) when omitted.
  graduated?: boolean;
  // The market cap (in the chain's native currency) the dashed line marks:
  // V1's by default; a V2 launch's comes from its own range and threshold
  // (lib/v2/tokenPage.ts graduationMarketCapEth). Null draws no line. Keep it
  // a fixed number per launch: a change rebuilds the chart and its zoom.
  graduationMcapEth?: number | null;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const [interval, setInterval] = useState<CandleInterval>("15m");
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const { data: candles } = useCandles(chain, launchId, interval);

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
    if (!containerRef.current || !wethUsdPrice || !candles) return;

    const chart = createChart(containerRef.current, {
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#8B949C", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" },
      grid: { vertLines: { color: "rgba(201,208,214,0.06)" }, horzLines: { color: "rgba(201,208,214,0.06)" } },
      width: containerRef.current.clientWidth,
      height: 320,
      // lightweight-charts renders timestamps in UTC by default, while the
      // trades table right below it prints local time — so the same trade
      // appeared at two different clock times depending on where you looked.
      // Both formatters below re-render the same UTC timestamps in the
      // viewer's own timezone, matching the table. Deliberately formatters
      // rather than shifting the data: the underlying series stays true UTC,
      // so nothing downstream (candles, crosshair values) has to know.
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (time: number) =>
          new Date(time * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }),
      },
      localization: {
        timeFormatter: (time: number) =>
          new Date(time * 1000).toLocaleString(undefined, {
            day: "2-digit",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
          }),
      },
    });
    chartRef.current = chart;

    // Steel up, red down — the site's surfaces are steel, and a full-green
    // chart was the biggest block of green left on the token page.
    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#C9D0D6", downColor: "#FF5A6E",
      borderUpColor: "#C9D0D6", borderDownColor: "#FF5A6E",
      wickUpColor: "#C9D0D6", wickDownColor: "#FF5A6E",
    });

    // Real candles only — no synthetic "flat" filler for quiet periods.
    // lightweight-charts doesn't need evenly-spaced timestamps (it's built
    // for exactly this, the same way a stock chart just skips weekends), so
    // a genuine gap during a quiet stretch renders as a gap, not a long run
    // of identical doji candles.
    const candleData: CandlestickData[] = candles.map((c) => ({
      time: Math.floor(c.bucketStart / 1000) as Time,
      open: c.open * wethUsdPrice,
      high: c.high * wethUsdPrice,
      low: c.low * wethUsdPrice,
      close: c.close * wethUsdPrice,
    }));
    series.setData(candleData);

    // Volume pane — a second series squeezed into the bottom ~20% of the
    // same chart via its own price scale, the standard lightweight-charts
    // technique for a sub-pane without needing a fully separate chart
    // instance.
    const volumeSeries = chart.addSeries(HistogramSeries, {
      color: "#8B949C55",
      priceFormat: { type: "volume" },
      priceScaleId: "volume",
    });
    volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    const volumeData: HistogramData[] = candles.map((c) => ({
      time: Math.floor(c.bucketStart / 1000) as Time,
      value: c.volumeWeth * wethUsdPrice,
      color: c.close >= c.open ? "#8B949C55" : "#FF5A6E55",
    }));
    volumeSeries.setData(volumeData);

    // Graduation line — market cap (in $, live off the current ETH price)
    // at which the bonding curve completes and liquidity migrates to a
    // full Uniswap V3 pool. See launchConstants.ts for the threshold.
    // Once graduated, that migration already happened — permanently, same
    // sticky reasoning as MarketCapBar's own graduated gate — so the line
    // no longer marks anything upcoming and just gets in the way of a
    // token that may have long since traded well past it either direction.
    if (!graduated && graduationMcapEth) {
      const line = graduationMcapEth * wethUsdPrice;
      // A price line does not stretch the chart's scale by itself, so one just
      // above the candles would sit off screen. Make room for it once the
      // price is within reach (a third of the way); before that, doing so
      // would flatten the candles.
      series.applyOptions({
        autoscaleInfoProvider: (base: () => AutoscaleInfo | null) => {
          const info = base();
          if (!info?.priceRange || line <= info.priceRange.maxValue || line > info.priceRange.maxValue * 3) return info;
          return { ...info, priceRange: { ...info.priceRange, maxValue: line } };
        },
      });
      series.createPriceLine({
        price: line,
        color: "#FF5A6E",
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: "Graduation",
      });
    }

    chart.timeScale().fitContent();

    const handleResize = () => { if (containerRef.current) chart.applyOptions({ width: containerRef.current.clientWidth }); };
    window.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("resize", handleResize);
      chart.remove();
      chartRef.current = null;
    };
  }, [candles, wethUsdPrice, graduated, graduationMcapEth]);

  if (!wethUsdPrice || !candles) {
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
          className="p-1.5 rounded-full border border-line text-muted hover:text-chrome hover:border-silver/50 transition-colors"
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
        {CANDLE_INTERVALS.map((iv) => (
          <button key={iv} onClick={() => setInterval(iv)}
            className={`px-2.5 py-1 text-xs font-bold rounded-full border transition-colors ${
              interval === iv ? "bg-grad-chrome text-[#06110B] border-transparent" : "border-line text-muted hover:text-chrome hover:border-silver/50"
            }`}>
            {iv}
          </button>
        ))}
      </div>
      {copyError && <p className="text-xs text-red-400 mb-2 text-right">{copyError}</p>}
      {candles.length === 0 ? (
        <div className="h-80 flex items-center justify-center border border-line rounded-panel bg-grad-panel text-muted text-sm">
          No trades yet at this interval.
        </div>
      ) : (
        <div ref={containerRef} className="border border-line rounded-panel bg-grad-panel p-2" />
      )}
    </div>
  );
}
