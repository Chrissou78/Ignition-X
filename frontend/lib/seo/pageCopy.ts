// Title and description per page, in one place so the copy can be reviewed together. Titles carry no brand: the root
// layout's template appends " | Ignition X".
export type PageKey =
  | "board" | "create" | "swap" | "pool" | "stake" | "lock" | "leaderboard" | "disperse"
  | "calculator" | "bet" | "nft" | "nftMarketplace" | "rwa" | "docs";

export const PAGE_COPY: Record<PageKey, { title: string; description: string }> = {
  board: {
    title: "Fair token launches on-chain",
    description: "Launch or trade tokens on-chain. No mempool, liquidity locked for good, your choice of pair, and fees routed to stakers, the creator or a burn.",
  },
  create: {
    title: "Launch a token",
    description: "Launch a token on-chain: choose its pair currency, where trading fees go, an optional creator tax, a whitelist and an optional first buy.",
  },
  swap: {
    title: "Swap and bridge",
    description: "Swap tokens on-chain, or bridge to and from other chains, with the best route across pools, wrapping and multi-hop paths found for you.",
  },
  pool: {
    title: "Provide liquidity",
    description: "Add Uniswap V3 liquidity on-chain: pick a fee tier and a price range, then earn a share of the trading fees on every swap through it.",
  },
  stake: {
    title: "Stake and earn",
    description: "Stake Ignition X tokens and earn a share of their trading fees, paid in the pair currency such as ETH or USDG, for as long as you stay staked.",
  },
  lock: {
    title: "Token locker",
    description: "Lock tokens or Uniswap V3 and V4 LP positions on-chain, plain or vesting, and keep earning staking yield and LP fees while locked.",
  },
  leaderboard: {
    title: "Leaderboard",
    description: "Ignition X projects ranked by volume, trades, all-time-high market cap and holders, and builders ranked by their cumulative on-chain record.",
  },
  disperse: {
    title: "Multi-sender",
    description: "Send ETH or any token to many wallets in one on-chain transaction. Paste the addresses and amounts, check the total, and send.",
  },
  calculator: {
    title: "Profit calculator",
    description: "Pick a token and an ETH amount to buy, then slide to a target market cap to see what your holdings could be worth, with optional staking yield added.",
  },
  bet: {
    title: "Sports betting and predictions",
    description: "Parimutuel NFL and NCAA betting plus prediction markets on-chain: winners share the pot, and the 10% fee applies to winnings only.",
  },
  nft: {
    title: "NFT launchpad",
    description: "Create and mint NFT collections on-chain with Ignition X: set the supply, price and royalties, then trade them on the marketplace.",
  },
  nftMarketplace: {
    title: "NFT marketplace",
    description: "Browse every active listing across Ignition X NFT collections on-chain, sort by price or recency, and open a listing to buy it.",
  },
  rwa: {
    title: "Music revenue shares",
    description: "Back artists on-chain by buying tokens that share in a release's revenue, paid out to holders in USDG. Coming soon on Ignition X.",
  },
  docs: {
    title: "Docs",
    description: "How Ignition X works: launching a token, swaps and cross-chain bridging, staking, where trading fees go, the locked liquidity, and V2 launches.",
  },
};
