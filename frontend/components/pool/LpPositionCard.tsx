"use client";

import { useAccount, useReadContract, useSimulateContract, useWaitForTransactionReceipt } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { CheckCircle2, AlertCircle, ExternalLink } from "lucide-react";
import { factoryAbi, poolAbi, positionManagerAbi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { tickToPrice, ratioToHumanPrice } from "@/lib/uniswapV4";
import { formatTokenAmount, formatNumber } from "@/lib/format";
import { PROJECT_SUPPLY } from "@/lib/launchConstants";
import { Button } from "@/components/ui/Button";
import type { LpPosition } from "@/hooks/useLpPositions";

const MAX_UINT128 = 2n ** 128n - 1n;

export function LpPositionCard({
  chain,
  position,
  token0,
  token1,
  decimals0,
  decimals1,
  wethIsToken0,
  projectSymbol,
  wethUsdPrice,
  onCollected,
}: {
  chain: ChainUiConfig;
  position: LpPosition;
  token0: `0x${string}`;
  token1: `0x${string}`;
  decimals0: number;
  decimals1: number;
  wethIsToken0: boolean;
  projectSymbol: string;
  // Undefined while the USD price is still loading — falls back to an
  // ETH-denominated MC so the range is never left with no MC at all.
  wethUsdPrice?: number;
  onCollected?: () => void;
}) {
  const { address } = useAccount();

  // This position's OWN pool — a different fee tier has a different pool
  // address and a different live tick, so the page's currently-selected
  // fee tier can't be reused here.
  const { data: poolAddress } = useReadContract({
    address: chain.uniswapFactoryAddress,
    abi: factoryAbi,
    functionName: "getPool",
    args: [token0, token1, position.fee],
    chainId: chain.chainId,
  });

  const { data: slot0 } = useReadContract({
    address: poolAddress as `0x${string}` | undefined,
    abi: poolAbi,
    functionName: "slot0",
    chainId: chain.chainId,
    query: { enabled: !!poolAddress, refetchInterval: 15000 },
  });
  const currentTick = slot0 ? slot0[1] : undefined;
  const inRange = currentTick !== undefined && currentTick >= position.tickLower && currentTick < position.tickUpper;

  const priceLower = ratioToHumanPrice(tickToPrice(position.tickLower), decimals0, decimals1, wethIsToken0);
  const priceUpper = ratioToHumanPrice(tickToPrice(position.tickUpper), decimals0, decimals1, wethIsToken0);
  const [priceLo, priceHi] = priceLower <= priceUpper ? [priceLower, priceUpper] : [priceUpper, priceLower];

  // price here is "project tokens per 1 ETH" — inversely related to market
  // cap (more tokens per ETH means each token is cheaper), so the LOW price
  // bound is the HIGH end of the MC range and vice versa.
  const mcAt = (price: number): number | undefined => {
    if (!Number.isFinite(price) || price <= 0) return undefined;
    const ethMc = PROJECT_SUPPLY / price;
    return wethUsdPrice ? ethMc * wethUsdPrice : ethMc;
  };
  const mcLow = mcAt(priceHi);
  const mcHigh = mcAt(priceLo);
  const formatMcValue = (mc: number | undefined) =>
    mc === undefined ? "—" : wethUsdPrice ? `$${formatNumber(mc, 0)}` : `${formatNumber(mc, 2)} ${chain.nativeCurrencyLabel}`;

  // Live preview of what `collect` would actually pay out right now —
  // positions().tokensOwed0/1 only updates on the last mint/burn/collect
  // call, so it under-reports fees accrued since then. Simulating the real
  // collect call (rather than submitting it) forces the same fee-growth
  // settlement Uniswap does on-chain, without spending gas.
  const { data: simulated } = useSimulateContract({
    address: chain.positionManagerAddress,
    abi: positionManagerAbi,
    functionName: "collect",
    args: address
      ? [{ tokenId: position.tokenId, recipient: address, amount0Max: MAX_UINT128, amount1Max: MAX_UINT128 }]
      : undefined,
    chainId: chain.chainId,
    query: { enabled: !!address, refetchInterval: 15000 },
  });

  const owed0 = simulated?.result ? simulated.result[0] : position.tokensOwed0;
  const owed1 = simulated?.result ? simulated.result[1] : position.tokensOwed1;
  const wethOwed = wethIsToken0 ? owed0 : owed1;
  const tokenOwed = wethIsToken0 ? owed1 : owed0;
  const hasFees = owed0 > 0n || owed1 > 0n;

  const { writeContract: collect, data: collectHash, isPending: isCollecting } = useWriteContractOnChain();
  const { isSuccess: collectSucceeded } = useWaitForTransactionReceipt({ hash: collectHash, query: { enabled: !!collectHash } });
  if (collectSucceeded) onCollected?.();

  const handleCollect = () => {
    if (!address) return;
    collect({
      address: chain.positionManagerAddress,
      abi: positionManagerAbi,
      functionName: "collect",
      args: [{ tokenId: position.tokenId, recipient: address, amount0Max: MAX_UINT128, amount1Max: MAX_UINT128 }],
      chainId: chain.chainId,
    });
  };

  return (
    <div className="border border-line rounded-xl p-3 space-y-2 text-sm">
      <div className="flex items-center justify-between">
        <a
          href={`${chain.explorerUrl}/token/${chain.positionManagerAddress}/instance/${position.tokenId}`}
          target="_blank"
          rel="noreferrer"
          className="font-mono text-xs text-muted hover:text-chrome inline-flex items-center gap-1"
        >
          NFT #{position.tokenId.toString()} <ExternalLink size={11} />
        </a>
        <span className="text-[10px]">{(position.fee / 10000).toFixed(2)}% tier</span>
        {currentTick !== undefined && (
          <span
            className={`inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide rounded-full px-2 py-0.5 ${
              inRange ? "text-green-lite border border-green/45 bg-green/[0.08]" : "text-amber-400 border border-amber-400/45 bg-amber-400/[0.08]"
            }`}
          >
            {inRange ? <CheckCircle2 size={11} /> : <AlertCircle size={11} />}
            {inRange ? "In range" : "Out of range"}
          </span>
        )}
      </div>

      <p className="text-xs text-muted">
        Range: {formatNumber(priceLo, 6)} – {formatNumber(priceHi, 6)} {projectSymbol} per {chain.nativeCurrencyLabel}
      </p>
      <p className="text-xs text-muted">
        MC range: <span className="text-ignite-lite">{formatMcValue(mcLow)}</span> – <span className="text-ignite-lite">{formatMcValue(mcHigh)}</span>
      </p>

      <div className="flex items-center justify-between text-xs">
        <span className="text-muted">Uncollected fees</span>
        <span className="font-mono">
          {hasFees
            ? `${formatTokenAmount(wethOwed, 18, 6)} ${chain.nativeCurrencyLabel} + ${formatTokenAmount(tokenOwed, wethIsToken0 ? decimals1 : decimals0, 6)} ${projectSymbol}`
            : "None yet"}
        </span>
      </div>

      <Button variant="ghost" onClick={handleCollect} disabled={!hasFees || isCollecting}>
        {isCollecting ? "Collecting…" : "Collect fees"}
      </Button>
    </div>
  );
}
