// indexer/src/nftMetadata.ts
//
// Resolves each NFT's own image out of its ERC-721 metadata:
//   tokenURI(tokenId) -> JSON document -> .image -> nft_tokens.image_url
//
// Why this exists: nft_tokens.image_url has been in the schema since the
// original NFT launchpad migration as a "per-token override", but nothing
// ever wrote it. The frontend falls back to the COLLECTION's cover image
// when it's null, so a collection with genuinely unique art per token
// rendered the same picture on every card in our own UI — while any
// external marketplace reading tokenURI directly showed the real art.
//
// Deliberately a background pass rather than inline in the mint handler:
// resolving metadata means N HTTP round-trips to a gateway that may be
// slow, rate-limiting, or serving an unpinned CID, and none of that should
// be able to stall or fail the event-ingest loop that everything else in
// the indexer depends on.
import { getAddress, type PublicClient } from "viem";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChainConfig } from "./config/chains.js";

// Matches frontend/lib/pinata.ts's convention so uploads and reads go
// through the same gateway by default.
const RAW_GATEWAY = process.env.PINATA_GATEWAY ?? "gateway.pinata.cloud";
const GATEWAY_BASE = /^https?:\/\//.test(RAW_GATEWAY) ? RAW_GATEWAY : `https://${RAW_GATEWAY}`;

// A token whose metadata is genuinely unreachable (unpinned CID, malformed
// JSON, a creator who never uploaded anything) must not be retried on every
// poll cycle forever.
const MAX_ATTEMPTS = 5;
const RETRY_BACKOFF_MS = 30 * 60 * 1000; // 30min between attempts on the same token
const BATCH_SIZE = 25; // per chain, per poll — bounded so this never dominates a cycle
const FETCH_TIMEOUT_MS = 10_000;

const tokenUriAbi = [
  { type: "function", name: "tokenURI", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ type: "string" }] },
] as const;

/// Rewrites ipfs:// (and bare-CID) references to an HTTP gateway URL.
/// Leaves already-HTTP URLs and inline data: URIs untouched.
export function toHttpUrl(uri: string): string | null {
  const trimmed = uri.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("data:")) return trimmed; // fully on-chain/inline metadata, nothing to fetch
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("ipfs://")) {
    // ipfs://CID/path and the legacy ipfs://ipfs/CID/path form
    const path = trimmed.slice("ipfs://".length).replace(/^ipfs\//, "");
    return `${GATEWAY_BASE}/ipfs/${path}`;
  }
  if (trimmed.startsWith("ar://")) return `https://arweave.net/${trimmed.slice("ar://".length)}`;
  // A bare CID (v0 Qm… or v1 baf…) with no scheme.
  if (/^(Qm[1-9A-HJ-NP-Za-km-z]{44}|baf[a-z0-9]{20,})(\/.*)?$/.test(trimmed)) {
    return `${GATEWAY_BASE}/ipfs/${trimmed}`;
  }
  return null;
}

/// Reads a data: URI's JSON payload without a network round-trip — some
/// collections embed metadata fully on-chain this way.
function parseDataUri(uri: string): any | null {
  try {
    const comma = uri.indexOf(",");
    if (comma === -1) return null;
    const header = uri.slice(0, comma);
    const payload = uri.slice(comma + 1);
    const decoded = header.includes(";base64")
      ? Buffer.from(payload, "base64").toString("utf8")
      : decodeURIComponent(payload);
    return JSON.parse(decoded);
  } catch {
    return null;
  }
}

