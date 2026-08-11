// frontend/lib/nftApi.ts
// NFT launchpad's off-chain data layer — mirrors frontend/lib/api.ts's
// shape exactly (getLaunches/getToken/saveLaunchMetadata) but against the
// nft_collections/nft_tokens/nft_collection_metadata tables from
// indexer/migrations/2026-08-07-nft-launchpad.sql.
import { ChainUiConfig } from "@/config/chains";
import { supabase } from "@/lib/supabase";

export interface NftCollectionRow {
  id: number;
  chain_id: number;
  collection_address: string;
  creator: string;
  name: string;
  symbol: string;
  max_supply: string;
  mint_price: string;
  max_per_wallet: string;
  royalty_bps: number;
  base_uri: string | null;
  cover_image_url: string | null;
  description: string | null;
  tx_hash: string;
  block_number: string;
  timestamp: string;
}

export interface NftCollectionMetadataRow {
  banner_url: string | null;
  website_url: string | null;
  twitter_url: string | null;
  discord_url: string | null;
  telegram_url: string | null;
  extra_socials: unknown;
}

export interface NftCollectionListRow extends NftCollectionRow {
  nft_collection_metadata: NftCollectionMetadataRow | null;
  minted_count: number;
  floor_price: string | null;
}

// Resolves chains.id from slug — same lookup every other data-fetching
// function in this codebase does first (chain_id FK always points at the
// internal row id, never the raw EVM chain id).
async function resolveChainId(chainSlug: string): Promise<number | null> {
  const { data } = await supabase.from("chains").select("id").eq("slug", chainSlug).single();
  return data?.id ?? null;
}

export async function getNftCollections(chain: ChainUiConfig, limit = 100): Promise<NftCollectionListRow[]> {
  const chainId = await resolveChainId(chain.slug);
  if (chainId === null) return [];

  const { data: collections, error } = await supabase
    .from("nft_collections")
    .select("*, nft_collection_metadata (banner_url, website_url, twitter_url, discord_url, telegram_url, extra_socials)")
    .eq("chain_id", chainId)
    // Chain order — nft_collections is one row per creation transaction, so
    // the row id breaks a same-block tie. See lib/chainOrder.ts.
    .order("block_number", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);

  if (error) throw error;
  if (!collections || collections.length === 0) return [];

  // Minted count + floor price aren't columns — derive them with two small
  // aggregate queries rather than pulling every row of nft_tokens/
  // nft_listings down to the client just to count/min them.
  const collectionIds = collections.map((c) => c.id);

  const { data: tokenCounts } = await supabase
    .from("nft_tokens")
    .select("collection_id")
    .in("collection_id", collectionIds);
  const countByCollection = new Map<number, number>();
  for (const row of tokenCounts ?? []) {
    countByCollection.set(row.collection_id, (countByCollection.get(row.collection_id) ?? 0) + 1);
  }

  const { data: activeListings } = await supabase
    .from("nft_listings")
    .select("collection_id, price")
    .in("collection_id", collectionIds)
    .eq("active", true);
  const floorByCollection = new Map<number, string>();
  for (const row of activeListings ?? []) {
    const current = floorByCollection.get(row.collection_id);
    if (!current || BigInt(row.price) < BigInt(current)) floorByCollection.set(row.collection_id, row.price);
  }

  return collections.map((c) => ({
    ...c,
    minted_count: countByCollection.get(c.id) ?? 0,
    floor_price: floorByCollection.get(c.id) ?? null,
  }));
}

export interface NftTokenRow {
  id: number;
  token_id: string;
  owner: string;
  minted_by: string;
  minted_price: string;
  image_url: string | null;
  minted_tx_hash: string;
  minted_timestamp: string;
}

export interface NftCollectionDetailRow extends NftCollectionRow {
  nft_collection_metadata: NftCollectionMetadataRow | null;
}

export async function getNftCollection(chain: ChainUiConfig, collectionAddress: string): Promise<NftCollectionDetailRow | null> {
  const chainId = await resolveChainId(chain.slug);
  if (chainId === null) return null;

  const { data, error } = await supabase
    .from("nft_collections")
    .select("*, nft_collection_metadata (banner_url, website_url, twitter_url, discord_url, telegram_url, extra_socials)")
    .eq("chain_id", chainId)
    .ilike("collection_address", collectionAddress)
    .maybeSingle();

  if (error) throw error;
  return data as NftCollectionDetailRow | null;
}

