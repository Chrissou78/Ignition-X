// Shared throughput settings for the historical backfills.
//
// The numbers the backfills were born with — 5,000-block windows and a
// deliberate 1.5s pause between each — exist for ONE reason: the public
// Robinhood RPC 429s hard on a bulk scan. They are the right numbers for that
// endpoint and badly wrong for any other. Over the ~31M blocks since the
// first launch that is 6,200 windows and about two and a half hours spent
// asleep on purpose, before a single rate-limit retry.
//
// So the settings follow the endpoint. With RPC_URL_<CHAIN> set (see
// config/chains.ts) the self-throttling is dropped and the window widens; the
// public defaults are untouched when it is not.
//
// The window also ADAPTS. Providers disagree about how many blocks a
// getLogs may span and say so in different ways, so rather than guessing a
// number that works everywhere, a range rejection halves the window and
// retries. That converges on whatever the endpoint actually allows without
// anyone having to tune it.
import { hasPrivateRpc } from "../config/chains.js";

export interface ScanTuning {
  maxBlockRange: bigint;
  chunkDelayMs: number;
  label: string;
}

export function scanTuning(slug: string): ScanTuning {
  const envRange = process.env.BACKFILL_BLOCK_RANGE?.trim();
  const envDelay = process.env.BACKFILL_DELAY_MS?.trim();

  const priv = hasPrivateRpc(slug);
  const tuning: ScanTuning = priv
    ? { maxBlockRange: 20_000n, chunkDelayMs: 0, label: "private RPC" }
    : { maxBlockRange: 5_000n, chunkDelayMs: 1500, label: "public RPC (throttled)" };

  // Explicit env always wins — the adaptation below only ever shrinks, so a
  // deliberately large value is still worth being able to set.
  if (envRange) tuning.maxBlockRange = BigInt(envRange);
  if (envDelay) tuning.chunkDelayMs = Number(envDelay);
  if (envRange || envDelay) tuning.label += " (env override)";

  return tuning;
}

export const sleep = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

const MAX_429_RETRIES = 8;

function isRateLimit(err: any): boolean {
  return (
    err?.code === 429 ||
    err?.status === 429 ||
    err?.details === "Too Many Requests" ||
    err?.cause?.code === 429 ||
    /too many requests|rate.?limit/i.test(String(err?.shortMessage ?? err?.message ?? ""))
  );
}

/** A provider refusing the block span, however it chooses to phrase it. */
export function isRangeTooLarge(err: any): boolean {
  const msg = String(err?.shortMessage ?? err?.message ?? err?.details ?? "");
  return /range|too many results|more than .* results|limit exceeded|block range|query timeout/i.test(msg);
}

export async function withRateLimitRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      if (!isRateLimit(err) || attempt >= MAX_429_RETRIES) throw err;
      const backoffMs = 1000 * 2 ** attempt;
      console.warn(`  rate-limited, retrying in ${backoffMs}ms (attempt ${attempt + 1}/${MAX_429_RETRIES})`);
      await sleep(backoffMs);
    }
  }
}

/**
 * Walk a block range, shrinking the window whenever the provider rejects it.
 *
 * `onWindow` is called with each accepted [from, to]. A range rejection halves
 * the window and retries the SAME start, so nothing is skipped — the failure
 * mode of a fixed window is silently missing whatever was in the range that
 * errored.
 */
export async function scanRange(
  from: bigint,
  to: bigint,
  tuning: ScanTuning,
  onWindow: (from: bigint, to: bigint) => Promise<void>,
  onProgress?: (at: bigint, window: bigint) => void
): Promise<void> {
  let window = tuning.maxBlockRange;
  let start = from;

  while (start <= to) {
    const end = start + window - 1n > to ? to : start + window - 1n;
    try {
      await withRateLimitRetry(() => onWindow(start, end));
    } catch (err: any) {
      if (isRangeTooLarge(err) && window > 100n) {
        window = window / 2n;
        console.warn(`  window rejected, halving to ${window} blocks and retrying from ${start}`);
        continue; // same start, smaller window — nothing skipped
      }
      throw err;
    }
    onProgress?.(end, window);
    start = end + 1n;
    await sleep(tuning.chunkDelayMs);
  }
}

/**
 * Block timestamps, fetched once each.
 *
 * Several events routinely land in one block — a FeeLocker distribution emits
 * a burn and a RewardNotified together — and the backfills were calling
 * getBlock per EVENT. On a rate-limited endpoint each of those is a chance to
 * be throttled.
 */
export function blockTimestampCache(client: { getBlock: (a: any) => Promise<any> }) {
  const cache = new Map<string, string>();
  return async function timestampOf(blockNumber: bigint): Promise<string> {
    const key = blockNumber.toString();
    const hit = cache.get(key);
    if (hit) return hit;
    const block = await withRateLimitRetry(() => client.getBlock({ blockNumber }));
    const iso = new Date(Number(block.timestamp) * 1000).toISOString();
    cache.set(key, iso);
    return iso;
  };
}
