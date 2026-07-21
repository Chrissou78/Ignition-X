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
