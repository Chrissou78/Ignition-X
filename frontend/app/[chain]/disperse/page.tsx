"use client";

import { useEffect, useMemo, useState } from "react";
import { notFound, useParams } from "next/navigation";
import { parseUnits, formatUnits, isAddress } from "viem";
import {
  useAccount,
  useReadContract,
  useWriteContract,
  useWaitForTransactionReceipt,
} from "wagmi";
import { getChainConfig } from "@/config/chains";
import { disperseAbi } from "@/config/abis";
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
    return rows
      .filter((r) => r.valid)
      .reduce((sum, r) => sum + parseUnits(r.amount, effectiveDecimals), 0n);
  }, [rows, effectiveDecimals]);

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

  const { writeContract, data: txHash, isPending } = useWriteContract();
  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash: txHash });

  // DisperseFee accrues its flat fee in-contract instead of forwarding it
  // inline — claim on every disperse rather than batching, since disperse
  // is already an infrequent, deliberate action (unlike swap/bridge).
  useEffect(() => {
    if (isSuccess && chainConfig) claimDisperseFee(chainConfig);
  }, [isSuccess, txHash]);

  // allowanceQuery has no watch/refetchInterval, so without this the button
  // stays stuck on "Approve" forever after a successful approve — the cached
  // allowance never updates to reflect the new on-chain value even though
  // the transaction confirmed. Refetch on every confirmed tx (approve OR
  // disperse) rather than trying to distinguish which one just happened.
  useEffect(() => {
    if (isSuccess) allowanceQuery.refetch();
  }, [isSuccess, txHash]);

  if (!chainConfig) return notFound();

  function handleApprove() {
    if (!isAddress(tokenAddress)) return;
    writeContract({
      address: tokenAddress as `0x${string}`,
      abi: erc20Abi,
      functionName: "approve",
      args: [chainConfig!.disperseAddress, totalAmount],
      chainId: chainConfig!.chainId,
    });
  }

  function handleDisperse() {
    const validRows = rows.filter((r) => r.valid);
    const recipients = validRows.map((r) => r.address);
    const amounts = validRows.map((r) => parseUnits(r.amount, effectiveDecimals));

    if (mode === "eth") {
      writeContract({
        address: chainConfig!.disperseAddress,
        abi: disperseAbi,
        functionName: "disperseEther",
        args: [recipients, amounts],
        value: totalAmount + fee,
        chainId: chainConfig!.chainId,
      });
    } else {
      writeContract({
        address: chainConfig!.disperseAddress,
        abi: disperseAbi,
        functionName: "disperseToken",
        args: [tokenAddress as `0x${string}`, recipients, amounts],
        value: fee,
        chainId: chainConfig!.chainId,
      });
    }
  }

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-3xl mx-auto px-4 pt-28 pb-16 space-y-6">
        <div className="text-center">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-green mb-2">Batch send · one transaction</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98]">Disperse tokens</h1>
          <p className="text-muted text-sm mt-2">
            Send {chainConfig.nativeCurrencyLabel} or any ERC-20 token to many addresses in one transaction.
            A {feeQuery.data !== undefined ? (Number(fee) / 1e18).toFixed(6) : "—"} fee is added on top.
          </p>
        </div>

        <Panel>
          <div className="flex gap-3 mb-4">
            <button
              className={`px-3 py-1.5 rounded-lg text-sm ${mode === "eth" ? "bg-grad-green text-[#04160C] font-bold" : "text-muted"}`}
              onClick={() => setMode("eth")}
            >
              {chainConfig.nativeCurrencyLabel}
            </button>
            <button
              className={`px-3 py-1.5 rounded-lg text-sm ${mode === "token" ? "bg-grad-green text-[#04160C] font-bold" : "text-muted"}`}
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
            <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-line cursor-pointer hover:border-green">
              Upload CSV
              <input type="file" accept=".csv" className="hidden" onChange={handleCsvUpload} />
            </label>
            <a href="/examples/disperse-example.csv" download className="underline hover:text-green">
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
              Total: {formatUnits(totalAmount, effectiveDecimals)} + fee {formatUnits(fee, effectiveDecimals)}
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
                disabled={invalidCount > 0 || rows.length === 0 || isPending || isConfirming}
              >
                {isPending || isConfirming ? "Sending…" : "Disperse"}
              </Button>
            )}
          </div>

          {isSuccess && <p className="text-green-400 text-sm mt-2">Disperse transaction confirmed.</p>}
        </Panel>
      </main>
    </PageChrome>
  );
}