export async function getNftTokens(collectionId: number, limit = 200): Promise<NftTokenRow[]> {
  const { data, error } = await supabase
    .from("nft_tokens")
    .select("id, token_id, owner, minted_by, minted_price, image_url, minted_tx_hash, minted_timestamp")
    .eq("collection_id", collectionId)
    .order("token_id", { ascending: true })
    .limit(limit);
  if (error) throw error;
  return data ?? [];
}

export interface NftListingRow {
  id: number;
  listing_id: string;
  token_id: string;
  seller: string;
  price: string;
  timestamp: string;
  // Chain ordering key — see lib/chainOrder.ts. nft_listings has no
  // log_index (one row per listing transaction), so `id` is the tiebreaker.
  block_number: string;
}

export interface MarketplaceListingRow {
  id: number;
  listing_id: string;
  token_id: string;
  seller: string;
  price: string;
  timestamp: string;
  // Chain ordering key — the marketplace page's "newest" sort runs
  // client-side over these rows, so it needs this, not the timestamp.
  // See lib/chainOrder.ts.
  block_number: string;
  nft_collections: { collection_address: string; name: string; symbol: string; cover_image_url: string | null } | null;
}

// Cross-collection browse for the marketplace page — one query joined to
// nft_collections rather than N per-collection queries.
export async function getAllActiveListings(chain: ChainUiConfig, limit = 200): Promise<MarketplaceListingRow[]> {
  const chainId = await resolveChainId(chain.slug);
  if (chainId === null) return [];

  const { data, error } = await supabase
    .from("nft_listings")
    .select("id, listing_id, token_id, seller, price, timestamp, block_number, nft_collections!inner (collection_address, name, symbol, cover_image_url)")
    .eq("chain_id", chainId)
    .eq("active", true)
    // See lib/chainOrder.ts — block_number is also selected so the
    // marketplace page's client-side "newest" sort can use it.
    .order("block_number", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);

  if (error) throw error;
  return (data ?? []) as unknown as MarketplaceListingRow[];
}

export async function getActiveListingsForCollection(collectionId: number): Promise<NftListingRow[]> {
  const { data, error } = await supabase
    .from("nft_listings")
    .select("id, listing_id, token_id, seller, price, timestamp, block_number")
    .eq("collection_id", collectionId)
    .eq("active", true)
    .order("price", { ascending: true });
  if (error) throw error;
  return data ?? [];
}

export interface NftTransferRow {
  from_address: string;
  to_address: string;
  tx_hash: string;
  timestamp: string;
  // Chain ordering key — see lib/chainOrder.ts.
  block_number: string;
  log_index: string;
}

export async function getNftTransferHistory(collectionId: number, tokenId: string): Promise<NftTransferRow[]> {
  const { data, error } = await supabase
    .from("nft_transfers")
    .select("from_address, to_address, tx_hash, timestamp, block_number, log_index")
    .eq("collection_id", collectionId)
    .eq("token_id", tokenId)
    // A token's transfer history is exactly the case where two events can
    // share a block — a mint and an immediate transfer, or a marketplace
    // sale's two legs. See lib/chainOrder.ts.
    .order("block_number", { ascending: false })
    .order("log_index", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export interface SaveCollectionMetadataInput {
  chainId: number;
  collectionAddress: string;
  bannerUrl?: string;
  websiteUrl?: string;
  twitterUrl?: string;
  discordUrl?: string;
  extraSocials?: unknown[];
  telegramUrl?: string;
}

// Optimistic off-chain cache write, same "on-chain is the real source of
// truth, this is just so the UI has data before the indexer catches up"
// philosophy as saveLaunchMetadata in lib/api.ts. Collection description/
// baseURI/royalty come from the on-chain CollectionInfo struct — this only
// ever writes fields with no on-chain equivalent (banner, socials).
export async function saveNftCollectionMetadata(input: SaveCollectionMetadataInput): Promise<void> {
  const { error } = await supabase.from("nft_collection_metadata").insert({
    chain_id: input.chainId,
    collection_address: input.collectionAddress,
    banner_url: input.bannerUrl || null,
    website_url: input.websiteUrl || null,
    twitter_url: input.twitterUrl || null,
    discord_url: input.discordUrl || null,
    telegram_url: input.telegramUrl || null,
  });
  if (error) throw error;
}
