import "dotenv/config";
import { createPublicClient, http, getAddress, zeroAddress } from "viem";
import { chains } from "./config/chains.js";
import {
  factoryEventsAbi,
  feeLockerEventsAbi,
  poolEventsAbi,
  platformFeeRouterEventsAbi,
  stakingPoolEventsAbi,
  erc20TransferEventAbi,
} from "./abis/events.js";
import { supabase } from "./lib/supabase.js";
import { runFeeClaimer } from "./feeClaimer.js";
import { verifyNewLaunch } from "./verifyContracts.js";
import { refreshDailyStats } from "./dailyStats.js";
import { refreshHourlyStats } from "./hourlyStats.js";
import { updateCandlesForSwap } from "./candles.js";

// The classic "burn" address — not address(0), but a well-known unspendable
// address some wallets/tools send tokens to as a manual burn instead of
// calling the token's own burn() function. Confirmed happening on real
// STAG transfers — the zeroAddress-only check below was missing these
// entirely, on top of the token_address schema bug (see the comment at the
// token_burns upsert).
const DEAD_ADDRESS = getAddress("0x000000000000000000000000000000000000dEaD");

const POLL_INTERVAL_MS = 8000;
const MAX_BLOCK_RANGE = 5000n;
const FEE_CLAIM_INTERVAL_MS = 4 * 60 * 60 * 1000;
// Frequent enough that "today" in the analytics modal never looks stale
// for long, cheap enough (one small query pass per chain) not to matter.
const DAILY_STATS_INTERVAL_MS = 15 * 60 * 1000;
// Shorter than DAILY_STATS_INTERVAL_MS — the "daily" (last 24h) analytics
// view this backs is the more actively-watched one, so staleness is more
// noticeable there than on the monthly/all-time views daily_stats serves.
const HOURLY_STATS_INTERVAL_MS = 3 * 60 * 1000;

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

async function indexChain(cfg: (typeof chains)[number]) {
  const client = createPublicClient({ transport: http(cfg.rpcUrl) });
  const chainRow = await ensureChainRow(cfg);

  const latest = await client.getBlockNumber();
  const safeBlock = latest - BigInt(cfg.confirmations);
  let fromBlock = BigInt(chainRow.last_indexed_block) + 1n;

  if (fromBlock > safeBlock) return;

  const toBlock = fromBlock + MAX_BLOCK_RANGE < safeBlock ? fromBlock + MAX_BLOCK_RANGE : safeBlock;

  // --- 1. New launches from the factory ---
  const launchLogs = await client.getLogs({
    address: cfg.factoryAddress,
    events: factoryEventsAbi,
    fromBlock,
    toBlock,
  });

  // Tracks launches genuinely new in this pass (not just re-upserted) so
  // their LaunchToken/StakingPool can be auto-verified on Blockscout below —
  // once, the moment they're first seen, not on every reprocess.
  const freshlyLaunched: { tokenAddress: string; positionId: string; poolAddress: string; name: string; symbol: string }[] = [];

  for (const log of launchLogs) {
    if (log.eventName !== "TokenLaunched") continue;
    const { positionId, token, creator, name, symbol, nftTokenId, pool } = log.args as any;
    const tokenAddress = getAddress(token);
    const block = await client.getBlock({ blockNumber: log.blockNumber! });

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
  const feeLockerAddress = (await client.readContract({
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

  const feeLockerLogs = await client.getLogs({
    address: feeLockerAddress,
    events: feeLockerEventsAbi,
    fromBlock,
    toBlock,
  });

  for (const log of feeLockerLogs) {
    const block = await client.getBlock({ blockNumber: log.blockNumber! });

    if (log.eventName === "PositionLocked") {
      const { positionId, stakingPool } = log.args as any;
      const { data: launch } = await supabase
        .from("launches")
        .select("id, creator")
        .eq("chain_id", chainRow.id)
        .eq("position_id", (positionId as bigint).toString())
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
  const { data: knownLaunches } = await supabase
    .from("launches")
    .select("id, pool_address, token_address")
    .eq("chain_id", chainRow.id);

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

    const swapLogs = await client.getLogs({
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
    const swapExecutedLogs = await client.getLogs({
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

      const block = await client.getBlock({ blockNumber: log.blockNumber! });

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
          isFeeLiquidation,
        });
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

    const transferLogs = await client.getLogs({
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

      const block = await client.getBlock({ blockNumber: log.blockNumber! });

      const isAutoClaimBurn = getAddress(from) === feeLockerAddress;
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
      const stakingLogs = await client.getLogs({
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
          const block = await client.getBlock({ blockNumber: log.blockNumber! });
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

  // --- 6. Advance the checkpoint ---
  await supabase.from("chains").update({ last_indexed_block: toBlock.toString() }).eq("id", chainRow.id);

  console.log(`[${cfg.slug}] indexed up to block ${toBlock}`);
}

function scheduleFeeClaimer() {
  const tick = () => runFeeClaimer().catch((err) => console.error("[feeClaimer] run failed:", err));
  tick(); // catch up immediately on boot rather than waiting up to 4h after a deploy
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

async function main() {
  console.log(`Starting indexer for ${chains.length} chain(s)...`);
  scheduleFeeClaimer();
  scheduleDailyStats();
  scheduleHourlyStats();
  while (true) {
    await Promise.all(
      chains.map((cfg) =>
        indexChain(cfg).catch((err) => console.error(`[${cfg.slug}] indexing error:`, err))
      )
    );
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
}

main();
