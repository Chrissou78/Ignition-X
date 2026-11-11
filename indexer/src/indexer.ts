import "dotenv/config";
import { createPublicClient, getAddress, zeroAddress, formatEther, type Abi } from "viem";
import { chains } from "./config/chains.js";
import { REGISTRY } from "./config/chains.generated.js";
import { selectChains } from "./lib/chainSelection.js";
import { startStallWatchdog } from "./lib/stallWatchdog.js";
import {
  factoryEventsAbi,
  feeLockerEventsAbi,
  poolEventsAbi,
  platformFeeRouterEventsAbi,
  stakingPoolEventsAbi,
  erc20TransferEventAbi,
} from "./abis/events.js";
import {
  nftFactoryEventsAbi,
  nftCollectionEventsAbi,
  nftMarketplaceEventsAbi,
} from "./abis/nftEvents.js";
import { resolveNftTokenImages, invalidateCollectionMetadata } from "./nftMetadata.js";
import {
  musicCampaignFactoryEventsAbi,
  musicRevenueSaleEventsAbi,
  dividendDistributorEventsAbi,
  musicRevenueSaleReadAbi,
  revenueShareTokenReadAbi,
} from "./abis/musicRwaEvents.js";
import { tokenLockerEventsAbi, tokenLockerVestingEventsAbi } from "./abis/lockerEvents.js";
import { supabase } from "./lib/supabase.js";
import { runFeeClaimer } from "./feeClaimer.js";
import { verifyNewLaunch, verifyNewCollection } from "./verifyContracts.js";
import { refreshDailyStats } from "./dailyStats.js";
import { refreshHourlyStats } from "./hourlyStats.js";
import { updateCandlesForSwap } from "./candles.js";
import { backfillMissingLogos } from "./backfillLaunchMetadata.js";
import { factoryChain, resolveFeeMode } from "./feeMode.js";
import { isZeroAddress } from "./lib/v1Stack.js";
import { isApplied, lockedRow, mergeRewards, subtractRewards } from "./v2/lockerRows.js";
import { v2Abis } from "./v2/generated.js";
import { guardV2Pass, runV2Pass, type V2PassFailures } from "./v2/ingest.js";
import { reportSkippedV2Range } from "./v2/skipped.js";
import { isRpcLimitError, isRpcRefusal, nextBlockSpan, nextPollDelay } from "./lib/pollBackoff.js";
import { rpcTransport } from "./lib/rpcTransport.js";
import { createLogCache } from "./lib/logCache.js";
import { passLogSources } from "./passLogSources.js";

// The classic "burn" address — not address(0), but a well-known unspendable
// address some wallets/tools send tokens to as a manual burn instead of
// calling the token's own burn() function. Confirmed happening on real
// STAG transfers — the zeroAddress-only check below was missing these
// entirely, on top of the token_address schema bug (see the comment at the
// token_burns upsert).
const DEAD_ADDRESS = getAddress("0x000000000000000000000000000000000000dEaD");

// Pause between passes. 12 s by default (was 8 s): each pass is ~14 RPC
// requests and the public RPC's Cloudflare challenges the server at ~90/min.
// INDEXER_POLL_MS overrides it.
const POLL_INTERVAL_MS = (() => {
  const v = Number(process.env.INDEXER_POLL_MS);
  return Number.isFinite(v) && v >= 1000 ? v : 12_000;
})();
const CATCH_UP_PAUSE_MS = 1000;
const feeLockerCache = new Map<string, `0x${string}`>();
// Blocks per pass per chain, adapted by the main loop (see nextBlockSpan).
const blockSpan = new Map<string, bigint>();
const MAX_BLOCK_RANGE = 5000n;
// Must match frontend/lib/launchConstants.ts's GRADUATION_ETH_THRESHOLD
// exactly — used here only to detect the sticky "graduated" crossing (see
// migrations/2026-08-08-sticky-graduation.sql), the frontend still owns the
// canonical constant for its own live bonding-curve/market-cap math.
const GRADUATION_ETH_THRESHOLD = 4.2;
const FEE_CLAIM_INTERVAL_MS = 4 * 60 * 60 * 1000;
// Frequent enough that "today" in the analytics modal never looks stale
// for long, cheap enough (one small query pass per chain) not to matter.
const DAILY_STATS_INTERVAL_MS = 15 * 60 * 1000;
// Shorter than DAILY_STATS_INTERVAL_MS — the "daily" (last 24h) analytics
// view this backs is the more actively-watched one, so staleness is more
// noticeable there than on the monthly/all-time views daily_stats serves.
const HOURLY_STATS_INTERVAL_MS = 3 * 60 * 1000;
// Cheap when nothing's broken (one small query per chain, no RPC calls
// unless it actually finds a row missing a logo) — frequent enough that a
// failed save-metadata call self-heals within a few minutes instead of
// sitting broken on the main page indefinitely.
const LOGO_BACKFILL_INTERVAL_MS = 5 * 60 * 1000;
// First runs of the RPC-heavy jobs after a (re)start, spaced out so a restart
// is not a burst on the RPC: the fee claimer reads every launch's position.
const LOGO_BACKFILL_BOOT_DELAY_MS = 60 * 1000;
const FEE_CLAIM_BOOT_DELAY_MS = 2 * 60 * 1000;

async function ensureChainRow(cfg: (typeof chains)[number]) {
  const { data: existing, error: selectError } = await supabase
    .from("chains")
    .select("*")
    .eq("slug", cfg.slug)
    .maybeSingle();

  if (selectError) throw selectError;
  if (existing) return existing;

  const { data: inserted, error: insertError } = await supabase
    .from("chains")
    .insert({
      slug: cfg.slug,
      chain_id: cfg.chainId,
      name: cfg.name,
      rpc_url: cfg.rpcUrl,
      factory_address: cfg.factoryAddress,
      weth_address: cfg.wethAddress,
      confirmations: cfg.confirmations,
      last_indexed_block: cfg.startBlock.toString(),
    })
    .select()
    .single();

  if (insertError) throw insertError;
  return inserted;
}

// Consecutive fee-mode resolve failures per chain, for the same fromBlock. In
// memory only: a restart starts the count again, which at worst costs three
// more attempts. See the retry cap in indexChain.
const FEE_MODE_MAX_ATTEMPTS = 3;
const feeModeFailures = new Map<string, { fromBlock: bigint; count: number }>();
// The same cap for the V2 pass (see guardV2Pass in v2/ingest.ts).
const v2PassFailures: V2PassFailures = new Map();

