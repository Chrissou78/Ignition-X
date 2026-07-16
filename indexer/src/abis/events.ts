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
      { name: "creator", type: "address", indexed: false },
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
