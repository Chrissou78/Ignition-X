"use client";

import { useEffect, useMemo, useState } from "react";
import { useAccount, useBalance, useCapabilities, usePublicClient, useReadContract } from "wagmi";
import { useQueryClient } from "@tanstack/react-query";
import { formatUnits, parseUnits, zeroAddress, type Address, type Hex } from "viem";
import { AlertTriangle, Check, Pencil } from "lucide-react";
import type { LaunchRow } from "@/lib/api";
import { ChainUiConfig } from "@/config/chains";
import { erc20Abi, permit2Abi } from "@/config/abis";
import { getV2Chain, v2Abis } from "@/config/v2";
import { permit2NeedsApproval, TOKEN_DECIMALS } from "@/lib/v2/math";
import { effectiveBuyAnyway, snipeAwareMinOut, tradeFeePreview } from "@/lib/v2/tokenPage";
import { swapErrorMessage } from "@/lib/v2/swapErrors";
import { DEST, type Dest } from "@/lib/v2/createParams";
import { destLabel } from "@/components/v2/DestinationChoice";
import { useV2Quote } from "@/hooks/v2/useV2Quote";
import { useV2Swap } from "@/hooks/v2/useV2Swap";
import { useSnipeClock } from "@/hooks/v2/useSnipeClock";
import { useRecordOwnTrade } from "@/hooks/useOwnActivity";
import { v2TradeFromReceipt, type OwnHolding } from "@/lib/ownTrades";
import { Button } from "@/components/ui/Button";

const DEFAULT_PERCENTAGES = [10, 25, 50, 100];
const SLIPPAGE_PRESETS_BPS = [100, 500, 1000]; // 1%, 5%, 10%
const DEFAULT_SLIPPAGE_BPS = 500; // 5%, as on V1 launches: a fresh launch's price moves fast
// The swap deadline useV2Swap signs; used here only to say whether the Permit2 allowance would be renewed.
const SWAP_DEADLINE_SECONDS = 20 * 60;

function fmt(raw: bigint, decimals: number, maxFraction = 6): string {
  const n = Number(formatUnits(raw, decimals));
  if (n !== 0 && Math.abs(n) < 10 ** -maxFraction) return n.toExponential(2);
  return n.toLocaleString("en-US", { maximumFractionDigits: maxFraction });
}

/// The snipe-tax warning for the first three seconds after a launch. Its own component so the dev preview can
/// show every step of it.
export function SnipeWarning({
  bps,
  secondsLeft,
  pairSymbol,
  buyAnyway = false,
  onBuyAnyway,
}: {
  bps: number;
  secondsLeft: number;
  pairSymbol: string;
  buyAnyway?: boolean;
  onBuyAnyway?: (on: boolean) => void;
}) {
  return (
    <div role="alert" className="mb-3 rounded-xl border border-down/50 bg-down/[0.08] p-3 text-xs text-cream">
      <div className="flex items-center gap-1.5 font-bold text-down mb-1">
        <AlertTriangle size={13} /> A snipe tax of {bps / 100}% applies for the next {secondsLeft} s
      </div>
      {buyAnyway ? (
        <>
          Your buy will keep only {(10_000 - bps) / 100}% of the tokens it receives (more if it lands after the tax steps
          down). You still pay the full {pairSymbol}.
        </>
      ) : (
        <>
          Your buy would revert under your slippage: its minimum is set from the untaxed amount, so it cannot fill while the
          tax applies. Wait, or buy anyway. The tax steps 99%, 66%, 33%, then none from the fourth second; whitelisted
          wallets are exempt.
        </>
      )}
      {onBuyAnyway && (
        <label className="mt-2 flex items-center gap-2 font-bold text-down cursor-pointer select-none">
          <input type="checkbox" checked={buyAnyway} onChange={(e) => onBuyAnyway(e.target.checked)} className="accent-down" />
          Buy anyway at {bps / 100}% tax
        </label>
      )}
    </div>
  );
}

