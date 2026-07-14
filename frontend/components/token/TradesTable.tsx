import { ChainUiConfig } from "@/config/chains";

interface Swap {
  id: number;
  sender: string;
  amount0: string;
  amount1: string;
  tx_hash: string;
  timestamp: string;
}

function shortenAddress(addr: string) {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function TradesTable({
  swaps,
  projectTokenIsToken0,
  chain,
}: {
  swaps: Swap[];
  projectTokenIsToken0: boolean;
  chain: ChainUiConfig;
}) {
  const sorted = [...swaps].reverse(); // most recent first

  if (sorted.length === 0) {
    return <p className="text-muted text-sm">No trades yet.</p>;
  }

  return (
    <div className="border border-line rounded-panel bg-grad-panel overflow-hidden">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-muted border-b border-line">
            <th className="px-4 py-3 font-medium">Side</th>
            <th className="px-4 py-3 font-medium">Trader</th>
            <th className="px-4 py-3 font-medium">Time</th>
            <th className="px-4 py-3 font-medium">Tx</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((s) => {
            const projectAmount = projectTokenIsToken0 ? BigInt(s.amount0) : BigInt(s.amount1);
            const isBuy = projectAmount < 0n; // pool paid out the project token → someone bought it
            return (
              <tr key={s.id} className="border-b border-line/50 last:border-0">
                <td className={`px-4 py-3 font-bold ${isBuy ? "text-green-lite" : "text-red-400"}`}>
                  {isBuy ? "Buy" : "Sell"}
                </td>
                <td className="px-4 py-3 font-mono text-muted">{shortenAddress(s.sender)}</td>
                <td className="px-4 py-3 text-muted">{new Date(s.timestamp).toLocaleTimeString()}</td>
                <td className="px-4 py-3">
                  <a
                    href={`${chain.explorerUrl}/tx/${s.tx_hash}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-gold-lite hover:text-gold font-mono text-xs"
                  >
                    {s.tx_hash.slice(0, 10)}…
                  </a>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
