// frontend/components/admin/CtoPanel.tsx — one-way community takeover (CTO) of a
// rugged or abandoned project.
//
// THREE STEPS, IN THIS ORDER, AND THE RECORDING IS LAST ON PURPOSE:
//   1. Deploy a staking pool for the token (skipped if it already has one).
//   2. Point the locked LP position's fees at that pool.
//   3. Record the takeover: sign the reason, replace the public info, flip the
//      launch's fee mode to stakers and stamp cto_at.
// Steps 1 and 2 are on-chain transactions from the admin's wallet (LaunchFactory
// is onlyOwner and owns FeeLocker). Step 3 is off-chain bookkeeping, and
// /api/admin/cto re-reads the chain before it writes anything, so recording is
// refused until the chain already agrees that the fees go to the pool. Doing it
// last means a half-finished takeover never shows a CTO tag on a project whose
// fees still flow to the rugger, and it means every step's state below is
// derived from the chain, so a reload resumes at the first incomplete step.
//
// SAFETY: position ids are only unique within one factory generation, so a
// launch's stored position_id can name ANOTHER token's position on the locker we
// read. Step 2 would then redirect that other project's fees. Before anything
// is enabled the panel reads positions(positionId) and checks its projectToken
// is this token; if not, all three steps stay disabled.
"use client";