/// Buy and sell an Ignition X V2 launch through the Universal Router: the same layout and states as V1's
/// BuySellPanel, with the input in the pair token on a buy (ETH is paid from the call's value, USDG or cbBTC go
/// through Permit2) and in the launched token on a sell (always Permit2). The quote is the V4 Quoter's, so it is
/// already net of the hook's fee and any snipe tax; the fee split is shown beside it.
export function V2BuySellPanel({ row, chain }: { row: LaunchRow; chain: ChainUiConfig }) {
  const v2 = getV2Chain(chain.chainId);
  const { address, isConnected } = useAccount();
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("");
  const [percentages, setPercentages] = useState(DEFAULT_PERCENTAGES);
  const [editingPct, setEditingPct] = useState(false);
  const [slippageBps, setSlippageBps] = useState(DEFAULT_SLIPPAGE_BPS);
  const [editingSlippage, setEditingSlippage] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  const isBuy = side === "buy";
  const pairSymbol = row.pair_symbol ?? chain.nativeCurrencyLabel;
  const pairDecimals = row.pair_decimals ?? 18;
  const taxBps = row.creator_tax_bps ?? 0;
  const pair = (row.pair_currency ?? zeroAddress) as Address;
  const pairIsNative = pair.toLowerCase() === zeroAddress;
  const input = (isBuy ? pair : row.token_address) as Address;
  const inputIsNative = isBuy && pairIsNative;
  const inDecimals = isBuy ? pairDecimals : TOKEN_DECIMALS;
  const outDecimals = isBuy ? TOKEN_DECIMALS : pairDecimals;
  const inSymbol = isBuy ? pairSymbol : row.symbol;
  const outSymbol = isBuy ? row.symbol : pairSymbol;

  // The snipe window by chain time (block timestamps), polled only while the launch is that young.
  const { window: snipe } = useSnipeClock(row.timestamp, chain.chainId);
  // Whether the connected wallet is exempt, from the hook itself (the mapping the swap checks). Undefined while
  // it loads, so the panel neither warns nor reassures until it knows; no wallet means not exempt.
  const { data: whitelistedRead, isLoading: whitelistLoading } = useReadContract({
    address: v2?.hook,
    abi: v2Abis.hook,
    functionName: "isWhitelisted",
    args: address && row.pool_id ? [row.pool_id as `0x${string}`, address] : undefined,
    chainId: chain.chainId,
    query: { enabled: !!v2 && !!address && !!row.pool_id },
  });
  const whitelisted: boolean | undefined = !address ? false : whitelistedRead === undefined ? undefined : Boolean(whitelistedRead);
  // "Buy anyway at N% tax": off by default, for one swap only, and cleared when the window ends.
  const [buyAnywayChosen, setBuyAnywayChosen] = useState(false);

  // Balances: the pair (native or ERC-20) on a buy, the launched token on a sell.
  const nativeBalance = useBalance({ address, chainId: chain.chainId, query: { enabled: inputIsNative && !!address } });
  const { data: erc20Balance, refetch: refetchErc20Balance } = useReadContract({
    address: input,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: chain.chainId,
    query: { enabled: !inputIsNative && !!address },
  });
  const rawBalance = inputIsNative ? (nativeBalance.data?.value ?? 0n) : ((erc20Balance as bigint | undefined) ?? 0n);

  let amountIn = 0n;
  try {
    amountIn = amount ? parseUnits(amount, inDecimals) : 0n;
  } catch {
    amountIn = 0n;
  }

  const quote = useV2Quote(row, chain.chainId, side, amountIn);
  const buyAnyway = effectiveBuyAnyway(buyAnywayChosen, quote.snipeBps, whitelisted === true);
  // The floor accounts for the snipe tax: the Quoter's quote is taxed inside the window even for a whitelisted
  // wallet, so the floor is built on the untaxed output unless this one swap is a chosen "buy anyway". While the
  // whitelist read is pending the wallet is treated as not exempt, the stricter floor.
  const floor =
    quote.amountOut !== undefined && !quote.isFetching
      ? snipeAwareMinOut({ side, quoted: quote.amountOut, quoteSnipeBps: quote.snipeBps, whitelisted: whitelisted === true, buyAnyway, slippageBps })
      : undefined;
  const minOut = floor?.minOut;
  useEffect(() => {
    if (!snipe && quote.snipeBps === 0) setBuyAnywayChosen(false);
  }, [snipe, quote.snipeBps]);
  const swap = useV2Swap(row, chain.chainId);
  const queryClient = useQueryClient();
  const publicClient = usePublicClient({ chainId: chain.chainId });
  const recordOwnTrade = useRecordOwnTrade();

  // The trade just confirmed, from its receipt, into this session's own-activity store: the trades list shows it
  // and the holders list shows the wallet's new balance now, not when the indexer gets to it (see
  // hooks/useOwnActivity.ts). Every balance on the page is re-read either way. Best effort: a failed read here
  // only means the trade appears when it is indexed, as before.
  async function recordTrade(hash: Hex) {
    if (!publicClient || !address || !v2) return recordOwnTrade(chain.chainId, row.token_address, null, null);
    let trade: ReturnType<typeof v2TradeFromReceipt> = null;
    let holding: OwnHolding | null = null;
    let receipt: Awaited<ReturnType<typeof publicClient.waitForTransactionReceipt>> | null = null;
    try {
      // Already mined (useV2Swap waited for it); waiting rather than a plain get covers an RPC node a block behind.
      receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 30_000 });
      trade = row.pool_id
        ? v2TradeFromReceipt(receipt, {
            poolId: row.pool_id,
            tokenIsCurrency0: !!row.token_is_currency0,
            pairCurrency: pair,
            pairDecimals,
            poolManager: v2.poolManager,
            hook: v2.hook,
            escrow: v2.escrow,
            weth: v2.weth,
            wallet: address,
            swapAbi: v2Abis.poolManagerSwapEvent,
            hookAbi: v2Abis.hook,
          })
        : null;
    } catch {}
    // The balance at the trade's own block, never "latest": a node a block behind would answer with the balance
    // from before the trade, which the overlay would then hold over the indexed figure.
    if (receipt) {
      try {
        const balance = (await publicClient.readContract({
          address: row.token_address as Address, abi: erc20Abi, functionName: "balanceOf", args: [address],
          blockNumber: receipt.blockNumber,
        })) as bigint;
        holding = {
          wallet: address,
          amount: Number(formatUnits(balance, TOKEN_DECIMALS)),
          at: Date.now(),
          txHash: receipt.transactionHash,
          blockNumber: receipt.blockNumber.toString(),
        };
      } catch {}
    }
    recordOwnTrade(chain.chainId, row.token_address, trade, holding);
  }
  const fees = useMemo(() => tradeFeePreview(side, amountIn, quote.amountOut, taxBps), [side, amountIn, quote.amountOut, taxBps]);

  // Whether this trade will ask for approvals first (any ERC-20 input): the token's allowance to Permit2, then
  // Permit2's allowance of the router. useV2Swap reads both again at send time; these are for the label only.
  const { data: tokenToPermit2 } = useReadContract({
    address: input,
    abi: erc20Abi,
    functionName: "allowance",
    args: address && v2 ? [address, v2.permit2] : undefined,
    chainId: chain.chainId,
    query: { enabled: !inputIsNative && !!address && !!v2 },
  });
  const { data: permit2ToRouter } = useReadContract({
    address: v2?.permit2,
    abi: permit2Abi,
    functionName: "allowance",
    args: address && v2 ? [address, input, v2.universalRouter] : undefined,
    chainId: chain.chainId,
    query: { enabled: !inputIsNative && !!address && !!v2 },
  });
  const needsApproval =
    !inputIsNative &&
    amountIn > 0n &&
    (tokenToPermit2 === undefined ||
      (tokenToPermit2 as bigint) < amountIn ||
      permit2ToRouter === undefined ||
      permit2NeedsApproval(
        { amount: (permit2ToRouter as readonly [bigint, number, number])[0], expiration: Number((permit2ToRouter as readonly [bigint, number, number])[1]) },
        amountIn,
        Math.floor(Date.now() / 1000),
        SWAP_DEADLINE_SECONDS,
      ));

  // A wallet that batches (EIP-5792) confirms the approvals and the trade once; useV2Swap decides the same way.
  const { data: capabilities } = useCapabilities({ chainId: chain.chainId, query: { enabled: isConnected } });
  const atomicStatus = (capabilities as { atomic?: { status?: string } } | undefined)?.atomic?.status;
  const walletBatches = atomicStatus === "supported" || atomicStatus === "ready";

  const handlePercentClick = (pct: number) => {
    const raw = (rawBalance * BigInt(Math.round(pct * 100))) / 10_000n;
    setAmount(formatUnits(raw, inDecimals));
  };
  const handlePctEdit = (index: number, value: string) => {
    const n = Math.min(Math.max(Number(value) || 0, 1), 100);
    const next = [...percentages];
    next[index] = n;
    setPercentages(next);
  };
  const handleSlippageEdit = (value: string) => {
    const pct = Math.min(Math.max(Number(value) || 0, 0.1), 50); // 0.1%–50% guardrails, as on V1
    setSlippageBps(Math.round(pct * 100));
  };
  const handleSideChange = (next: "buy" | "sell") => {
    setSide(next);
    setAmount("");
    setConfirmed(false);
    setBuyAnywayChosen(false);
    swap.reset();
  };

  const handleSwap = async () => {
    if (minOut === undefined) return;
    setConfirmed(false);
    const hash = await (isBuy ? swap.buy(amountIn, minOut) : swap.sell(amountIn, minOut));
    // A "buy anyway" covers one swap only.
    setBuyAnywayChosen(false);
    if (hash) {
      setConfirmed(true);
      setAmount("");
      nativeBalance.refetch();
      refetchErc20Balance();
      // The graduation bar reads eth_collected_running from the token query: re-read it now rather than at the
      // next poll. Same key as hooks/useToken.ts.
      queryClient.invalidateQueries({ queryKey: ["token", chain.slug, row.token_address.toLowerCase()] });
      void recordTrade(hash);
    }
  };

  const quoteMessage =
    quote.error && amountIn > 0n
      ? swapErrorMessage(quote.error, { side, tokenSymbol: row.symbol, pairSymbol, pairDecimals }) ?? "No quote for this amount."
      : null;
  const overBalance = !!address && amountIn > rawBalance;
  const canSwap = !!v2 && amountIn > 0n && minOut !== undefined && minOut > 0n && !quote.isFetching && !swap.isPending && !overBalance;
  const actionLabel = isBuy ? "Buy" : "Sell";

  if (!v2) {
    return (
      <div className="border border-line rounded-panel bg-grad-panel p-5 text-sm text-muted">
        Trading Ignition X V2 launches is not available on this site yet.
      </div>
    );
  }

  return (
    <div className="border border-line rounded-panel bg-grad-panel p-5">
      <div className="flex gap-1 mb-4 bg-bg/70 border border-line rounded-2xl p-1">
        <button
          onClick={() => handleSideChange("buy")}
          className={`flex-1 py-2.5 rounded-xl text-sm font-extrabold transition-all ${side === "buy" ? "bg-grad-green text-[#06110B] shadow-greenGlow" : "text-muted"}`}
        >
          Buy
        </button>
        <button
          onClick={() => handleSideChange("sell")}
          className={`flex-1 py-2.5 rounded-xl text-sm font-extrabold transition-all ${side === "sell" ? "bg-gradient-to-b from-down to-[#c8323f] text-white shadow-[0_0_24px_-8px_rgba(255,90,110,0.5)]" : "text-muted"}`}
        >
          Sell
        </button>
      </div>

      {isBuy && snipe && whitelisted === false && (
        <SnipeWarning bps={snipe.bps} secondsLeft={snipe.secondsLeft} pairSymbol={pairSymbol} buyAnyway={buyAnywayChosen} onBuyAnyway={setBuyAnywayChosen} />
      )}
      {isBuy && snipe && whitelisted === undefined && whitelistLoading && (
        <p className="mb-3 text-[11px] text-muted text-center">This launch is in its first three seconds. Checking whether your wallet is whitelisted…</p>
      )}
      {isBuy && snipe && whitelisted === true && (
        <p className="mb-3 text-[11px] text-green-lite text-center">Your wallet is whitelisted for this launch: no snipe tax on your buy.</p>
      )}

      <div className="flex justify-between text-xs text-muted mb-1">
        <span>
          Balance: {fmt(rawBalance, inDecimals, 4)} {inSymbol}
        </span>
        <span>Pay in {inSymbol}</span>
      </div>

      <input
        value={amount}
        onChange={(e) => {
          setAmount(e.target.value);
          setConfirmed(false);
        }}
        placeholder="0.0"
        inputMode="decimal"
        aria-label={`Amount in ${inSymbol}`}
        className="w-full bg-bg/70 border border-line rounded-full px-4 py-3 mb-2 outline-none focus:border-silver font-mono"
      />

      <div className="flex gap-2 mb-3 items-center">
        {percentages.map((pct, i) =>
          editingPct ? (
            <input
              key={i}
              value={pct}
              onChange={(e) => handlePctEdit(i, e.target.value)}
              className="w-12 text-center bg-bg/70 border border-line rounded-full text-xs py-1 font-mono"
            />
          ) : (
            <button
              key={i}
              onClick={() => handlePercentClick(pct)}
              className="flex-1 text-xs font-bold py-1.5 rounded-full border border-line text-muted hover:text-chrome hover:border-silver transition-colors"
            >
              {pct}%
            </button>
          )
        )}
        <button onClick={() => setEditingPct(!editingPct)} className="text-xs text-muted hover:text-chrome px-1" aria-label="Edit the percentage buttons">
          {editingPct ? <Check size={13} /> : <Pencil size={13} />}
        </button>
      </div>

      <div className="flex justify-between items-center mb-2 text-xs text-muted">
        <span>Slippage tolerance</span>
        <div className="flex gap-1 items-center">
          {editingSlippage ? (
            <input
              value={(slippageBps / 100).toString()}
              onChange={(e) => handleSlippageEdit(e.target.value)}
              className="w-14 text-center bg-bg/70 border border-line rounded-full text-xs py-1 font-mono"
            />
          ) : (
            SLIPPAGE_PRESETS_BPS.map((bps) => (
              <button
                key={bps}
                onClick={() => setSlippageBps(bps)}
                className={`px-2 py-1 rounded-full border text-xs font-bold ${
                  slippageBps === bps ? "border-silver text-chrome" : "border-line text-muted hover:text-chrome"
                }`}
              >
                {bps / 100}%
              </button>
            ))
          )}
          <button onClick={() => setEditingSlippage(!editingSlippage)} className="text-muted hover:text-chrome px-1" aria-label="Edit the slippage">
            {editingSlippage ? <Check size={13} /> : <Pencil size={13} />}
          </button>
        </div>
      </div>

      {amountIn > 0n && (
        <div className="text-xs text-muted mb-3 rounded-xl border border-line/70 bg-bg/40 p-3 space-y-1">
          {fees && (
            <>
              <div className="flex justify-between">
                <span>Fee ({fees.totalBps / 100}%)</span>
                <span className="font-mono text-cream/90">
                  {fmt(fees.platform + fees.base + fees.tax, pairDecimals)} {pairSymbol}
                </span>
              </div>
              <div className="flex justify-between pl-3 text-[11px]">
                <span>Platform 0.5% · {destLabel((row.base_dest ?? DEST.Stakers) as Dest)} 0.5%</span>
                <span className="font-mono">
                  {fmt(fees.platform, pairDecimals)} · {fmt(fees.base, pairDecimals)}
                </span>
              </div>
              {taxBps > 0 && (
                <div className="flex justify-between pl-3 text-[11px]">
                  <span>
                    Creator tax {taxBps / 100}% → {destLabel((row.tax_dest ?? DEST.Creator) as Dest)}
                  </span>
                  <span className="font-mono">{fmt(fees.tax, pairDecimals)}</span>
                </div>
              )}
            </>
          )}
          <div className="flex justify-between pt-1">
            <span>You receive</span>
            <span className="font-mono text-cream">
              {quote.isFetching
                ? "Fetching quote…"
                : floor !== undefined
                  ? `≈ ${fmt(floor.expectedOut, outDecimals, isBuy ? 2 : 6)} ${outSymbol}`
                  : quoteMessage
                    ? "—"
                    : ""}
            </span>
          </div>
          {minOut !== undefined && !quote.isFetching && (
            <div className="flex justify-between">
              <span>Min. received</span>
              <span className="font-mono">
                {fmt(minOut, outDecimals, isBuy ? 2 : 6)} {outSymbol}
              </span>
            </div>
          )}
          {isBuy && floor && quote.snipeBps > 0 && floor.floorOn === "untaxed" && whitelisted !== true && (
            <p className="text-[11px] text-down">
              Quoted at a {quote.snipeBps / 100}% snipe tax. The minimum is set from the untaxed amount, so this buy reverts
              unless the tax is over when it lands.
            </p>
          )}
          {isBuy && floor && floor.floorOn === "taxed" && (
            <p className="text-[11px] text-down">Buying anyway: the {quote.snipeBps / 100}% snipe tax is taken out of this amount.</p>
          )}
          {isBuy && floor && quote.snipeBps > 0 && whitelisted === true && (
            <p className="text-[11px]">
              Your wallet is whitelisted, so this is the untaxed amount (the quote itself comes back taxed, because the quoter
              is not exempt) and your minimum is set from it.
            </p>
          )}
        </div>
      )}

      {quoteMessage && !quote.isFetching && <p role="alert" className="text-center text-red-400 text-xs mb-3">{quoteMessage}</p>}
      {overBalance && <p className="text-center text-red-400 text-xs mb-3">Not enough {inSymbol} in your wallet.</p>}

      {isConnected && needsApproval && !swap.isPending && (
        <p className="text-[11px] text-muted mb-2 text-center">
          {walletBatches
            ? `Trading ${inSymbol} goes through Permit2: your wallet asks once, for the exact-amount approvals and the ${actionLabel.toLowerCase()} together.`
            : `Trading ${inSymbol} goes through Permit2: your wallet will ask for ${tokenToPermit2 !== undefined && (tokenToPermit2 as bigint) >= amountIn ? "one approval" : "up to two approvals"} before the ${actionLabel.toLowerCase()}.`}
        </p>
      )}

      {isConnected ? (
        <div onClick={canSwap ? handleSwap : undefined}>
          <Button variant={isBuy ? "signal" : "danger"} disabled={!canSwap}>
            {swap.step ? `${swap.step}…` : needsApproval ? `Approve & ${actionLabel}` : actionLabel}
          </Button>
        </div>
      ) : (
        <p className="text-center text-xs text-muted">Connect a wallet to trade.</p>
      )}

      {swap.error && <p role="alert" className="text-center text-red-400 text-xs mt-3">{swap.error}</p>}
      {confirmed && !swap.error && (
        <p className="text-center text-green-lite text-sm mt-3 inline-flex items-center gap-1 justify-center w-full">
          <Check size={14} /> Swap confirmed
        </p>
      )}
    </div>
  );
}