/** One pass over the next block span. Returns true while the chain head is further than this pass reached. */
async function indexChain(cfg: (typeof chains)[number]): Promise<boolean> {
  const client = createPublicClient({ transport: rpcTransport(cfg.rpcUrl, cfg.chainId) });
  // Each block read once per pass: a swap and its token transfers share a block, and every handler below
  // reads the block's timestamp. On a busy catch-up range that was hundreds of repeated requests.
  const blocks = new Map<bigint, ReturnType<typeof client.getBlock>>();
  const getBlock = (n: bigint) => {
    let p = blocks.get(n);
    if (!p) {
      p = client.getBlock({ blockNumber: n });
      blocks.set(n, p);
      p.catch(() => blocks.delete(n));
    }
    return p;
  };
  const chainRow = await ensureChainRow(cfg);

  const latest = await client.getBlockNumber();
  const safeBlock = latest - BigInt(cfg.confirmations);
  let fromBlock = BigInt(chainRow.last_indexed_block) + 1n;

  if (fromBlock > safeBlock) return false;

  const span = blockSpan.get(cfg.slug) ?? MAX_BLOCK_RANGE;
  const toBlock = fromBlock + span < safeBlock ? fromBlock + span : safeBlock;

  // --- 0. Every log this pass reads, fetched up front (lib/logCache.ts) ---
  // Three eth_getLogs instead of ~15, each 2 s apart under the limiter. Every section below asks `getLogs`
  // exactly as it asked client.getLogs; addresses the prefetch did not cover (a pool launched in this range,
  // say) are fetched from the node there. A failed V1 prefetch fails the pass like a failed getLogs always has;
  // the V2 sources are optional, so a V2-only failure falls back to direct reads inside guardV2Pass below.
  const logCache = createLogCache(client);
  await logCache.prefetch(
    fromBlock,
    toBlock,
    await passLogSources(cfg, chainRow.id, supabase, { feeLockerAddress: feeLockerCache.get(cfg.slug), toBlock })
  );
  const getLogs = logCache.getLogs as typeof client.getLogs;

  // A V2-only chain (no V1 factory, zero address in config/chains.ts) skips every V1 read: sections 1, 1b and 2,
  // and the router scan in 3. Its launches all come from the V2 pass in section 10.
  const hasV1Factory = !isZeroAddress(cfg.factoryAddress);

  // --- 1. New launches from the factory ---
  const launchLogs = hasV1Factory
    ? await getLogs({
        address: cfg.factoryAddress,
        events: factoryEventsAbi,
        fromBlock,
        toBlock,
      })
    : [];

  // Tracks launches genuinely new in this pass (not just re-upserted) so
  // their LaunchToken/StakingPool can be auto-verified on Blockscout below —
  // once, the moment they're first seen, not on every reprocess.
  const freshlyLaunched: { tokenAddress: string; positionId: string; poolAddress: string; name: string; symbol: string }[] = [];

  for (const log of launchLogs) {
    if (log.eventName !== "TokenLaunched") continue;
    const { positionId, token, creator, name, symbol, nftTokenId, pool } = log.args as any;
    const tokenAddress = getAddress(token);
    const block = await getBlock(log.blockNumber!);

    const { data: existing } = await supabase
      .from("launches")
      .select("id")
      .eq("chain_id", chainRow.id)
      .eq("token_address", tokenAddress)
      .maybeSingle();

    const { error } = await supabase.from("launches").upsert(
      {
        chain_id: chainRow.id,
        position_id: (positionId as bigint).toString(),
        token_address: tokenAddress,
        pool_address: getAddress(pool),
        creator: getAddress(creator),
        name,
        symbol,
        nft_token_id: (nftTokenId as bigint).toString(),
        tx_hash: log.transactionHash!,
        block_number: log.blockNumber!.toString(),
        timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
        // Matches LaunchFactory's own `token < address(weth)` check exactly —
        // computed here once instead of every client re-deriving it via an RPC call.
        project_token_is_token0: BigInt(tokenAddress) < BigInt(getAddress(cfg.wethAddress)),
      },
      // token_address, not position_id: positionId resets to 0 on every fresh
      // LaunchFactory deploy, so keying on (chain_id, position_id) collides
      // with — and silently overwrites — a launch from a prior factory
      // generation the moment a new factory's counter reaches the same
      // number. token_address is a fresh CREATE2 deploy every time and can
      // never collide across factory generations.
      { onConflict: "chain_id,token_address" }
    );
    if (error) console.error(`[${cfg.slug}] launch upsert error:`, error);
    else if (!existing) {
      freshlyLaunched.push({
        tokenAddress,
        positionId: (positionId as bigint).toString(),
        poolAddress: getAddress(pool),
        name,
        symbol,
      });
    }
  }

  // --- 2. FeeLocker events ---
  // LaunchFactory.feeLocker is immutable: read it once per process, not every pass.
  let feeLockerAddress = hasV1Factory ? feeLockerCache.get(cfg.slug) : zeroAddress;
  if (!feeLockerAddress) {
    feeLockerAddress = (await client.readContract({
      address: cfg.factoryAddress,
      abi: [
        {
          type: "function",
          name: "feeLocker",
          inputs: [],
          outputs: [{ type: "address" }],
          stateMutability: "view",
        },
      ],
      functionName: "feeLocker",
    })) as `0x${string}`;
    feeLockerCache.set(cfg.slug, feeLockerAddress);
  }

  // --- 1b. Fee mode: set at launch, changed by an admin switch or a CTO ---
  // Both events resolve the same way — read the live target and compare it
  // with the launch's pool and vault (across every factory generation) — so a
  // switch and the original launch can never disagree about what the pill says.
  //
  // A failed chain read is rethrown after the loop so this whole pass retries:
  // the cursor only advances at the end of indexChain, and a swallowed error
  // here would leave the pill wrong until the next backfill. Nothing before
  // this point is hurt by a retry — the launch upsert above is idempotent, and
  // every balance/stake/swap write comes after it — except that a retried
  // pass no longer sees the launch as new, so verification is fired first.
  let feeModeFailure: unknown = null;
  let launchFactories: `0x${string}`[] | null = null;
  for (const log of launchLogs) {
    if (log.eventName !== "LaunchRewardMode" && log.eventName !== "PositionRewardTargetChanged") continue;
    const { positionId } = log.args as any;
    try {
      launchFactories ??= await factoryChain(client, cfg.factoryAddress);
      const { token, mode, target } = await resolveFeeMode(client, cfg.factoryAddress, feeLockerAddress, positionId as bigint, launchFactories);
      // The reads worked but the target is neither the pool nor the vault.
      // After a retarget that means the old pill is stale, so clear it; at
      // launch there is no old pill to clear, so just report it.
      if (!mode) console.warn(`[${cfg.slug}] fee mode: position ${positionId} pays ${target}, which is neither its pool nor its vault`);
      if (!mode && log.eventName === "LaunchRewardMode") continue;
      const { error } = await supabase
        .from("launches")
        .update({ fee_mode: mode })
        .eq("chain_id", chainRow.id)
        .eq("token_address", token);
      if (error) console.error(`[${cfg.slug}] fee mode update error for ${token}:`, error);
      // A community takeover is one-way in the UI, so a chain that says
      // "creator" for a taken-over launch means someone repointed it directly.
      // The chain is the truth, so the mode is still written; just say so.
      if (mode === "creator") {
        const { data: ctoRow } = await supabase
          .from("launches")
          .select("cto_at")
          .eq("chain_id", chainRow.id)
          .eq("token_address", token)
          .maybeSingle();
        if (ctoRow?.cto_at) {
          console.warn(
            `[${cfg.slug}] WARNING fee mode: ${token} had a community takeover (cto_at ${ctoRow.cto_at}) but its fees now pay the creator vault — the chain was switched back after the CTO`
          );
        }
      }
    } catch (err) {
      console.error(`[${cfg.slug}] fee mode resolve failed for position ${positionId}:`, err);
      feeModeFailure ??= err;
    }
  }
  if (!feeModeFailure) {
    feeModeFailures.delete(cfg.slug);
  } else {
    const prev = feeModeFailures.get(cfg.slug);
    const count = prev && prev.fromBlock === fromBlock ? prev.count + 1 : 1;
    feeModeFailures.set(cfg.slug, { fromBlock, count });
    if (count < FEE_MODE_MAX_ATTEMPTS) {
      for (const launch of freshlyLaunched.splice(0)) {
        verifyNewLaunch(cfg, launch).catch((err) => console.error(`[${cfg.slug}] verifyNewLaunch failed:`, err));
      }
      throw feeModeFailure;
    }
    // A persistent failure on one range would otherwise halt this chain's
    // indexing for good. Give up on the pills for this range and carry on;
    // the backfill script heals them.
    console.error(
      `[${cfg.slug}] fee mode: giving up on blocks ${fromBlock}–${toBlock} after ${FEE_MODE_MAX_ATTEMPTS} attempts; run scripts/backfill-fee-mode.ts`
    );
    feeModeFailures.delete(cfg.slug);
  }

  const feeLockerLogs = hasV1Factory
    ? await getLogs({
        address: feeLockerAddress,
        events: feeLockerEventsAbi,
        fromBlock,
        toBlock,
      })
    : [];

  for (const log of feeLockerLogs) {
    const block = await getBlock(log.blockNumber!);

    if (log.eventName === "PositionLocked") {
      const { positionId, stakingPool } = log.args as any;
      const { data: launch } = await supabase
        .from("launches")
        .select("id, creator")
        .eq("chain_id", chainRow.id)
        .eq("position_id", (positionId as bigint).toString())
        // V1 launches only. A V2 row has no position (null never equals an
        // id), so this is belt and braces: no V2 launch may ever answer for a
        // V1 FeeLocker position.
        .not("pool_address", "is", null)
        .maybeSingle();
      if (!launch) continue;

      // FeeLocker no longer tracks a per-position creator/recipient (fees
      // route entirely to burn/staking now) — these columns are unused by
      // the frontend today, so we just mirror the launch's own creator
      // instead of the previously-mislabeled stakingPool address.
      // staking_pool_address IS captured now (from this same event) — it's
      // used to exclude the pool from get_token_holders(), since it
      // custodies every staker's tokens collectively and would otherwise
      // show up as one giant "holder".
      const { error } = await supabase.from("fee_locker_positions").upsert(
        {
          launch_id: launch.id,
          creator_owner: launch.creator,
          creator_recipient: launch.creator,
          staking_pool_address: getAddress(stakingPool),
        },
        { onConflict: "launch_id" }
      );
      if (error) console.error(`[${cfg.slug}] fee_locker_positions upsert error:`, error);
    }

    if (log.eventName === "FeesCollected") {
      const { positionId, amountToCreator, amountToPlatform } = log.args as any;
      const { data: launch } = await supabase
        .from("launches")
        .select("id, fee_locker_positions(id)")
        .eq("chain_id", chainRow.id)
        .eq("position_id", (positionId as bigint).toString())
        .not("pool_address", "is", null)
        .maybeSingle();

      const feeLockerPosition = (launch as any)?.fee_locker_positions;
      if (!feeLockerPosition) continue;

      const { error } = await supabase.from("fee_collections").upsert(
        {
          position_id: feeLockerPosition.id,
          amount_to_creator: (amountToCreator as bigint).toString(),
          amount_to_platform: (amountToPlatform as bigint).toString(),
          tx_hash: log.transactionHash!,
          log_index: log.logIndex!,
          block_number: log.blockNumber!.toString(),
          timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
        },
        { onConflict: "tx_hash,log_index" }
      );
      if (error) console.error(`[${cfg.slug}] fee_collections upsert error:`, error);
    }
  }

  // Auto-verify each freshly-launched token's LaunchToken + StakingPool on
  // Blockscout. Fired here (after FeeLocker events are processed, same pass
  // as the TokenLaunched event that produced it) rather than awaited inline
  // — verification can take well over a minute between hardhat + Blockscout
  // round-trips, long enough to stall this chain's polling loop if awaited
  // directly. Best-effort: verifyNewLaunch already catches its own errors
  // and just logs them.
  for (const launch of freshlyLaunched) {
    verifyNewLaunch(cfg, launch).catch((err) => console.error(`[${cfg.slug}] verifyNewLaunch failed:`, err));
  }

  // --- 3. Swap events across every pool discovered so far ---
  // V1 launches only: sections 3-5 watch V1 pool contracts, price against WETH
  // by address order and scan these tokens' Transfers. A V2 launch (Uniswap
  // V4) has no pool contract (pool_address is null) and is indexed, Transfers
  // included, by v2/ingest.ts in section 10. Filtering on pool_address rather
  // than launches.version keeps this query valid whether or not the V2
  // migration has been applied yet.
  const { data: knownLaunches } = await supabase
    .from("launches")
    .select("id, pool_address, token_address")
    .eq("chain_id", chainRow.id)
    .not("pool_address", "is", null);

  if (knownLaunches && knownLaunches.length > 0) {
    const poolAddresses = knownLaunches.map((l) => getAddress(l.pool_address) as `0x${string}`);
    const poolToLaunchId = new Map(knownLaunches.map((l) => [getAddress(l.pool_address), l.id]));
    // Uniswap orders a pool's tokens by raw address — same trick used
    // everywhere else in this codebase (dailyStats.ts, hourlyStats.ts,
    // frontend/hooks/useLaunchpadAnalytics.ts) to tell which side is WETH
    // without an extra on-chain read. Needed here to feed candles.ts.
    const launchToProjectTokenIsToken0 = new Map(
      knownLaunches.map((l) => [l.id, BigInt(getAddress(l.token_address)) < BigInt(cfg.wethAddress)])
    );

    const swapLogs = await getLogs({
      address: poolAddresses,
      events: poolEventsAbi,
      fromBlock,
      toBlock,
    });

    // PlatformFeeRouterV2 always ends up as the pool's Swap.recipient — it
    // receives the output itself before forwarding the net amount on, so that
    // field can never identify the real trader. Its own SwapExecuted event
    // (grossOut/feeAmount/netOut, keyed by the actual `user`) is the only
    // reliable source. One user-facing swap can produce two pool Swap events
    // in the same tx when the router also liquidates its in-kind fee cut for
    // WETH — that second event isn't a trade at all and gets flagged via
    // is_fee_liquidation rather than attributed to any wallet.
    const swapExecutedLogs = isZeroAddress(cfg.platformFeeRouterV2Address)
      ? []
      : await getLogs({
          address: cfg.platformFeeRouterV2Address,
          events: platformFeeRouterEventsAbi,
          fromBlock,
          toBlock,
        });
    const swapExecutedByTx = new Map<string, { user: string; grossOut: bigint; feeAmount: bigint }[]>();
    for (const log of swapExecutedLogs) {
      if (log.eventName !== "SwapExecuted") continue;
      const { user, grossOut, feeAmount } = log.args as any;
      const list = swapExecutedByTx.get(log.transactionHash!) ?? [];
      list.push({ user: getAddress(user), grossOut: grossOut as bigint, feeAmount: feeAmount as bigint });
      swapExecutedByTx.set(log.transactionHash!, list);
    }

    for (const log of swapLogs) {
      if (log.eventName !== "Swap") continue;
      const { sender, recipient, amount0, amount1, sqrtPriceX96, tick } = log.args as any;
      const launchId = poolToLaunchId.get(getAddress(log.address));
      if (!launchId) continue;

      const block = await getBlock(log.blockNumber!);

      const a0 = amount0 as bigint;
      const a1 = amount1 as bigint;
      const abs0 = a0 < 0n ? -a0 : a0;
      const abs1 = a1 < 0n ? -a1 : a1;

      let wallet: string | null = null;
      let isFeeLiquidation = false;

      const executions = swapExecutedByTx.get(log.transactionHash!) ?? [];
      const mainMatch = executions.find((e) => e.grossOut === abs0 || e.grossOut === abs1);
      const feeMatch = !mainMatch && executions.find((e) => e.feeAmount === abs0 || e.feeAmount === abs1);

      if (mainMatch) {
        wallet = mainMatch.user;
      } else if (feeMatch) {
        isFeeLiquidation = true;
      } else {
        // No matching SwapExecuted event in this tx (shouldn't happen given
        // every swap routes through the fee router, but fall back to the
        // transaction's own signer rather than the pool event's recipient,
        // which is never trustworthy here).
        const tx = await client.getTransaction({ hash: log.transactionHash! });
        wallet = getAddress(tx.from);
      }

      const { error } = await supabase.from("swaps").upsert(
        {
          chain_id: chainRow.id,
          launch_id: launchId,
          pool_address: getAddress(log.address),
          sender: getAddress(sender),
          recipient: getAddress(recipient),
          wallet,
          is_fee_liquidation: isFeeLiquidation,
          amount0: a0.toString(),
          amount1: a1.toString(),
          sqrt_price_x96: (sqrtPriceX96 as bigint).toString(),
          tick: Number(tick),
          tx_hash: log.transactionHash!,
          log_index: log.logIndex!,
          block_number: log.blockNumber!.toString(),
          timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
        },
        { onConflict: "tx_hash,log_index" }
      );
      if (error) console.error(`[${cfg.slug}] swap upsert error:`, error);

      const projectTokenIsToken0 = launchToProjectTokenIsToken0.get(launchId);
      if (projectTokenIsToken0 !== undefined) {
        await updateCandlesForSwap(supabase, {
          chainId: chainRow.id,
          launchId,
          projectTokenIsToken0,
          tick: Number(tick),
          amount0: a0,
          amount1: a1,
          timestampMs: Number(block.timestamp) * 1000,
          txHash: log.transactionHash!,
          logIndex: log.logIndex!,
          isFeeLiquidation,
        });

        // Sticky graduation tracking — see migrations/2026-08-08-sticky-
        // graduation.sql's comment for why this can't just re-derive
        // "graduated" from the pool's current (reversible) WETH balance the
        // way hooks/useEthCollected.ts does. wethDelta is this swap's own
        // net change to the pool's WETH side — positive on a buy, negative
        // on a sell — same signed a0/a1 already used for candles above.
        const wethDelta = projectTokenIsToken0 ? a1 : a0;
        const { error: gradError } = await supabase.rpc("apply_graduation_tracking", {
          p_launch_id: launchId,
          p_weth_delta: formatEther(wethDelta),
          p_threshold: GRADUATION_ETH_THRESHOLD,
          p_tx_hash: log.transactionHash!,
          p_log_index: log.logIndex!,
        });
        if (gradError) console.error(`[${cfg.slug}] apply_graduation_tracking error:`, gradError);
      }
    }

    // --- 4. Transfers: accurate balance ledger + burn events ---
    // Watches every ERC20 Transfer on every known project token — not just
    // burns. Every transfer updates token_balances (see apply_token_transfer
    // below) so holder balances are exact regardless of whether tokens moved
    // via a swap, a stake/unstake, a disperse send, or a plain wallet
    // transfer. Burns are additionally logged to token_burns since
    // ERC20Burnable.burn()/burnFrom() emit only a plain Transfer(from,
    // address(0), amount) — no dedicated Burn event.
    //
    // Classification: if `from` is the FeeLocker contract itself, this burn
    // originated inside collectAndDistribute() as the creator's configured
    // auto-burn-on-claim allocation. Any other `from` is a spontaneous,
    // holder-initiated burn from the Buy/Sell/Burn panel calling burn()
    // directly on their own balance. `feeLockerAddress` is already resolved
    // above in section 2, so this costs zero extra RPC calls.
    const tokenAddresses = knownLaunches.map((l) => getAddress(l.token_address) as `0x${string}`);
    const tokenToLaunchId = new Map(knownLaunches.map((l) => [getAddress(l.token_address), l.id]));

    // Pre-fetch launch -> fee_locker_position id so auto-claim burns can be
    // linked back to their position without a per-row query. Also carries
    // staking_pool_address, reused below (section 5) to watch every known
    // pool's Staked/Unstaked/BonusConverted events — one query serves both.
    const launchIds = knownLaunches.map((l) => l.id);
    const { data: feeLockerPositionRows } = await supabase
      .from("fee_locker_positions")
      .select("id, launch_id, staking_pool_address")
      .in("launch_id", launchIds);
    const launchToFeeLockerPositionId = new Map(
      (feeLockerPositionRows ?? []).map((r) => [r.launch_id, r.id])
    );

    const transferLogs = await getLogs({
      address: tokenAddresses,
      events: erc20TransferEventAbi,
      fromBlock,
      toBlock,
    });

    for (const log of transferLogs) {
      if (log.eventName !== "Transfer") continue;
      const { from, to, value } = log.args as any;
      if ((value as bigint) === 0n) continue;

      const launchId = tokenToLaunchId.get(getAddress(log.address));
      if (!launchId) continue;

      // Every transfer updates the accurate balance ledger — swaps, staking
      // deposits/withdrawals, disperse sends, plain wallet-to-wallet
      // transfers, and burns all move real tokens this way, not just DEX
      // swaps. apply_token_transfer is idempotent (keyed on tx_hash+log_index)
      // so reprocessing a block range on restart can never double-count.
      const { error: balanceError } = await supabase.rpc("apply_token_transfer", {
        p_chain_id: chainRow.id,
        p_launch_id: launchId,
        p_token_address: getAddress(log.address),
        p_from: getAddress(from),
        p_to: getAddress(to),
        p_value: (value as bigint).toString(),
        p_tx_hash: log.transactionHash!,
        p_log_index: log.logIndex!,
      });
      if (balanceError) console.error(`[${cfg.slug}] apply_token_transfer error:`, balanceError);

      const toAddr = getAddress(to);
      if (toAddr !== zeroAddress && toAddr !== DEAD_ADDRESS) continue;

      const block = await getBlock(log.blockNumber!);

      const isAutoClaimBurn = hasV1Factory && getAddress(from) === feeLockerAddress;
      const feeLockerPositionId = isAutoClaimBurn
        ? launchToFeeLockerPositionId.get(launchId) ?? null
        : null;

      // NOTE: token_burns has no token_address column (confirmed live via
      // PostgREST's schema — chain_id/launch_id/burner/amount/tx_hash/
      // log_index/block_number/timestamp/source/position_id/claim_tx_hash/
      // fee_locker_position_id is the real column set). Including it here
      // used to make PostgREST reject the whole upsert every single time
      // ("column token_burns.token_address does not exist"), silently
      // logged and swallowed by the check below — which is why this table
      // was 100% empty platform-wide despite burns genuinely happening
      // on-chain (confirmed against a real tx: FeeLocker -> address(0) for
      // STAG, block 28313484, never made it into this table).
      const { error } = await supabase.from("token_burns").upsert(
        {
          chain_id: chainRow.id,
          launch_id: launchId,
          burner: getAddress(from),
          amount: (value as bigint).toString(),
          tx_hash: log.transactionHash!,
          log_index: log.logIndex!,
          block_number: log.blockNumber!.toString(),
          timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
          source: isAutoClaimBurn ? "auto_claim" : "spontaneous",
          fee_locker_position_id: feeLockerPositionId,
          claim_tx_hash: isAutoClaimBurn ? log.transactionHash! : null,
        },
        { onConflict: "tx_hash,log_index" }
      );
      if (error) console.error(`[${cfg.slug}] token_burns upsert error:`, error);
    }

    // --- 5. Staking events: per-wallet staked balance, across every known pool ---
    // token_balances already has the pool CONTRACT's own aggregate balance
    // (it's just another Transfer recipient), but not which staker owns how
    // much of it — that only exists on-chain in StakingPool.userInfo(wallet),
    // so it needs its own ledger. Without this, a wallet that staked its
    // whole balance drops to a wallet balance of 0 and get_wallet_holdings()
    // loses track of it entirely (see the 2026-07-31 migration).
    const stakingPoolToLaunchId = new Map(
      (feeLockerPositionRows ?? [])
        .filter((r) => r.staking_pool_address)
        .map((r) => [getAddress(r.staking_pool_address as string), r.launch_id])
    );
    const stakingPoolAddresses = Array.from(stakingPoolToLaunchId.keys()) as `0x${string}`[];

    if (stakingPoolAddresses.length > 0) {
      const stakingLogs = await getLogs({
        address: stakingPoolAddresses,
        events: stakingPoolEventsAbi,
        fromBlock,
        toBlock,
      });

      for (const log of stakingLogs) {
        const launchId = stakingPoolToLaunchId.get(getAddress(log.address));
        if (!launchId) continue;

        if (log.eventName === "RewardNotified") {
          // Real reward-inflow history — feeds the stake page's trailing-
          // window APY (see migrations/2026-08-06-staking-reward-events.sql),
          // not the per-wallet staked-balance ledger below.
          const { wethAmount, tokenToRewards, tokenToBonusReserve } = log.args as any;
          const block = await getBlock(log.blockNumber!);
          const { error: rewardError } = await supabase.from("staking_reward_events").upsert(
            {
              chain_id: chainRow.id,
              launch_id: launchId,
              staking_pool_address: getAddress(log.address),
              weth_amount: (wethAmount as bigint).toString(),
              token_to_rewards: (tokenToRewards as bigint).toString(),
              token_to_bonus_reserve: (tokenToBonusReserve as bigint).toString(),
              tx_hash: log.transactionHash!,
              log_index: log.logIndex!,
              block_number: log.blockNumber!.toString(),
              timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
            },
            { onConflict: "tx_hash,log_index" }
          );
          if (rewardError) console.error(`[${cfg.slug}] staking_reward_events upsert error:`, rewardError);
          continue;
        }

        let user: string;
        let delta: bigint;
        if (log.eventName === "Staked") {
          ({ user } = log.args as any);
          delta = (log.args as any).amount as bigint;
        } else if (log.eventName === "Unstaked") {
          ({ user } = log.args as any);
          delta = -((log.args as any).amount as bigint);
        } else if (log.eventName === "BonusConverted") {
          user = (log.args as any).user;
          delta = (log.args as any).tokensOut as bigint;
        } else {
          continue;
        }
        if (delta === 0n) continue;

        const { error: stakeError } = await supabase.rpc("apply_stake_delta", {
          p_chain_id: chainRow.id,
          p_launch_id: launchId,
          p_wallet: getAddress(user),
          p_delta: delta.toString(),
          p_tx_hash: log.transactionHash!,
          p_log_index: log.logIndex!,
        });
        if (stakeError) console.error(`[${cfg.slug}] apply_stake_delta error:`, stakeError);
      }
    }
  }

  // --- 6. NFT collections/mints/marketplace (Phase 2) ---
  // Skipped entirely for a chain with no NFT contracts deployed yet
  // (nftFactoryAddress undefined) — see config/chains.ts.
  if (cfg.nftFactoryAddress) {
    const collectionLaunchLogs = await getLogs({
      address: cfg.nftFactoryAddress,
      events: nftFactoryEventsAbi,
      fromBlock,
      toBlock,
    });

    const freshlyLaunchedCollections: { collectionAddress: string; name: string; symbol: string; maxSupply: string; mintPrice: string }[] = [];

    for (const log of collectionLaunchLogs) {
      if (log.eventName !== "CollectionLaunched") continue;
      const { collection, creator, name, symbol, maxSupply, mintPrice } = log.args as any;
      const collectionAddress = getAddress(collection);
      const block = await getBlock(log.blockNumber!);

      const { data: existing } = await supabase
        .from("nft_collections")
        .select("id")
        .eq("chain_id", chainRow.id)
        .eq("collection_address", collectionAddress)
        .maybeSingle();

      // baseURI/coverImage/description/royaltyBps aren't in the event itself
      // — read the collection's own on-chain CollectionInfo struct, same
      // "on-chain is the real source of truth" philosophy as LaunchToken's
      // getTokenInfo() (see save-metadata's launch_metadata comment for the
      // fungible-token equivalent of this same idea).
      let info = { baseURI: "", coverImage: "", description: "", royaltyBps: 0n };
      try {
        info = (await client.readContract({
          address: collectionAddress,
          abi: [
            {
              type: "function",
              name: "getCollectionInfo",
              inputs: [],
              stateMutability: "view",
              outputs: [
                {
                  type: "tuple",
                  components: [
                    { name: "deployer", type: "address" },
                    { name: "baseURI", type: "string" },
                    { name: "coverImage", type: "string" },
                    { name: "description", type: "string" },
                    { name: "royaltyBps", type: "uint96" },
                  ],
                },
              ],
            },
          ] as const,
          functionName: "getCollectionInfo",
        })) as any;
      } catch (err) {
        console.error(`[${cfg.slug}] failed to read getCollectionInfo for ${collectionAddress}:`, err);
      }

      const { error } = await supabase.from("nft_collections").upsert(
        {
          chain_id: chainRow.id,
          collection_address: collectionAddress,
          creator: getAddress(creator),
          name,
          symbol,
          max_supply: (maxSupply as bigint).toString(),
          mint_price: (mintPrice as bigint).toString(),
          base_uri: info.baseURI || null,
          cover_image_url: info.coverImage || null,
          description: info.description || null,
          royalty_bps: Number(info.royaltyBps ?? 0n),
          tx_hash: log.transactionHash!,
          block_number: Number(log.blockNumber!),
          timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
        },
        { onConflict: "chain_id,collection_address" }
      );
      if (error) console.error(`[${cfg.slug}] nft_collections upsert error:`, error);
      else if (!existing) {
        freshlyLaunchedCollections.push({
          collectionAddress,
          name,
          symbol,
          maxSupply: (maxSupply as bigint).toString(),
          mintPrice: (mintPrice as bigint).toString(),
        });
      }
    }

    // Fire-and-forget, same reasoning as verifyNewLaunch above — Blockscout's
    // EIP-1167 proxy detection should recognize each clone automatically
    // once the LaunchNFT implementation is verified, but this confirms it
    // and logs a clear warning if a given chain's explorer doesn't auto-detect.
    for (const c of freshlyLaunchedCollections) {
      verifyNewCollection(cfg, c).catch((err) => console.error(`[${cfg.slug}] verifyNewCollection failed:`, err));
    }

    const { data: knownCollections } = await supabase
      .from("nft_collections")
      .select("id, collection_address")
      .eq("chain_id", chainRow.id);

    if (knownCollections && knownCollections.length > 0) {
      const collectionAddresses = knownCollections.map((c) => getAddress(c.collection_address) as `0x${string}`);
      const collectionAddressToId = new Map(knownCollections.map((c) => [getAddress(c.collection_address), c.id]));

      const nftLogs = await getLogs({
        address: collectionAddresses,
        events: nftCollectionEventsAbi,
        fromBlock,
        toBlock,
      });

      // Pass 1: Minted -> pricePaid, keyed by (collectionAddress, tokenId) —
      // Transfer (which does the actual nft_tokens/nft_transfers writes
      // below) has no price field at all; Minted is the only source for it.
      const mintPriceByKey = new Map<string, bigint>();
      for (const log of nftLogs) {
        if (log.eventName !== "Minted") continue;
        const { tokenId, pricePaid } = log.args as any;
        mintPriceByKey.set(`${getAddress(log.address)}:${(tokenId as bigint).toString()}`, pricePaid as bigint);
      }

      // A creator repointing baseURI (delayed reveal, or fixing a wrong or
      // unpinned CID — see contracts/LaunchNFT.sol's setBaseURI) makes every
      // already-resolved per-token image in that collection stale. Refresh
      // the stored base_uri and put the whole collection back in the
      // metadata resolver's queue.
      for (const log of nftLogs) {
        if (log.eventName !== "BaseURIUpdated") continue;
        const collectionId = collectionAddressToId.get(getAddress(log.address));
        if (!collectionId) continue;
        const { newBaseURI } = log.args as any;

        const { error: baseUriError } = await supabase
          .from("nft_collections")
          .update({ base_uri: (newBaseURI as string) || null })
          .eq("id", collectionId);
        if (baseUriError) console.error(`[${cfg.slug}] nft_collections base_uri update error:`, baseUriError);

        await invalidateCollectionMetadata(cfg, collectionId, supabase);
      }

      // Pass 2: every Transfer (mint, marketplace sale, or a plain wallet
      // transfer) — feeds full history (nft_transfers) and keeps current
      // ownership (nft_tokens.owner) up to date, same "log every transfer"
      // idempotent pattern as the fungible-token ERC20 Transfer handling
      // in section 4 above.
      for (const log of nftLogs) {
        if (log.eventName !== "Transfer") continue;
        const { from, to, tokenId } = log.args as any;
        const collectionId = collectionAddressToId.get(getAddress(log.address));
        if (!collectionId) continue;

        const block = await getBlock(log.blockNumber!);
        const toAddr = getAddress(to);
        const fromAddr = getAddress(from);
        const tokenIdStr = (tokenId as bigint).toString();

        const { error: transferError } = await supabase.from("nft_transfers").upsert(
          {
            chain_id: chainRow.id,
            collection_id: collectionId,
            token_id: tokenIdStr,
            from_address: fromAddr,
            to_address: toAddr,
            tx_hash: log.transactionHash!,
            log_index: log.logIndex!,
            block_number: Number(log.blockNumber!),
            timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
          },
          { onConflict: "tx_hash,log_index" }
        );
        if (transferError) console.error(`[${cfg.slug}] nft_transfers upsert error:`, transferError);

        if (fromAddr === zeroAddress) {
          // Mint — insert the token's permanent record. ignoreDuplicates so
          // a later resale's Transfer (processed elsewhere in this same
          // pass) never overwrites minted_by/minted_price, which describe
          // the ORIGINAL mint only, not current ownership.
          const mintPrice = mintPriceByKey.get(`${getAddress(log.address)}:${tokenIdStr}`) ?? 0n;
          const { error: mintError } = await supabase.from("nft_tokens").upsert(
            {
              chain_id: chainRow.id,
              collection_id: collectionId,
              token_id: tokenIdStr,
              owner: toAddr,
              minted_by: toAddr,
              minted_price: mintPrice.toString(),
              minted_tx_hash: log.transactionHash!,
              minted_block_number: Number(log.blockNumber!),
              minted_timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
            },
            { onConflict: "chain_id,collection_id,token_id", ignoreDuplicates: true }
          );
          if (mintError) console.error(`[${cfg.slug}] nft_tokens insert error:`, mintError);
        } else {
          // Resale/plain transfer — just move current ownership forward.
          const { error: ownerError } = await supabase
            .from("nft_tokens")
            .update({ owner: toAddr })
            .eq("chain_id", chainRow.id)
            .eq("collection_id", collectionId)
            .eq("token_id", tokenIdStr);
          if (ownerError) console.error(`[${cfg.slug}] nft_tokens owner update error:`, ownerError);
        }
      }

      // --- Marketplace: listings/sales/offers, one fixed contract per chain ---
      if (cfg.nftMarketplaceAddress) {
        const marketLogs = await getLogs({
          address: cfg.nftMarketplaceAddress,
          events: nftMarketplaceEventsAbi,
          fromBlock,
          toBlock,
        });

        for (const log of marketLogs) {
          const block = await getBlock(log.blockNumber!);

          if (log.eventName === "Listed") {
            const { listingId, nftContract, tokenId, seller, price } = log.args as any;
            const collectionId = collectionAddressToId.get(getAddress(nftContract));
            if (!collectionId) continue;
            const { error } = await supabase.from("nft_listings").upsert(
              {
                chain_id: chainRow.id,
                listing_id: (listingId as bigint).toString(),
                collection_id: collectionId,
                token_id: (tokenId as bigint).toString(),
                seller: getAddress(seller),
                price: (price as bigint).toString(),
                active: true,
                tx_hash: log.transactionHash!,
                block_number: Number(log.blockNumber!),
                timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
              },
              { onConflict: "chain_id,listing_id" }
            );
            if (error) console.error(`[${cfg.slug}] nft_listings upsert error:`, error);
          }

          if (log.eventName === "ListingCancelled") {
            const { listingId } = log.args as any;
            const { error } = await supabase
              .from("nft_listings")
              .update({ active: false })
              .eq("chain_id", chainRow.id)
              .eq("listing_id", (listingId as bigint).toString());
            if (error) console.error(`[${cfg.slug}] nft_listings cancel error:`, error);
          }

          if (log.eventName === "Sold") {
            const { listingId, buyer, price, royaltyPaid, platformFeePaid } = log.args as any;
            const { data: listing } = await supabase
              .from("nft_listings")
              .select("collection_id, token_id, seller")
              .eq("chain_id", chainRow.id)
              .eq("listing_id", (listingId as bigint).toString())
              .maybeSingle();
            if (!listing) continue;

            await supabase
              .from("nft_listings")
              .update({ active: false })
              .eq("chain_id", chainRow.id)
              .eq("listing_id", (listingId as bigint).toString());

            const { error } = await supabase.from("nft_sales").upsert(
              {
                chain_id: chainRow.id,
                listing_id: (listingId as bigint).toString(),
                collection_id: listing.collection_id,
                token_id: listing.token_id,
                seller: listing.seller,
                buyer: getAddress(buyer),
                price: (price as bigint).toString(),
                royalty_paid: (royaltyPaid as bigint).toString(),
                platform_fee_paid: (platformFeePaid as bigint).toString(),
                tx_hash: log.transactionHash!,
                log_index: log.logIndex!,
                block_number: Number(log.blockNumber!),
                timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
              },
              { onConflict: "tx_hash,log_index" }
            );
            if (error) console.error(`[${cfg.slug}] nft_sales upsert error:`, error);
          }

          if (log.eventName === "OfferMade") {
            const { offerId, nftContract, tokenId, buyer, amount, expiresAt } = log.args as any;
            const collectionId = collectionAddressToId.get(getAddress(nftContract));
            if (!collectionId) continue;
            const { error } = await supabase.from("nft_offers").upsert(
              {
                chain_id: chainRow.id,
                offer_id: (offerId as bigint).toString(),
                collection_id: collectionId,
                token_id: (tokenId as bigint).toString(),
                buyer: getAddress(buyer),
                amount: (amount as bigint).toString(),
                expires_at: new Date(Number(expiresAt as bigint) * 1000).toISOString(),
                status: "open",
                tx_hash: log.transactionHash!,
                block_number: Number(log.blockNumber!),
                timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
              },
              { onConflict: "chain_id,offer_id" }
            );
            if (error) console.error(`[${cfg.slug}] nft_offers upsert error:`, error);
          }

          if (log.eventName === "OfferCancelled") {
            const { offerId } = log.args as any;
            const { error } = await supabase
              .from("nft_offers")
              .update({ status: "cancelled" })
              .eq("chain_id", chainRow.id)
              .eq("offer_id", (offerId as bigint).toString());
            if (error) console.error(`[${cfg.slug}] nft_offers cancel error:`, error);
          }

          if (log.eventName === "OfferAccepted") {
            const { offerId, seller, amount } = log.args as any;
            const { data: offer } = await supabase
              .from("nft_offers")
              .select("collection_id, token_id, buyer")
              .eq("chain_id", chainRow.id)
              .eq("offer_id", (offerId as bigint).toString())
              .maybeSingle();

            await supabase
              .from("nft_offers")
              .update({ status: "accepted" })
              .eq("chain_id", chainRow.id)
              .eq("offer_id", (offerId as bigint).toString());

            if (offer) {
              // NOTE: OfferAccepted (unlike Sold) doesn't emit a royalty/
              // platform-fee breakdown — the contract computes and pays them
              // inline but never logs the split for this path. Recovering
              // the exact bps-at-time-of-sale would need extra on-chain
              // reads (collection royaltyInfo + the marketplace's
              // platformFeeBps, which can itself change over time) for a
              // number that's purely informational — left 0/0 with this
              // note rather than adding that complexity for analytics-only
              // data. price itself IS exact (straight from the event).
              const { error } = await supabase.from("nft_sales").upsert(
                {
                  chain_id: chainRow.id,
                  listing_id: null,
                  collection_id: offer.collection_id,
                  token_id: offer.token_id,
                  seller: getAddress(seller),
                  buyer: offer.buyer,
                  price: (amount as bigint).toString(),
                  royalty_paid: "0",
                  platform_fee_paid: "0",
                  tx_hash: log.transactionHash!,
                  log_index: log.logIndex!,
                  block_number: Number(log.blockNumber!),
                  timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
                },
                { onConflict: "tx_hash,log_index" }
              );
              if (error) console.error(`[${cfg.slug}] nft_sales (offer) upsert error:`, error);
            }
          }
        }
      }
    }

    // --- 7. Per-token NFT image resolution ---
    // Bounded background pass, deliberately AFTER all event ingest above:
    // resolving metadata means HTTP round-trips to an IPFS gateway that may
    // be slow or serving an unpinned CID, and none of that may be allowed
    // to stall the event loop everything else depends on. Never throws.
    await resolveNftTokenImages(cfg, chainRow.id, client, supabase);
  }

  // --- 8. Music RWA: campaigns, investments, distributions (Phase 3) ---
  // Skipped entirely for a chain with no MusicCampaignFactory deployed yet
  // (musicCampaignFactoryAddress undefined) — see config/chains.ts.
  if (cfg.musicCampaignFactoryAddress) {
    const campaignCreatedLogs = await getLogs({
      address: cfg.musicCampaignFactoryAddress,
      events: musicCampaignFactoryEventsAbi,
      fromBlock,
      toBlock,
    });

    for (const log of campaignCreatedLogs) {
      if (log.eventName !== "CampaignCreated") continue;
      const { artist, token, sale, distributor, name, revenueShareBps, agreementDocHash } = log.args as any;
      const tokenAddress = getAddress(token);
      const saleAddress = getAddress(sale);
      const block = await getBlock(log.blockNumber!);

      // symbol/totalSupplyForSale/fundingGoal/deadline/platformFeeBps aren't
      // in the event itself — read them straight off the sale/token
      // contracts, same "on-chain is the real source of truth" philosophy
      // as nft_collections' getCollectionInfo() read in section 6 above.
      let symbol = "";
      let totalSupplyForSale = 0n;
      let fundingGoal = 0n;
      let deadline = 0n;
      let platformFeeBps = 0;
      try {
        [totalSupplyForSale, fundingGoal, deadline, platformFeeBps] = await Promise.all([
          client.readContract({ address: saleAddress, abi: musicRevenueSaleReadAbi, functionName: "totalSupplyForSale" }),
          client.readContract({ address: saleAddress, abi: musicRevenueSaleReadAbi, functionName: "fundingGoal" }),
          client.readContract({ address: saleAddress, abi: musicRevenueSaleReadAbi, functionName: "deadline" }),
          client.readContract({ address: saleAddress, abi: musicRevenueSaleReadAbi, functionName: "platformFeeBps" }),
        ]) as [bigint, bigint, bigint, number];
        symbol = (await client.readContract({ address: tokenAddress, abi: revenueShareTokenReadAbi, functionName: "symbol" })) as string;
      } catch (err) {
        console.error(`[${cfg.slug}] failed to read campaign info for ${tokenAddress}:`, err);
      }

      const { error } = await supabase.from("music_campaigns").upsert(
        {
          chain_id: chainRow.id,
          token_address: tokenAddress,
          sale_address: saleAddress,
          distributor_address: getAddress(distributor),
          artist: getAddress(artist),
          name,
          symbol,
          total_supply_for_sale: totalSupplyForSale.toString(),
          funding_goal: fundingGoal.toString(),
          deadline: new Date(Number(deadline) * 1000).toISOString(),
          revenue_share_bps: Number(revenueShareBps as number),
          platform_fee_bps: Number(platformFeeBps),
          agreement_doc_hash: agreementDocHash as string,
          tx_hash: log.transactionHash!,
          block_number: Number(log.blockNumber!),
          timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
        },
        { onConflict: "chain_id,token_address" }
      );
      if (error) console.error(`[${cfg.slug}] music_campaigns upsert error:`, error);
    }

    const { data: knownCampaigns } = await supabase
      .from("music_campaigns")
      .select("id, sale_address, distributor_address")
      .eq("chain_id", chainRow.id);

    if (knownCampaigns && knownCampaigns.length > 0) {
      const saleAddressToCampaignId = new Map(knownCampaigns.map((c) => [getAddress(c.sale_address), c.id]));
      const distributorAddressToCampaignId = new Map(knownCampaigns.map((c) => [getAddress(c.distributor_address), c.id]));

      // --- Sale events: invest/close/claim/refund/withdraw ---
      const saleAddresses = knownCampaigns.map((c) => getAddress(c.sale_address) as `0x${string}`);
      const saleLogs = await getLogs({
        address: saleAddresses,
        events: musicRevenueSaleEventsAbi,
        fromBlock,
        toBlock,
      });

      for (const log of saleLogs) {
        const campaignId = saleAddressToCampaignId.get(getAddress(log.address));
        if (!campaignId) continue;
        const block = await getBlock(log.blockNumber!);

        if (log.eventName === "Invested") {
          const { investor, amountUsdg, tokenAllocation } = log.args as any;
          const { error } = await supabase.rpc("apply_music_investment", {
            p_chain_id: chainRow.id,
            p_campaign_id: campaignId,
            p_investor: getAddress(investor),
            p_amount_usdg: (amountUsdg as bigint).toString(),
            p_token_allocation: (tokenAllocation as bigint).toString(),
            p_tx_hash: log.transactionHash!,
            p_log_index: log.logIndex!,
            p_block_number: Number(log.blockNumber!),
            p_timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
          });
          if (error) console.error(`[${cfg.slug}] apply_music_investment error:`, error);
        }

        if (log.eventName === "SaleClosed") {
          const { result, totalRaised } = log.args as any;
          // State enum: 0=Active (never emitted here), 1=Funded, 2=Failed.
          const state = Number(result) === 1 ? "funded" : "failed";
          const { error } = await supabase
            .from("music_campaigns")
            .update({ state, total_raised: (totalRaised as bigint).toString() })
            .eq("id", campaignId);
          if (error) console.error(`[${cfg.slug}] music_campaigns state update error:`, error);
        }

        if (log.eventName === "TokensClaimed") {
          const { investor, amount } = log.args as any;
          const { error } = await supabase.from("music_investor_positions").upsert(
            {
              chain_id: chainRow.id,
              campaign_id: campaignId,
              investor: getAddress(investor).toLowerCase(),
              tokens_claimed: true,
              tokens_claimed_amount: (amount as bigint).toString(),
              tokens_claim_tx_hash: log.transactionHash!,
            },
            { onConflict: "campaign_id,investor" }
          );
          if (error) console.error(`[${cfg.slug}] music_investor_positions tokens_claimed upsert error:`, error);
        }

        if (log.eventName === "RefundClaimed") {
          const { investor, amount } = log.args as any;
          const { error } = await supabase.from("music_investor_positions").upsert(
            {
              chain_id: chainRow.id,
              campaign_id: campaignId,
              investor: getAddress(investor).toLowerCase(),
              refund_claimed: true,
              refund_amount: (amount as bigint).toString(),
              refund_tx_hash: log.transactionHash!,
            },
            { onConflict: "campaign_id,investor" }
          );
          if (error) console.error(`[${cfg.slug}] music_investor_positions refund_claimed upsert error:`, error);
        }

        if (log.eventName === "ArtistProceedsWithdrawn") {
          const { error } = await supabase
            .from("music_campaigns")
            .update({ artist_withdrawn: true })
            .eq("id", campaignId);
          if (error) console.error(`[${cfg.slug}] music_campaigns artist_withdrawn update error:`, error);
        }
      }

      // --- Distributor events: earnings deposits + pro-rata claims ---
      const distributorAddresses = knownCampaigns.map((c) => getAddress(c.distributor_address) as `0x${string}`);
      const distributorLogs = await getLogs({
        address: distributorAddresses,
        events: dividendDistributorEventsAbi,
        fromBlock,
        toBlock,
      });

      for (const log of distributorLogs) {
        const campaignId = distributorAddressToCampaignId.get(getAddress(log.address));
        if (!campaignId) continue;
        const block = await getBlock(log.blockNumber!);

        if (log.eventName === "DistributionCreated") {
          const { distributionId, paymentToken, amount, snapshotId, description } = log.args as any;
          const { error } = await supabase.from("music_distributions").upsert(
            {
              chain_id: chainRow.id,
              campaign_id: campaignId,
              distribution_id: (distributionId as bigint).toString(),
              payment_token: getAddress(paymentToken),
              total_amount: (amount as bigint).toString(),
              snapshot_id: (snapshotId as bigint).toString(),
              description: description as string,
              tx_hash: log.transactionHash!,
              block_number: Number(log.blockNumber!),
              timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
            },
            { onConflict: "campaign_id,distribution_id" }
          );
          if (error) console.error(`[${cfg.slug}] music_distributions upsert error:`, error);
        }

        if (log.eventName === "DividendClaimed") {
          const { distributionId, investor, amount, fee } = log.args as any;
          const { error } = await supabase.rpc("apply_dividend_claim", {
            p_chain_id: chainRow.id,
            p_campaign_id: campaignId,
            p_distribution_id: (distributionId as bigint).toString(),
            p_investor: getAddress(investor),
            p_amount: (amount as bigint).toString(),
            p_fee: (fee as bigint).toString(),
            p_tx_hash: log.transactionHash!,
            p_log_index: log.logIndex!,
            p_block_number: Number(log.blockNumber!),
            p_timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
          });
          if (error) console.error(`[${cfg.slug}] apply_dividend_claim error:`, error);
        }

        if (log.eventName === "UnclaimedReclaimed") {
          const { distributionId } = log.args as any;
          const { error } = await supabase
            .from("music_distributions")
            .update({ reclaimed: true })
            .eq("campaign_id", campaignId)
            .eq("distribution_id", (distributionId as bigint).toString());
          if (error) console.error(`[${cfg.slug}] music_distributions reclaimed update error:`, error);
        }

        if (log.eventName === "DistributionCancelled") {
          const { distributionId } = log.args as any;
          const { error } = await supabase
            .from("music_distributions")
            .update({ cancelled: true })
            .eq("campaign_id", campaignId)
            .eq("distribution_id", (distributionId as bigint).toString());
          if (error) console.error(`[${cfg.slug}] music_distributions cancelled update error:`, error);
        }
      }
    }
  }

  // --- 9. Token Locker (lock.ignition-x.com) ---
  // Skipped entirely for a chain with no TokenLocker deployed yet
  // (tokenLockerAddress undefined) — same not-yet-deployed-on-this-chain
  // pattern as the NFT/Music RWA sections above.
  if (cfg.tokenLockerAddress) {
    const lockerLogs = await getLogs({
      address: cfg.tokenLockerAddress,
      events: tokenLockerEventsAbi,
      fromBlock,
      toBlock,
    });

    // Vesting schedules — handled BEFORE the per-lock Locked events below so
    // that... actually order doesn't matter here: the Locked upsert keys on
    // (chain_id, lock_id) and this only writes schedule_id/schedule_index on
    // those same rows, so whichever lands first, the other fills in its own
    // columns. Resolved via the contract's own getScheduleLockIds rather than
    // inferring tranche ids from log ordering.
    const vestingLogs = await getLogs({
      address: cfg.tokenLockerAddress,
      events: tokenLockerVestingEventsAbi,
      fromBlock,
      toBlock,
    });

    for (const log of vestingLogs) {
      const { scheduleId } = log.args as any;
      try {
        const lockIds = (await client.readContract({
          address: cfg.tokenLockerAddress,
          abi: [
            { type: "function", name: "getScheduleLockIds", stateMutability: "view", inputs: [{ name: "scheduleId", type: "uint256" }], outputs: [{ type: "uint256[]" }] },
          ] as const,
          functionName: "getScheduleLockIds",
          args: [scheduleId as bigint],
        })) as readonly bigint[];

        for (let i = 0; i < lockIds.length; i++) {
          const { error } = await supabase
            .from("token_locks")
            .update({ schedule_id: (scheduleId as bigint).toString(), schedule_index: i })
            .eq("chain_id", chainRow.id)
            .eq("locker", getAddress(cfg.tokenLockerAddress))
            .eq("lock_id", lockIds[i].toString());
          if (error) console.error(`[${cfg.slug}] token_locks schedule tag error:`, error);
        }
      } catch (err) {
        console.error(`[${cfg.slug}] failed to resolve vesting schedule ${scheduleId}:`, err);
      }
    }

    for (const log of lockerLogs) {
      const block = await getBlock(log.blockNumber!);

      if (log.eventName === "Locked") {
        const { lockId, token, owner, amount, unlockTime, stakingPool } = log.args as any;
        const { error } = await supabase.from("token_locks").upsert(
          {
            chain_id: chainRow.id,
            locker: getAddress(cfg.tokenLockerAddress),
            lock_id: (lockId as bigint).toString(),
            token_address: getAddress(token),
            owner: getAddress(owner),
            amount: (amount as bigint).toString(),
            unlock_time: new Date(Number(unlockTime) * 1000).toISOString(),
            staking_pool_address: getAddress(stakingPool) === zeroAddress ? null : getAddress(stakingPool),
            lock_tx_hash: log.transactionHash!,
            lock_block_number: Number(log.blockNumber!),
            lock_timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
          },
          { onConflict: "chain_id,locker,lock_id" }
        );
        if (error) console.error(`[${cfg.slug}] token_locks upsert error:`, error);
      }

      if (log.eventName === "Unlocked") {
        const { lockId, wethReward, tokenReward, wethFee, tokenFee } = log.args as any;
        const { error } = await supabase
          .from("token_locks")
          .update({
            withdrawn: true,
            weth_reward: (wethReward as bigint).toString(),
            token_reward: (tokenReward as bigint).toString(),
            weth_fee: (wethFee as bigint).toString(),
            token_fee: (tokenFee as bigint).toString(),
            unlock_tx_hash: log.transactionHash!,
            unlock_block_number: Number(log.blockNumber!),
            unlock_timestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
          })
          .eq("chain_id", chainRow.id)
          .eq("locker", getAddress(cfg.tokenLockerAddress))
          .eq("lock_id", (lockId as bigint).toString());
        if (error) console.error(`[${cfg.slug}] token_locks unlock update error:`, error);
      }
    }
  }

  // --- 9b. TokenLocker V2 (same table, its own locker address) ---
  // rewards_claimed is what the owner actually received, per currency: the Unlocked / RewardsClaimed amounts,
  // minus RewardOwed (a reward leg that failed to transfer; those events still report it in `rewards`), plus
  // OwedPaid (that leg withdrawn later). Logs arrive in (block, logIndex) order, and the stored `__last` marker
  // ("<block>:<logIndex>") makes re-running a block range a no-op for every event that already landed.
  if (cfg.tokenLockerV2Address) {
    const lockerV2 = getAddress(cfg.tokenLockerV2Address);
    const logs = await getLogs({
      address: lockerV2,
      events: (v2Abis.tokenLockerV2 as unknown as Abi).filter(
        (x: any) => x.type === "event" && ["Locked", "Unlocked", "RewardsClaimed", "RewardOwed", "OwedPaid", "VestingScheduleCreated"].includes(x.name),
      ) as any,
      fromBlock,
      toBlock,
    });
    for (const log of logs as any[]) {
      const block = await getBlock(log.blockNumber!);
      const meta = { txHash: log.transactionHash!, blockNumber: log.blockNumber!, timestamp: block.timestamp };
      if (log.eventName === "Locked") {
        const { error } = await supabase.from("token_locks").upsert(lockedRow(chainRow.id, lockerV2, log.args, meta), { onConflict: "chain_id,locker,lock_id" });
        // Not just logged: the cursor would move past this block and the lock's row would be missing for good (the
        // Unlocked / RewardsClaimed updates below match no row). Throw so the pass fails and is retried; the upsert is idempotent.
        if (error) {
          throw new Error(`[${cfg.slug}] token_locks V2 Locked upsert for lock ${log.args.lockId.toString()} failed: ${error.message}`);
        }
      } else if (log.eventName === "VestingScheduleCreated") {
        // A failed read here is not swallowed: the schedule's tranches would stay untagged for good once the cursor
        // moves on, so the error propagates and the pass is retried (the tagging below is idempotent).
        const ids = (await client.readContract({
          address: lockerV2,
          abi: v2Abis.tokenLockerV2 as unknown as Abi,
          functionName: "getScheduleLockIds",
          args: [log.args.scheduleId],
        })) as bigint[];
        for (let i = 0; i < ids.length; i++) {
          const { error } = await supabase.from("token_locks")
            .update({ schedule_id: log.args.scheduleId.toString(), schedule_index: i })
            .eq("chain_id", chainRow.id).eq("locker", lockerV2).eq("lock_id", ids[i].toString());
          if (error) console.error(`[${cfg.slug}] token_locks V2 schedule tag error:`, error);
        }
      } else if (["Unlocked", "RewardsClaimed", "RewardOwed", "OwedPaid"].includes(log.eventName)) {
        const lockIdStr = log.args.lockId.toString();
        const { data: prev, error: readError } = await supabase.from("token_locks").select("rewards_claimed")
          .eq("chain_id", chainRow.id).eq("locker", lockerV2).eq("lock_id", lockIdStr).maybeSingle();
        // supabase-js returns a failed read as { error } rather than throwing. Carrying on would treat the lock as
        // having no balance and overwrite the accumulated rewards_claimed with just this event's amount, and the
        // cursor would then move past it for good. Throw so the pass fails and is retried (every merge is idempotent
        // through __last).
        if (readError) {
          throw new Error(`[${cfg.slug}] token_locks V2 ${log.eventName} for lock ${lockIdStr}: could not read rewards_claimed: ${readError.message}`);
        }
        const stored = (prev?.rewards_claimed as Record<string, string>) ?? {};
        // A re-run of the same block range must not apply the same event twice.
        if (isApplied(stored.__last, log.blockNumber, log.logIndex)) continue;
        let rewards_claimed: Record<string, string>;
        if (log.eventName === "RewardOwed") rewards_claimed = subtractRewards(stored, log.args.currency, log.args.amount);
        else if (log.eventName === "OwedPaid") rewards_claimed = mergeRewards(stored, [log.args.currency], [log.args.amount]);
        else rewards_claimed = mergeRewards(stored, log.args.currencies, log.args.rewards);
        rewards_claimed.__last = `${log.blockNumber}:${log.logIndex}`;
        const patch: Record<string, unknown> = { rewards_claimed };
        if (log.eventName === "Unlocked") {
          Object.assign(patch, {
            withdrawn: true,
            unlock_tx_hash: meta.txHash,
            unlock_block_number: Number(meta.blockNumber),
            unlock_timestamp: new Date(Number(meta.timestamp) * 1000).toISOString(),
          });
        }
        const { error } = await supabase.from("token_locks").update(patch)
          .eq("chain_id", chainRow.id).eq("locker", lockerV2).eq("lock_id", lockIdStr);
        if (error) console.error(`[${cfg.slug}] token_locks V2 ${log.eventName} error:`, error);
      }
    }
  }

  // --- 10. Ignition X V2 (Uniswap V4 launches) ---
  // Same block range as every V1 section above, under the same cursor. Off
  // unless V2_ENABLED is exactly "true" for a chain with a V2 deployment, and
  // then runV2Pass returns before making a single RPC or database call. A
  // failure is rethrown, so the cursor stays put and the whole pass (every
  // write of which is idempotent) is retried, until it has persisted for
  // V2_MAX_ATTEMPTS attempts and V2_GIVE_UP_AFTER_MS: then guardV2Pass logs
  // the range, records it in indexer_skipped_ranges, alerts the operator and
  // lets the cursor advance, so a V2 failure that never clears cannot stop V1
  // indexing for good (scripts/backfill-v2.ts heals the range).
  await guardV2Pass(
    v2PassFailures,
    cfg.slug,
    fromBlock,
    toBlock,
    // The V2 pass reads its logs through the same per-pass cache; every other call goes to the client as before.
    () => runV2Pass(cfg.chainId, { client: { ...client, getLogs }, supabase, chainDbId: chainRow.id }, fromBlock, toBlock),
    { onGiveUp: (skip) => reportSkippedV2Range(supabase, cfg.slug, chainRow.id, skip) }
  );

  // --- 11. Advance the checkpoint ---
  await supabase.from("chains").update({ last_indexed_block: toBlock.toString() }).eq("id", chainRow.id);

  const ls = logCache.stats;
  console.log(
    `[${cfg.slug}] indexed up to block ${toBlock} (getLogs: ${ls.prefetchRequests} prefetched, ${ls.served} answered from them, ${ls.direct} direct)`
  );
  return toBlock < safeBlock;
}