async function fetchJson(url: string): Promise<any | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/// One bounded pass over this chain's unresolved tokens. Never throws —
/// a failure here must not interrupt the caller's polling cycle.
export async function resolveNftTokenImages(
  cfg: ChainConfig,
  chainRowId: number,
  client: PublicClient,
  supabase: SupabaseClient
): Promise<void> {
  try {
    const backoffCutoff = new Date(Date.now() - RETRY_BACKOFF_MS).toISOString();

    const { data: pending, error } = await supabase
      .from("nft_tokens")
      .select("id, token_id, metadata_attempts, nft_collections ( collection_address )")
      .eq("chain_id", chainRowId)
      .is("metadata_resolved_at", null)
      .lt("metadata_attempts", MAX_ATTEMPTS)
      .or(`metadata_last_attempt_at.is.null,metadata_last_attempt_at.lt.${backoffCutoff}`)
      .order("metadata_last_attempt_at", { ascending: true, nullsFirst: true })
      .limit(BATCH_SIZE);

    if (error) {
      console.error(`[${cfg.slug}] nft metadata: query failed:`, error.message);
      return;
    }
    if (!pending || pending.length === 0) return;

    let resolved = 0;
    for (const row of pending) {
      const collectionAddress = (row as any).nft_collections?.collection_address as string | undefined;
      if (!collectionAddress) continue;

      let imageUrl: string | null = null;
      try {
        const tokenUri = (await client.readContract({
          address: getAddress(collectionAddress),
          abi: tokenUriAbi,
          functionName: "tokenURI",
          args: [BigInt(row.token_id as string)],
        })) as string;

        const metadata = tokenUri.startsWith("data:")
          ? parseDataUri(tokenUri)
          : await (async () => {
              const url = toHttpUrl(tokenUri);
              return url ? await fetchJson(url) : null;
            })();

        // `image` is the ERC-721 metadata standard field; image_url is a
        // common non-standard alias worth accepting too.
        const rawImage = metadata?.image ?? metadata?.image_url;
        if (typeof rawImage === "string") imageUrl = toHttpUrl(rawImage);
      } catch {
        // Falls through to the attempt bump below — tokenURI can revert on
        // a burned token, or the gateway can simply be down right now.
      }

      // A successful fetch that legitimately has no image still counts as
      // resolved (metadata_resolved_at set, image_url left null) — the
      // frontend's cover-image fallback is the right answer there, and
      // re-fetching it every 30min forever would be pure waste.
      if (imageUrl !== null) {
        await supabase
          .from("nft_tokens")
          .update({
            image_url: imageUrl,
            metadata_resolved_at: new Date().toISOString(),
            metadata_last_attempt_at: new Date().toISOString(),
            metadata_attempts: (row.metadata_attempts as number) + 1,
          })
          .eq("id", row.id);
        resolved++;
      } else {
        const attempts = (row.metadata_attempts as number) + 1;
        await supabase
          .from("nft_tokens")
          .update({
            metadata_attempts: attempts,
            metadata_last_attempt_at: new Date().toISOString(),
            // Out of retries: mark it resolved-with-no-image so the queue
            // drains instead of carrying dead weight forever. The cover
            // image keeps standing in for it in the UI.
            metadata_resolved_at: attempts >= MAX_ATTEMPTS ? new Date().toISOString() : null,
          })
          .eq("id", row.id);
      }
    }

    if (resolved > 0) console.log(`[${cfg.slug}] nft metadata: resolved ${resolved}/${pending.length} token image(s)`);
  } catch (err) {
    console.error(`[${cfg.slug}] nft metadata: unexpected failure:`, err);
  }
}

/// Called when a creator repoints baseURI (delayed reveal, or a fix for a
/// wrong/dead CID) — every already-resolved image under the old directory
/// is now stale, so the whole collection goes back in the resolver's queue.
export async function invalidateCollectionMetadata(
  cfg: ChainConfig,
  collectionId: number,
  supabase: SupabaseClient
): Promise<void> {
  const { error } = await supabase
    .from("nft_tokens")
    .update({ image_url: null, metadata_resolved_at: null, metadata_attempts: 0, metadata_last_attempt_at: null })
    .eq("collection_id", collectionId);
  if (error) console.error(`[${cfg.slug}] nft metadata: invalidate failed for collection ${collectionId}:`, error.message);
  else console.log(`[${cfg.slug}] nft metadata: baseURI changed, re-queued collection ${collectionId} for re-resolution`);
}
