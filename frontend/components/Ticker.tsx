export function Ticker({ items }: { items: { symbol: string; change: number | null }[] }) {
  if (items.length === 0) return null;
  const doubled = [...items, ...items]; // seamless loop

  return (
    <div className="relative z-[41] bg-[#060A0F] border-b border-line overflow-hidden whitespace-nowrap font-mono text-[12.5px]">
      <div className="inline-flex py-2 animate-ticker w-max">
        {doubled.map((item, i) => {
          const up = item.change !== null && item.change >= 0;
          return (
            <span key={i} className="mx-6 tracking-wide text-cream">
              <b className="text-ink">${item.symbol}</b>{" "}
              <span className={item.change === null ? "text-muted" : up ? "text-green" : "text-down"}>
                {item.change === null ? "—" : up ? `▲${item.change.toFixed(1)}%` : `▼${Math.abs(item.change).toFixed(1)}%`}
              </span>
            </span>
          );
        })}
      </div>
    </div>
  );
}