function scheduleFeeClaimer() {
  const tick = () => runFeeClaimer().catch((err) => console.error("[feeClaimer] run failed:", err));
  // Catch up soon after boot rather than waiting up to 4h after a deploy, but
  // not in the same second as the first indexing pass.
  setTimeout(tick, FEE_CLAIM_BOOT_DELAY_MS);
  setInterval(tick, FEE_CLAIM_INTERVAL_MS);
}

function scheduleDailyStats() {
  const tick = () => refreshDailyStats().catch((err) => console.error("[dailyStats] run failed:", err));
  tick();
  setInterval(tick, DAILY_STATS_INTERVAL_MS);
}

function scheduleHourlyStats() {
  const tick = () => refreshHourlyStats().catch((err) => console.error("[hourlyStats] run failed:", err));
  tick();
  setInterval(tick, HOURLY_STATS_INTERVAL_MS);
}

function scheduleLogoBackfill() {
  const tick = () => backfillMissingLogos().catch((err) => console.error("[backfillMissingLogos] run failed:", err));
  setTimeout(tick, LOGO_BACKFILL_BOOT_DELAY_MS);
  setInterval(tick, LOGO_BACKFILL_INTERVAL_MS);
}

// Which chains this process actually indexes. Set INDEXER_CHAINS to a
// comma-separated list of slugs (e.g. "robinhood") to narrow it — production
// runs mainnet-only, since testnet activity would otherwise land in the same
// tables the live site reads from, and burn RPC calls doing it. Unset means
// "index everything in config/chains.ts", which is what local dev wants.
// Only live registry chains are ever indexed: naming a coming-soon chain is
// warned about and ignored (see lib/chainSelection.ts).
const enabledChains = (() => {
  const { selected, notLive, unknown } = selectChains(process.env.INDEXER_CHAINS, chains, REGISTRY);
  if (notLive.length) console.warn(`[config] INDEXER_CHAINS names chain(s) that are not live in the registry, ignored: ${notLive.join(", ")}`);
  if (unknown.length) console.warn(`[config] INDEXER_CHAINS lists unknown chain(s): ${unknown.join(", ")}`);
  return selected;
})();

