"use client";

// The admin view of an Ignition X V2 launch. A V2 launch has no FeeLocker position, no V3 pool and no staking-pool
// factory step, so none of the V1 panels apply; what an operator can do here is flag, hide and, for a takeover,
// run cto(poolId) in the Safe. The hook's cto() is owner-only and the Safe owns the hook, so this page never sends
// a transaction for it: it shows the exact call and copies it, the Safe executes it, and the indexer records the
// takeover (cto_at, fees to stakers) when the hook's event lands, which the next refresh of this list shows.
import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { useReadContract } from "wagmi";
import { ChainUiConfig } from "@/config/chains";
import { getV2Chain, v2Abis } from "@/config/v2";
import { V2Badge } from "@/components/v2/V2Badge";
import { buildCtoInstruction } from "@/lib/v2/adminCto";

export interface V2AdminProject {
  token_address: string;
  pool_id?: string | null;
  pair_symbol?: string | null;
  cto_at: string | null;
  cto_reason?: string | null;
}

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can be refused (an insecure context, a blocked permission); the value is selectable on the page.
    }
  }
  return (
    <div>
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-muted">{label}</span>
        <button type="button" onClick={copy} className="inline-flex items-center gap-1 text-[11px] font-bold text-ignite hover:underline">
          {copied ? <Check size={11} /> : <Copy size={11} />} {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <div className="mt-0.5 rounded border border-line bg-black/30 px-2 py-1.5 text-[11px] font-mono break-all select-all">{value}</div>
    </div>
  );
}

export function V2CtoInstructionView({
  instruction,
  owner,
  ctoAt,
}: {
  instruction: { to: string; value: string; data: string } | null;
  /** The hook's owner as the chain reports it (the Safe), when known. */
  owner?: string;
  ctoAt: string | null | undefined;
}) {
  if (ctoAt) {
    return (
      <div className="border border-gold/40 bg-gold/[0.06] rounded-lg p-3 text-xs text-gold-lite">
        Community takeover recorded on {new Date(ctoAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}.
        Fees go to stakers for good. Fees booked to the creator before the takeover stay claimable by them.
      </div>
    );
  }
  return (
    <div className="border border-line rounded-lg p-3 space-y-3">
      <div>
        <div className="text-xs text-muted uppercase tracking-wide font-bold">Community takeover (CTO)</div>
        <p className="text-[11px] text-muted leading-relaxed mt-1">
          For a rugged or abandoned project: its fees go to stakers for good. This cannot be undone. The hook&rsquo;s owner is the Safe, so this
          page sends nothing. <b className="text-cream">Run in the Safe</b>: create a transaction with the values below, collect the signatures and
          execute it. The indexer records the takeover once it lands; refresh the project list to see it.
        </p>
      </div>
      {instruction ? (
        <div className="space-y-2">
          <CopyField label="To (the V2 hook)" value={instruction.to} />
          <CopyField label="Value" value={instruction.value} />
          <CopyField label="Data (cto of this pool)" value={instruction.data} />
          {owner && (
            <p className="text-[11px] text-muted">
              The hook reports its owner as <span className="font-mono break-all">{owner}</span>.
            </p>
          )}
        </div>
      ) : (
        <p className="text-[11px] text-red-400">This launch has no valid pool id recorded, so the call cannot be built &mdash; handle this takeover manually.</p>
      )}
    </div>
  );
}

export function V2ProjectPanel({ chain, project }: { chain: ChainUiConfig; project: V2AdminProject }) {
  const v2 = getV2Chain(chain.chainId);
  const { data: owner } = useReadContract({
    address: v2?.hook,
    abi: v2Abis.hook,
    functionName: "owner",
    chainId: chain.chainId,
    query: { enabled: !!v2 && !project.cto_at },
  });
  const instruction = v2 ? buildCtoInstruction(v2.hook, project.pool_id) : null;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <V2Badge pairSymbol={project.pair_symbol ?? "ETH"} size="sm" />
        <span className="text-[11px] text-muted">Fees, staking and takeovers run through the V2 hook, not FeeLocker, so the V1 diagnostics and manual claim do not apply.</span>
      </div>
      {project.pool_id && <div className="text-[11px] text-muted font-mono break-all">Pool id {project.pool_id}</div>}
      {!v2 ? (
        <p className="text-[11px] text-red-400">V2 is not enabled on this chain, so the takeover call cannot be built.</p>
      ) : (
        <V2CtoInstructionView instruction={instruction} owner={owner as string | undefined} ctoAt={project.cto_at} />
      )}
    </div>
  );
}
