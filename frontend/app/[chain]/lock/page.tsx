"use client";

// lock.ignition-x.com — TokenLocker's frontend. Two sections: create a
// new lock (token + amount + unlock date, auto-detects an Ignition X
// launch's own staking pool so the lock earns yield while it's held), and
// "My locks" (claim/withdraw once unlockTime passes). See
// contracts/TokenLocker.sol for the actual mechanics — this page never
// computes rewards itself, it only ever reads previewUnlock()/pendingRewards
// on-chain.
import { useEffect, useMemo, useState } from "react";
import { notFound, useParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock as LockIcon, Clock, CheckCircle2, ChevronDown } from "lucide-react";
import { formatUnits, parseUnits } from "viem";
import { useAccount, usePublicClient, useReadContract, useReadContracts, useWaitForTransactionReceipt } from "wagmi";
import { useWriteContractOnChain } from "@/hooks/useWriteOnChain";
import { getChainConfig } from "@/config/chains";
import { erc20Abi, tokenLockerAbi } from "@/config/abis";
import { v2Abis } from "@/config/v2.generated";
import { getLaunches } from "@/lib/api";
import { getChainDbId, getLocksForOwner, getLocksForToken, getRecentLocks, getStakingPoolForToken, TokenLockRow } from "@/lib/tokenLockerApi";
import { lockKey, locksFromReceipt, mergeOwnLocks } from "@/lib/ownLocks";
import { formatTokenAmount } from "@/lib/format";
import { lockerTxProblem, RECEIPT_TIMEOUT_MS } from "@/lib/lockerErrors";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";
import { NFTLockPanel } from "@/components/lock/NFTLockPanel";
import { V2LockActions } from "@/components/lock/V2LockActions";

// Form-control styling, shared by every field on this page so the picker and
// the address box next to it read as one control rather than two.
//
// The `[&>option]` part is the bit that matters and the bit that is easy to
// miss: a <select> with a transparent background still renders its OPEN list
// using the operating system's own colours, so on this dark theme the closed
// control looked right and the dropdown flashed white. Chrome only takes the
// option colours from the <option> elements themselves, never inherited from
// the select, which is why they are set on both.
// An amount for display. Never guesses the decimals: a 6-decimal token (USDG) would show 1e12x too big until its
// metadata loads, so it shows a neutral placeholder instead (same as V2LockActions).
const showAmount = (raw: bigint, decimals: number | undefined) => (decimals === undefined ? "…" : formatTokenAmount(raw, decimals));

const FIELD_CLASS =
  "w-full bg-bg/70 border border-line rounded-lg px-2 py-1.5 text-sm text-cream outline-none focus:border-silver transition-colors";
const SELECT_CLASS = `${FIELD_CLASS} mb-2 [&>option]:bg-panel [&>option]:text-cream`;
const OPTION_CLASS = "bg-panel text-cream";

