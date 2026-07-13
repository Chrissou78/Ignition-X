import Link from "next/link";
import { ChainUiConfig } from "@/config/chains";
import { LaunchRow } from "@/lib/api";

function shortenAddress(addr: string) {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function TokenCard({ chain, launch }: { chain: ChainUiConfig; launch: LaunchRow }) {
  return (
    <Link
      href={`/${chain.slug}/token/${launch.token_address}`}
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        padding: "16px",
        borderBottom: "1px solid #222",
        textDecoration: "none",
        color: "inherit",
      }}
    >
      <div>
        <div style={{ fontWeight: 600 }}>
          {launch.name} <span style={{ opacity: 0.6 }}>({launch.symbol})</span>
        </div>
        <div style={{ fontSize: 13, opacity: 0.6 }}>
          by {shortenAddress(launch.creator)} · {new Date(launch.timestamp).toLocaleString()}
        </div>
      </div>
    </Link>
  );
}
