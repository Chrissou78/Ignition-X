// MusicCampaignFactory.sol — one CampaignCreated per createCampaign() call.
// The event's own `campaign` field is just an alias for `token` (see
// MusicCampaignFactory.sol's emit line) — token address is what everything
// downstream (RevenueShareToken transfers, DividendDistributor's `token`
// immutable) keys on, so that's what music_campaigns is keyed by too.
export const musicCampaignFactoryEventsAbi = [
  {
    type: "event",
    name: "CampaignCreated",
    inputs: [
      { name: "campaign", type: "address", indexed: true },
      { name: "artist", type: "address", indexed: true },
      { name: "token", type: "address", indexed: false },
      { name: "sale", type: "address", indexed: false },
      { name: "distributor", type: "address", indexed: false },
      { name: "name", type: "string", indexed: false },
      { name: "revenueShareBps", type: "uint16", indexed: false },
      { name: "agreementDocHash", type: "bytes32", indexed: false },
    ],
  },
] as const;

// MusicRevenueSale.sol — one instance per campaign, watched per sale address
// the same way each NFT collection clone is watched in nftEvents.ts.
export const musicRevenueSaleEventsAbi = [
  {
    type: "event",
    name: "Invested",
    inputs: [
      { name: "investor", type: "address", indexed: true },
      { name: "amountUsdg", type: "uint256", indexed: false },
      { name: "tokenAllocation", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "SaleClosed",
    inputs: [
      { name: "result", type: "uint8", indexed: false }, // State enum: 0=Active,1=Funded,2=Failed (Active never emitted here)
      { name: "totalRaised", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "TokensClaimed",
    inputs: [
      { name: "investor", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "RefundClaimed",
    inputs: [
      { name: "investor", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "ArtistProceedsWithdrawn",
    inputs: [{ name: "amount", type: "uint256", indexed: false }],
  },
] as const;

// DividendDistributor.sol — one instance per campaign's RevenueShareToken.
export const dividendDistributorEventsAbi = [
  {
    type: "event",
    name: "DistributionCreated",
    inputs: [
      { name: "distributionId", type: "uint256", indexed: true },
      { name: "paymentToken", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
      { name: "snapshotId", type: "uint256", indexed: false },
      { name: "description", type: "string", indexed: false },
    ],
  },
  {
    type: "event",
    name: "DividendClaimed",
    inputs: [
      { name: "distributionId", type: "uint256", indexed: true },
      { name: "investor", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
      { name: "fee", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "UnclaimedReclaimed",
    inputs: [
      { name: "distributionId", type: "uint256", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "DistributionCancelled",
    inputs: [
      { name: "distributionId", type: "uint256", indexed: true },
      { name: "amountReturned", type: "uint256", indexed: false },
    ],
  },
] as const;

// Read-only ABI fragment for the handful of public getters on
// MusicRevenueSale/RevenueShareToken that CampaignCreated itself doesn't
// carry (symbol, totalSupply-for-sale, fundingGoal, deadline,
// platformFeeBps) — same "read the contract, don't guess" philosophy as
// nft_collections' getCollectionInfo() read in indexer.ts.
export const musicRevenueSaleReadAbi = [
  { type: "function", name: "totalSupplyForSale", inputs: [], outputs: [{ type: "uint256" }], stateMutability: "view" },
  { type: "function", name: "fundingGoal", inputs: [], outputs: [{ type: "uint256" }], stateMutability: "view" },
  { type: "function", name: "deadline", inputs: [], outputs: [{ type: "uint256" }], stateMutability: "view" },
  { type: "function", name: "platformFeeBps", inputs: [], outputs: [{ type: "uint16" }], stateMutability: "view" },
] as const;

export const revenueShareTokenReadAbi = [
  { type: "function", name: "symbol", inputs: [], outputs: [{ type: "string" }], stateMutability: "view" },
] as const;
