"use client";

// The wallets a V2 creator whitelisted, shown near the top of the token page when there are any: they paid no
// snipe tax in the first seconds, so what each one holds NOW (read live from the token, not from the indexer)
// is what a buyer wants to see next to what it bought in that window. A whitelisted wallet can buy for others,
// which the panel says plainly.
import { useEffect, useMemo, useState } from "react";
import { useReadContracts } from "wagmi";
import { formatUnits, type Address } from "viem";
import { ExternalLink, ShieldAlert } from "lucide-react";
import type { LaunchRow } from "@/lib/api";
import type { ChainUiConfig } from "@/config/chains";
import { erc20Abi } from "@/config/abis";
import { summarizeSafety } from "@/lib/v2/tokenPage";
import { TOKEN_DECIMALS, TOTAL_SUPPLY } from "@/lib/v2/math";
import { useV2Safety } from "@/hooks/v2/useV2Safety";
import { Skeleton } from "@/components/ui/Skeleton";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const tokens = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const pct = (n: number) => `${n < 0.01 && n > 0 ? "<0.01" : n.toFixed(2)}%`;

export function V2WhitelistHoldings({ row, chain }: { row: LaunchRow; chain: ChainUiConfig }) {
  const { data } = useV2Safety(chain, row);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const safety = useMemo(() => summarizeSafety(row, data?.whitelist ?? [], data?.earlySwaps ?? [], now), [row, data, now]);
  const wallets = safety.whitelist;

  const balances = useReadContracts({
    contracts: wallets.map((w) => ({
      address: row.token_address as Address,
      abi: erc20Abi,
      functionName: "balanceOf" as const,
      args: [w.wallet as Address],
      chainId: chain.chainId,
    })),
    query: { enabled: wallets.length > 0, refetchInterval: 30_000 },
  });

  if (wallets.length === 0) return null;

  const held = wallets.map((w, i) => {
    const raw = balances.data?.[i]?.status === "success" ? (balances.data[i].result as bigint) : undefined;
    const amount = raw === undefined ? undefined : Number(formatUnits(raw, TOKEN_DECIMALS));
    return { ...w, held: amount };
  });
  const totalHeld = held.reduce((s, w) => s + (w.held ?? 0), 0);
  const allRead = held.every((w) => w.held !== undefined);

  return (
    <div id="whitelist" className="rounded-panel border border-ignite/45 bg-ignite/[0.05] p-5 mb-6 scroll-mt-24">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div>
          <h2 className="font-display font-black uppercase tracking-wide text-base inline-flex items-center gap-2">
            <ShieldAlert size={16} className="text-ignite" /> Whitelisted wallets ({wallets.length})
          </h2>
          <p className="text-[11px] text-muted mt-1 leading-relaxed">
            Chosen by the creator: they paid no snipe tax in the first 3 seconds. A whitelisted wallet can buy for others, so
            what it holds may not be its own.
          </p>
        </div>
        {allRead && (
          <div className="text-right shrink-0">
            <div className="text-[10px] uppercase tracking-wider text-muted">Hold together</div>
            <div className="font-mono text-sm text-cream">{pct((totalHeld / TOTAL_SUPPLY) * 100)}</div>
          </div>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-[12px]">
          <thead>
            <tr className="text-[10px] uppercase tracking-wider text-muted text-left">
              <th className="font-bold pb-1.5">Wallet</th>
              <th className="font-bold pb-1.5 text-right">Holds now</th>
              <th className="font-bold pb-1.5 text-right">Bought in first 3 s</th>
            </tr>
          </thead>
          <tbody className="font-mono">
            {held.map((w) => (
              <tr key={w.wallet} className="border-t border-line/60">
                <td className="py-1.5 pr-2">
                  <a
                    href={`${chain.explorerUrl}/address/${w.wallet}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-cream hover:text-chrome"
                  >
                    {short(w.wallet)} <ExternalLink size={10} />
                  </a>
                </td>
                <td className="py-1.5 px-2 text-right text-cream whitespace-nowrap">
                  {w.held === undefined ? (
                    <Skeleton className="h-3 w-20 ml-auto" />
                  ) : (
                    <>
                      {tokens(w.held)} <span className="text-muted">({pct((w.held / TOTAL_SUPPLY) * 100)})</span>
                    </>
                  )}
                </td>
                <td className="py-1.5 pl-2 text-right whitespace-nowrap">
                  {w.buys === 0 ? <span className="text-muted">none</span> : <>{tokens(w.tokens)} <span className="text-muted">({pct(w.percentOfSupply)})</span></>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
