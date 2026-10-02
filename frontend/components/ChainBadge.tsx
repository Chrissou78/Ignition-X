export function ChainBadge({ chainName }: { chainName: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wide px-4 py-2 rounded-full border border-line bg-ignite/5 text-muted">
      <span className="pulse-dot" />
      Live on {chainName}
    </span>
  );
}