async function main() {
  console.log(
    `Starting indexer for ${enabledChains.length} chain(s): ${enabledChains.map((c) => c.slug).join(", ")}` +
      (enabledChains.length < chains.length ? ` (${chains.length - enabledChains.length} skipped via INDEXER_CHAINS)` : "")
  );
  scheduleFeeClaimer();
  scheduleDailyStats();
  scheduleHourlyStats();
  scheduleLogoBackfill();
  // Per chain: consecutive failed passes and when the next attempt is due.
  // A failing chain backs off (see lib/pollBackoff.ts) instead of re-hitting
  // the RPC every POLL_INTERVAL_MS; one good pass resets it.
  const backoff = new Map<string, { failures: number; nextAt: number }>();
  // When each chain last finished a pass. If one stops advancing for 15 minutes (a request that never settles freezes
  // this loop), the watchdog exits and pm2 restarts the process, which resumes from the checkpoint.
  const lastProgress = new Map(enabledChains.map((c) => [c.slug, Date.now()] as [string, number]));
  startStallWatchdog(lastProgress, 15 * 60_000);
  while (true) {
    // A chain still behind the head after a good pass goes again after a short breath instead of the full
    // poll interval; the RPC limiter paces its requests either way.
    let behind = false;
    await Promise.all(
      enabledChains.map(async (cfg) => {
        const state = backoff.get(cfg.slug) ?? { failures: 0, nextAt: 0 };
        if (Date.now() < state.nextAt) return;
        try {
          if (await indexChain(cfg)) behind = true;
          lastProgress.set(cfg.slug, Date.now());
          if (state.failures > 0) console.log(`[${cfg.slug}] RPC recovered after ${state.failures} failed pass(es)`);
          backoff.set(cfg.slug, { failures: 0, nextAt: 0 });
          blockSpan.set(cfg.slug, nextBlockSpan(blockSpan.get(cfg.slug) ?? MAX_BLOCK_RANGE, MAX_BLOCK_RANGE, false));
        } catch (err) {
          const failures = state.failures + 1;
          const refused = isRpcRefusal(err);
          // A request too large or too slow for the node (or the Etherscan fallback): narrow the span as for a refusal.
          const limited = !refused && isRpcLimitError(err);
          const delay = nextPollDelay(failures, refused);
          // The full error once; after that one line per retry, so a Cloudflare
          // challenge page is not dumped into the log every pass.
          if (failures === 1) console.error(`[${cfg.slug}] indexing error:`, err);
          else console.error(`[${cfg.slug}] indexing error (${failures} in a row): ${(err as any)?.shortMessage ?? (err as Error)?.message ?? err}`);
          let spanNote = "";
          if (refused || limited) {
            const span = nextBlockSpan(blockSpan.get(cfg.slug) ?? MAX_BLOCK_RANGE, MAX_BLOCK_RANGE, true);
            blockSpan.set(cfg.slug, span);
            spanNote = `, next pass over ${span} blocks`;
          }
          console.error(`[${cfg.slug}] ${refused ? "RPC refused the request (403/429)" : limited ? "request too large or timed out" : "pass failed"}; next attempt in ${Math.round(delay / 1000)}s${spanNote}`);
          backoff.set(cfg.slug, { failures, nextAt: Date.now() + delay });
        }
      })
    );
    await new Promise((r) => setTimeout(r, behind ? CATCH_UP_PAUSE_MS : POLL_INTERVAL_MS));
  }
}

main();
