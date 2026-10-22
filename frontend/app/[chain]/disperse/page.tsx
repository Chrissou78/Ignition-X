"use client";

import { useEffect, useMemo, useState, useRef } from "react";
import { notFound, useParams } from "next/navigation";
import { parseUnits, formatUnits, isAddress } from "viem";
import {
  useAccount,
  useReadContract,
  useWaitForTransactionReceipt,
} from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { getChainConfig } from "@/config/chains";
import { disperseAbi } from "@/config/abis";
import { disperseProgress } from "@/lib/disperseProgress";
import { erc20Abi } from "@/config/abis";
import { claimDisperseFee } from "@/lib/feeClaim";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";

type ParsedRow = { address: `0x${string}`; amount: string; valid: boolean };

function parseRows(raw: string): ParsedRow[] {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [addr, amt] = line.split(/[, =\t]+/).map((s) => s.trim());
      const valid = Boolean(addr) && isAddress(addr) && Boolean(amt) && !Number.isNaN(Number(amt)) && Number(amt) > 0;
      return { address: (addr ?? "") as `0x${string}`, amount: amt ?? "", valid };
    });
}

function stripCsvHeader(lines: string[]): string[] {
  if (lines.length && /^address\b/i.test(lines[0])) return lines.slice(1);
  return lines;
}