import { useEffect, useMemo, useState } from "react";
import { useAccount, useReadContract, useSignMessage, useWaitForTransactionReceipt } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { zeroAddress } from "viem";
import { feeLockerAbi, launchFactoryAbi } from "@/config/abis";
import { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";
import { buildAdminActionPayload } from "@/lib/adminAuth";
import { CTO_REASON_MAX, CTO_REASON_MIN, positionMatchesToken } from "@/lib/cto";
import { CUSTOM_SOCIAL_PLATFORM, SOCIAL_PLATFORMS, parseExtraSocials, type ExtraSocial, type SocialPlatformId } from "@/lib/socialPlatforms";

const inputCls = "w-full bg-transparent border border-line rounded px-2 py-1.5 text-xs";

function TxLine({ hash, explorerUrl }: { hash: string; explorerUrl: string }) {
  return (
    <a href={`${explorerUrl}/tx/${hash}`} target="_blank" rel="noreferrer" className="text-[11px] font-mono text-muted underline break-all">
      tx {hash.slice(0, 10)}…{hash.slice(-6)} ↗
    </a>
  );
}

function StepRow({ n, title, done, children }: { n: number; title: string; done: boolean; children?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <span
        className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[10px] font-bold ${
          done ? "border-green/50 text-green bg-green/10" : "border-line text-muted"
        }`}
      >
        {done ? "✓" : n}
      </span>
      <div className="min-w-0 space-y-1">
        <div className={`text-xs font-bold ${done ? "text-green" : "text-cream"}`}>{title}</div>
        {children}
      </div>
    </div>
  );
}

export function CtoPanel({
  chain,
  tokenAddress,
  poolAddress,
  positionId,
  ctoAt,
  onDone,
}: {
  chain: ChainUiConfig;
  tokenAddress: `0x${string}`;
  /** The Uniswap pool (launches.pool_address) — what deployRewardTargetFor takes. */
  poolAddress: `0x${string}` | undefined;
  positionId: number | string | undefined;
  ctoAt: string | null | undefined;
  onDone: (ctoAt: string) => void;
}) {
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const { writeContractAsync, isPending } = useWriteContractOnChain();
  const [txHash, setTxHash] = useState<`0x${string}` | undefined>();
  const [txStep, setTxStep] = useState<1 | 2 | null>(null);
  const { isLoading: waiting, data: receipt, error: receiptError } = useWaitForTransactionReceipt({ hash: txHash });
  // Latched once step 1's transaction has been mined successfully, until
  // stakingPoolOf reads non-zero. Without it a lagging read right after the
  // receipt shows step 1 as undone, and a second click would deploy a second
  // pool and orphan the first.
  const [step1Mined, setStep1Mined] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);

  // The form. Prefilled from the project's current public info so the admin
  // edits what is there instead of retyping it; the recorded values replace it.
  const [reason, setReason] = useState("");
  const [description, setDescription] = useState("");
  const [website, setWebsite] = useState("");
  const [twitter, setTwitter] = useState("");
  const [telegram, setTelegram] = useState("");
  const [discord, setDiscord] = useState("");
  const [extra, setExtra] = useState<ExtraSocial[]>([]);
  // The replacement info starts from what is public now. Until that read has
  // succeeded the form is locked and step 3 is off: recording from blank
  // fields would wipe the project's description and links.
  const [prefillState, setPrefillState] = useState<"loading" | "ok" | "error">("loading");
  const [prefillTry, setPrefillTry] = useState(0);
  const prefilled = prefillState === "ok";

  useEffect(() => {
    if (ctoAt) return;
    let cancelled = false;
    setPrefillState("loading");
    (async () => {
      // Scoped to this chain: the same address can exist on two chains, and an
      // unscoped read would then match two rows and error out of maybeSingle.
      const { data: chainRow, error: chainError } = await supabase.from("chains").select("id").eq("slug", chain.slug).maybeSingle();
      if (cancelled) return;
      if (chainError || !chainRow) {
        setPrefillState("error");
        return;
      }
      const { data, error: readError } = await supabase
        .from("launch_metadata")
        .select("description, website_url, twitter_url, telegram_url, discord_url, extra_socials")
        .eq("chain_id", chainRow.id)
        // ilike: the stored address is checksummed, the prop may not be.
        .ilike("token_address", tokenAddress)
        .maybeSingle();
      if (cancelled) return;
      if (readError) {
        setPrefillState("error");
        return;
      }
      if (data) {
        setDescription(data.description ?? "");
        setWebsite(data.website_url ?? "");
        setTwitter(data.twitter_url ?? "");
        setTelegram(data.telegram_url ?? "");
        setDiscord(data.discord_url ?? "");
        setExtra(parseExtraSocials(data.extra_socials));
      }
      setPrefillState("ok");
    })();
    return () => {
      cancelled = true;
    };
  }, [ctoAt, tokenAddress, chain.slug, prefillTry]);

  // ---- on-chain state ----
  const { data: stakingPoolRaw, refetch: refetchPool, isError: poolReadFailed } = useReadContract({
    address: chain.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "stakingPoolOf",
    args: [tokenAddress],
    chainId: chain.chainId,
    query: { enabled: !ctoAt },
  });
  // The locker this factory generation owns, not chain.feeLockerAddress: the
  // position the transactions touch is the one on the locker the factory
  // controls.
  const { data: feeLockerRaw, isError: lockerReadFailed } = useReadContract({
    address: chain.factoryAddress,
    abi: launchFactoryAbi,
    functionName: "feeLocker",
    chainId: chain.chainId,
    query: { enabled: !ctoAt },
  });
  const feeLocker = feeLockerRaw as `0x${string}` | undefined;
  const { data: positionRaw, refetch: refetchPosition, isError: positionReadFailed } = useReadContract({
    address: feeLocker,
    abi: feeLockerAbi,
    functionName: "positions",
    args: positionId !== undefined && positionId !== null ? [BigInt(positionId)] : undefined,
    chainId: chain.chainId,
    query: { enabled: !ctoAt && Boolean(feeLocker) && positionId !== undefined && positionId !== null },
  });

  const stakingPool = stakingPoolRaw as `0x${string}` | undefined;
  const hasPool = Boolean(stakingPool && stakingPool.toLowerCase() !== zeroAddress);
  const position = positionRaw as readonly unknown[] | undefined;
  const positionToken = position ? String(position[1]) : undefined;
  const target = position ? String(position[3]) : undefined;
  const positionLoaded = position !== undefined;
  // Everything below is gated on this: a position that is not this token's must
  // never be repointed (see the SAFETY note at the top).
  const positionOk = positionLoaded && positionToken !== undefined && positionMatchesToken(positionToken, tokenAddress);
  // A zero projectToken means FeeLocker has no position under this id at all,
  // which is a different problem from the id naming another token's position.
  const positionMissing = positionLoaded && positionToken?.toLowerCase() === zeroAddress;
  const positionMismatch = positionLoaded && !positionOk && !positionMissing;

  const step1Done = hasPool;
  // Step 1's button stays off after its tx is mined until the pool is visible.
  const step1Latched = step1Mined && !hasPool;
  const step2Done = hasPool && Boolean(target) && target!.toLowerCase() === stakingPool!.toLowerCase();

  const reasonTrimmed = reason.trim();
  const reasonOk = reasonTrimmed.length >= CTO_REASON_MIN && reasonTrimmed.length <= CTO_REASON_MAX;

  // Once a transaction is mined, refetch and clear it so the next step starts
  // clean. A receipt with status "reverted" is a failure, not progress: the
  // chain did not change, so say so instead of silently refreshing.
  useEffect(() => {
    if (!receipt) return;
    if (receipt.status === "reverted") {
      setError("The transaction reverted on-chain. Nothing changed.");
    } else if (txStep === 1) {
      setStep1Mined(true);
    }
    refetchPool();
    refetchPosition();
    setTxHash(undefined);
    setTxStep(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receipt]);

  useEffect(() => {
    if (!receiptError) return;
    setError((receiptError as any)?.shortMessage ?? receiptError.message ?? "Could not confirm the transaction");
    setTxHash(undefined);
    setTxStep(null);
  }, [receiptError]);

  const busy = isPending || waiting || recording;
  const chainReady = positionOk && positionId !== undefined && positionId !== null;
  const formLocked = !prefilled;

  async function sendTx(step: 1 | 2, fn: () => Promise<`0x${string}`>) {
    setError(null);
    // Set before the wallet prompt so that step's button shows "Confirm…".
    setTxStep(step);
    try {
      setTxHash(await fn());
    } catch (err: any) {
      setTxStep(null);
      setError(err?.shortMessage ?? err?.message ?? "Transaction failed");
    }
  }

  async function record() {
    if (!address) {
      setError("Connect the admin wallet first.");
      return;
    }
    setError(null);
    setRecording(true);
    try {
      // The server verifies the signature against the reason exactly as sent,
      // then trims it — so sign and send the same trimmed string.
      const sentReason = reason.trim();
      const timestamp = Date.now();
      const signature = await signMessageAsync({
        message: buildAdminActionPayload({ kind: "cto", token: tokenAddress, reason: sentReason }, timestamp),
      });
      const res = await fetch("/api/admin/cto", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          wallet: address,
          signature,
          timestamp,
          chainId: chain.chainId,
          token: tokenAddress,
          reason: sentReason,
          metadata: {
            description,
            website_url: website,
            twitter_url: twitter,
            telegram_url: telegram,
            discord_url: discord,
            extra_socials: extra,
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ctoAt) throw new Error(data?.error ?? "Could not record the takeover");
      onDone(String(data.ctoAt));
    } catch (err: any) {
      setError(err?.shortMessage ?? err?.message ?? "Could not record the takeover");
    } finally {
      setRecording(false);
    }
  }

  const extraRows = useMemo(() => extra.map((row, index) => ({ row, index })), [extra]);

  if (ctoAt) {
    return (
      <div className="border border-gold/40 bg-gold/[0.06] rounded-lg p-3 text-xs text-gold-lite">
        Community takeover recorded on {new Date(ctoAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}.
        Fees go to stakers for good.
      </div>
    );
  }

  return (
    <div className="border border-line rounded-lg p-3 space-y-3">
      <div>
        <div className="text-xs text-muted uppercase tracking-wide font-bold">Community takeover (CTO)</div>
        <p className="text-[11px] text-muted leading-relaxed mt-1">
          For a rugged or abandoned project. Its trading fees go to stakers for good, and the community&rsquo;s links replace
          the creator&rsquo;s. This can&rsquo;t be undone. Fees already collected into the creator&rsquo;s vault before the takeover remain claimable by them.
        </p>
      </div>

      {positionId === undefined || positionId === null ? (
        <p className="text-[11px] text-red-400">This launch has no recorded position — handle this takeover manually.</p>
      ) : lockerReadFailed ? (
        <p className="text-[11px] text-red-400">Could not read the FeeLocker address from the factory. Check the connection and reload.</p>
      ) : positionReadFailed ? (
        <p className="text-[11px] text-red-400">Could not read this launch&rsquo;s locked position. Check the connection and reload.</p>
      ) : positionMissing ? (
        <p className="text-[11px] text-red-400">No locked position found for this launch — handle this takeover manually.</p>
      ) : positionMismatch ? (
        <p className="text-[11px] text-red-400">This launch&rsquo;s position belongs to a different token — handle this takeover manually.</p>
      ) : null}
      {poolReadFailed && <p className="text-[11px] text-red-400">Could not read this token&rsquo;s staking pool from the factory.</p>}
      {!poolAddress && !step1Done && (
        <p className="text-[11px] text-red-400">This launch has no pool address recorded, so a staking pool can&rsquo;t be deployed — handle this takeover manually.</p>
      )}
      {prefillState === "error" && (
        <p className="text-[11px] text-red-400">
          Could not load the project&rsquo;s current info, so the form is locked rather than risk recording blank fields.{" "}
          <button type="button" onClick={() => setPrefillTry((n) => n + 1)} className="underline">
            Retry
          </button>
        </p>
      )}

      {/* The public replacement info and the reason. */}
      <div className="space-y-2">
        <div>
          <label className="text-[11px] text-muted block mb-1">Reason (public)</label>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            disabled={formLocked}
            rows={2}
            placeholder="Why the community is taking this project over"
            className={inputCls}
          />
          <div className={`text-[10px] text-right ${reasonTrimmed.length > CTO_REASON_MAX ? "text-red-400" : "text-muted"}`}>
            {reasonTrimmed.length} / {CTO_REASON_MAX} (min {CTO_REASON_MIN})
          </div>
        </div>
        <div>
          <label className="text-[11px] text-muted block mb-1">Description</label>
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} disabled={formLocked} rows={3} className={inputCls} />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div>
            <label className="text-[11px] text-muted block mb-1">Website</label>
            <input value={website} onChange={(e) => setWebsite(e.target.value)} disabled={formLocked} className={inputCls} />
          </div>
          <div>
            <label className="text-[11px] text-muted block mb-1">X (Twitter)</label>
            <input value={twitter} onChange={(e) => setTwitter(e.target.value)} disabled={formLocked} className={inputCls} />
          </div>
          <div>
            <label className="text-[11px] text-muted block mb-1">Telegram</label>
            <input value={telegram} onChange={(e) => setTelegram(e.target.value)} disabled={formLocked} className={inputCls} />
          </div>
          <div>
            <label className="text-[11px] text-muted block mb-1">Discord</label>
            <input value={discord} onChange={(e) => setDiscord(e.target.value)} disabled={formLocked} className={inputCls} />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-[11px] text-muted block">Extra links</label>
          {extraRows.map(({ row, index }) =>
            row.platform === CUSTOM_SOCIAL_PLATFORM ? (
              // Custom platforms need a label and icon picker, which this
              // panel does not offer — existing ones are kept as they are and
              // can only be removed.
              <div key={index} className="flex items-center gap-2 text-[11px] text-muted">
                <span className="font-bold text-cream">{row.label}</span>
                <span className="font-mono truncate min-w-0">{row.url}</span>
                <button type="button" onClick={() => setExtra((prev) => prev.filter((_, i) => i !== index))} className="text-red-400 hover:underline shrink-0">
                  Remove
                </button>
              </div>
            ) : (
              <div key={index} className="flex items-center gap-2">
                <select
                  value={row.platform}
                  onChange={(e) =>
                    setExtra((prev) => prev.map((r, i) => (i === index ? { ...r, platform: e.target.value as SocialPlatformId } : r)))
                  }
                  disabled={formLocked}
                  className="bg-black/30 border border-line rounded px-1.5 py-1.5 text-xs shrink-0"
                >
                  {SOCIAL_PLATFORMS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <input
                  value={row.url}
                  onChange={(e) => setExtra((prev) => prev.map((r, i) => (i === index ? { ...r, url: e.target.value } : r)))}
                  placeholder="https://"
                  disabled={formLocked}
                  className={`${inputCls} min-w-0`}
                />
                <button type="button" onClick={() => setExtra((prev) => prev.filter((_, i) => i !== index))} className="text-[11px] text-red-400 hover:underline shrink-0">
                  Remove
                </button>
              </div>
            )
          )}
          <button
            type="button"
            onClick={() => setExtra((prev) => [...prev, { platform: SOCIAL_PLATFORMS[0].id, url: "" }])}
            disabled={formLocked}
            className="text-[11px] text-ignite hover:underline disabled:opacity-40"
          >
            + Add a link
          </button>
        </div>
        {prefillState === "loading" && <p className="text-[10px] text-muted">Loading the current info…</p>}
      </div>

      {/* The three steps. Done-ness comes from the chain, so it survives a reload. */}
      <div className="space-y-3 border-t border-line pt-3">
        <StepRow n={1} title="Deploy the staking pool" done={step1Done}>
          {!step1Done && (
            <button
              // deployRewardTargetFor has no guard against an existing pool, so
              // a click while the pool read failed or has not answered would
              // deploy a second one and orphan the first with its stakers.
              disabled={busy || !chainReady || !poolAddress || step1Latched || poolReadFailed || stakingPoolRaw === undefined}
              onClick={() =>
                sendTx(1, () =>
                  writeContractAsync({
                    address: chain.factoryAddress,
                    abi: launchFactoryAbi,
                    functionName: "deployRewardTargetFor",
                    args: [tokenAddress, poolAddress!, BigInt(positionId!), false, zeroAddress],
                    chainId: chain.chainId,
                  })
                )
              }
              className="text-[11px] font-bold text-ignite hover:underline disabled:opacity-40"
            >
              {busy && txStep === 1 ? "Confirm…" : "Deploy staking pool"}
            </button>
          )}
          {step1Latched && (
            <p className="text-[11px] text-muted">
              Deployed — waiting for the chain to report the new pool.{" "}
              <button type="button" onClick={() => refetchPool()} className="underline">
                Refresh
              </button>
            </p>
          )}
          {txHash && txStep === 1 && <div><TxLine hash={txHash} explorerUrl={chain.explorerUrl} /></div>}
        </StepRow>

        <StepRow n={2} title="Point the fees at it" done={step2Done}>
          {!step2Done && (
            <button
              disabled={busy || !chainReady || !step1Done}
              onClick={() =>
                sendTx(2, () =>
                  writeContractAsync({
                    address: chain.factoryAddress,
                    abi: launchFactoryAbi,
                    functionName: "setPositionRewardTarget",
                    args: [BigInt(positionId!), stakingPool!],
                    chainId: chain.chainId,
                  })
                )
              }
              className="text-[11px] font-bold text-ignite hover:underline disabled:opacity-40"
              title={step1Done ? undefined : "Deploy the staking pool first"}
            >
              {busy && txStep === 2 ? "Confirm…" : "Point the fees at the staking pool"}
            </button>
          )}
          {txHash && txStep === 2 && <div><TxLine hash={txHash} explorerUrl={chain.explorerUrl} /></div>}
        </StepRow>

        <StepRow n={3} title="Record the takeover" done={false}>
          <button
            disabled={busy || !chainReady || !step1Done || !step2Done || !reasonOk || !prefilled}
            onClick={record}
            className="text-[11px] font-bold text-gold-lite hover:underline disabled:opacity-40"
            title={reasonOk ? undefined : `The reason needs ${CTO_REASON_MIN} to ${CTO_REASON_MAX} characters`}
          >
            {recording ? "Signing…" : "Sign and record the takeover"}
          </button>
        </StepRow>
      </div>

      {error && <p className="text-[11px] text-red-400">{error}</p>}
    </div>
  );
}
