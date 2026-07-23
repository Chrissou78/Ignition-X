// Base pulsing placeholder — same animate-pulse + bg-bg-2 treatment already
// used for TokenHeader's metadata-loading state, lifted out so every other
// loading state in the app matches it instead of inventing new shades.
export function Skeleton({ className = "", style }: { className?: string; style?: React.CSSProperties }) {
  return <div className={`animate-pulse rounded bg-bg-2 ${className}`} style={style} />;
}

export function SkeletonText({ className = "" }: { className?: string }) {
  return <Skeleton className={`h-4 w-full ${className}`} />;
}

export function SkeletonCircle({ className = "" }: { className?: string }) {
  return <Skeleton className={`rounded-full ${className}`} />;
}

// A handful of table-row-shaped placeholder lines — used by the various
// small list/table views (trades, holders, burns, chat) while they load.
export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="border border-line rounded-panel bg-grad-panel divide-y divide-line/50">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-4 px-4 py-3">
          <Skeleton className="h-3.5 w-24" />
          <Skeleton className="h-3.5 w-16" />
          <Skeleton className="h-3.5 w-20 ml-auto" />
        </div>
      ))}
    </div>
  );
}
