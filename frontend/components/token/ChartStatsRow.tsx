// components/token/ChartStatsRow.tsx
import { formatUsd } from "@/lib/format";

function ChangeBadge({ label, value }: { label: string; value: number | null }) {
  const up = value != null && value >= 0;
  return (
    <div className="flex flex-col">
      <span className="text-[10px] uppercase tracking-wide text-muted">{label}</span>
      {value != null ? (
        <span className={`font-mono font-bold text-sm ${up ? "text-green" : "text-down"}`}>
          {up ? "▲" : "▼"} {Math.abs(value).toFixed(1)}%
        </span>
      ) : (
        <span className="font-mono text-sm text-muted">—</span>
      )}
    </div>
  );
}

export function ChartStatsRow({
  marketCapUsd, change1h, change24h, volume24hUsd,
}: {
  marketCapUsd: number | null;
  change1h: number | null;
  change24h: number | null;
  volume24hUsd: number | null;
}) {
  return (
    <div className="flex items-center gap-6 flex-wrap mb-3 px-1">
      <div className="flex flex-col">
        <span className="text-[10px] uppercase tracking-wide text-muted">Market Cap</span>
        <span className="font-mono font-bold text-sm text-cream">{marketCapUsd != null ? formatUsd(marketCapUsd) : "—"}</span>
      </div>
      <ChangeBadge label="1h" value={change1h} />
      <ChangeBadge label="24h" value={change24h} />
      <div className="flex flex-col">
        <span className="text-[10px] uppercase tracking-wide text-muted">Volume 24h</span>
        <span className="font-mono font-bold text-sm text-cream">{volume24hUsd != null ? formatUsd(volume24hUsd) : "—"}</span>
      </div>
    </div>
  );
}
