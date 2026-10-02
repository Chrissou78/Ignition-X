export const factoryEventsAbi = [
  {
    type: "event",
    name: "TokenLaunched",
    inputs: [
      { name: "positionId", type: "uint256", indexed: true },
      { name: "token", type: "address", indexed: true },
      { name: "creator", type: "address", indexed: true },
      { name: "name", type: "string", indexed: false },
      { name: "symbol", type: "string", indexed: false },
      { name: "nftTokenId", type: "uint256", indexed: false },
      { name: "pool", type: "address", indexed: false },
      // Added when LaunchFactory.sol was wired to StakingPoolFactory (V4).
      // Missing this field changes the event's topic0 hash entirely, so
      // getLogs() silently returned zero matches for every post-V4 factory
      // until this was fixed — not a partial-decode issue, a total miss.
      { name: "stakingPool", type: "address", indexed: false },
    ],
  },
  // Which contract receives a launch's LP fees: emitted once at launch and again
  // whenever an admin switch or a community takeover repoints the position.
  {
    type: "event",
    name: "LaunchRewardMode",
    inputs: [
      { name: "positionId", type: "uint256", indexed: true },
      { name: "token", type: "address", indexed: true },
      { name: "creatorFees", type: "bool", indexed: false },
      { name: "rewardTarget", type: "address", indexed: false },
    ],
  },
  {
    type: "event",
    name: "PositionRewardTargetChanged",
    inputs: [
      { name: "positionId", type: "uint256", indexed: true },
      { name: "newTarget", type: "address", indexed: false },
    ],
  },
] as const;

export const feeLockerEventsAbi = [
  {
    type: "event",
    name: "PositionLocked",
    inputs: [
      { name: "positionId", type: "uint256", indexed: true },
      { name: "nftTokenId", type: "uint256", indexed: true },
      { name: "projectToken", type: "address", indexed: true },
      // FeeLocker.sol's 4th field is `stakingPool`, not `creator` — the topic0
      // hash only depends on types (all four match), so this mislabel didn't
      // break event matching, but it did mean this handler was writing the
      // staking pool's address into fee_locker_positions.creator_owner/
      // creator_recipient. FeeLocker no longer tracks a per-position creator
      // at all (see its own "creators receive nothing" design), so there's
      // no real creator value this event could ever give us.
      { name: "stakingPool", type: "address", indexed: false },
    ],
  },
  {
    type: "event",
    name: "FeesCollected",
    inputs: [
      { name: "positionId", type: "uint256", indexed: true },
      { name: "amountToCreator", type: "uint256", indexed: false },
      { name: "amountToPlatform", type: "uint256", indexed: false },
    ],
  },
] as const;

export const poolEventsAbi = [
  {
    type: "event",
    name: "Swap",
    inputs: [
      { name: "sender", type: "address", indexed: true },
      { name: "recipient", type: "address", indexed: true },
      { name: "amount0", type: "int256", indexed: false },
      { name: "amount1", type: "int256", indexed: false },
      { name: "sqrtPriceX96", type: "uint160", indexed: false },
      { name: "liquidity", type: "uint128", indexed: false },
      { name: "tick", type: "int24", indexed: false },
    ],
  },
] as const;

// PlatformFeeRouterV2's own record of who actually initiated a swap. Every
// swap routes through this contract, which receives the pool's output itself
// (Uniswap's Swap.recipient is always the router, never the trader) before
// forwarding the net amount on — so this event, not the pool's Swap event, is
// the only reliable source for "whose trade was this."
export const platformFeeRouterEventsAbi = [
  {
    type: "event",
    name: "SwapExecuted",
    inputs: [
      { name: "user", type: "address", indexed: true },
      { name: "tokenIn", type: "address", indexed: false },
      { name: "tokenOut", type: "address", indexed: false },
      { name: "amountIn", type: "uint256", indexed: false },
      { name: "grossOut", type: "uint256", indexed: false },
      { name: "feeAmount", type: "uint256", indexed: false },
      { name: "netOut", type: "uint256", indexed: false },
      { name: "multihop", type: "bool", indexed: false },
    ],
  },
] as const;

// StakingPool.sol — tracks each wallet's own staked balance per pool.
// BonusConverted also adds to a user's staked balance (locked bonus tokens
// from converting a pending WETH reward), same as a Staked deposit — it's
// real capital added to totalStaked, just sourced from rewards instead of
// the wallet, so it counts here too.
export const stakingPoolEventsAbi = [
  {
    type: "event",
    name: "Staked",
    inputs: [
      { name: "user", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "Unstaked",
    inputs: [
      { name: "user", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "BonusConverted",
    inputs: [
      { name: "user", type: "address", indexed: true },
      { name: "wethConverted", type: "uint256", indexed: false },
      { name: "tokensOut", type: "uint256", indexed: false },
      { name: "unlockAt", type: "uint64", indexed: false },
    ],
  },
  // Fired every time FeeLocker's staking-side split lands in the pool
  // (collectAndDistribute -> StakingPool.notifyReward) — the only source of
  // real reward inflow this contract has. Tracked so a trailing-window APY
  // can be computed from actual historical reward flow instead of a single
  // instantaneous on-chain snapshot (see indexer.ts section 5 and
  // migrations/2026-08-06-staking-reward-events.sql).
  {
    type: "event",
    name: "RewardNotified",
    inputs: [
      { name: "wethAmount", type: "uint256", indexed: false },
      { name: "tokenToRewards", type: "uint256", indexed: false },
      { name: "tokenToBonusReserve", type: "uint256", indexed: false },
    ],
  },
] as const;

export const erc20TransferEventAbi = [
  {
    type: "event",
    name: "Transfer",
    inputs: [
      { name: "from", type: "address", indexed: true },
      { name: "to", type: "address", indexed: true },
      { name: "value", type: "uint256", indexed: false },
    ],
  },
] as const;
