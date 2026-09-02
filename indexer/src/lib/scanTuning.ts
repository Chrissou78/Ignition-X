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

/**
 * Narrow the scan instead of widening the window.
 *
 * This is the lever that actually matters. The full history since the first
 * launch is ~31M blocks, and at roughly 10 blocks a second on this chain that
 * is five weeks. Almost nothing needs five weeks: a missing lock made
 * yesterday is inside the last million blocks, and an APY only needs recent
 * distributions. Scanning 2M blocks in 5,000-block windows is 400 requests
 * and about ten minutes on the public RPC, against 6,200 and hours for the
 * lot.
 *
 *   BACKFILL_FROM_BLOCK=51000000   absolute start
 *   BACKFILL_LAST_BLOCKS=2000000   or: this many back from the end
 *   BACKFILL_TO_BLOCK=...          absolute end, defaults to the safe head
 */
export function scanBounds(defaultFrom: bigint, defaultTo: bigint): { from: bigint; to: bigint; note: string } {
  const fromEnv = process.env.BACKFILL_FROM_BLOCK?.trim();
  const lastEnv = process.env.BACKFILL_LAST_BLOCKS?.trim();
  const toEnv = process.env.BACKFILL_TO_BLOCK?.trim();

  const to = toEnv ? BigInt(toEnv) : defaultTo;
  let from = defaultFrom;
  let note = "full history";

  if (fromEnv) {
    from = BigInt(fromEnv);
    note = `from BACKFILL_FROM_BLOCK`;
  } else if (lastEnv) {
    const span = BigInt(lastEnv);
    from = to > span ? to - span : 0n;
    note = `last ${span} blocks`;
  }
  // Never widen past the natural start — there is nothing before it to find.
  if (from < defaultFrom) {
    from = defaultFrom;
    note += " (clamped to the earliest useful block)";
  }
  return { from, to, note };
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

/**
 * A provider refusing the block span, however it chooses to phrase it.
 *
 * EVERY field is searched, not the first one present. This originally read
 * `shortMessage ?? message ?? details` and so never reached `details` —
 * which is exactly where the reason lives on the error that mattered:
 *
 *   shortMessage: "JSON is not a valid request object."
 *   details:      "Under the Free tier plan, you can make eth_getLogs
 *                  requests with up to a 10 block range."
 *
 * A generic shortMessage masked a perfectly clear explanation, the
 * adaptation never triggered, and the whole backfill died on its first
 * window. Nested causes are searched too, since viem wraps.
 */
export function isRangeTooLarge(err: any): boolean {
  const parts: string[] = [];
  const collect = (e: any, depth = 0) => {
    if (!e || depth > 3) return;
    for (const k of ["shortMessage", "message", "details"]) {
      if (typeof e[k] === "string") parts.push(e[k]);
    }
    if (Array.isArray(e.metaMessages)) parts.push(...e.metaMessages.filter((m: any) => typeof m === "string"));
    collect(e.cause, depth + 1);
  };
  collect(err);
  const msg = parts.join(" | ");
  return /range|too many results|more than .* results|limit exceeded|block range|query timeout|up to a \d+ block/i.test(
    msg
  );
}

/**
 * The span a provider says it WILL accept, when it bothers to say.
 *
 * Alchemy names the exact allowed window in its error ("this block range
 * should work: [0x…, 0x…]"). Honouring that beats halving from 20,000 down
 * to 10 one power of two at a time.
 */
export function suggestedRange(err: any): bigint | null {
  const text = JSON.stringify(err?.details ?? "") + " " + JSON.stringify(err?.cause?.details ?? "");
  const explicit = text.match(/up to a (\d+) block range/i);
  if (explicit) return BigInt(explicit[1]);
  const hex = text.match(/\[(0x[0-9a-f]+),\s*(0x[0-9a-f]+)\]/i);
  if (hex) {
    const span = BigInt(hex[2]) - BigInt(hex[1]) + 1n;
    if (span > 0n) return span;
  }
  return null;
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
      if (isRangeTooLarge(err) && window > 1n) {
        const suggested = suggestedRange(err);
        const next = suggested && suggested < window ? suggested : window / 2n;
        // Honour a provider that names its own limit rather than halving
        // from 20,000 to 10 one step at a time.
        console.warn(
          `  window rejected, ${suggested ? `provider allows ${suggested}` : "halving"} — ` +
            `retrying from ${start} with ${next} blocks`
        );
        if (next < 500n) {
          const windowsNeeded = (to - start) / (next || 1n);
          console.warn(
            `  NOTE: ${next}-block windows means ~${windowsNeeded} requests for the remaining range. ` +
              `This endpoint is not suited to a historical scan — an endpoint allowing ` +
              `wider getLogs will finish in minutes rather than hours.`
          );
        }
        window = next > 0n ? next : 1n;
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
