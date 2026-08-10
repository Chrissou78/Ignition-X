// TokenLocker.sol — one fixed contract per chain (never redeployed per
// lock, unlike LaunchToken), so its own on-chain lockId counter is safe to
// key rows on directly, same reasoning as NFTMarketplace's listingId.
export const tokenLockerEventsAbi = [
  {
    type: "event",
    name: "Locked",
    inputs: [
      { name: "lockId", type: "uint256", indexed: true },
      { name: "token", type: "address", indexed: true },
      { name: "owner", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
      { name: "unlockTime", type: "uint256", indexed: false },
      { name: "stakingPool", type: "address", indexed: false },
    ],
  },
  {
    type: "event",
    name: "Unlocked",
    inputs: [
      { name: "lockId", type: "uint256", indexed: true },
      { name: "principal", type: "uint256", indexed: false },
      { name: "wethReward", type: "uint256", indexed: false },
      { name: "tokenReward", type: "uint256", indexed: false },
      { name: "wethFee", type: "uint256", indexed: false },
      { name: "tokenFee", type: "uint256", indexed: false },
    ],
  },
] as const;