function nowLocalDatetimeString(hoursAhead: number): string {
  const d = new Date(Date.now() + hoursAhead * 3600_000);
  d.setSeconds(0, 0);
  // toISOString is UTC; strip to the minute and let <input type="datetime-local"> treat it as local — good enough for a default suggestion.
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export default function LockPage() {
  const params = useParams<{ chain: string }>();
  const chainConfig = getChainConfig(params.chain);
  if (!chainConfig) return notFound();

  const { address: sender } = useAccount();
  const lockerV1 = chainConfig.tokenLockerAddress;
  const lockerV2 = chainConfig.tokenLockerV2Address;
  // New locks go to V2 once it is configured; until then the page keeps using V1 exactly as today. Existing locks
  // are managed on whichever locker holds them (see LockRow).
  const lockerAddress = lockerV2 ?? lockerV1;
  const lockerAbi = (lockerV2 ? v2Abis.tokenLockerV2 : tokenLockerAbi) as typeof tokenLockerAbi;

  const lockFeeQuery = useReadContract({
    address: lockerAddress,
    abi: lockerAbi,
    functionName: "LOCK_FEE",
    chainId: chainConfig.chainId,
    query: { enabled: Boolean(lockerAddress) },
  });
  const lockFee = (lockFeeQuery.data as bigint | undefined) ?? 0n;

  // Launched tokens already on this chain's launchpad — offered as an
  // easy-access dropdown wherever a token address is needed (create-lock
  // form, public search). Anything not in this list can still be locked
  // or searched by pasting its contract address directly.
  const launchesQuery = useQuery({
    queryKey: ["launchesForLockDropdown", chainConfig.slug],
    queryFn: () => getLaunches(chainConfig, 200),
    staleTime: 60_000,
  });
  const launchOptions = (launchesQuery.data ?? []).map((l) => ({ address: l.token_address, label: `${l.name} ($${l.symbol})` }));

  // --- Create-a-lock form ---
  const [tokenAddress, setTokenAddress] = useState("");
  const [amountStr, setAmountStr] = useState("");
  const [unlockAt, setUnlockAt] = useState(() => nowLocalDatetimeString(24 * 30)); // default suggestion: 30 days out
  const [createError, setCreateError] = useState<string | null>(null);
  const [submittedHash, setSubmittedHash] = useState<`0x${string}` | undefined>();
  // Where the approve and lock flows are, so the button says what is actually happening.
  const [approveStage, setApproveStage] = useState<"idle" | "wallet" | "mining">("idle");
  const [lockStage, setLockStage] = useState<"idle" | "checking" | "wallet" | "mining">("idle");

  // Vesting: off = one cliff lock (the original behaviour), on = N equal
  // tranches maturing `intervalDays` apart, created in a single tx for one
  // flat fee via lockVesting(). `unlockAt` doubles as the FIRST tranche's
  // date in vesting mode.
  // Tokens vs LP position NFTs — TokenLocker handles both, this just picks
  // which form to show.
  const [lockKind, setLockKind] = useState<"token" | "lp">("token");

  const [vesting, setVesting] = useState(false);
  const [tranches, setTranches] = useState(10);
  const [intervalDays, setIntervalDays] = useState(30);

  const tokenLooksValid = /^0x[a-fA-F0-9]{40}$/.test(tokenAddress.trim());
  const normalizedToken = tokenLooksValid ? (tokenAddress.trim() as `0x${string}`) : undefined;

  const tokenInfoQuery = useReadContracts({
    contracts: normalizedToken
      ? [
          { address: normalizedToken, abi: erc20Abi, functionName: "symbol", chainId: chainConfig.chainId },
          { address: normalizedToken, abi: erc20Abi, functionName: "decimals", chainId: chainConfig.chainId },
          { address: normalizedToken, abi: erc20Abi, functionName: "balanceOf", args: sender ? [sender] : undefined, chainId: chainConfig.chainId },
          { address: normalizedToken, abi: erc20Abi, functionName: "allowance", args: sender && lockerAddress ? [sender, lockerAddress] : undefined, chainId: chainConfig.chainId },
        ]
      : [],
    query: { enabled: Boolean(normalizedToken) },
  });
  const tokenSymbol = (tokenInfoQuery.data?.[0]?.result as string | undefined) ?? "";
  // Undefined until the token's decimals are read: never guessed, since the amount typed is parsed with them.
  const tokenDecimals = tokenInfoQuery.data?.[1]?.result as number | undefined;
  const walletBalance = (tokenInfoQuery.data?.[2]?.result as bigint | undefined) ?? 0n;
  const allowance = (tokenInfoQuery.data?.[3]?.result as bigint | undefined) ?? 0n;
  const tokenIsValidErc20 = tokenInfoQuery.isSuccess && tokenInfoQuery.data?.[0]?.status === "success";

  // Auto-detects an Ignition X launch's own staking pool for this token —
  // null means "not a launch we know about" (or lookup still pending),
  // which just means the lock will hold the balance instead of staking it.
  const stakingPoolQuery = useQuery({
    queryKey: ["stakingPoolForToken", chainConfig.slug, normalizedToken],
    queryFn: () => getStakingPoolForToken(chainConfig, normalizedToken!),
    enabled: Boolean(normalizedToken),
  });
  const detectedStakingPool = stakingPoolQuery.data?.pool ?? null;
  const poolKind = stakingPoolQuery.data?.kind ?? "unknown";
  // Whether a lock made now would earn yield: a V1 token's pool on either locker, a V2 token's pool only on V2.
  const earnsYield = Boolean(detectedStakingPool) && (poolKind !== "v2" || Boolean(lockerV2));

  const amount = useMemo(() => {
    try {
      return amountStr.trim() && tokenDecimals !== undefined ? parseUnits(amountStr.trim(), tokenDecimals) : 0n;
    } catch {
      return 0n;
    }
  }, [amountStr, tokenDecimals]);

  const unlockTimestamp = useMemo(() => {
    const ms = new Date(unlockAt).getTime();
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
  }, [unlockAt]);

  const exceedsBalance = amount > walletBalance;
  const unlockInPast = unlockTimestamp <= Math.floor(Date.now() / 1000);
  const needsApproval = amount > 0n && !exceedsBalance && allowance < amount;

  const canSubmit =
    Boolean(sender) && Boolean(lockerAddress) && lockFeeQuery.isSuccess && tokenIsValidErc20 && tokenDecimals !== undefined && amount > 0n && !exceedsBalance && !unlockInPast && !submittedHash;

  const { writeContractAsync: writeApprove } = useWriteContractOnChain();
  const { writeContractAsync: writeLock } = useWriteContractOnChain();
  // Receipts are awaited on THIS chain explicitly, with a time limit, so a transaction the wallet never
  // broadcast (or one on another network) ends in a message instead of a button that spins forever.
  const publicClient = usePublicClient({ chainId: chainConfig.chainId });
  const queryClient = useQueryClient();
  // Both the receipt limit and the locker error wording live in lib/lockerErrors.ts, shared with the V2 rows.
  const txProblem = lockerTxProblem;

  async function handleApprove() {
    if (!normalizedToken || !lockerAddress || !publicClient) return;
    setCreateError(null);
    setApproveStage("wallet");
    try {
      const hash = await writeApprove({ address: normalizedToken, abi: erc20Abi, functionName: "approve", args: [lockerAddress, amount], chainId: chainConfig!.chainId });
      // Re-reading the allowance before the approval is mined still shows the old one, which kept the Approve
      // button up and invited a second approval. Wait for it first.
      setApproveStage("mining");
      const r = await publicClient.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
      if (r.status !== "success") throw new Error("The approval reverted on chain.");
      await tokenInfoQuery.refetch();
    } catch (err: any) {
      setCreateError(txProblem(err, "approval"));
    } finally {
      setApproveStage("idle");
    }
  }

  async function handleLock() {
    if (!normalizedToken || !lockerAddress || !canSubmit || !publicClient || !sender) return;
    setCreateError(null);
    setLockStage("checking");
    try {
      const ZERO = "0x0000000000000000000000000000000000000000" as const;
      // V1 finds nothing by itself and is handed the V1 staking pool; V2 finds a V1 token's pool itself (zero) and is
      // handed a V2 token's StakingPoolV2. Anything else is a plain hold.
      const v2Pool = poolKind === "v2" ? (detectedStakingPool as `0x${string}` | null) ?? ZERO : ZERO;
      const pool = lockerV2 ? v2Pool : poolKind === "v2" ? ZERO : (detectedStakingPool as `0x${string}` | null) ?? ZERO;
      const request = vesting
        ? ({
            address: lockerAddress,
            abi: lockerAbi,
            functionName: "lockVesting",
            args: [normalizedToken, amount, BigInt(unlockTimestamp), BigInt(intervalDays * 86400), BigInt(tranches), pool],
            value: lockFee,
            chainId: chainConfig!.chainId,
          } as const)
        : ({
            address: lockerAddress,
            abi: lockerAbi,
            functionName: "lock",
            args: [normalizedToken, amount, BigInt(unlockTimestamp), pool],
            value: lockFee,
            chainId: chainConfig!.chainId,
          } as const);
      // Simulated before the wallet opens: a lock the locker would refuse is explained here, not after gas.
      await publicClient.simulateContract({ ...(request as any), account: sender });
      setLockStage("wallet");
      const hash = await writeLock(request as any);
      setSubmittedHash(hash);
      setLockStage("mining");
      const r = await publicClient.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
      if (r.status !== "success") throw new Error("The lock reverted on chain.");
      // Listed under "My locks" now, from the receipt's own Locked events, rather than when the indexer gets to it.
      // The rows carry the chain's database id, as the indexed ones will (one cached read per chain).
      const chainDbId = await queryClient
        .ensureQueryData({ queryKey: ["chainDbId", chainConfig!.slug], queryFn: () => getChainDbId(chainConfig!), staleTime: Infinity })
        .catch(() => null);
      const created = locksFromReceipt(r, { locker: lockerAddress, abi: lockerV2 ? v2Abis.tokenLockerV2 : tokenLockerAbi, chainDbId });
      if (created.length > 0) addLockedHere(created);
      setAmountStr("");
      myLocksQuery.refetch();
      tokenInfoQuery.refetch();
    } catch (err: any) {
      setCreateError(txProblem(err, "lock"));
    } finally {
      setSubmittedHash(undefined);
      setLockStage("idle");
    }
  }

  // --- My locks ---
  const myLocksQuery = useQuery({
    queryKey: ["myTokenLocks", chainConfig.slug, sender],
    queryFn: () => getLocksForOwner(chainConfig, sender!),
    enabled: Boolean(sender),
    refetchInterval: 15000,
  });
  // Locks unlocked from this page: shown as withdrawn the moment the receipt confirms. The rows come from the
  // indexer, which runs a minute or two behind the chain, so without this an unlocked lock would linger.
  // Both overlays are kept per chain (the same locker address and lock id can exist on two chains), so switching
  // chains never shows one chain's locks on another.
  const chainScope = chainConfig.slug;
  const [unlockedHereAll, setUnlockedHere] = useState<Set<string>>(() => new Set());
  const unlockedHere = useMemo(
    () => new Set([...unlockedHereAll].filter((k) => k.startsWith(`${chainScope}|`)).map((k) => k.slice(chainScope.length + 1))),
    [unlockedHereAll, chainScope],
  );
  const markUnlocked = (l: TokenLockRow) => setUnlockedHere((prev) => new Set(prev).add(`${chainScope}|${lockKey(l)}`));
  // Locks created from this page, built from the lock receipt: listed at once and dropped by mergeOwnLocks as soon
  // as the query returns the same (locker, lock_id), so a lock is never shown twice. Only the wallet that made
  // them sees them (mergeOwnLocks filters by owner).
  const [lockedHereByChain, setLockedHereByChain] = useState<Record<string, TokenLockRow[]>>({});
  const lockedHere = useMemo(() => lockedHereByChain[chainScope] ?? [], [lockedHereByChain, chainScope]);
  const addLockedHere = (rows: TokenLockRow[]) =>
    setLockedHereByChain((prev) => ({ ...prev, [chainScope]: [...(prev[chainScope] ?? []), ...rows] }));
  const myLocks = useMemo(
    () =>
      mergeOwnLocks(myLocksQuery.data ?? [], lockedHere, sender).map((l) =>
        unlockedHere.has(lockKey(l)) ? { ...l, withdrawn: true } : l,
      ),
    [myLocksQuery.data, lockedHere, sender, unlockedHere],
  );
  // A lock is archived once withdrawn; a vesting schedule once every part is. A schedule with parts still
  // locked stays active, its withdrawn parts listed inside it.
  const [showArchived, setShowArchived] = useState(false);
  const myGroups = useMemo(() => groupLocks(myLocks), [myLocks]);
  const myActiveGroups = myGroups.filter((g) => g.locks.some((l) => !l.withdrawn));
  const myArchivedGroups = myGroups.filter((g) => g.locks.every((l) => l.withdrawn));
  const renderMyGroup = (group: LockGroup) =>
    group.scheduleId ? (
      <ScheduleGroup
        key={`s${group.key}`}
        chain={chainConfig!}
        locks={group.locks}
        onChanged={() => myLocksQuery.refetch()}
        onUnlocked={markUnlocked}
      />
    ) : (
      <LockRow
        key={lockKey(group.locks[0])}
        chain={chainConfig!}
        lock={group.locks[0]}
        onChanged={() => myLocksQuery.refetch()}
        onUnlocked={markUnlocked}
      />
    );

  // --- Public "All locks" browse — no wallet needed. Lets anyone verify a
  // project's tokens are actually locked, same transparency role the
  // "LP Locked" badge plays for bonding-curve liquidity elsewhere.
  const [browseTokenAddress, setBrowseTokenAddress] = useState("");
  const browseTokenLooksValid = /^0x[a-fA-F0-9]{40}$/.test(browseTokenAddress.trim());
  const allLocksQuery = useQuery({
    queryKey: ["allTokenLocks", chainConfig.slug, browseTokenLooksValid ? browseTokenAddress.trim() : null],
    queryFn: () =>
      browseTokenLooksValid ? getLocksForToken(chainConfig, browseTokenAddress.trim()) : getRecentLocks(chainConfig),
    refetchInterval: 30000,
  });
  // The connected wallet's own locks are already under "My locks", so they are not repeated here.
  const publicLocks = useMemo(
    () =>
      (allLocksQuery.data ?? []).filter(
        (l) => !l.withdrawn && (!sender || l.owner.toLowerCase() !== sender.toLowerCase()),
      ),
    [allLocksQuery.data, sender],
  );

  if (!lockerAddress) {
    return (
      <PageChrome>
        <Nav activeChainSlug={chainConfig.slug} />
        <main className="max-w-2xl mx-auto px-4 pt-28 pb-16 text-center">
          <p className="text-muted text-sm">The Token Locker isn&rsquo;t deployed on {chainConfig.name} yet.</p>
        </main>
      </PageChrome>
    );
  }

  return (
    <PageChrome>
      <Nav activeChainSlug={chainConfig.slug} />
      <main className="max-w-2xl mx-auto px-4 pt-28 pb-16 space-y-6">
        <div className="text-center">
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-ignite mb-2">Utilities</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98] inline-flex items-center gap-2">
            <LockIcon size={28} className="text-gold" /> Token Locker
          </h1>
          <p className="text-muted text-sm mt-2">
            Lock any token for a chosen duration. If it&rsquo;s an Ignition X launch with a staking pool, the locked
            balance earns yield the whole time — 10% of the yield only (never your principal) goes to the platform
            when you unlock.
          </p>
        </div>

        {!sender ? (
          <Panel>
            <div className="flex flex-col items-center gap-3 py-2">
              <p className="text-sm text-amber-400 text-center">Connect your wallet to create or manage locks.</p>
              <ConnectWalletButton size="lg" />
            </div>
          </Panel>
        ) : (
          <>
            <div className="flex gap-2 text-sm">
              <button
                type="button"
                onClick={() => setLockKind("token")}
                className={`px-3 py-1.5 rounded-full border font-bold ${lockKind === "token" ? "border-silver text-chrome bg-white/[0.06]" : "border-line text-muted hover:text-cream"}`}
              >
                Tokens
              </button>
              <button
                type="button"
                onClick={() => setLockKind("lp")}
                className={`px-3 py-1.5 rounded-full border font-bold ${lockKind === "lp" ? "border-silver text-chrome bg-white/[0.06]" : "border-line text-muted hover:text-cream"}`}
              >
                LP positions
              </button>
            </div>

            {lockKind === "lp" && <NFTLockPanel chain={chainConfig} lockerAddress={lockerAddress} lockFee={lockFee} />}

            {lockKind === "token" && (
            <>
            <Panel className="space-y-4">
              <h2 className="font-display font-bold uppercase text-lg">Create a lock</h2>
              <div>
                <label className="text-xs text-muted block mb-1">Token address</label>
                {launchOptions.length > 0 && (
                  <select
                    value=""
                    onChange={(e) => {
                      if (e.target.value) setTokenAddress(e.target.value);
                    }}
                    className={SELECT_CLASS}
                  >
                    <option value="" className={OPTION_CLASS}>— Choose a launched token —</option>
                    {launchOptions.map((o) => (
                      <option key={o.address} value={o.address} className={OPTION_CLASS}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                )}
                <input
                  value={tokenAddress}
                  onChange={(e) => setTokenAddress(e.target.value)}
                  placeholder="…or paste any other token's contract address (0x…)"
                  className={`${FIELD_CLASS} font-mono`}
                />
                {tokenAddress.trim() && !tokenLooksValid && <p className="text-xs text-red-400 mt-1">Not a valid address.</p>}
                {tokenLooksValid && tokenInfoQuery.isFetched && !tokenIsValidErc20 && (
                  <p className="text-xs text-red-400 mt-1">Doesn&rsquo;t look like an ERC-20 token.</p>
                )}
                {tokenIsValidErc20 && (
                  <p className="text-xs text-muted mt-1">
                    ${tokenSymbol} — balance {showAmount(walletBalance, tokenDecimals)}.{" "}
                    {poolKind === "v2" && lockerV2 ? (
                      <span className="text-green-lite">Ignition X V2 token: staked into its pool while locked — earns its pair currency ({chainConfig.nativeCurrencyLabel}, USDG, …).</span>
                    ) : poolKind !== "v2" && detectedStakingPool ? (
                      <span className="text-green-lite">Staking pool found — this lock will earn yield.</span>
                    ) : poolKind === "creator" ? (
                      <span>Creator-fee token: its fees go to the creator, not to stakers, so this lock just holds the balance (no yield).</span>
                    ) : poolKind === "v2" ? (
                      <span>Ignition X V2 token: this lock just holds the balance; stake it on its token page to earn.</span>
                    ) : (
                      <span>No staking pool found — this lock will just hold the balance.</span>
                    )}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex justify-between items-baseline mb-1">
                    <label className="text-xs text-muted">Amount</label>
                    {tokenIsValidErc20 && (
                      <button type="button" className="text-gold-lite hover:text-gold text-xs" disabled={tokenDecimals === undefined} onClick={() => tokenDecimals !== undefined && setAmountStr(formatUnits(walletBalance, tokenDecimals))}>
                        Max
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={amountStr}
                    onChange={(e) => setAmountStr(e.target.value)}
                    placeholder="0.0"
                    className="w-full bg-bg/70 border border-line rounded-lg px-2 py-1.5 text-sm text-cream outline-none focus:border-silver transition-colors font-mono"
                  />
                  {exceedsBalance && <p className="text-xs text-red-400 mt-1">Exceeds wallet balance.</p>}
                </div>
                <div>
                  <label className="text-xs text-muted block mb-1">{vesting ? "First unlock date" : "Unlock date"}</label>
                  <input
                    type="datetime-local"
                    value={unlockAt}
                    onChange={(e) => setUnlockAt(e.target.value)}
                    className="w-full bg-bg/70 border border-line rounded-lg px-2 py-1.5 text-sm text-cream outline-none focus:border-silver transition-colors"
                  />
                  {unlockInPast && <p className="text-xs text-red-400 mt-1">Must be in the future.</p>}
                </div>
              </div>

              {/* Vesting: staggered release instead of a single cliff. Still
                  one transaction and one flat fee — see lockVesting() in
                  contracts/TokenLocker.sol. */}
              <div className="border-t border-line pt-3 space-y-3">
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input type="checkbox" checked={vesting} onChange={(e) => setVesting(e.target.checked)} className="accent-silver" />
                  <span className="font-bold">Release in parts (vesting)</span>
                </label>

                {vesting ? (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs text-muted block mb-1">Number of parts</label>
                        <input
                          type="number"
                          min={2}
                          max={60}
                          value={tranches}
                          onChange={(e) => setTranches(Math.min(60, Math.max(2, Math.floor(Number(e.target.value) || 2))))}
                          className="w-full bg-bg/70 border border-line rounded-lg px-2 py-1.5 text-sm text-cream outline-none focus:border-silver transition-colors font-mono"
                        />
                      </div>
                      <div>
                        <label className="text-xs text-muted block mb-1">Days between parts</label>
                        <input
                          type="number"
                          min={1}
                          value={intervalDays}
                          onChange={(e) => setIntervalDays(Math.max(1, Math.floor(Number(e.target.value) || 1)))}
                          className="w-full bg-bg/70 border border-line rounded-lg px-2 py-1.5 text-sm text-cream outline-none focus:border-silver transition-colors font-mono"
                        />
                      </div>
                    </div>
                    <p className="text-xs text-muted">
                      {tranches > 0 && amount > 0n ? (
                        <>
                          <span className="text-ignite-lite">
                            {(100 / tranches).toFixed(tranches > 20 ? 2 : 1)}% ({showAmount(amount / BigInt(tranches), tokenDecimals)}{" "}
                            {tokenSymbol ? `$${tokenSymbol}` : "tokens"})
                          </span>{" "}
                          unlocks every {intervalDays} day{intervalDays > 1 ? "s" : ""}, first on{" "}
                          {new Date(unlockAt).toLocaleDateString()}, fully released by{" "}
                          {new Date(new Date(unlockAt).getTime() + (tranches - 1) * intervalDays * 86400_000).toLocaleDateString()}.
                        </>
                      ) : (
                        <>Enter an amount to preview the release schedule.</>
                      )}
                    </p>
                    <p className="text-xs text-muted">
                      One transaction, one {lockFeeQuery.isSuccess ? `${formatUnits(lockFee, 18)} ${chainConfig.nativeCurrencyLabel}` : ""} fee for the whole schedule
                      {earnsYield ? " — and each part keeps earning yield until its own unlock date, so later parts earn more." : "."}
                    </p>
                  </>
                ) : (
                  <p className="text-xs text-muted">
                    Everything unlocks at once on the date above. Turn this on to release it gradually instead — e.g. 10% a month.
                  </p>
                )}
              </div>

              {needsApproval ? (
                <Button variant="ghost" onClick={handleApprove} disabled={approveStage !== "idle"}>
                  {approveStage === "wallet" ? "Confirm in your wallet…" : approveStage === "mining" ? "Approving… (waiting for confirmation)" : `Approve ${tokenSymbol}`}
                </Button>
              ) : (
                <Button variant="gold" onClick={handleLock} disabled={!canSubmit || lockStage !== "idle"}>
                  {tokenIsValidErc20 && tokenDecimals === undefined
                    ? "Loading token…"
                    : lockStage === "checking"
                    ? "Checking…"
                    : lockStage === "wallet"
                    ? "Confirm in your wallet…"
                    : lockStage === "mining"
                    ? "Locking… (waiting for confirmation)"
                    : `${vesting ? `Create ${tranches}-part vesting lock` : "Create lock"}${
                        lockFeeQuery.isSuccess ? ` (+${formatUnits(lockFee, 18)} ${chainConfig.nativeCurrencyLabel} fee)` : ""
                      }`}
                </Button>
              )}
              {createError && <p className="text-xs text-red-400">{createError}</p>}
            </Panel>

            <div>
              <h2 className="font-display font-bold uppercase text-lg mb-3">My locks</h2>
              {myLocksQuery.isLoading && myLocks.length === 0 && <p className="text-muted text-sm">Loading…</p>}
              {!myLocksQuery.isLoading && myLocks.length === 0 && (
                <p className="text-muted text-sm">No locks yet.</p>
              )}
              <div className="space-y-3">
                {myActiveGroups.map(renderMyGroup)}
              </div>
              {!myLocksQuery.isLoading && myLocks.length > 0 && myActiveGroups.length === 0 && (
                <p className="text-muted text-sm">Nothing locked right now.</p>
              )}
              {/* Withdrawn locks (and vesting schedules with every part withdrawn) are kept, out of the way. */}
              {myArchivedGroups.length > 0 && (
                <div className="mt-4">
                  <button
                    type="button"
                    onClick={() => setShowArchived((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs text-muted hover:text-cream"
                  >
                    {showArchived ? "Hide" : "Show"} archived ({myArchivedGroups.length})
                    <ChevronDown size={12} className={`transition-transform ${showArchived ? "rotate-180" : ""}`} />
                  </button>
                  {showArchived && <div className="space-y-3 mt-3 opacity-80">{myArchivedGroups.map(renderMyGroup)}</div>}
                </div>
              )}
            </div>
            </>
            )}
          </>
        )}

        {/* Public, no wallet required — verify any project's tokens are actually locked. */}
        <div>
          <h2 className="font-display font-bold uppercase text-lg mb-1">All locks</h2>
          <p className="text-muted text-xs mb-3">
            Public — anyone can check whether a token&rsquo;s allocation is actually locked. Search by token address,
            or leave blank to see the most recent locks across every token.
          </p>
          {launchOptions.length > 0 && (
            <select
              value=""
              onChange={(e) => {
                if (e.target.value) setBrowseTokenAddress(e.target.value);
              }}
              className={SELECT_CLASS}
            >
              <option value="" className={OPTION_CLASS}>— Choose a launched token —</option>
              {launchOptions.map((o) => (
                <option key={o.address} value={o.address} className={OPTION_CLASS}>
                  {o.label}
                </option>
              ))}
            </select>
          )}
          <input
            value={browseTokenAddress}
            onChange={(e) => setBrowseTokenAddress(e.target.value)}
            placeholder="…or paste any other token's contract address (0x…) — optional"
            className={`${FIELD_CLASS} font-mono mb-3`}
          />
          {browseTokenAddress.trim() && !browseTokenLooksValid && (
            <p className="text-xs text-red-400 mb-3">Not a valid address — showing recent locks across all tokens instead.</p>
          )}
          {allLocksQuery.isLoading && <p className="text-muted text-sm">Loading…</p>}
          {!allLocksQuery.isLoading && publicLocks.length === 0 && (
            <p className="text-muted text-sm">{sender ? "No locks by other wallets found." : "No locks found."}</p>
          )}
          <div className="space-y-3">
            {groupLocks(publicLocks).map((group) =>
              group.scheduleId ? (
                <PublicScheduleGroup key={`s${group.key}`} chain={chainConfig!} locks={group.locks} />
              ) : (
                <PublicLockRow key={group.locks[0].id} chain={chainConfig!} lock={group.locks[0]} />
              )
            )}
          </div>
        </div>
      </main>
    </PageChrome>
  );
}

/// Collapses a flat lock list into display groups: each vesting schedule
/// becomes ONE group (its tranches ordered by schedule_index), and every
/// ordinary single-cliff lock stays its own group of one. Preserves the
/// incoming order — the query already sorts newest-first — so a schedule
/// appears where its first-seen tranche was.
type LockGroup = { key: string; scheduleId: string | null; locks: TokenLockRow[] };
function groupLocks(locks: TokenLockRow[]): LockGroup[] {
  const groups: LockGroup[] = [];
  const byKey = new Map<string, LockGroup>();

  for (const l of locks) {
    if (!l.schedule_id) {
      groups.push({ key: `l${l.id}`, scheduleId: null, locks: [l] });
      continue;
    }
    // Each locker numbers its own schedules from 1, so a schedule is identified by locker AND id.
    const key = `${(l.locker ?? "").toLowerCase()}:${l.schedule_id}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.locks.push(l);
    } else {
      const group = { key, scheduleId: l.schedule_id, locks: [l] };
      byKey.set(key, group);
      groups.push(group);
    }
  }

  for (const g of groups) {
    if (g.scheduleId) g.locks.sort((a, b) => (a.schedule_index ?? 0) - (b.schedule_index ?? 0));
  }
  return groups;
}

/// One vesting schedule, rendered as a single card with a release progress
/// bar and its tranches listed underneath — rather than N unrelated-looking
/// rows in "My locks".
function ScheduleGroup({
  chain, locks, onChanged, onUnlocked,
}: {
  chain: NonNullable<ReturnType<typeof getChainConfig>>;
  locks: TokenLockRow[];
  onChanged: () => void;
  onUnlocked: (lock: TokenLockRow) => void;
}) {
  const [open, setOpen] = useState(false);
  const tokenInfo = useReadContracts({
    contracts: [
      { address: locks[0].token_address as `0x${string}`, abi: erc20Abi, functionName: "symbol", chainId: chain.chainId },
      { address: locks[0].token_address as `0x${string}`, abi: erc20Abi, functionName: "decimals", chainId: chain.chainId },
    ],
  });
  const symbol = (tokenInfo.data?.[0]?.result as string | undefined) ?? "";
  const decimals = tokenInfo.data?.[1]?.result as number | undefined;

  const total = locks.reduce((sum, l) => sum + BigInt(l.amount), 0n);
  const released = locks.filter((l) => l.withdrawn).reduce((sum, l) => sum + BigInt(l.amount), 0n);
  const releasedPct = total > 0n ? Number((released * 10000n) / total) / 100 : 0;
  const nextDue = locks.find((l) => !l.withdrawn);

  return (
    <Panel className="space-y-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="font-bold">
          {showAmount(total, decimals)} <span className="text-ignite font-mono text-sm">${symbol}</span>
          <span className="ml-2 text-[10px] font-bold uppercase tracking-wide text-gold border border-gold/40 bg-gold/10 rounded-full px-2 py-0.5 align-middle">
            Vesting · {locks.length} parts
          </span>
        </span>
        <span className="text-xs text-muted">
          {showAmount(released, decimals)} released ({releasedPct.toFixed(releasedPct % 1 === 0 ? 0 : 1)}%)
        </span>
      </div>

      <div className="h-1.5 rounded-full bg-bg/70 border border-line/60 overflow-hidden">
        <div className="h-full bg-grad-chrome transition-[width] duration-700 ease-out" style={{ width: `${releasedPct}%` }} />
      </div>

      {nextDue && (
        <p className="text-xs text-muted">
          Next part ({showAmount(BigInt(nextDue.amount), decimals)} ${symbol}){" "}
          {Date.now() >= new Date(nextDue.unlock_time).getTime()
            ? "is unlockable now."
            : `unlocks ${new Date(nextDue.unlock_time).toLocaleString()}.`}
        </p>
      )}

      <PartsToggle open={open} count={locks.length} onToggle={() => setOpen((o) => !o)} />
      {/* Collapsed, the card still lists any part that can be unlocked now, so its Unlock button is one click away. */}
      {(open || locks.some(isUnlockableNow)) && (
        <div className="border-t border-line pt-2 space-y-2">
          {locks.map((l, i) =>
            open || isUnlockableNow(l) ? (
              <LockRow
                key={lockKey(l)}
                chain={chain}
                lock={l}
                onChanged={onChanged}
                onUnlocked={onUnlocked}
                partLabel={`Part ${i + 1} of ${locks.length}`}
              />
            ) : null
          )}
        </div>
      )}
    </Panel>
  );
}

const isUnlockableNow = (l: TokenLockRow) => !l.withdrawn && Date.now() >= new Date(l.unlock_time).getTime();

function PartsToggle({ open, count, onToggle }: { open: boolean; count: number; onToggle: () => void }) {
  return (
    <button type="button" onClick={onToggle} className="inline-flex items-center gap-1 text-xs text-gold-lite hover:text-gold">
      {open ? "Hide parts" : `Show all ${count} parts`}
      <ChevronDown size={12} className={`transition-transform ${open ? "rotate-180" : ""}`} />
    </button>
  );
}

/// A vesting schedule in "All locks": one card with what is still locked, parts on demand. Withdrawn parts are not
/// listed here (the public lists only show what is still locked), so parts keep their schedule numbers.
function PublicScheduleGroup({ chain, locks }: { chain: NonNullable<ReturnType<typeof getChainConfig>>; locks: TokenLockRow[] }) {
  const [open, setOpen] = useState(false);
  const tokenInfo = useReadContracts({
    contracts: [
      { address: locks[0].token_address as `0x${string}`, abi: erc20Abi, functionName: "symbol", chainId: chain.chainId },
      { address: locks[0].token_address as `0x${string}`, abi: erc20Abi, functionName: "decimals", chainId: chain.chainId },
    ],
  });
  const symbol = (tokenInfo.data?.[0]?.result as string | undefined) ?? "";
  const decimals = tokenInfo.data?.[1]?.result as number | undefined;
  const total = locks.reduce((sum, l) => sum + BigInt(l.amount), 0n);
  const nextDue = locks.find((l) => !l.withdrawn);
  const owner = locks[0].owner;

  return (
    <Panel className="space-y-1">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="font-bold">
          {showAmount(total, decimals)} <span className="text-ignite font-mono text-sm">${symbol}</span>
          <span className="ml-2 text-[10px] font-bold uppercase tracking-wide text-gold border border-gold/40 bg-gold/10 rounded-full px-2 py-0.5 align-middle">
            Vesting · {locks.length} {locks.length === 1 ? "part" : "parts"} locked
          </span>
        </span>
      </div>
      <p className="text-xs text-muted font-mono">
        {locks[0].token_address.slice(0, 6)}…{locks[0].token_address.slice(-4)} · locked by {owner.slice(0, 6)}…{owner.slice(-4)}
        {locks[0].staking_pool_address && " · staked for yield"}
      </p>
      {nextDue && (
        <p className="text-xs text-muted">
          Next part {isUnlockableNow(nextDue) ? "is unlockable now" : `unlocks ${new Date(nextDue.unlock_time).toLocaleString()}`}.
        </p>
      )}
      <PartsToggle open={open} count={locks.length} onToggle={() => setOpen((o) => !o)} />
      {open && (
        <div className="border-t border-line pt-2 space-y-1">
          {locks.map((l, i) => (
            <div key={l.id} className="flex items-center justify-between gap-2 text-xs">
              <span>
                <span className="text-muted mr-2">Part {(l.schedule_index ?? i) + 1}</span>
                {showAmount(BigInt(l.amount), decimals)} ${symbol}
              </span>
              <span className="text-muted">
                {l.withdrawn ? "Withdrawn" : isUnlockableNow(l) ? "Unlockable now" : `Unlocks ${new Date(l.unlock_time).toLocaleString()}`}
              </span>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function PublicLockRow({ chain, lock }: { chain: NonNullable<ReturnType<typeof getChainConfig>>; lock: TokenLockRow }) {
  const tokenInfo = useReadContracts({
    contracts: [
      { address: lock.token_address as `0x${string}`, abi: erc20Abi, functionName: "symbol", chainId: chain.chainId },
      { address: lock.token_address as `0x${string}`, abi: erc20Abi, functionName: "decimals", chainId: chain.chainId },
    ],
  });
  const symbol = (tokenInfo.data?.[0]?.result as string | undefined) ?? "";
  const decimals = tokenInfo.data?.[1]?.result as number | undefined;
  const unlockDate = new Date(lock.unlock_time);
  const isUnlockable = !lock.withdrawn && Date.now() >= unlockDate.getTime();

  return (
    <Panel className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="font-bold">
          {showAmount(BigInt(lock.amount), decimals)} <span className="text-ignite font-mono text-sm">${symbol}</span>
        </span>
        {lock.withdrawn ? (
          <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-muted border border-line rounded-full px-2 py-0.5">
            <CheckCircle2 size={11} /> Withdrawn
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-gold border border-gold/40 bg-gold/10 rounded-full px-2 py-0.5">
            <Clock size={11} /> {isUnlockable ? "Unlockable now" : `Unlocks ${unlockDate.toLocaleString()}`}
          </span>
        )}
      </div>
      <p className="text-xs text-muted font-mono">
        {lock.token_address.slice(0, 6)}…{lock.token_address.slice(-4)} · locked by {lock.owner.slice(0, 6)}…{lock.owner.slice(-4)}
        {lock.staking_pool_address && " · staked for yield"}
      </p>
    </Panel>
  );
}

function LockRow({
  chain, lock, onChanged, onUnlocked, partLabel,
}: {
  chain: NonNullable<ReturnType<typeof getChainConfig>>;
  lock: TokenLockRow;
  onChanged: () => void;
  onUnlocked: (lock: TokenLockRow) => void;
  // Set when rendered inside a ScheduleGroup ("Part 3 of 10") — the group
  // already shows the token/total, so the row stays compact and unpanelled.
  partLabel?: string;
}) {
  const tokenInfo = useReadContracts({
    contracts: [
      { address: lock.token_address as `0x${string}`, abi: erc20Abi, functionName: "symbol", chainId: chain.chainId },
      { address: lock.token_address as `0x${string}`, abi: erc20Abi, functionName: "decimals", chainId: chain.chainId },
    ],
  });
  const symbol = (tokenInfo.data?.[0]?.result as string | undefined) ?? "";
  const decimals = tokenInfo.data?.[1]?.result as number | undefined;

  // Which locker holds this lock: V2 when its `locker` is the configured V2 address, otherwise the original one.
  const lockerV2 = chain.tokenLockerV2Address;
  const isV2 = lockerV2 !== undefined && lock.locker?.toLowerCase() === lockerV2.toLowerCase();
  const lockerAddress = (isV2 ? lockerV2 : chain.tokenLockerAddress)!;
  const lockerAbi = (isV2 ? v2Abis.tokenLockerV2 : tokenLockerAbi) as typeof tokenLockerAbi;

  const previewQuery = useReadContract({
    address: lockerAddress,
    abi: tokenLockerAbi,
    functionName: "previewUnlock",
    args: [BigInt(lock.lock_id)],
    chainId: chain.chainId,
    // V1 only: V2 rows read their own per-currency figures in V2LockActions.
    query: { enabled: !isV2 && !lock.withdrawn && Boolean(lock.staking_pool_address) },
  });
  const [wethNet, tokenNet] = (previewQuery.data as readonly [bigint, bigint, bigint, bigint] | undefined) ?? [0n, 0n, 0n, 0n];

  const unlockDate = new Date(lock.unlock_time);
  const isUnlockable = !lock.withdrawn && Date.now() >= unlockDate.getTime();

  const { writeContractAsync, isPending, data: hash } = useWriteContractOnChain();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: chain.chainId, query: { enabled: Boolean(hash) } });
  const [error, setError] = useState<string | null>(null);
  const [lastAction, setLastAction] = useState<"unlock" | "claim" | null>(null);

  useEffect(() => {
    if (receipt.isSuccess && lastAction === "unlock") onUnlocked(lock);
    if (receipt.isSuccess) onChanged();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receipt.isSuccess]);

  async function handleClaim() {
    setError(null);
    setLastAction("claim");
    try {
      await writeContractAsync({ address: lockerAddress, abi: lockerAbi, functionName: "claimRewards", args: [BigInt(lock.lock_id)], chainId: chain.chainId });
    } catch (err: any) {
      setError(err?.shortMessage ?? "Claim failed");
    }
  }

  async function handleUnlock() {
    setError(null);
    setLastAction("unlock");
    try {
      await writeContractAsync({ address: lockerAddress, abi: lockerAbi, functionName: "unlock", args: [BigInt(lock.lock_id)], chainId: chain.chainId });
    } catch (err: any) {
      setError(err?.shortMessage ?? "Unlock failed");
    }
  }

  // Inside a schedule group the surrounding card already carries the panel
  // chrome, token and total — nesting another Panel would just add noise.
  const Wrapper = partLabel
    ? ({ children }: { children: React.ReactNode }) => <div className="space-y-1.5">{children}</div>
    : ({ children }: { children: React.ReactNode }) => <Panel className="space-y-2">{children}</Panel>;

  return (
    <Wrapper>
      <div className="flex items-center justify-between gap-2">
        <span className={partLabel ? "text-xs" : "font-bold"}>
          {partLabel && <span className="text-muted mr-2">{partLabel}</span>}
          {showAmount(BigInt(lock.amount), decimals)} <span className="text-ignite font-mono text-sm">${symbol}</span>
        </span>
        {lock.withdrawn ? (
          <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-muted border border-line rounded-full px-2 py-0.5">
            <CheckCircle2 size={11} /> Withdrawn
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-gold border border-gold/40 bg-gold/10 rounded-full px-2 py-0.5">
            <Clock size={11} /> {isUnlockable ? "Unlockable now" : `Unlocks ${unlockDate.toLocaleString()}`}
          </span>
        )}
      </div>
      {isV2 && (
        <V2LockActions
          chain={chain}
          locker={lockerAddress}
          lock={lock}
          isUnlockable={isUnlockable}
          onChanged={(action) => {
            if (action === "unlock") onUnlocked(lock);
            onChanged();
          }}
        />
      )}
      {!isV2 && !lock.withdrawn && lock.staking_pool_address && (
        <p className="text-xs text-muted">
          Pending: {formatTokenAmount(wethNet, 18)} WETH + {showAmount(tokenNet, decimals)} ${symbol} (after the 10% fee)
        </p>
      )}
      {!isV2 && lock.withdrawn && (
        <p className="text-xs text-muted">
          Received {formatTokenAmount(BigInt(lock.weth_reward), 18)} WETH + {showAmount(BigInt(lock.token_reward), decimals)} ${symbol} in rewards.
        </p>
      )}
      {!isV2 && !lock.withdrawn && (
        <div className="flex gap-2">
          <Button variant="ghost" onClick={handleUnlock} disabled={!isUnlockable || isPending || receipt.isLoading}>
            {isPending || receipt.isLoading ? "Unlocking…" : "Unlock"}
          </Button>
          {/* Rewards can be taken WITHOUT unlocking — the principal stays
              locked and staked. Only offered when there's actually something
              to claim, since claimRewards reverts on zero. */}
          {lock.staking_pool_address && (wethNet > 0n || tokenNet > 0n) && (
            <Button variant="ghost" onClick={handleClaim} disabled={isPending || receipt.isLoading}>
              {isPending || receipt.isLoading ? "Claiming…" : "Claim rewards"}
            </Button>
          )}
        </div>
      )}
      {!isV2 && error && <p className="text-xs text-red-400">{error}</p>}
    </Wrapper>
  );
}
