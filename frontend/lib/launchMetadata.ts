// Shared by the create flows, the token page's edit panel and /api/save-metadata.
//
// A launch's description, logo and main links live on-chain (TokenInfo) and reach public.launch_metadata through
// /api/launch-metadata/sync, which reads them from the chain. Only what has no on-chain form (the banner and the
// extra links) needs the creator's signature, sent to /api/save-metadata. The browser never writes the table.
import { isSafeUrl, normalizeUrl } from "@/lib/url-safety";
import { CUSTOM_SOCIAL_PLATFORM, type ExtraSocial } from "@/lib/socialPlatforms";

/** The message the on-chain deployer signs to edit a token's metadata. /api/save-metadata verifies this exact text. */
export function buildMetadataSignPayload(chainId: number, tokenAddress: string, timestamp: number): string {
  return `Ignition X metadata update\nchainId:${chainId}\ntoken:${tokenAddress.toLowerCase()}\ntimestamp:${timestamp}`;
}

const SYNC_RETRY_MS = 3_000;
const SYNC_GIVE_UP_MS = 90_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Asks the server to copy the token's on-chain metadata into launch_metadata. The indexer needs 10 to 30 seconds to
 * record a new launch and the server answers 202 {pending} until it has, so this retries every 3 s for up to 90 s.
 * Returns true once the row exists (inserted now or already there), false if it never did or the server errored.
 */
export async function syncLaunchMetadata(
  chainId: number,
  tokenAddress: string,
  opts: { retryMs?: number; giveUpMs?: number } = {},
): Promise<boolean> {
  const retryMs = opts.retryMs ?? SYNC_RETRY_MS;
  const deadline = Date.now() + (opts.giveUpMs ?? SYNC_GIVE_UP_MS);
  for (;;) {
    try {
      const res = await fetch("/api/launch-metadata/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chainId, tokenAddress }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok) return true;
      // Anything but "not indexed yet" (or a rate limit, worth waiting out) is final.
      if (res.status !== 202 && res.status !== 429 && res.status < 500) return false;
    } catch {
      // A network blip is retried like a pending answer.
    }
    if (Date.now() + retryMs > deadline) return false;
    await sleep(retryMs);
  }
}

/** What the create form held when the launch was sent. */
export interface LaunchMetadataSnapshot {
  description: string;
  logoUrl?: string;
  bannerUrl?: string;
  website: string;
  twitter: string;
  telegram: string;
  discord: string;
  extraSocials: ExtraSocial[];
}

// The extra links that /api/save-metadata would accept: it refuses the whole save for one bad URL, and a launch
// accepts anything typed into the form, so anything it would refuse is dropped here rather than failing the rest.
function usableExtraSocials(rows: ExtraSocial[]): ExtraSocial[] {
  return rows
    .map((r) => ({ ...r, url: normalizeUrl(r.url), label: r.label?.trim() }))
    .filter((r) => isSafeUrl(r.url) && r.url.length <= 500 && (r.platform !== CUSTOM_SOCIAL_PLATFORM || !!r.label));
}

/** True when the creator gave something that exists only off-chain, so the launch needs one signature. */
export function hasOffchainExtras(snap: Pick<LaunchMetadataSnapshot, "bannerUrl" | "extraSocials">): boolean {
  return Boolean(snap.bannerUrl) || usableExtraSocials(snap.extraSocials).length > 0;
}

export type SignMessage = (args: { message: string }) => Promise<`0x${string}`>;

/**
 * Signs the metadata-update message with the creator's wallet and sends the full metadata (the banner and extra
 * links included) to /api/save-metadata, which replaces the row's fields. The row must exist (syncLaunchMetadata
 * first). Throws with a readable message when the signature is declined or the server refuses.
 */
export async function saveSignedLaunchMetadata(
  chainId: number,
  tokenAddress: string,
  snap: LaunchMetadataSnapshot,
  signMessage: SignMessage,
): Promise<void> {
  const timestamp = Date.now();
  const signature = await signMessage({ message: buildMetadataSignPayload(chainId, tokenAddress, timestamp) });
  // The server needs https URLs or nothing: an empty or unusable link (a bare @handle, say) is left out.
  const url = (v: string | undefined) => {
    const n = normalizeUrl(v ?? "");
    return n && isSafeUrl(n) ? n : undefined;
  };
  const res = await fetch("/api/save-metadata", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chainId,
      tokenAddress,
      signature,
      timestamp,
      description: snap.description.trim() || undefined,
      logoUrl: snap.logoUrl,
      bannerUrl: snap.bannerUrl,
      websiteUrl: url(snap.website),
      twitterUrl: url(snap.twitter),
      telegramUrl: url(snap.telegram),
      discordUrl: url(snap.discord),
      extraSocials: usableExtraSocials(snap.extraSocials),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? "Save failed");
}

export type LaunchMetadataOutcome = {
  /** The on-chain metadata is in the database (false: the indexer was too slow or the server failed). */
  synced: boolean;
  /** The creator gave a banner or extra links but the signed save did not happen or did not go through (including
   *  when the sync gave up first). Nothing will save them later: the creator adds them from the token page. */
  extrasPending: boolean;
};

/**
 * The whole post-launch metadata step for a create flow: sync from the chain, then, only if there is a banner or
 * extra links, one signature to store them. Never throws: a declined signature leaves the on-chain metadata saved
 * and reports extrasPending, so the launch itself is never failed by this.
 */
export async function finishLaunchMetadata(
  chainId: number,
  tokenAddress: string,
  snap: LaunchMetadataSnapshot,
  signMessage: SignMessage,
  onStatus?: (step: "syncing" | "signing") => void,
): Promise<LaunchMetadataOutcome> {
  onStatus?.("syncing");
  const synced = await syncLaunchMetadata(chainId, tokenAddress);
  if (!hasOffchainExtras(snap)) return { synced, extrasPending: false };
  // Without the synced row the signed save would have nothing to attach to. Nothing retries it later either (the
  // indexer's backfill only fills the on-chain columns), so the creator is told to add them from "Edit info".
  if (!synced) return { synced, extrasPending: true };
  onStatus?.("signing");
  try {
    await saveSignedLaunchMetadata(chainId, tokenAddress, snap, signMessage);
    return { synced, extrasPending: false };
  } catch (err) {
    console.warn("Banner and extra links not saved at launch:", err);
    return { synced, extrasPending: true };
  }
}
