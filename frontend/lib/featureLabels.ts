// Display names of the registry features, written to read well on their own: "Liquidity pools — coming to Base" and
// "Liquidity pools — coming soon". No chain or company name in them, so they are safe in page titles.
import type { FeatureKey } from "./chainRegistry";

export const FEATURE_LABEL: Record<FeatureKey, string> = {
  launchpad: "Launchpad",
  swap: "Swap",
  lock: "Token locker",
  pool: "Liquidity pools",
  disperse: "Multi-sender",
  bet: "Betting and predictions",
  nft: "NFT launchpad",
  rwa: "Music revenue shares",
  stake: "Staking",
  leaderboard: "Leaderboard",
  calculator: "Profit calculator",
};
