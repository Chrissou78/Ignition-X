// A compact note shown under the STAKING UI of a launch that also has a creator
// vault, i.e. one whose fees were switched from the creator to stakers (by an
// admin, or by a community takeover). The vault still holds whatever was
// collected into it before the switch, and that stays the creator's.
//
// Deliberately NOT the CreatorFeePanel: no "earned, not yet collected" row and
// no collect button. Collecting now feeds the staking pool, so offering it here
// would suggest fees that are no longer the creator's. The only action is the
// creator claiming the banked previewClaim amount, to the creator's wallet.
"use client";

import { useEffect } from "react";
import { useAccount, useReadContract, useWaitForTransactionReceipt } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { creatorFeeVaultAbi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { formatTokenAmount } from "@/lib/format";

export function LegacyVaultNote({
  chain,
  vault,
  symbol,
  decimals = 18,
  ctoAt,
}: {
  chain: ChainUiConfig;
  vault: `0x${string}`;
  symbol: string;
  decimals?: number;
  ctoAt?: string | null;
}) {
  const { address } = useAccount();
  const { data: creator } = useReadContract({ address: vault, abi: creatorFeeVaultAbi, functionName: "creator", chainId: chain.chainId });
  const { data: preview, refetch } = useReadContract({
    address: vault,
    abi: creatorFeeVaultAbi,
    functionName: "previewClaim",
    chainId: chain.chainId,
    query: { refetchInterval: 30_000 },
  });
  const [wethToCreator, tokenToCreator] = (preview as readonly [bigint, bigint, bigint, bigint] | undefined) ?? [0n, 0n];
  const isCreator = Boolean(address && creator && address.toLowerCase() === creator.toLowerCase());
  const hasBanked = wethToCreator > 0n || tokenToCreator > 0n;

  const { writeContract, data: hash, isPending, error: writeError, reset } = useWriteContractOnChain();
  const { isLoading: confirming, isSuccess } = useWaitForTransactionReceipt({ hash, query: { enabled: !!hash } });
  useEffect(() => {
    if (!isSuccess) return;
    refetch();
    reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSuccess]);

  return (
    <div className="mt-3 border border-line rounded-lg px-3 py-2 space-y-1.5">
      {ctoAt && (
        <p className="text-[11px] text-gold-lite">
          Community takeover on {new Date(ctoAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}.
        </p>
      )}
      <p className="text-[11px] text-muted leading-relaxed">
        The original creator may still claim fees already collected into their vault.
      </p>
      {isCreator && hasBanked && (
        <div className="space-y-1">
          <div className="text-[11px] text-muted font-mono">
            Claimable: {formatTokenAmount(wethToCreator, 18)} WETH · {formatTokenAmount(tokenToCreator, decimals)} {symbol}
          </div>
          <button
            type="button"
            disabled={isPending || confirming}
            onClick={() => writeContract({ address: vault, abi: creatorFeeVaultAbi, functionName: "claim", chainId: chain.chainId })}
            className="text-[11px] font-bold text-gold-lite hover:underline disabled:opacity-40"
          >
            {isPending || confirming ? "Claiming…" : "Claim collected fees"}
          </button>
        </div>
      )}
      {writeError && <p className="text-[11px] text-red-400">{(writeError as any)?.shortMessage ?? "Transaction failed"}</p>}
    </div>
  );
}
