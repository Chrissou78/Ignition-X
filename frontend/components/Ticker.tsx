export function Ticker({ items }: { items: { symbol: string; change: number | null }[] }) {
  if (items.length === 0) return null;
  const doubled = [...items, ...items]; // seamless loop

  return (
    <div className="bg-grad-gold text-[#1a1206] overflow-hidden whitespace-nowrap font-bold text-[13px]">
      <div className="inline-block py-1.5 animate-ticker">
        {doubled.map((item, i) => (
          <b key={i} className="mx-6 tracking-wide">
            ${item.symbol} {item.change === null ? "—" : item.change >= 0 ? `▲${item.change.toFixed(1)}%` : `▼${Math.abs(item.change).toFixed(1)}%`}
          </b>
        ))}
      </div>
    </div>
  );
}