// MAX_RECIPIENTS on-chain is 60, but a full 59-recipient disperseToken/
// disperseEther call comfortably blows past what wallets are willing to
// estimate gas for — chunking well under the on-chain cap keeps every
// individual transaction easy to estimate and confirm.
const CHUNK_SIZE = 30;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export default function DisperseTokensPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);

  const { address: sender } = useAccount();
  const [mode, setMode] = useState<"eth" | "token">("eth");
  const [tokenAddress, setTokenAddress] = useState("");
  const [raw, setRaw] = useState("");
  const [csvError, setCsvError] = useState("");

  async function handleCsvUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-uploading the same file
    if (!file) return;

    if (!file.name.toLowerCase().endsWith(".csv")) {
      setCsvError("Please upload a .csv file.");
      return;
    }

    const text = await file.text();
    const lines = stripCsvHeader(
      text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    );

    if (lines.length === 0) {
      setCsvError("That CSV file has no rows.");
      return;
    }

    setCsvError("");
    setRaw(lines.join("\n"));
  }

  const rows = useMemo(() => parseRows(raw), [raw]);
  const invalidCount = rows.filter((r) => !r.valid).length;
  const validRows = useMemo(() => rows.filter((r) => r.valid), [rows]);
  const batches = useMemo(() => chunk(validRows, CHUNK_SIZE), [validRows]);

  const decimals = mode === "token" ? 18 : 18; // TODO: fetch real decimals for the pasted token below
  const tokenDecimalsQuery = useReadContract({
    address: mode === "token" && isAddress(tokenAddress) ? (tokenAddress as `0x${string}`) : undefined,
    abi: erc20Abi,
    functionName: "decimals",
    chainId: chainConfig?.chainId,
    query: { enabled: mode === "token" && isAddress(tokenAddress) },
  });
  const effectiveDecimals = mode === "token" ? (tokenDecimalsQuery.data as number | undefined) ?? 18 : 18;

  const totalAmount = useMemo(() => {
    return validRows.reduce((sum, r) => sum + parseUnits(r.amount, effectiveDecimals), 0n);
  }, [validRows, effectiveDecimals]);

  const feeQuery = useReadContract({
    address: chainConfig?.disperseAddress,
    abi: disperseAbi,
    functionName: "flatFee",
    chainId: chainConfig?.chainId,
    query: { enabled: Boolean(chainConfig) },
  });
  const fee = (feeQuery.data as bigint | undefined) ?? 0n;

  const allowanceQuery = useReadContract({
    address: mode === "token" && isAddress(tokenAddress) ? (tokenAddress as `0x${string}`) : undefined,
    abi: erc20Abi,
    functionName: "allowance",
    args: sender && chainConfig ? [sender, chainConfig.disperseAddress] : undefined,
    chainId: chainConfig?.chainId,
    query: { enabled: mode === "token" && isAddress(tokenAddress) && Boolean(sender) && Boolean(chainConfig) },
  });
  const allowance = (allowanceQuery.data as bigint | undefined) ?? 0n;
  // fee is a flat ETH amount (see DisperseFee.disperseToken's `payable` +
  // msg.value check) — it's never pulled via transferFrom, so it has no
  // business being added to the token allowance requirement.
  const needsApproval = mode === "token" && allowance < totalAmount;

  // writeError covers a rejected or failed SUBMISSION (user cancelled, nonce
  // clash, gas estimation revert); receiptFailed covers one that made it on
  // chain and then reverted. Neither was read before, so a failed batch left
  // the page looking idle and the only symptom was recipients not being paid
  // — which is how two separate incidents went unnoticed until afterwards.
  const { writeContract, data: txHash, isPending, error: writeError, reset: resetWrite } = useWriteContractOnChain();
  const {
    isLoading: isConfirming,
    isSuccess,
    isError: receiptFailed,
  } = useWaitForTransactionReceipt({ hash: txHash });

  // Which action the current txHash belongs to — needed because a single
  // writeContract/useWaitForTransactionReceipt pair is shared across the
  // approve step and every disperse batch, so "isSuccess" alone can't tell
  // them apart.
  const [action, setAction] = useState<"approve" | "disperse" | null>(null);
  // Index of the next batch to send. Equal to batches.length once every
  // batch has confirmed.
  const [batchIndex, setBatchIndex] = useState(0);
  const allBatchesSent = batches.length > 0 && batchIndex >= batches.length;

  // Recipients in the batches already confirmed — the number the status line
  // reports, and the one that made the loss visible: 30 of 36 sent.
  const sentRecipients = useMemo(
    () => batches.slice(0, batchIndex).reduce((sum, b) => sum + b.length, 0),
    [batches, batchIndex]
  );

  const progress = disperseProgress({
    batchIndex,
    batchCount: batches.length,
    sentRecipients,
    totalRecipients: validRows.length,
    isBusy: isPending || isConfirming,
  });

  // Editing the recipient list after a batch has gone out used to leave
  // batchIndex pointing into the OLD batching, so the first batches of the new
  // list would be skipped without a word — the same silent-partial-send
  // failure this page was just fixed for. Any change to the list starts over.
  useEffect(() => {
    setBatchIndex(0);
  }, [raw, mode, tokenAddress]);

  function sendBatch(index: number) {
    const batch = batches[index];
    if (!batch || !chainConfig) return;
    const recipients = batch.map((r) => r.address);
    const amounts = batch.map((r) => parseUnits(r.amount, effectiveDecimals));
    const batchTotal = amounts.reduce((sum, a) => sum + a, 0n);

    setAction("disperse");
    if (mode === "eth") {
      writeContract({
        address: chainConfig.disperseAddress,
        abi: disperseAbi,
        functionName: "disperseEther",
        args: [recipients, amounts],
        value: batchTotal + fee,
        chainId: chainConfig.chainId,
      });
    } else {
      writeContract({
        address: chainConfig.disperseAddress,
        abi: disperseAbi,
        functionName: "disperseToken",
        args: [tokenAddress as `0x${string}`, recipients, amounts],
        value: fee,
        chainId: chainConfig.chainId,
      });
    }
  }

  // Fires once per confirmed transaction (isSuccess flips true exactly once
  // per txHash). Approve just needs the allowance re-read. A disperse batch
  // needs its fee claimed and the index advanced — but the NEXT batch is
  // deliberately NOT auto-fired from here. Wallet extensions (MetaMask
  // included) are inconsistent about surfacing a transaction popup for a
  // wallet_sendTransaction request that isn't tied to a direct, synchronous
  // user click — auto-chaining from inside this effect meant the first
  // batch worked (a real click) but later batches could silently never
  // prompt. Advancing the index here and requiring an explicit "Send next
  // batch" click keeps every batch tied to its own user gesture.
  useEffect(() => {
    if (!isSuccess) return;
    if (action === "approve") {
      allowanceQuery.refetch();
      setAction(null);
    } else if (action === "disperse" && chainConfig) {
      // The fee claim deliberately does NOT happen here any more — see the
      // effect below. It used to fire after every batch, which put a second,
      // unrequested transaction in front of the user mid-sequence.
      setBatchIndex((i) => i + 1);
      setAction(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSuccess, txHash]);

  // Claim the accrued disperse fee ONCE, after the last batch confirms.
  //
  // This used to run after every batch. On a multi-batch send that was a
  // second wallet prompt the user never asked for, appearing the instant
  // batch 1 confirmed — competing for the same wallet, and racing the batch
  // they were about to send for the same nonce. Reported twice: 36
  // recipients where the tail never went out, and 58 where the second
  // transaction failed and had to be redone by hand.
  //
  // The claim is permissionless and the fee sits safely in the contract
  // until someone calls it, so deferring it to the end costs nothing.
  // A failure must clear `action`, or the page stays convinced a transaction
  // is still in flight. batchIndex is deliberately NOT advanced: the same
  // batch is what needs retrying, and the button already re-sends
  // batches[batchIndex].
  useEffect(() => {
    if (writeError || receiptFailed) setAction(null);
  }, [writeError, receiptFailed]);

  const feeClaimedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!allBatchesSent || !chainConfig) return;
    // Keyed on the list, so a fresh disperse claims again but a re-render
    // of a finished one does not.
    const key = `${chainConfig.chainId}:${raw}:${mode}:${tokenAddress}`;
    if (feeClaimedFor.current === key) return;
    feeClaimedFor.current = key;
    claimDisperseFee(chainConfig);
  }, [allBatchesSent, chainConfig, raw, mode, tokenAddress]);

  if (!chainConfig) return notFound();

  function handleApprove() {
    if (!isAddress(tokenAddress)) return;
    setAction("approve");
    writeContract({
      address: tokenAddress as `0x${string}`,
      abi: erc20Abi,
      functionName: "approve",
      args: [chainConfig!.disperseAddress, totalAmount],
      chainId: chainConfig!.chainId,
    });
  }

  function handleDisperse() {
    // Drop any previous failure so the error box reflects THIS attempt.
    resetWrite();
    // Re-clicking after some batches already completed (batchIndex > 0)
    // sends the NEXT pending batch, not batch 0 again — the button's own
    // label/disabled state (below) keys off batchIndex for exactly this.
    sendBatch(batchIndex);
  }

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-3xl mx-auto px-4 pt-28 pb-16 space-y-6">
        <div className="text-center">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-ignite mb-2">Batch send</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">Disperse tokens</h1>
          <p className="text-muted text-sm mt-2">
            Send {chainConfig.nativeCurrencyLabel} or any ERC-20 token to many addresses.
            Lists over {CHUNK_SIZE} addresses are sent as multiple transactions automatically, {CHUNK_SIZE} at a time.
            A {feeQuery.data !== undefined ? (Number(fee) / 1e18).toFixed(6) : "—"} fee is added per transaction.
          </p>
        </div>

        <Panel>
          <div className="flex gap-3 mb-4">
            <button
              className={`px-3 py-1.5 rounded-lg text-sm ${mode === "eth" ? "bg-grad-chrome text-[#06110B] font-bold" : "text-muted"}`}
              onClick={() => setMode("eth")}
            >
              {chainConfig.nativeCurrencyLabel}
            </button>
            <button
              className={`px-3 py-1.5 rounded-lg text-sm ${mode === "token" ? "bg-grad-chrome text-[#06110B] font-bold" : "text-muted"}`}
              onClick={() => setMode("token")}
            >
              ERC-20 token
            </button>
          </div>

          {mode === "token" && (
            <input
              className="w-full mb-3 bg-transparent border border-line rounded-lg px-3 py-2 text-sm font-mono"
              placeholder="Token contract address (0x...)"
              value={tokenAddress}
              onChange={(e) => setTokenAddress(e.target.value)}
            />
          )}

          <div className="flex items-center justify-between gap-3 mb-2 text-sm text-muted">
            <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-line cursor-pointer hover:border-silver">
              Upload CSV
              <input type="file" accept=".csv" className="hidden" onChange={handleCsvUpload} />
            </label>
            <a href="/examples/disperse-example.csv" download className="underline hover:text-chrome">
              Download example CSV
            </a>
          </div>
          {csvError && <p className="text-red-400 text-sm mb-2">{csvError}</p>}

          <textarea
            className="w-full h-48 bg-transparent border border-line rounded-lg px-3 py-2 text-sm font-mono"
            placeholder={"0xAddress1, 100\n0xAddress2, 250\n0xAddress3, 75"}
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
          />

          <div className="flex justify-between text-sm mt-3 text-muted">
            <span>{rows.length} lines parsed{invalidCount > 0 ? ` (${invalidCount} invalid)` : ""}</span>
            <span>
              Total: {formatUnits(totalAmount, effectiveDecimals)} + fee {formatUnits(fee * BigInt(Math.max(batches.length, 1)), effectiveDecimals)}
              {batches.length > 1 ? ` (${batches.length} transactions)` : ""}
            </span>
          </div>

          <div className="mt-4">
            {mode === "token" && needsApproval ? (
              <Button onClick={handleApprove} disabled={isPending || isConfirming}>
                {isPending || isConfirming ? "Approving…" : "Approve"}
              </Button>
            ) : (
              <Button
                onClick={handleDisperse}
                disabled={invalidCount > 0 || rows.length === 0 || isPending || isConfirming || allBatchesSent}
              >
                {progress.label}
              </Button>
            )}
          </div>

          {/* The state that lost six recipients: a batch confirmed, more owed,
              and nothing on screen saying so. An outstanding batch is now an
              amber warning rather than silence. */}
          {progress.status && (
            <p className={`text-sm mt-2 ${progress.hasPendingBatch ? "text-amber-400" : "text-muted"}`}>
              {progress.status}
            </p>
          )}

          {(writeError || receiptFailed) && (
            <div className="mt-2 text-sm">
              <p className="text-red-400">
                {receiptFailed
                  ? `Batch ${batchIndex + 1} of ${batches.length} was submitted but failed on-chain.`
                  : `Batch ${batchIndex + 1} of ${batches.length} wasn't sent.`}
                {batches.length > 1 && " Nothing after it has gone out."}
              </p>
              <p className="text-muted text-xs mt-1">
                Press the button again to retry this same batch — the recipients already paid are not re-sent.
                {mode === "eth" &&
                  " If a transfer failed for an individual recipient the funds are held on the Disperse contract and that recipient can withdraw them, so don't re-send by hand without checking."}
              </p>
              {writeError && (
                <p className="text-muted text-xs mt-1 font-mono break-all">
                  {(writeError as any).shortMessage ?? writeError.message}
                </p>
              )}
            </div>
          )}

          {isSuccess && allBatchesSent && (
            <p className="text-green-lite text-sm mt-2">
              {batches.length > 1 ? `All ${batches.length} batches confirmed.` : "Disperse transaction confirmed."}
            </p>
          )}
        </Panel>
      </main>
    </PageChrome>
  );
}
