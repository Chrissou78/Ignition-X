// How long the main loop waits before polling a chain again.
//
// A healthy chain polls every BASE_POLL_MS. A failing one backs off
// exponentially, so a dead or refusing RPC is not hit every 8 s forever. A
// refusal (403 Cloudflare challenge, 429) waits at least BLOCKED_MIN_MS: the
// public Robinhood RPC's Cloudflare keeps challenging an IP while it keeps
// knocking, which is how a restart burst turned into a stalled indexer.

export const BASE_POLL_MS = 8000;
export const BLOCKED_MIN_MS = 60_000;
export const MAX_BACKOFF_MS = 5 * 60_000;

/** True when the RPC refused us (403/429, Cloudflare challenge), as opposed to any other failure. */
export function isRpcRefusal(err: any): boolean {
  for (let e = err, depth = 0; e && depth < 6; e = e.cause, depth++) {
    if (e.status === 403 || e.status === 429 || e.code === 429) return true;
    const text = ["shortMessage", "message", "details"]
      .map((k) => (typeof e[k] === "string" ? e[k] : ""))
      .join(" ");
    if (/just a moment|cloudflare|too many requests|rate.?limit|status: 403|status: 429/i.test(text)) return true;
  }
  return false;
}

/** Delay before the next poll after `failures` consecutive failed passes (0 = healthy). */
export function nextPollDelay(failures: number, refused: boolean): number {
  if (failures <= 0) return BASE_POLL_MS;
  const exp = Math.min(MAX_BACKOFF_MS, BASE_POLL_MS * 2 ** failures);
  return refused ? Math.max(BLOCKED_MIN_MS, exp) : exp;
}

// Blocks per pass. The public RPC answers wide eth_getLogs (thousands of
// blocks over every pool and token, i.e. catching up after downtime) with 429
// "Too Many Requests" while narrow ones pass. So the span halves after a
// refusal and grows back by half after each good pass, up to the maximum.
export const MIN_BLOCK_SPAN = 100n;

export function nextBlockSpan(span: bigint, max: bigint, refused: boolean): bigint {
  if (refused) return span / 2n > MIN_BLOCK_SPAN ? span / 2n : MIN_BLOCK_SPAN;
  const grown = span + span / 2n;
  return grown < max ? grown : max;
}
