export function ChainBadge({ chainName }: { chainName: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wide px-4 py-2 rounded-full border border-line bg-green/15 text-gold-lite">
      <span className="pulse-dot" />
      Live on {chainName}
    </span>
  );
}
