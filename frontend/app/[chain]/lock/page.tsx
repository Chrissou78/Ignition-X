"use client";

// lock.hoodxchange.com — TokenLocker's frontend. Two sections: create a
// new lock (token + amount + unlock date, auto-detects a HoodXchange
// launch's own staking pool so the lock earns yield while it's held), and
// "My locks" (claim/withdraw once unlockTime passes). See
// contracts/TokenLocker.sol for the actual mechanics — this page never
// computes rewards itself, it only ever reads previewUnlock()/pendingRewards
// on-chain.
import { useEffect, useMemo, useState } from "react";
import { notFound, useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Lock as LockIcon, Clock, CheckCircle2 } from "lucide-react";
import { formatUnits, parseUnits } from "viem";
import { useAccount, useReadContract, useReadContracts, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import { getChainConfig } from "@/config/chains";
import { erc20Abi, tokenLockerAbi } from "@/config/abis";
import { getLaunches } from "@/lib/api";
import { getLocksForOwner, getLocksForToken, getRecentLocks, getStakingPoolForToken, TokenLockRow } from "@/lib/tokenLockerApi";
import { formatTokenAmount } from "@/lib/format";
import { PageChrome } from "@/components/ui/PageChrome";
import { Nav } from "@/components/Nav";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { ConnectWalletButton } from "@/components/ConnectWalletButton";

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
  const lockerAddress = chainConfig.tokenLockerAddress;

  const lockFeeQuery = useReadContract({
    address: lockerAddress,
    abi: tokenLockerAbi,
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
  const tokenDecimals = (tokenInfoQuery.data?.[1]?.result as number | undefined) ?? 18;
  const walletBalance = (tokenInfoQuery.data?.[2]?.result as bigint | undefined) ?? 0n;
  const allowance = (tokenInfoQuery.data?.[3]?.result as bigint | undefined) ?? 0n;
  const tokenIsValidErc20 = tokenInfoQuery.isSuccess && tokenInfoQuery.data?.[0]?.status === "success";

  // Auto-detects a HoodXchange launch's own staking pool for this token —
  // null means "not a launch we know about" (or lookup still pending),
  // which just means the lock will hold the balance instead of staking it.
  const stakingPoolQuery = useQuery({
    queryKey: ["stakingPoolForToken", chainConfig.slug, normalizedToken],
    queryFn: () => getStakingPoolForToken(chainConfig, normalizedToken!),
    enabled: Boolean(normalizedToken),
  });
  const detectedStakingPool = stakingPoolQuery.data ?? null;

  const amount = useMemo(() => {
    try {
      return amountStr.trim() ? parseUnits(amountStr.trim(), tokenDecimals) : 0n;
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
    Boolean(sender) && Boolean(lockerAddress) && lockFeeQuery.isSuccess && tokenIsValidErc20 && amount > 0n && !exceedsBalance && !unlockInPast && !submittedHash;

  const { writeContractAsync: writeApprove, isPending: isApproving } = useWriteContract();
  const { writeContractAsync: writeLock, isPending: isLocking } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash: submittedHash, query: { enabled: Boolean(submittedHash) } });

  async function handleApprove() {
    if (!normalizedToken || !lockerAddress) return;
    setCreateError(null);
    try {
      const hash = await writeApprove({ address: normalizedToken, abi: erc20Abi, functionName: "approve", args: [lockerAddress, amount], chainId: chainConfig!.chainId });
      await tokenInfoQuery.refetch();
      void hash;
    } catch (err: any) {
      setCreateError(err?.shortMessage ?? "Approval failed");
    }
  }

  async function handleLock() {
    if (!normalizedToken || !lockerAddress || !canSubmit) return;
    setCreateError(null);
    try {
      const hash = await writeLock({
        address: lockerAddress,
        abi: tokenLockerAbi,
        functionName: "lock",
        args: [normalizedToken, amount, BigInt(unlockTimestamp), (detectedStakingPool as `0x${string}` | null) ?? "0x0000000000000000000000000000000000000000"],
        value: lockFee,
        chainId: chainConfig!.chainId,
      });
      setSubmittedHash(hash);
    } catch (err: any) {
      setCreateError(err?.shortMessage ?? "Lock failed");
    }
  }

  useEffect(() => {
    if (receipt.isSuccess) {
      setAmountStr("");
      setSubmittedHash(undefined);
      myLocksQuery.refetch();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receipt.isSuccess]);

  // --- My locks ---
  const myLocksQuery = useQuery({
    queryKey: ["myTokenLocks", chainConfig.slug, sender],
    queryFn: () => getLocksForOwner(chainConfig, sender!),
    enabled: Boolean(sender),
    refetchInterval: 15000,
  });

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
          <div className="text-[12px] font-bold uppercase tracking-[0.24em] text-green mb-2">Utilities</div>
          <h1 className="font-display font-black uppercase text-3xl md:text-4xl leading-[0.98] inline-flex items-center gap-2">
            <LockIcon size={28} className="text-gold" /> Token Locker
          </h1>
          <p className="text-muted text-sm mt-2">
            Lock any token for a chosen duration. If it&rsquo;s a HoodXchange launch with a staking pool, the locked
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
                    className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm mb-2"
                  >
                    <option value="">— Choose a launched token —</option>
                    {launchOptions.map((o) => (
                      <option key={o.address} value={o.address}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                )}
                <input
                  value={tokenAddress}
                  onChange={(e) => setTokenAddress(e.target.value)}
                  placeholder="…or paste any other token's contract address (0x…)"
                  className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono"
                />
                {tokenAddress.trim() && !tokenLooksValid && <p className="text-xs text-red-400 mt-1">Not a valid address.</p>}
                {tokenLooksValid && tokenInfoQuery.isFetched && !tokenIsValidErc20 && (
                  <p className="text-xs text-red-400 mt-1">Doesn&rsquo;t look like an ERC-20 token.</p>
                )}
                {tokenIsValidErc20 && (
                  <p className="text-xs text-muted mt-1">
                    ${tokenSymbol} — balance {formatTokenAmount(walletBalance, tokenDecimals)}.{" "}
                    {detectedStakingPool ? (
                      <span className="text-green-lite">Staking pool found — this lock will earn yield.</span>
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
                      <button type="button" className="text-gold-lite hover:text-gold text-xs" onClick={() => setAmountStr(formatUnits(walletBalance, tokenDecimals))}>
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
                    className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono"
                  />
                  {exceedsBalance && <p className="text-xs text-red-400 mt-1">Exceeds wallet balance.</p>}
                </div>
                <div>
                  <label className="text-xs text-muted block mb-1">Unlock date</label>
                  <input
                    type="datetime-local"
                    value={unlockAt}
                    onChange={(e) => setUnlockAt(e.target.value)}
                    className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm"
                  />
                  {unlockInPast && <p className="text-xs text-red-400 mt-1">Must be in the future.</p>}
                </div>
              </div>

              {needsApproval ? (
                <Button variant="ghost" onClick={handleApprove} disabled={isApproving}>
                  {isApproving ? "Approving…" : `Approve $${tokenSymbol}`}
                </Button>
              ) : (
                <Button variant="gold" onClick={handleLock} disabled={!canSubmit || isLocking || receipt.isLoading}>
                  {isLocking || receipt.isLoading
                    ? "Locking…"
                    : `Create lock${lockFeeQuery.isSuccess ? ` (+${formatUnits(lockFee, 18)} ETH fee)` : ""}`}
                </Button>
              )}
              {createError && <p className="text-xs text-red-400">{createError}</p>}
            </Panel>

            <div>
              <h2 className="font-display font-bold uppercase text-lg mb-3">My locks</h2>
              {myLocksQuery.isLoading && <p className="text-muted text-sm">Loading…</p>}
              {!myLocksQuery.isLoading && (myLocksQuery.data?.length ?? 0) === 0 && (
                <p className="text-muted text-sm">No locks yet.</p>
              )}
              <div className="space-y-3">
                {(myLocksQuery.data ?? []).map((l) => (
                  <LockRow key={l.id} chain={chainConfig!} lockerAddress={lockerAddress} lock={l} onChanged={() => myLocksQuery.refetch()} />
                ))}
              </div>
            </div>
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
              className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm mb-2"
            >
              <option value="">— Choose a launched token —</option>
              {launchOptions.map((o) => (
                <option key={o.address} value={o.address}>
                  {o.label}
                </option>
              ))}
            </select>
          )}
          <input
            value={browseTokenAddress}
            onChange={(e) => setBrowseTokenAddress(e.target.value)}
            placeholder="…or paste any other token's contract address (0x…) — optional"
            className="w-full bg-transparent border border-line rounded px-2 py-1.5 text-sm font-mono mb-3"
          />
          {browseTokenAddress.trim() && !browseTokenLooksValid && (
            <p className="text-xs text-red-400 mb-3">Not a valid address — showing recent locks across all tokens instead.</p>
          )}
          {allLocksQuery.isLoading && <p className="text-muted text-sm">Loading…</p>}
          {!allLocksQuery.isLoading && (allLocksQuery.data?.length ?? 0) === 0 && (
            <p className="text-muted text-sm">No locks found.</p>
          )}
          <div className="space-y-3">
            {(allLocksQuery.data ?? []).map((l) => (
              <PublicLockRow key={l.id} chain={chainConfig!} lock={l} />
            ))}
          </div>
        </div>
      </main>
    </PageChrome>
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
  const decimals = (tokenInfo.data?.[1]?.result as number | undefined) ?? 18;
  const unlockDate = new Date(lock.unlock_time);
  const isUnlockable = !lock.withdrawn && Date.now() >= unlockDate.getTime();

  return (
    <Panel className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="font-bold">
          {formatTokenAmount(BigInt(lock.amount), decimals)} <span className="text-green font-mono text-sm">${symbol}</span>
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
  chain, lockerAddress, lock, onChanged,
}: {
  chain: NonNullable<ReturnType<typeof getChainConfig>>;
  lockerAddress: `0x${string}`;
  lock: TokenLockRow;
  onChanged: () => void;
}) {
  const tokenInfo = useReadContracts({
    contracts: [
      { address: lock.token_address as `0x${string}`, abi: erc20Abi, functionName: "symbol", chainId: chain.chainId },
      { address: lock.token_address as `0x${string}`, abi: erc20Abi, functionName: "decimals", chainId: chain.chainId },
    ],
  });
  const symbol = (tokenInfo.data?.[0]?.result as string | undefined) ?? "";
  const decimals = (tokenInfo.data?.[1]?.result as number | undefined) ?? 18;

  const previewQuery = useReadContract({
    address: lockerAddress,
    abi: tokenLockerAbi,
    functionName: "previewUnlock",
    args: [BigInt(lock.lock_id)],
    chainId: chain.chainId,
    query: { enabled: !lock.withdrawn && Boolean(lock.staking_pool_address) },
  });
  const [wethNet, tokenNet] = (previewQuery.data as readonly [bigint, bigint, bigint, bigint] | undefined) ?? [0n, 0n, 0n, 0n];

  const unlockDate = new Date(lock.unlock_time);
  const isUnlockable = !lock.withdrawn && Date.now() >= unlockDate.getTime();

  const { writeContractAsync, isPending, data: hash } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, query: { enabled: Boolean(hash) } });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (receipt.isSuccess) onChanged();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receipt.isSuccess]);

  async function handleUnlock() {
    setError(null);
    try {
      await writeContractAsync({ address: lockerAddress, abi: tokenLockerAbi, functionName: "unlock", args: [BigInt(lock.lock_id)], chainId: chain.chainId });
    } catch (err: any) {
      setError(err?.shortMessage ?? "Unlock failed");
    }
  }

  return (
    <Panel className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="font-bold">
          {formatTokenAmount(BigInt(lock.amount), decimals)} <span className="text-green font-mono text-sm">${symbol}</span>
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
      {!lock.withdrawn && lock.staking_pool_address && (
        <p className="text-xs text-muted">
          Pending: {formatTokenAmount(wethNet, 18)} WETH + {formatTokenAmount(tokenNet, decimals)} ${symbol} (after the 10% fee)
        </p>
      )}
      {lock.withdrawn && (
        <p className="text-xs text-muted">
          Received {formatTokenAmount(BigInt(lock.weth_reward), 18)} WETH + {formatTokenAmount(BigInt(lock.token_reward), decimals)} ${symbol} in rewards.
        </p>
      )}
      {!lock.withdrawn && (
        <Button variant="ghost" onClick={handleUnlock} disabled={!isUnlockable || isPending || receipt.isLoading}>
          {isPending || receipt.isLoading ? "Unlocking…" : "Unlock"}
        </Button>
      )}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </Panel>
  );
}
