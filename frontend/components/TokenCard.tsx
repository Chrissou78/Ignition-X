import { ChainUiConfig } from "@/config/chains";
import { LaunchRow } from "@/lib/api";
import { Panel } from "@/components/ui/Panel";

function shortenAddress(addr: string) {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function TokenCard({ chain, launch }: { chain: ChainUiConfig; launch: LaunchRow }) {
  return (
    <Panel href={`/${chain.slug}/token/${launch.token_address}`} className="flex items-center justify-between">
      <div>
        <div className="font-display font-bold text-lg">
          {launch.name} <span className="text-gold">({launch.symbol})</span>
        </div>
        <div className="text-sm text-muted mt-1">
          by {shortenAddress(launch.creator)} · {new Date(launch.timestamp).toLocaleString()}
        </div>
      </div>
      <span className="text-xs font-mono uppercase tracking-wide text-gold-lite border border-line rounded-full px-3 py-1">
        View →
      </span>
    </Panel>
  );
}
