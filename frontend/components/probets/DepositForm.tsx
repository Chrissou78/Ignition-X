"use client";

// Depositing: pick a token, pick an amount, sign once, done.
//
// The app builds the transfer and follows it. Nothing here asks anyone to
// copy a transaction hash out of their wallet and paste it back — that put
// the burden of the hardest step on the user, and a deposit whose hash was
// lost between wallet and clipboard was money sitting in the custodial wallet
// with nothing crediting it.
//
// The flow is four steps and the UI names the one it is on:
//   1. build   — the transfer is constructed here, so the destination and the
//                amount are ours, not typed by anyone
//   2. sign    — the wallet prompts; this is the only thing the user does
//   3. confirm — wait for the receipt, then for enough blocks on top
//   4. credit  — the server re-reads the transaction from the chain and
//                credits the ledger
//
// Step 4 still verifies everything independently: this component telling the
// server "I sent 5 USDG" would be a client-supplied balance. The hash is a
// pointer, not a claim — see app/api/probets/deposit/route.ts.
//
// If the tab dies between steps 3 and 4 the hash is in localStorage, and the
// panel offers to finish crediting it on the next visit. That is the case the
// paste-a-hash box existed for, handled properly.
import { useEffect, useMemo, useState } from "react";
import { useAccount, useSendTransaction, useSignMessage } from "wagmi";
import { useEnsureChain, useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { waitForTransactionReceipt } from "wagmi/actions";
import { formatUnits, parseUnits } from "viem";
import { wagmiConfig } from "@/app/providers";

import { ChainUiConfig } from "@/config/chains";
import { useTokenList, TokenListEntry } from "@/hooks/useTokenList";
import { useTokenBalances } from "@/hooks/useTokenBalances";
import { buildProbetsPayload } from "@/lib/probets/auth";
import { PB, fmtUsd, fmtEth } from "@/lib/probets/theme";
import { CopyIconButton } from "@/components/CopyableAddress";

// The shared config/abis.ts erc20Abi is deliberately read-only plus approve/
// burn — nothing else in the app moves tokens with a bare transfer(). Rather
// than widen that shared surface for one caller, the one method needed here
// is declared locally.
const ERC20_TRANSFER_ABI = [
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;

export interface ProbetsConfig {
  depositsEnabled: boolean;
  custodialAddress: string | null;
  platformFeePct: number;
  minLiquidityUsd: number;
  maxPoolSharePct: number;
}

type Step = "idle" | "signing" | "confirming" | "crediting" | "done";

/** Survives a reload so an interrupted deposit is never orphaned. Scoped per
 *  wallet — two wallets on one browser must not inherit each other's. */
const pendingKey = (wallet: string) => `probets.pendingDeposit.${wallet.toLowerCase()}`;

export function DepositForm({
  chain,
  config,
  onChanged,
}: {
  chain: ChainUiConfig;
  config: ProbetsConfig | undefined;
  onChanged: () => void;
}) {
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const { sendTransactionAsync } = useSendTransaction();
  const { writeContractAsync } = useWriteContractOnChain();
  const ensureChain = useEnsureChain();

  const { tokens } = useTokenList(chain);
  const [tokenAddress, setTokenAddress] = useState<string>("");
  const [amount, setAmount] = useState("");
  const [step, setStep] = useState<Step>("idle");
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingHash, setPendingHash] = useState<string | null>(null);

  // Only assets the platform can actually price and pay out are offered.
  // Anything else would be accepted, valued at nothing, and stuck.
  const options = useMemo<TokenListEntry[]>(() => (tokens ?? []).slice(0, 60), [tokens]);
  const balances = useTokenBalances(options, chain.chainId);

  const selected = useMemo(() => {
    if (tokenAddress) return options.find((t) => t.address.toLowerCase() === tokenAddress.toLowerCase()) ?? options[0];
    return options.find((t) => t.isNative) ?? options[0];
  }, [options, tokenAddress]);

  const balance = selected ? balances[selected.address.toLowerCase()] ?? 0n : 0n;
  const decimals = selected?.decimals ?? 18;

  const parsedAmount = useMemo(() => {
    try {
      return amount.trim() ? parseUnits(amount.trim(), decimals) : 0n;
    } catch {
      return 0n;
    }
  }, [amount, decimals]);

  const overBalance = parsedAmount > balance;

  // Pick up an interrupted deposit from a previous visit.
  useEffect(() => {
    if (!address) return;
    const saved = localStorage.getItem(pendingKey(address));
    setPendingHash(saved);
  }, [address]);

  function rememberPending(hash: string | null) {
    if (!address) return;
    if (hash) localStorage.setItem(pendingKey(address), hash);
    else localStorage.removeItem(pendingKey(address));
    setPendingHash(hash);
  }

  /** Ask the server to read the transaction and credit it. Retries while the
   *  chain is still building confirmations on top — that is a wait, not a
   *  failure, and the route says so with a 425. */
  async function credit(txHash: string) {
    if (!address) return;
    setStep("crediting");
    const timestamp = Date.now();
    const signature = await signMessageAsync({
      message: buildProbetsPayload(address, { kind: "deposit", txHash }, timestamp),
    });

    for (let attempt = 0; attempt < 30; attempt++) {
      const res = await fetch("/api/probets/deposit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chainId: chain.chainId, wallet: address, signature, timestamp, txHash }),
      });
      const data = await res.json().catch(() => ({}));

      if (res.ok) {
        rememberPending(null);
        setStep("done");
        const parts: string[] = [];
        if (data.creditedEth > 0) parts.push(`Credited ${fmtEth(data.creditedEth)}.`);
        for (const p of data.pendingConversion ?? []) {
          parts.push(`${p.amount} ${p.symbol} received — it is being converted to ETH and you will be credited exactly what it sells for.`);
        }
        setStatus(parts.length ? parts.join(" ") : "That deposit was already recorded.");
        setAmount("");
        onChanged();
        return;
      }
      if (res.status !== 425) throw new Error(data?.error ?? "Deposit couldn't be credited");
      setStatus(data.error);
      await new Promise((r) => setTimeout(r, 3000));
    }
    throw new Error("Still waiting on confirmations. It's saved — finish it from this panel in a moment.");
  }

  async function deposit() {
    if (!address || !selected || !config?.custodialAddress) return;
    setError(null);
    setStatus(null);

    try {
      // --- sign -----------------------------------------------------------
      setStep("signing");
      setStatus("Confirm the transfer in your wallet…");

      const to = config.custodialAddress as `0x${string}`;
      const txHash = selected.isNative
        ? await (async () => {
            await ensureChain(chain.chainId);
            return sendTransactionAsync({ to, value: parsedAmount, chainId: chain.chainId });
          })()
        : await writeContractAsync({
            address: selected.address,
            abi: ERC20_TRANSFER_ABI,
            functionName: "transfer",
            args: [to, parsedAmount],
            chainId: chain.chainId,
          });

      // Saved BEFORE waiting: everything after this point can be resumed, and
      // a hash we never wrote down is the one failure that loses money.
      rememberPending(txHash);

      // --- confirm ---------------------------------------------------------
      setStep("confirming");
      setStatus("Sent. Waiting for the chain…");
      const receipt = await waitForTransactionReceipt(wagmiConfig, {
        hash: txHash,
        chainId: chain.chainId,
      });
      if (receipt.status !== "success") {
        throw new Error("That transfer failed on-chain — nothing left your wallet.");
      }

      // --- credit ----------------------------------------------------------
      await credit(txHash);
    } catch (err: any) {
      setStep("idle");
      setError(err?.shortMessage ?? err?.message ?? "Deposit failed");
    }
  }

  async function resumePending() {
    if (!pendingHash) return;
    setError(null);
    try {
      await credit(pendingHash);
    } catch (err: any) {
      setStep("idle");
      setError(err?.shortMessage ?? err?.message ?? "Couldn't credit that deposit");
    }
  }

  if (!config) return <p className="text-xs" style={{ color: PB.ink }}>Loading…</p>;
  if (!config.depositsEnabled || !config.custodialAddress) {
    return (
      <p className="text-xs text-amber-400">
        Deposits are turned off — no PROBETS wallet is configured yet. Nothing should be sent anywhere until this
        panel shows an address.
      </p>
    );
  }

  const busy = step !== "idle" && step !== "done";
  const canDeposit = !!address && !!selected && parsedAmount > 0n && !overBalance && !busy;

  return (
    <div className="space-y-3 text-xs">
      {pendingHash && step === "idle" && (
        <div className="rounded-lg border px-3 py-2 space-y-1.5" style={{ borderColor: "#FBBF2455" }}>
          <p className="text-amber-400">
            A deposit from a previous visit was sent but never credited. Nothing is lost — it just needs finishing.
          </p>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-mono break-all" style={{ color: PB.ink }}>{pendingHash}</span>
            <button
              type="button"
              onClick={resumePending}
              className="px-3 py-1 rounded-full font-black uppercase"
              style={{ background: PB.orange, color: PB.navyDeep }}
            >
              Credit it
            </button>
            <button
              type="button"
              onClick={() => rememberPending(null)}
              className="px-3 py-1 rounded-full font-bold border"
              style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="flex gap-2">
        <select
          value={selected?.address ?? ""}
          onChange={(e) => {
            setTokenAddress(e.target.value);
            setAmount("");
          }}
          disabled={busy}
          className="bg-transparent border rounded-lg px-2 py-2 text-white disabled:opacity-50 [&>option]:bg-[#181D23] [&>option]:text-white"
          style={{ borderColor: `${PB.gold}44` }}
        >
          {options.map((t) => (
            <option key={t.address} value={t.address}>
              {t.symbol}
            </option>
          ))}
        </select>

        <input
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
          placeholder="0.0"
          inputMode="decimal"
          disabled={busy}
          className="flex-1 min-w-0 bg-transparent border rounded-lg px-3 py-2 text-white disabled:opacity-50"
          style={{ borderColor: `${PB.gold}44` }}
        />

        <button
          type="button"
          // Native leaves a little behind for gas — a Max that spends the
          // whole balance produces a transfer that can't pay for itself.
          onClick={() => {
            if (!selected) return;
            const usable = selected.isNative ? (balance > 10n ** 15n ? balance - 10n ** 15n : 0n) : balance;
            setAmount(formatUnits(usable, decimals));
          }}
          disabled={busy || balance === 0n}
          className="px-3 py-2 rounded-full font-bold border disabled:opacity-40"
          style={{ borderColor: `${PB.gold}44`, color: PB.ink }}
        >
          Max
        </button>
      </div>

      <div className="flex justify-between" style={{ color: PB.ink }}>
        <span>
          Wallet balance: {formatUnits(balance, decimals)} {selected?.symbol}
        </span>
        <span className="flex items-center gap-1">
          to <span className="font-mono">{config.custodialAddress.slice(0, 6)}…{config.custodialAddress.slice(-4)}</span>
          <CopyIconButton value={config.custodialAddress} />
        </span>
      </div>

      {overBalance && <p className="text-amber-400">That&rsquo;s more than you hold.</p>}

      <button
        type="button"
        disabled={!canDeposit}
        onClick={deposit}
        className="w-full py-2.5 rounded-full font-black uppercase tracking-wide disabled:opacity-40"
        style={{ background: PB.orange, color: PB.navyDeep }}
      >
        {step === "signing"
          ? "Check your wallet…"
          : step === "confirming"
          ? "Confirming…"
          : step === "crediting"
          ? "Crediting…"
          : "Deposit"}
      </button>

      {status && <p style={{ color: step === "done" ? PB.gold : PB.ink }}>{status}</p>}
      {error && <p className="text-red-400">{error}</p>}

      <p className="pt-2 border-t leading-relaxed" style={{ color: PB.ink, borderColor: `${PB.gold}22` }}>
        <strong className="text-amber-400">Read this first.</strong> Your PROBETS balance is ETH. ETH and WETH are
        credited once the transfer has 5 confirmations. Any other token — USDG or a token launched here — is converted to ETH first,
        and you are credited exactly what the conversion returns. Deposits are held in an ordinary wallet the platform
        controls, not in a smart contract: your balance is a record PROBETS keeps, and paying it out depends on
        PROBETS being solvent and able to. Only deposit what you would be willing to lose entirely if that wallet were
        compromised. Launched tokens need at least {fmtUsd(config.minLiquidityUsd, 0)} of liquidity and one deposit
        can&rsquo;t exceed {config.maxPoolSharePct}% of their pool.
      </p>
    </div>
  );
}
