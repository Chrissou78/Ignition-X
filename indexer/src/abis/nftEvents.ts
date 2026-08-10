// LaunchNFTFactory.sol — one CollectionLaunched per new clone.
export const nftFactoryEventsAbi = [
  {
    type: "event",
    name: "CollectionLaunched",
    inputs: [
      { name: "collection", type: "address", indexed: true },
      { name: "creator", type: "address", indexed: true },
      { name: "name", type: "string", indexed: false },
      { name: "symbol", type: "string", indexed: false },
      { name: "maxSupply", type: "uint256", indexed: false },
      { name: "mintPrice", type: "uint256", indexed: false },
    ],
  },
] as const;

// LaunchNFT.sol — one instance per collection (an EIP-1167 clone), watched
// per collection address the same way each launch's own project token is
// watched for Transfer events in indexer.ts's section 4. Minted also emits
// alongside the mint's own Transfer(from=0, to=minter, tokenId) — Minted
// carries pricePaid (needed for nft_tokens.minted_price), which Transfer
// alone doesn't have.
export const nftCollectionEventsAbi = [
  {
    type: "event",
    name: "Minted",
    inputs: [
      { name: "to", type: "address", indexed: true },
      { name: "tokenId", type: "uint256", indexed: true },
      { name: "pricePaid", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "Transfer",
    inputs: [
      { name: "from", type: "address", indexed: true },
      { name: "to", type: "address", indexed: true },
      { name: "tokenId", type: "uint256", indexed: true },
    ],
  },
  // Emitted when a creator repoints the collection's metadata directory —
  // a delayed reveal, or a fix for a wrong/dead CID. Every already-resolved
  // per-token image in that collection becomes stale, so the indexer resets
  // them for re-resolution (see indexer.ts's NFT section).
  {
    type: "event",
    name: "BaseURIUpdated",
    inputs: [{ name: "newBaseURI", type: "string", indexed: false }],
  },
] as const;

// NFTMarketplace.sol — one fixed contract per chain (never redeployed per
// collection, unlike LaunchNFT), so its own on-chain listingId/offerId
// counters are safe to key rows on directly.
export const nftMarketplaceEventsAbi = [
  {
    type: "event",
    name: "Listed",
    inputs: [
      { name: "listingId", type: "uint256", indexed: true },
      { name: "nftContract", type: "address", indexed: true },
      { name: "tokenId", type: "uint256", indexed: true },
      { name: "seller", type: "address", indexed: false },
      { name: "price", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "ListingCancelled",
    inputs: [{ name: "listingId", type: "uint256", indexed: true }],
  },
  {
    type: "event",
    name: "Sold",
    inputs: [
      { name: "listingId", type: "uint256", indexed: true },
      { name: "buyer", type: "address", indexed: true },
      { name: "price", type: "uint256", indexed: false },
      { name: "royaltyPaid", type: "uint256", indexed: false },
      { name: "platformFeePaid", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "OfferMade",
    inputs: [
      { name: "offerId", type: "uint256", indexed: true },
      { name: "nftContract", type: "address", indexed: true },
      { name: "tokenId", type: "uint256", indexed: true },
      { name: "buyer", type: "address", indexed: false },
      { name: "amount", type: "uint256", indexed: false },
      { name: "expiresAt", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "OfferCancelled",
    inputs: [{ name: "offerId", type: "uint256", indexed: true }],
  },
  {
    type: "event",
    name: "OfferAccepted",
    inputs: [
      { name: "offerId", type: "uint256", indexed: true },
      { name: "seller", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
] as const;
