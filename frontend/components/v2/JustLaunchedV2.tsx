"use client";

// components/v2/JustLaunchedV2.tsx — the token page body for a V2 launch the creator was just sent to by the
// launched pop-up, before the indexer has written it. The launch is rebuilt from its createToken receipt and a few
// chain reads (lib/v2/justLaunched.ts) and shown through the normal V2TokenView in its "indexing" mode: header,
// price, the buy/sell panel and the reward panels work at once; the chart, trades and holders say "Indexing…".
// The page itself keeps polling the token query and swaps this out for the indexed view once the row exists.
import { useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import { parseAbi, type Abi } from "viem";
import type { ChainUiConfig } from "@/config/chains";
import { getV2Chain, v2Abis } from "@/config/v2";
import { findLaunchedEvent, launchRowFromEvent, pairInfo } from "@/lib/v2/justLaunched";
import { V2TokenView } from "@/components/v2/V2TokenView";
import { Skeleton } from "@/components/ui/Skeleton";

const erc20MetaAbi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
]);

export function JustLaunchedV2({ chain, tokenAddress, txHash }: { chain: ChainUiConfig; tokenAddress: string; txHash: `0x${string}` }) {
  const v2 = getV2Chain(chain.chainId);
  const client = usePublicClient({ chainId: chain.chainId });

  const { data: row, isLoading } = useQuery({
    queryKey: ["justLaunchedV2", chain.slug, tokenAddress.toLowerCase(), txHash],
    enabled: !!v2 && !!client,
    staleTime: Infinity,
    // A plain receipt read, never a wait: the hash comes from the URL, so it may be anyone's, or no transaction at
    // all, and must not hold the page open. The creator arrives after the launch was mined; a node a block behind
    // answers "not found" once, which the retries cover.
    retry: 3,
    retryDelay: 2_000,
    queryFn: async () => {
      if (!v2 || !client) return null;
      const receipt = await client.getTransactionReceipt({ hash: txHash });
      if (receipt.status !== "success") return null;
      // The event must be this token's, from this chain's factory: a link with someone else's hash shows nothing.
      const e = findLaunchedEvent(receipt.logs, { factory: v2.factory, factoryAbi: v2Abis.factory, token: tokenAddress });
      if (!e) return null;
      const token = e.token;
      const knownPair = pairInfo(v2.pairs, e.pair, chain.nativeCurrencyLabel);
      const [block, name, symbol, key, pairSymbol, pairDecimals] = await Promise.all([
        client.getBlock({ blockNumber: receipt.blockNumber }),
        client.readContract({ address: token, abi: erc20MetaAbi, functionName: "name" }),
        client.readContract({ address: token, abi: erc20MetaAbi, functionName: "symbol" }),
        client.readContract({ address: v2.hook, abi: v2Abis.hook as Abi, functionName: "poolKey", args: [e.id] }) as Promise<{ tickSpacing: number }>,
        knownPair ? knownPair.symbol : client.readContract({ address: e.pair, abi: erc20MetaAbi, functionName: "symbol" }),
        // Never guessed: a pair outside the deployment's list has its decimals read, like every other amount here.
        knownPair ? knownPair.decimals : client.readContract({ address: e.pair, abi: erc20MetaAbi, functionName: "decimals" }),
      ]);
      return launchRowFromEvent(e, {
        txHash,
        blockNumber: receipt.blockNumber,
        blockTime: new Date(Number(block.timestamp) * 1000),
        name,
        symbol,
        pair: { symbol: pairSymbol, decimals: Number(pairDecimals) },
        tickSpacing: Number(key.tickSpacing),
      });
    },
  });

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-28 w-full rounded-panel" />
        <p className="text-sm text-muted">Reading your launch from the chain…</p>
      </div>
    );
  }
  if (!row) {
    return (
      <p role="status" className="text-muted text-sm">
        This token is not indexed yet. Its page fills in within a minute or two of the launch, and this page updates by itself.
      </p>
    );
  }
  return <V2TokenView row={row} chain={chain} indexing />;
}
